use crate::commands::{str_field, string_list, thread_of};
use crate::{Service, ServiceError};
use nexo_proto::envelope::Request;
use nexo_proto::methods::Method;
use serde_json::{Value, json};

impl Service {
    pub(crate) fn deliver_workspace(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let shell = self
            .store
            .thread(&thread_id)?
            .filter(|shell| !shell.is_deleted())
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
        let checkout = self.workspace_for(&shell)?;
        let payload = &request.payload;
        if request.method.is_action()
            && (shell.is_archived() || shell.run.as_ref().is_some_and(|run| run.is_open()))
        {
            return Err(ServiceError::BadRequest(
                "Finish the current turn and reopen the thread before delivering changes.".into(),
            ));
        }
        let head = || {
            payload["head"]
                .as_str()
                .ok_or_else(|| ServiceError::BadRequest("expected the reviewed HEAD".into()))
        };
        match request.method {
            Method::WorkspaceDeliveryStatus => self
                .git_delivery
                .status(&checkout)
                .map(|status| json!(status)),
            Method::WorkspaceCommit => self
                .git_delivery
                .commit(
                    &checkout,
                    &string_list(payload, "files")?,
                    &str_field(payload, "message")?,
                    head()?,
                    payload["branch"].as_str(),
                )
                .map(|commit| json!(commit)),
            Method::WorkspacePush => self
                .git_delivery
                .push(
                    &checkout,
                    head()?,
                    &str_field(payload, "branch")?,
                    &str_field(payload, "remote")?,
                )
                .map(|output| json!({ "output": output })),
            Method::WorkspacePullRequest => self
                .git_delivery
                .pull_request(
                    &checkout,
                    &str_field(payload, "branch")?,
                    self.environment().path(),
                )
                .map(|pull_request| json!({ "pullRequest": pull_request })),
            _ => {
                return Err(ServiceError::Unsupported(
                    "unknown Git delivery operation".into(),
                ));
            }
        }
        .map_err(ServiceError::BadRequest)
    }
}
