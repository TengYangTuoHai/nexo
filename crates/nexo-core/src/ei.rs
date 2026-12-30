//! ei's JSONL RPC process: Pi-shaped records with ei's own session boundary.
//!
//! A thread owns one child, as it does Pi. The bridge supplies framing, request
//! correlation and process-tree cleanup; this module supplies the launch line, the
//! command cache and the records that need a second meaning in nexo's vocabulary.
//! ei's own `/rules` remain available, but nexo uses Pi's full-access work mode:
//! no rule is installed on the person's behalf. A temporary settings file keeps
//! model, thinking-level and rule changes out of the interactive client's store.

use crate::bridge::{Bridge, BridgeConfig, BridgeError, Record, SlashCommand};
use crate::runtime::Transport;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const DISPLAY_NAME: &str = "ei";

#[derive(Debug, Clone)]
pub struct EiConfig {
    pub program: PathBuf,
    pub path: String,
    pub cwd: PathBuf,
    pub settings_file: PathBuf,
    pub no_session: bool,
}

#[derive(Default)]
struct JobLog {
    text: String,
    /// The stream byte offset reported by `ei` (`nextOffset`) after the most
    /// recently appended chunk, tracked independently from `text.len()` so
    /// truncation or discard markers never corrupt offset comparison.
    next_offset: usize,
}

struct State {
    commands: Mutex<Vec<SlashCommand>>,
    logs: Mutex<HashMap<String, JobLog>>,
}

pub struct EiSession {
    bridge: Bridge,
    state: Arc<State>,
    _settings: SettingsFile,
}

struct SettingsFile {
    path: PathBuf,
}

impl SettingsFile {
    fn new(path: PathBuf) -> Result<Self, BridgeError> {
        use std::io::Write;
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&path) {
            Ok(mut file) => {
                file.write_all(b"{}\n").map_err(|error| {
                    BridgeError::Spawn(format!(
                        "cannot write ei's temporary settings file: {error}"
                    ))
                })?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                let meta = std::fs::symlink_metadata(&path).map_err(|err| {
                    BridgeError::Spawn(format!(
                        "cannot inspect ei's temporary settings file: {err}"
                    ))
                })?;
                if meta.file_type().is_symlink() {
                    return Err(BridgeError::Spawn(
                        "refusing to use symlink for ei's temporary settings file".to_owned(),
                    ));
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))
                        .map_err(|err| {
                            BridgeError::Spawn(format!(
                                "cannot protect ei's temporary settings file: {err}"
                            ))
                        })?;
                }
            }
            Err(error) => {
                return Err(BridgeError::Spawn(format!(
                    "cannot create ei's temporary settings file: {error}"
                )));
            }
        }
        Ok(Self { path })
    }
}

impl Drop for SettingsFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

impl EiSession {
    pub fn start(
        config: &EiConfig,
        generation: u64,
    ) -> Result<(EiSession, Receiver<Record>), BridgeError> {
        let (config, settings) = bridge_config(config)?;
        let (bridge, records) = Bridge::start(&config, generation)?;
        let session = EiSession {
            bridge,
            state: Arc::new(State {
                commands: Mutex::new(Vec::new()),
                logs: Mutex::new(HashMap::new()),
            }),
            _settings: settings,
        };
        Ok((session, records))
    }

    fn job_output(&self, id: &str) -> Option<String> {
        let answer = self
            .bridge
            .request(
                json!({"type":"job_output","id":id}),
                crate::bridge::REQUEST_TIMEOUT,
            )
            .ok()?;
        if answer.get("success").and_then(Value::as_bool) != Some(true) {
            return self
                .state
                .logs
                .lock()
                .expect("job logs")
                .get(id)
                .map(|log| log.text.clone());
        }
        let data = answer.get("data")?;
        remember_job_output(&self.state, data);
        self.state
            .logs
            .lock()
            .expect("job logs")
            .get(id)
            .map(|log| log.text.clone())
    }
}

fn bridge_config(config: &EiConfig) -> Result<(BridgeConfig, SettingsFile), BridgeError> {
    let settings = SettingsFile::new(config.settings_file.clone())?;
    let mut args = vec!["--rpc".to_owned()];
    if config.no_session {
        args.push("--no-session".to_owned());
    }
    let config = BridgeConfig {
        program: config.program.clone(),
        path: config.path.clone(),
        cwd: config.cwd.clone(),
        args,
        extra_env: vec![(
            "EI_SETTINGS_FILE".to_owned(),
            config.settings_file.to_string_lossy().into_owned(),
        )],
        translate,
    };
    Ok((config, settings))
}

impl Transport for EiSession {
    fn epoch(&self) -> &str {
        self.bridge.epoch()
    }

    fn is_alive(&self) -> bool {
        self.bridge.is_alive()
    }

    fn stderr_tail(&self) -> String {
        self.bridge.stderr_tail()
    }

    fn request(&self, record: Value, timeout: Duration) -> Result<Value, BridgeError> {
        let command = record
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if command == "abort" {
            let before = self.bridge.request(json!({"type":"get_state"}), timeout)?;
            let running =
                before.pointer("/data/isStreaming").and_then(Value::as_bool) == Some(true);
            let mut answer = self.bridge.request(record, timeout)?;
            answer["aborted"] = json!(running);
            return Ok(answer);
        }
        if command == "get_commands" {
            let answer = self.bridge.request(record, timeout)?;
            if answer.get("success").and_then(Value::as_bool) == Some(true) {
                remember_commands(&self.state, answer.get("data"));
            }
            return Ok(answer);
        }
        if command == "kill_job" {
            let id = record
                .get("jobId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            return self
                .bridge
                .request(json!({"type":"job_stop","id":id}), timeout);
        }
        if command == "job_output" {
            let answer = self.bridge.request(record, timeout)?;
            if answer.get("success").and_then(Value::as_bool) == Some(true)
                && let Some(data) = answer.get("data")
            {
                remember_job_output(&self.state, data);
            }
            return Ok(answer);
        }
        if command == "job_input" {
            let id = record
                .get("jobId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            // ei reads `id` as both the command's job id and the reply's
            // correlation id, the same as it does for job_stop. The bridge keeps
            // this value as the request id, so the two agree.
            let translated = json!({
                "type": "job_input",
                "id": id,
                "input": record.get("input").and_then(Value::as_str).unwrap_or_default(),
                "close": record.get("close").and_then(Value::as_bool).unwrap_or(false),
            });
            return self.bridge.request(translated, timeout);
        }
        self.bridge.request(record, timeout)
    }

    fn write(&self, record: Value) -> Result<(), BridgeError> {
        self.bridge.write(record).map(|_id| ())
    }

    fn commands(&self) -> Vec<SlashCommand> {
        self.state.commands.lock().expect("commands").clone()
    }

    fn job_output(&self, job_id: &str) -> Option<String> {
        EiSession::job_output(self, job_id)
    }

    fn close(&self) {
        self.bridge.close();
    }

    fn join(&self) {
        self.bridge.join();
    }

    fn join_within(&self, timeout: Duration) {
        self.bridge.join_within(timeout);
    }
}

fn remember_job_output(state: &State, data: &Value) {
    let id = data.get("id").and_then(Value::as_str).unwrap_or_default();
    let next_offset = data
        .get("nextOffset")
        .and_then(Value::as_u64)
        .unwrap_or_default() as usize;
    let output = data
        .get("output")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let dropped = data.get("droppedStart").and_then(Value::as_bool) == Some(true);
    let chunk_start = next_offset.saturating_sub(output.len());
    let mut logs = state.logs.lock().expect("job logs");
    let log = logs.entry(id.to_owned()).or_default();
    if dropped || log.next_offset > next_offset {
        log.text.clear();
        log.next_offset = chunk_start;
    }
    if log.next_offset < chunk_start {
        log.text.push_str("\n[earlier output was discarded]\n");
    }
    log.text.push_str(output);
    log.next_offset = next_offset;
    let keep = log.text.len().saturating_sub(16_000);
    let keep = log.text.floor_char_boundary(keep);
    log.text.drain(..keep);
}

fn remember_commands(state: &State, data: Option<&Value>) {
    let rows = data
        .and_then(|data| data.get("commands"))
        .and_then(Value::as_array);
    let Some(rows) = rows else {
        return;
    };
    let commands = rows
        .iter()
        .filter_map(|row| {
            let name = row.get("name").and_then(Value::as_str)?;
            Some(SlashCommand {
                name: name.to_owned(),
                description: row
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                source: row
                    .get("source")
                    .and_then(Value::as_str)
                    .filter(|source| !source.is_empty())
                    .map(str::to_owned),
            })
        })
        .collect();
    *state.commands.lock().expect("commands") = commands;
}

/// The uncached share of a prompt count ei received from its provider.
///
/// ei keeps the provider's own `usage` figures. OpenAI's chat and responses APIs
/// count cached tokens inside `prompt_tokens`/`input_tokens`; Anthropic's
/// `input_tokens` is the uncached part alone. The daemon's `inputTokens` is the
/// uncached part (see `nexo-proto`), so an inclusive figure is reduced here, at
/// the one place ei's records enter the stream; counting it whole would bill the
/// cached tokens twice and halve the cache share the composer states.
///
/// A record whose API ei does not name follows ei's own reading in
/// `ui/context_bar.rs`: a cache bucket that does not fit inside the input, or a
/// write to the cache, means the input is exclusive; anything else is taken as
/// inclusive. That keeps this adapter's share equal to the one ei shows.
fn uncached_input(api: &str, input: u64, cache_read: u64, cache_write: u64) -> u64 {
    let inclusive = match api {
        "anthropic-messages" => false,
        "openai-completions" | "openai-responses" => true,
        _ => cache_write == 0 && cache_read <= input,
    };
    if inclusive {
        input.saturating_sub(cache_read)
    } else {
        input
    }
}

/// Rewrites an assistant message's usage so its `input` is the uncached part.
fn normalize_message_usage(record: &mut Value) {
    let Some(message) = record.get_mut("message") else {
        return;
    };
    if message.get("role").and_then(Value::as_str) != Some("assistant") {
        return;
    }
    let api = message
        .get("api")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let Some(usage) = message.get_mut("usage").and_then(Value::as_object_mut) else {
        return;
    };
    let Some(input) = usage.get("input").and_then(Value::as_u64) else {
        return;
    };
    let cache_read = usage.get("cacheRead").and_then(Value::as_u64).unwrap_or(0);
    let cache_write = usage.get("cacheWrite").and_then(Value::as_u64).unwrap_or(0);
    usage.insert(
        "input".to_owned(),
        json!(uncached_input(&api, input, cache_read, cache_write)),
    );
}

fn usage_from_stats(data: Option<&Value>) -> Option<Value> {
    let data = data?;
    let context = data.get("contextUsage")?;
    let tokens = data.get("tokens")?;
    let input = tokens.get("input").and_then(Value::as_u64);
    let cache_read = tokens.get("cacheRead").and_then(Value::as_u64).unwrap_or(0);
    let cache_write = tokens.get("cacheWrite").and_then(Value::as_u64).unwrap_or(0);
    Some(json!({
        "contextUsed": context.get("tokens"),
        "contextSize": context.get("contextWindow"),
        "inputTokens": input.map(|input| uncached_input("", input, cache_read, cache_write)),
        "outputTokens": tokens.get("output"),
        "cacheReadTokens": tokens.get("cacheRead"),
        "cacheWriteTokens": tokens.get("cacheWrite"),
    }))
}

fn translate_job(job: &Value, at_ms: i64) -> Option<Value> {
    Some(json!({
        "type": "job_update",
        "id": job.get("id")?,
        "label": job.get("command").and_then(Value::as_str).unwrap_or("Background job"),
        "kind": "bash",
        "status": job_status(job),
        "detail": job.get("exitCode").and_then(Value::as_i64).map(|code| code.to_string()).unwrap_or_default(),
        "startedAt": at_ms,
        "completedAt": (!job.get("running").and_then(Value::as_bool).unwrap_or(false)).then_some(at_ms),
    }))
}

fn job_status(job: &Value) -> &'static str {
    if job.get("running").and_then(Value::as_bool).unwrap_or(false) {
        "running"
    } else if job.get("killed").and_then(Value::as_bool).unwrap_or(false) {
        "killed"
    } else if job.get("exitCode").and_then(Value::as_i64).unwrap_or(0) == 0 {
        "completed"
    } else {
        "failed"
    }
}

fn translate(mut record: Value) -> Option<Value> {
    let kind = record.get("type").and_then(Value::as_str)?;
    match kind {
        "response"
            if record.get("command").and_then(Value::as_str) == Some("get_session_stats") =>
        {
            let usage = usage_from_stats(record.get("data"))?;
            let mut update = usage.as_object()?.clone();
            update.insert("type".to_owned(), json!("usage_update"));
            return Some(Value::Object(update));
        }
        "job_status_changed" => {
            return translate_job(record.get("job")?, crate::now_ms() as i64);
        }
        "auto_retry_start" => {
            record["message"] = json!(
                record
                    .get("errorMessage")
                    .and_then(Value::as_str)
                    .unwrap_or("Retrying the model call")
            );
        }
        "message_end" => normalize_message_usage(&mut record),
        "entry_appended" => return None,
        _ => {}
    }
    Some(record)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_levels_reach_the_catalog() {
        let row = json!({"provider":"p","id":"m","name":"M","thinkingLevels":["off","high"]});
        assert_eq!(
            crate::catalog::model_row(&row).unwrap()["levels"],
            json!(["off", "high"])
        );
    }

    #[test]
    fn a_settled_failure_keeps_its_reason() {
        let message = json!({"role":"assistant","content":[],"stopReason":"error"});
        let end = json!({"type":"agent_end","messages":[message]});
        let record = json!({"type":"message_end","message":message});
        assert_eq!(
            translate(record).unwrap()["message"]["stopReason"],
            json!("error")
        );
        assert_eq!(
            translate(end).unwrap()["messages"][0]["stopReason"],
            json!("error")
        );
    }

    #[test]
    fn job_status_reaches_the_job_fold() {
        let record = json!({"type":"job_status_changed","job":{"id":"j","command":"sleep 1","running":false,"exitCode":0}});
        let translated = translate(record).unwrap();
        assert!(translated["startedAt"].as_i64().unwrap() > 0);
        assert_eq!(translated["type"], json!("job_update"));
        assert_eq!(translated["status"], json!("completed"));
        assert_eq!(translated["label"], json!("sleep 1"));
    }

    #[test]
    fn cached_tokens_leave_the_input_bucket_an_openai_provider_counted_them_in() {
        let message_end = |api: &str, input: u64, cache_read: u64, cache_write: u64| {
            translate(json!({
                "type": "message_end",
                "message": {
                    "role": "assistant",
                    "api": api,
                    "usage": {
                        "input": input,
                        "output": 300,
                        "cacheRead": cache_read,
                        "cacheWrite": cache_write,
                    },
                },
            }))
            .unwrap()
        };

        let chat = message_end("openai-completions", 9_000, 4_000, 0);
        assert_eq!(chat["message"]["usage"]["input"], json!(5_000));
        assert_eq!(chat["message"]["usage"]["cacheRead"], json!(4_000));

        let responses = message_end("openai-responses", 9_000, 4_000, 0);
        assert_eq!(responses["message"]["usage"]["input"], json!(5_000));

        let anthropic = message_end("anthropic-messages", 5_000, 4_000, 1_000);
        assert_eq!(anthropic["message"]["usage"]["input"], json!(5_000));
    }

    #[test]
    fn session_stats_report_the_uncached_input_ei_counted() {
        let record = json!({
            "type": "response",
            "command": "get_session_stats",
            "data": {
                "contextUsage": {"tokens": 200, "contextWindow": 1_000},
                "tokens": {"input": 9_000, "output": 300, "cacheRead": 4_000, "cacheWrite": 0},
            },
        });
        let update = translate(record).unwrap();
        assert_eq!(update["inputTokens"], json!(5_000));
        assert_eq!(update["cacheReadTokens"], json!(4_000));

        /* A session that wrote to the cache is Anthropic-shaped: exclusive. */
        let exclusive = json!({
            "type": "response",
            "command": "get_session_stats",
            "data": {
                "contextUsage": {"tokens": 200, "contextWindow": 1_000},
                "tokens": {"input": 5_000, "output": 300, "cacheRead": 4_000, "cacheWrite": 1_000},
            },
        });
        assert_eq!(translate(exclusive).unwrap()["inputTokens"], json!(5_000));
    }

    #[test]
    fn remember_job_output_appends_sequential_chunks_without_false_discard_or_wipe() {
        let state = State {
            commands: Mutex::new(Vec::new()),
            logs: Mutex::new(HashMap::new()),
        };
        remember_job_output(
            &state,
            &json!({ "id": "j1", "output": "hello\n", "nextOffset": 6, "droppedStart": false }),
        );
        remember_job_output(
            &state,
            &json!({ "id": "j1", "output": "world\n", "nextOffset": 12, "droppedStart": false }),
        );
        let text = state.logs.lock().expect("logs")["j1"].text.clone();
        assert_eq!(text, "hello\nworld\n");

        // A genuine gap (nextOffset 30 with 4 bytes => chunk_start 26 > 12) notes discarded output.
        remember_job_output(
            &state,
            &json!({ "id": "j1", "output": "tail", "nextOffset": 30, "droppedStart": false }),
        );
        let text = state.logs.lock().expect("logs")["j1"].text.clone();
        assert_eq!(text, "hello\nworld\n\n[earlier output was discarded]\ntail");
    }
}
