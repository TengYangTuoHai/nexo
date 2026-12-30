//! Usage history query combining live metered rows with scanned agent transcripts.

use crate::Service;
use crate::error::ServiceError;
use nexo_proto::entities::{AgentKind, ThreadShell, UsageRecord};
use nexo_proto::envelope::Request;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;

impl Service {
    pub(super) fn usage_list(&self, request: &Request) -> Result<Value, ServiceError> {
        let bound = |key: &str| -> Result<Option<i64>, ServiceError> {
            match request.payload.get(key) {
                None | Some(Value::Null) => Ok(None),
                Some(value) => value.as_i64().map(Some).ok_or_else(|| {
                    ServiceError::BadRequest(format!("{key} has to be a millisecond timestamp"))
                }),
            }
        };
        let since_ms = bound("sinceMs")?;
        let until_ms = bound("untilMs")?;
        let mut records = self.store.usage_records(since_ms, until_ms)?;
        // History the live meter never saw: scan the agents' own
        // transcript files and merge, de-duplicated against the live
        // rows so a turn both paths know is counted once. A scan
        // failure must not hide the live history, so it degrades to
        // the live rows alone.
        if let Ok(scanned) = self.scanned_usage(since_ms, until_ms) {
            // The live row is stamped with the daemon's clock and the
            // scanned one with the agent's message time, so they are
            // never equal. A scanned record already in the live table
            // is the same turn when its thread and token buckets match
            // and its times are within two minutes of each other.
            type UsageDedupeKey<'a> = (&'a str, &'a str, u64, u64, u64, u64);
            let mut live_by_key: HashMap<UsageDedupeKey<'_>, Vec<usize>> =
                HashMap::with_capacity(records.len());
            for (index, row) in records.iter().enumerate() {
                live_by_key
                    .entry((
                        row.thread_id.as_str(),
                        row.agent.as_str(),
                        row.input_tokens,
                        row.output_tokens,
                        row.cache_read_tokens,
                        row.cache_write_tokens,
                    ))
                    .or_default()
                    .push(index);
            }
            let mut consumed = vec![false; records.len()];
            let mut merged = Vec::new();
            for record in scanned {
                let matched = live_by_key
                    .get(&(
                        record.thread_id.as_str(),
                        record.agent.as_str(),
                        record.input_tokens,
                        record.output_tokens,
                        record.cache_read_tokens,
                        record.cache_write_tokens,
                    ))
                    .and_then(|indices| {
                        indices.iter().copied().find(|&index| {
                            !consumed[index] && records[index].at_ms.abs_diff(record.at_ms) <= 120_000
                        })
                    });
                if let Some(index) = matched {
                    consumed[index] = true;
                } else {
                    merged.push(record);
                }
            }
            records.extend(merged);
            records.sort_by_key(|record| record.at_ms);
        }
        Ok(json!({ "records": records }))
    }

    /// Historical usage read from the agents' own transcript files.
    ///
    /// Each scanned record is attributed to the Nexo thread that owns the
    /// session (by `session_file` for pi/omp/ei, by `session_id` for
    /// claude/codex/dsh); a session with no Nexo thread still counts, under
    /// the project the transcript's working directory names, because the
    /// person spent those tokens whether or not Nexo ran the turn.
    fn scanned_usage(
        &self,
        since_ms: Option<i64>,
        until_ms: Option<i64>,
    ) -> Result<Vec<UsageRecord>, ServiceError> {
        let threads = self.store.all_threads_including_deleted()?;
        let projects = self.store.projects()?;
        let project_by_id: HashMap<&str, &str> = projects
            .iter()
            .map(|project| (project.id.as_str(), project.label.as_str()))
            .collect();
        let by_session_file: HashMap<&str, &ThreadShell> = threads
            .iter()
            .filter_map(|thread| thread.session_file.as_deref().map(|file| (file, thread)))
            .collect();
        let by_session_id: HashMap<&str, &ThreadShell> = threads
            .iter()
            .filter_map(|thread| thread.session_id.as_deref().map(|id| (id, thread)))
            .collect();
        let mut by_session_stem: HashMap<(&str, &str), &ThreadShell> = HashMap::new();
        for thread in &threads {
            if let Some(stem) = thread
                .session_file
                .as_deref()
                .and_then(|file| Path::new(file).file_stem())
                .and_then(|stem| stem.to_str())
                .map(|stem| stem.rsplit_once('_').map(|(_, uuid)| uuid).unwrap_or(stem))
            {
                by_session_stem
                    .entry((thread.agent.as_str(), stem))
                    .or_insert(thread);
            }
        }
        let mut out = Vec::new();
        let sources = match &self.usage_home {
            Some(home) => crate::usage_scan::sources_for(home, false),
            None => crate::usage_scan::sources(),
        };
        for raw in crate::usage_scan::scan_usage_with(&self.state_dir, sources, since_ms, until_ms)
        {
            let owner = match raw.agent {
                AgentKind::Pi | AgentKind::Omp | AgentKind::Ei => {
                    // The session key is the session id when the transcript
                    // names one; the file path is the fallback, which is
                    // exactly what `session_file` holds. The session id
                    // also appears in the file name (the uuid after the
                    // timestamp), which is the last resort when a thread
                    // recorded neither column.
                    by_session_id
                        .get(raw.session_key.as_str())
                        .copied()
                        .filter(|thread| thread.agent == raw.agent)
                        .or_else(|| {
                            by_session_file
                                .get(raw.session_key.as_str())
                                .copied()
                                .filter(|thread| thread.agent == raw.agent)
                        })
                        .or_else(|| {
                            by_session_stem
                                .get(&(raw.agent.as_str(), raw.session_key.as_str()))
                                .copied()
                        })
                }
                AgentKind::Claude | AgentKind::Codex | AgentKind::Dsh => by_session_id
                    .get(raw.session_key.as_str())
                    .copied()
                    .filter(|thread| thread.agent == raw.agent),
                _ => None,
            };
            let (thread_id, project_id, project_label) = match owner {
                Some(thread) => (
                    thread.id.clone(),
                    thread.project_id.clone(),
                    project_by_id
                        .get(thread.project_id.as_str())
                        .copied()
                        .unwrap_or(thread.project_id.as_str())
                        .to_owned(),
                ),
                None => {
                    // Unowned: name the project after the session so the
                    // panel still groups it, rather than dropping it.
                    let project_id = format!("{}:{}", raw.agent.as_str(), raw.session_key);
                    (raw.session_key.clone(), project_id.clone(), project_id)
                }
            };
            out.push(UsageRecord {
                at_ms: raw.at_ms,
                thread_id,
                project_id,
                project_label,
                agent: raw.agent,
                model_provider: raw.provider,
                model_id: raw.model,
                input_tokens: raw.input_tokens,
                output_tokens: raw.output_tokens,
                cache_read_tokens: raw.cache_read_tokens,
                cache_write_tokens: raw.cache_write_tokens,
            });
        }
        Ok(out)
    }
}
