//! What an agent offers before a thread exists.
//!
//! A thread's catalog is the agent's own answer for that thread's process
//! (`pi.availableModels` with a `threadId`). A composer for a thread that does not
//! exist yet has no process to ask, and a person choosing a model before the first
//! prompt needs the same list. So this module asks the agents the only way that
//! leaves no thread behind:
//!
//! * **Pi** — one short-lived `pi --mode rpc --no-session` process, asked
//!   `get_available_models` and stopped. The daemon's per-thread runtimes stay the
//!   one place a session lives; this process opens none, so a catalog read cannot
//!   appear in Pi's own session list. Its records are drained and dropped: nothing
//!   here belongs to a thread, a fold or the store.
//! * **DeepSeek Harness** — the host is a resident server, so its catalog is a
//!   host-wide call, the same one opening a session makes (`session/modelCatalog`).
//!   It lives in [`crate::dshweb::models`] with the rest of the host's surface.
//!
//! Both are reads a client asked for, bounded by [`PROBE_TIMEOUT`]: a slow or
//! missing agent answers with a problem string, which a picker shows as an empty
//! list rather than as a thread that failed.

use crate::bridge::{Bridge, BridgeConfig};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;

/// How long a one-shot catalog probe may take. Pi's own startup is well under a
/// second on a warm machine; the margin is for a cold extension load, and it is a
/// *bound* rather than a wait a person is expected to sit through.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(20);

/// The arguments a catalog probe passes Pi.
///
/// `--no-session` is the whole point: a probe must not leave a session file in the
/// person's Pi store for a thread that was never created.
const PROBE_ARGS: [&str; 3] = ["--mode", "rpc", "--no-session"];

/// Pi's configured models, asked of a process that serves no thread.
///
/// The rows are the picker's shape — provider, id, name — with the name falling
/// back to the id, because Pi's `name` is what a person reads and not every
/// configured model has one.
pub fn pi_models(program: &Path, path: &str, workspace: &Path) -> Result<Vec<Value>, String> {
    let config = BridgeConfig {
        program: program.to_path_buf(),
        path: path.to_owned(),
        cwd: workspace.to_path_buf(),
        args: PROBE_ARGS.iter().map(|arg| (*arg).to_owned()).collect(),
        extra_env: Vec::new(),
    };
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
    bridge.join();
    /* The channel ends with the bridge's own sender, so the drain thread can only
     * be joined after the bridge is gone. */
    drop(bridge);
    let _ = drain.join();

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

/// One Pi catalog row as the wire carries it. A row Pi cannot be pointed at again —
/// no provider or id — is not something a picker could act on.
fn model_row(row: &Value) -> Option<Value> {
    let provider = row.get("provider").and_then(Value::as_str)?;
    let id = row.get("id").and_then(Value::as_str)?;
    let name = row
        .get("name")
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())
        .unwrap_or(id);
    Some(json!({ "provider": provider, "id": id, "name": name }))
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
}
