//! What an agent offers before a thread exists.
//!
//! Drafts and existing threads use the same independent catalog. A thread names
//! its agent and checkout; reading its models never starts that thread's runtime
//! or takes its dispatch lock. These probes leave no conversation behind:
//!
//! * **Pi and omp** — one short-lived `<program> --mode rpc --no-session` process,
//!   asked `get_available_models` and stopped. omp speaks Pi's line protocol, so
//!   the same probe serves both; only the program differs. The daemon's per-thread
//!   runtimes stay the one place a session lives; this process opens none, so a
//!   catalog read cannot appear in the agent's own session list. Its records are
//!   drained and dropped: nothing here belongs to a thread, a fold or the store.
//! * **DeepSeek Harness** — the host is a resident server, so its catalog is a
//!   host-wide call, the same one opening a session makes (`models/catalog`),
//!   asked together with the compositions a session can be built from
//!   ([`crate::dshweb::offer`]). Both live in `crate::dshweb` with the rest of the
//!   host's surface.
//! * **Codex** — its app server is resident too, and `model/list` is a host-wide
//!   call; [`crate::codex::offer`] joins the shared host and asks it.
//! * **Claude Code** — its catalog is the `initialize` handshake every session
//!   makes, so a probe is one short-lived CLI process that answers it and is
//!   stopped (`crate::claude::models`). `--no-session-persistence` is the
//!   `--no-session` of this agent: a probe must leave no conversation behind.
//!
//! All are reads a client asked for, bounded by [`PROBE_TIMEOUT`]: a slow or
//! missing agent answers with a problem string, which a picker shows as an empty
//! list rather than as a thread that failed.

use crate::bridge::{Bridge, BridgeConfig};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;

/// How long a one-shot catalog probe may take. Pi's own startup is well under a
/// second on a warm machine; the margin is for a cold extension load or busy
/// host during long-running turns, and it is a *bound* rather than a wait a
/// person is expected to sit through.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(30);

/// How long a catalog probe waits for its reader and drain threads after
/// stopping its temporary child. Matches `RuntimeManager`'s bounded retirement
/// so a lingering descendant holding stdout/stderr open cannot pin a daemon
/// request worker forever.
pub const PROBE_STOP_WAIT: Duration = Duration::from_secs(5);

/// The arguments a catalog probe passes Pi, and omp.
///
/// `--no-session` is the whole point: a probe must not leave a session file in the
/// person's store for a thread that was never created.
const PROBE_ARGS: [&str; 3] = ["--mode", "rpc", "--no-session"];

/// The models an RPC agent is configured with, asked of a process that serves no
/// thread.
///
/// Pi and omp answer the same `get_available_models`, so this is one probe for
/// both. The rows are the picker's shape — provider, id, name — with the name
/// falling back to the id, because the agent's `name` is what a person reads and
/// not every configured model has one.
pub fn rpc_models(program: &Path, path: &str, workspace: &Path) -> Result<Vec<Value>, String> {
    rpc_models_with_args(program, path, workspace, &PROBE_ARGS)
}

pub fn rpc_models_with_args(
    program: &Path,
    path: &str,
    workspace: &Path,
    args: &[&str],
) -> Result<Vec<Value>, String> {
    rpc_models_config(BridgeConfig {
        program: program.to_path_buf(),
        path: path.to_owned(),
        cwd: workspace.to_path_buf(),
        args: args.iter().map(|arg| (*arg).to_owned()).collect(),
        extra_env: Vec::new(),
        translate: crate::bridge::passthrough,
    })
}

pub fn rpc_models_config(config: BridgeConfig) -> Result<Vec<Value>, String> {
    let (bridge, records) = Bridge::start(&config, 0).map_err(|error| error.to_string())?;
    /* The bridge's record channel is bounded and the reader refuses to drop what it
     * reads, so leaving it unconsumed would stall the process it is meant to ask.
     * A probe has no thread to give its records to; they end with the process. */
    let drain = std::thread::Builder::new()
        .name("nexo-pi-catalog".to_owned())
        .spawn(move || for _record in records {})
        .map_err(|error| format!("could not read Pi's catalog: {error}"))?;
    let answer = bridge.request(json!({ "type": "get_available_models" }), PROBE_TIMEOUT);
    bridge.close();
    bridge.join_within(PROBE_STOP_WAIT);
    /* Drop the bridge so the drain thread observes EOF once the reader exits,
     * but bound the join: if a grandchild held stdout open past `PROBE_STOP_WAIT`
     * and the reader was detached, `records` will stay open until that grandchild
     * exits, and waiting unboundedly would leak this daemon request worker. */
    drop(bridge);
    let _ = crate::process::join_within(drain, Duration::from_secs(1));

    let answer = answer.map_err(|error| error.to_string())?;
    if answer.get("success").and_then(Value::as_bool) != Some(true) {
        return Err(answer
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Pi did not answer with a catalog")
            .to_owned());
    }
    let rows = answer
        .get("data")
        .and_then(|data| data.get("models"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(rows.iter().filter_map(model_row).collect())
}

/// Pi's thinking levels in the order the picker shows them. `thinkingLevelMap` is
/// keyed by them, and a level the model has not got is `null` there.
const PI_LEVELS: [&str; 7] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/// One Pi catalog row as the wire carries it. A row Pi cannot be pointed at again —
/// no provider or id — is not something a picker could act on.
pub fn model_row(row: &Value) -> Option<Value> {
    let provider = row.get("provider").and_then(Value::as_str)?;
    let id = row.get("id").and_then(Value::as_str)?;
    let name = row
        .get("name")
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())
        .unwrap_or(id);
    let mut wire = json!({ "provider": provider, "id": id, "name": name });
    if let Some(levels) = row.get("thinkingLevels").and_then(Value::as_array) {
        wire["levels"] = json!(levels);
    }
    // An agent that already speaks the wire shape (Codex) names its levels
    // directly. Pi declares them as a `thinkingLevelMap` instead.
    if let Some(levels) = row.get("levels").and_then(Value::as_array) {
        let levels: Vec<&str> = levels
            .iter()
            .filter_map(Value::as_str)
            .filter(|level| !level.is_empty())
            .collect();
        wire["levels"] = json!(levels);
    } else if let Some(levels) = row_levels(row) {
        wire["levels"] = json!(levels);
    }
    Some(wire)
}

/// The thinking levels a row declares, flattened into the `levels` field a harness
/// route's efforts already arrive in.
///
/// Two agents name them in the wire shape directly — the harness as `levels`, Claude
/// Code from its `supportedEffortLevels` — and those are passed through as the agent
/// said them.
///
/// Pi writes a reasoning model's `thinkingLevelMap` as the levels it knows, each
/// mapped to the provider's word for it, with `null` where the model has no such
/// level. That is the route's own declaration, and reading it here is what lets a
/// picker offer a Pi model's levels before any session runs it. omp declares the
/// same thing as `thinking.efforts`, with `off` in every model's list; both are
/// flattened here. A row that says it does not reason declares no levels; a row
/// that says nothing leaves the field out, which reads as "only a session could
/// tell".
fn row_levels(row: &Value) -> Option<Vec<String>> {
    if let Some(levels) = row.get("levels").and_then(Value::as_array) {
        return Some(
            levels
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect(),
        );
    }
    if row.get("reasoning").and_then(Value::as_bool) == Some(false) {
        return Some(Vec::new());
    }
    if let Some(efforts) = row
        .get("thinking")
        .and_then(|thinking| thinking.get("efforts"))
        .and_then(Value::as_array)
    {
        let mut levels = vec!["off".to_owned()];
        for effort in efforts.iter().filter_map(Value::as_str) {
            if !levels.iter().any(|level| level == effort) {
                levels.push(effort.to_owned());
            }
        }
        return Some(levels);
    }
    let map = row.get("thinkingLevelMap")?.as_object()?;
    Some(
        PI_LEVELS
            .iter()
            .filter(|level| matches!(map.get(**level), Some(Value::String(_))))
            .map(|level| (*level).to_owned())
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_row_without_a_name_reads_as_its_id() {
        let row = json!({ "provider": "magpie", "id": "deepseek-flash", "cost": { "input": 0 } });
        assert_eq!(
            model_row(&row),
            Some(json!({ "provider": "magpie", "id": "deepseek-flash", "name": "deepseek-flash" }))
        );
    }

    #[test]
    fn a_row_that_names_no_provider_is_not_a_model() {
        assert_eq!(model_row(&json!({ "id": "m", "name": "M" })), None);
        assert_eq!(model_row(&json!({ "provider": "p", "name": "M" })), None);
    }

    #[test]
    fn a_claude_row_keeps_its_explicit_levels() {
        // The harness and Claude Code name the route's efforts directly; a
        // thread's catalog and a draft's must describe a route the same way.
        let row = json!({
            "provider": "claude",
            "id": "sonnet",
            "name": "Sonnet",
            "levels": ["low", "high", "max"],
        });
        assert_eq!(
            model_row(&row).and_then(|wire| wire.get("levels").cloned()),
            Some(json!(["low", "high", "max"]))
        );
    }

    #[test]
    fn a_rows_levels_are_the_ones_its_map_names() {
        let row = json!({
            "provider": "magpie",
            "id": "flash",
            "name": "Flash",
            "reasoning": true,
            "thinkingLevelMap": {
                "off": null,
                "minimal": null,
                "low": "low",
                "medium": null,
                "high": "high",
                "xhigh": "high",
                "max": "max",
            },
        });
        assert_eq!(
            model_row(&row).and_then(|wire| wire.get("levels").cloned()),
            Some(json!(["low", "high", "xhigh", "max"]))
        );
    }

    #[test]
    fn a_row_that_already_names_its_levels_keeps_them() {
        let row = json!({
            "provider": "magpie",
            "id": "gpt",
            "name": "GPT",
            "levels": ["low", "high"],
        });
        assert_eq!(
            model_row(&row).and_then(|wire| wire.get("levels").cloned()),
            Some(json!(["low", "high"]))
        );
    }

    #[test]
    fn an_omp_row_names_its_efforts_with_off_first() {
        let row = json!({
            "provider": "magpie",
            "id": "flash",
            "name": "Flash",
            "reasoning": true,
            "thinking": { "mode": "effort", "efforts": ["low", "high", "max"] },
        });
        assert_eq!(
            model_row(&row).and_then(|wire| wire.get("levels").cloned()),
            Some(json!(["off", "low", "high", "max"]))
        );
    }

    #[test]
    fn a_row_that_does_not_reason_declares_no_levels_and_a_silent_one_says_nothing() {
        let plain = json!({ "provider": "p", "id": "m", "reasoning": false });
        assert_eq!(
            model_row(&plain).and_then(|wire| wire.get("levels").cloned()),
            Some(json!([]))
        );
        let silent = json!({ "provider": "p", "id": "m", "reasoning": true });
        assert_eq!(model_row(&silent), Some(json!({ "provider": "p", "id": "m", "name": "m" })));
    }
}
