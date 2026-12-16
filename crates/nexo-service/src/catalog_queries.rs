//! Catalog reads use an agent's threadless offer, even when a thread is named.
//!
//! The thread supplies its agent, checkout and selected model; it does not supply
//! a runtime. Keeping that boundary here lets a picker read while the thread is
//! sending a prompt, without starting a session or taking its dispatch lock.

use crate::commands::{agent_field, thread_of};
use crate::{Service, ServiceError};
use nexo_core::runtime::RuntimeError;
use nexo_proto::entities::{AgentKind, ThreadShell};
use nexo_proto::envelope::Request;
use nexo_proto::error::{Error, ErrorCode, Retry};
use serde_json::{json, Value};

impl Service {
    /// The same catalog for a draft and a thread, with a thread's own checkout
    /// winning over any agent or workspace carried by the request.
    pub(crate) fn query_available_models(&self, request: &Request) -> Result<Value, ServiceError> {
        let cache_only = request
            .payload
            .get("cacheOnly")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if request
            .payload
            .get("threadId")
            .and_then(Value::as_str)
            .is_some()
        {
            let thread_id = thread_of(&request.payload)?;
            let shell = self.catalog_thread(&thread_id)?;
            let data = self.catalog_for_thread(&shell, cache_only)?;
            return Ok(json!({ "threadId": thread_id, "data": data }));
        }
        let agent = agent_field(&request.payload)?;
        let workspace = request.payload.get("workspace").and_then(Value::as_str);
        Ok(json!({ "data": self.catalog_without_thread(agent, workspace, cache_only) }))
    }

    /// The levels of the thread's selected route, derived from the same catalog
    /// the model picker reads. A host's default model never answers for a thread.
    pub(crate) fn query_available_thinking_levels(
        &self,
        request: &Request,
    ) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let shell = self.catalog_thread(&thread_id)?;
        // A thread that has never selected or reported a model has no route to ask
        // about yet. Probing an agent would only tell us its unrelated default.
        if shell.model.is_none() {
            return Ok(json!({
                "threadId": thread_id,
                "data": { "levels": [], "problem": "the thread has no selected model yet" },
            }));
        }
        let catalog = self.catalog_for_thread(&shell, false)?;
        if let Some(problem) = catalog.get("problem") {
            return Ok(json!({
                "threadId": thread_id,
                "data": { "levels": [], "problem": problem },
            }));
        }
        // Catalog I/O may be slow. A concurrent model change is authoritative, so
        // choose from the model committed now, not the one from before the read.
        let shell = self.catalog_thread(&thread_id)?;
        let Some(model) = &shell.model else {
            return Ok(json!({
                "threadId": thread_id,
                "data": { "levels": [], "problem": "the thread has no selected model yet" },
            }));
        };
        let row = catalog
            .get("models")
            .and_then(Value::as_array)
            .and_then(|rows| {
                rows.iter().find(|row| {
                    row.get("provider").and_then(Value::as_str) == Some(model.provider.as_str())
                        && row.get("id").and_then(Value::as_str) == Some(model.id.as_str())
                })
            });
        let Some(row) = row else {
            return Ok(json!({
                "threadId": thread_id,
                "data": {
                    "levels": [],
                    "problem": format!(
                        "the {} catalog does not offer this thread's current model {}/{}",
                        shell.agent.as_str(), model.provider, model.id,
                    ),
                },
            }));
        };
        let levels = match row.get("levels").and_then(Value::as_array) {
            Some(levels) => levels
                .iter()
                .filter_map(Value::as_str)
                .filter(|level| !level.is_empty())
                .map(str::to_owned)
                .collect::<Vec<_>>(),
            // Older Pi rows omit their thinking-level map. Keep the level Pi
            // already accepted for this thread rather than treating omission as
            // an explicit declaration that the model supports no thinking.
            None if shell.agent == AgentKind::Pi => shell
                .thinking_level
                .as_deref()
                .filter(|level| !level.is_empty())
                .map(str::to_owned)
                .into_iter()
                .collect(),
            None => Vec::new(),
        };
        Ok(json!({ "threadId": thread_id, "data": { "levels": levels } }))
    }

    fn catalog_thread(&self, thread_id: &str) -> Result<ThreadShell, ServiceError> {
        self.store
            .thread(thread_id)?
            .filter(|shell| !shell.is_deleted())
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))
    }

    fn catalog_for_thread(
        &self,
        shell: &ThreadShell,
        cache_only: bool,
    ) -> Result<Value, ServiceError> {
        let workspace = self.workspace_for(shell).map_err(|error| match error {
            // The runtime helper uses NotStarted for an unresolved project. A
            // catalog has no runtime, and retrying after fixing the project is a
            // read, so report that actual problem instead of RuntimeGone.
            ServiceError::Runtime(RuntimeError::NotStarted) => ServiceError::Refused(Error::new(
                ErrorCode::Internal,
                format!(
                    "thread {} has no checkout: its project {} has no workspace path",
                    shell.id, shell.project_id,
                ),
                Retry::SameCommand,
            )),
            other => other,
        })?;
        Ok(self.catalog_without_thread(
            shell.agent,
            Some(workspace.to_string_lossy().as_ref()),
            cache_only,
        ))
    }
}
