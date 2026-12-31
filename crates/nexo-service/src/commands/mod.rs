//! The method table, carried out.
//!
//! Every action goes through the same shape: claim the receipt, do the work,
//! record the outcome. What differs is the work, and for a few methods the order
//! of that work is the whole point — a queue rewrite that clears before it knows
//! it can re-send loses the user's prompts, and a prompt sent before a session is
//! confirmed goes to the wrong session.

mod attachments;
mod catalog;
mod parse;
mod prompts;
mod queues;
mod threads;
mod usage;
mod worktrees;

pub(crate) use attachments::{
    check_attachment_budget, files_of, images_of, prompt_text_with_files, stored_files_of,
};
pub(crate) use catalog::CatalogProbes;
pub(crate) use parse::{
    agent_field, agent_preset_of, disposition_of, pi_text, prompt_of, prompt_record, str_field,
    string_list, thread_of,
};
pub use queues::QueueRewrite;

use crate::error::ServiceError;
use crate::{Service, ServiceProgress};
use nexo_proto::entities::PromptIntent;
use nexo_proto::envelope::{Request, Response};
use nexo_proto::error::{Error, ErrorCode, Retry};
use nexo_proto::methods::Method;
use nexo_proto::receipt::Replay;
use nexo_store::Claim;
use parse::thread_id_of;
use serde_json::{Value, json};
use threads::LocalChange;

impl Service {
    /// Runs one request, applying the receipt rules around it.
    pub(crate) fn commands_execute(
        &self,
        request: &Request,
        progress: &mut dyn FnMut(ServiceProgress),
    ) -> Response {
        if request.method.is_terminal() {
            let outcome = self.terminal_command(request);
            return match outcome {
                Ok(data) => Response::ok(&request.command_id, data),
                Err(error) => Response::failed(&request.command_id, error.into_error()),
            };
        }
        if !request.method.is_action() {
            return match self.query(request) {
                Ok(data) => Response::ok(&request.command_id, data),
                Err(error) => Response::failed(&request.command_id, error.into_error()),
            };
        }

        let at_ms = self.now();
        let thread_id = thread_id_of(&request.payload);
        match self.store.claim_command(
            &request.command_id,
            request.method.as_str(),
            thread_id.as_deref(),
            &request.payload,
            at_ms,
        ) {
            Ok(Claim::Claimed(_)) => {}
            Ok(Claim::Seen(replay)) => return replay_response(&request.command_id, replay),
            Err(error) => {
                return Response::failed(
                    &request.command_id,
                    ServiceError::Store(error).into_error(),
                );
            }
        }

        match self.store.dispatch_command(&request.command_id, at_ms) {
            Ok(true) => {}
            Ok(false) => {
                return replay_response(&request.command_id, nexo_proto::receipt::Replay::InFlight);
            }
            Err(error) => {
                return Response::failed(
                    &request.command_id,
                    ServiceError::Store(error).into_error(),
                );
            }
        }

        // The receipt exists now, so whatever happens next is at least recorded as
        // having been attempted.
        let outcome = self.action(request, progress);
        let unknown = matches!(&outcome, Err(error) if error.outcome_unknown());
        let response = match &outcome {
            Ok(data) => Response::ok(&request.command_id, data.clone()),
            Err(error) => Response::failed(&request.command_id, error.into_error()),
        };

        let at_ms = self.now();
        let persisted = if unknown {
            self.store
                .mark_command_unknown(&request.command_id, "Pi did not answer", at_ms)
                .map(|_| ())
        } else {
            self.store
                .finish_command(&request.command_id, &response, at_ms)
                .map(|_| ())
        };
        if let Err(error) = persisted {
            // The action's outcome is already known to the caller; losing the
            // receipt is not a reason to withhold it. It does mean a retry of the
            // same id may run the action again, which is why this is said loudly.
            eprintln!(
                "command {} has no stored outcome: {error}",
                request.command_id
            );
        }
        response
    }

    /* -------------------------------------------------------------- actions ---- */

    fn action(
        &self,
        request: &Request,
        progress: &mut dyn FnMut(ServiceProgress),
    ) -> Result<Value, ServiceError> {
        self.guard_preparation(request)?;
        match request.method {
            Method::ThreadsSubmit => self.submit_prompt(request, progress),
            Method::PiSend => self.pi_send(request),
            Method::PiSteer => self.pi_queue_prompt(request, "steer", PromptIntent::Steer),
            Method::PiFollowUp => {
                self.pi_queue_prompt(request, "follow_up", PromptIntent::QueuedTurn)
            }
            Method::PiQueueSteer => self.pi_queue_steer(request),
            Method::PiClearQueue => self.pi_clear_queue(request),
            Method::PiAnswerDialog => self.pi_answer_dialog(request),
            Method::PiForkSession => self.pi_fork_session(request),
            Method::PiSetHarnessCredential => self.pi_set_harness_credential(request),
            Method::PiClearHarnessCredential => self.pi_clear_harness_credential(request),
            Method::PiSetAgentPreset => self.pi_set_agent_preset(request),
            Method::PiJobInput => self.pi_job_input(request),
            Method::PiKillJob => self.pi_kill_job(request),
            Method::PiAbort => self.pi_abort(request),
            Method::PiNewSession => self.pi_new_session(request),
            Method::PiSwitchSession => self.pi_switch_session(request),
            Method::PiSetSessionName => self.pi_set_session_name(request),
            Method::PiSetModel => self.pi_set_model(request),
            Method::PiSetThinkingLevel => self.pi_set_thinking_level(request),
            Method::PiRefreshState => self.pi_refresh_state(request),
            Method::ThreadsCreate => self.threads_create(request),
            Method::ThreadsRename => self.threads_rename(request),
            Method::ThreadsSettle => self.threads_local(request, LocalChange::Settle),
            Method::ThreadsUnsettle => self.threads_local(request, LocalChange::Unsettle),
            Method::ThreadsReplaceQueue => self.threads_replace_queue(request),
            Method::ThreadsPin => self.threads_local(request, LocalChange::Pin),
            Method::ThreadsSetWorkMode => self.threads_set_work_mode(request),
            Method::ThreadsArchive => self.threads_local(request, LocalChange::Archive),
            Method::ThreadsUnarchive => self.threads_local(request, LocalChange::Unarchive),
            Method::ThreadsDelete => self.threads_delete(request),
            Method::WorkspaceCreateWorktree => self.workspace_create_worktree(request),
            Method::WorkspaceRemoveWorktree => self.workspace_remove_worktree(request),
            Method::WorkspaceAttachWorktree => self.workspace_attach_worktree(request),
            Method::WorkspaceRunScript => self.run_project_script(request),
            Method::WorkspaceCommit | Method::WorkspacePush => self.deliver_workspace(request),
            Method::ProjectsRegister => self.projects_register(request),
            Method::ProjectsSaveScripts => self.save_project_scripts(request),
            Method::ProjectsDelete => self.projects_delete(request),
            Method::EnvironmentSetPiProgram => self.environment_set_pi_program(request),
            Method::EnvironmentSetAgent => self.environment_set_agent(request),
            Method::SubscribeShell | Method::SubscribeThread | Method::SubscribeCancel => {
                Err(ServiceError::Unsupported(
                    "a subscription is set up as a frame on the socket, not as a request"
                        .to_owned(),
                ))
            }
            other => Err(ServiceError::Unsupported(format!(
                "{} is not carried out by this build",
                other.as_str()
            ))),
        }
    }

    /* ------------------------------------------------------------- queries ---- */

    fn query(&self, request: &Request) -> Result<Value, ServiceError> {
        match request.method {
            Method::CommandsGet => {
                let id = str_field(&request.payload, "commandId")?;
                Ok(serde_json::to_value(self.store.receipt(&id)?).expect("a receipt is JSON"))
            }
            Method::ThreadsList => self.threads_list(request),
            Method::ThreadsMessages => self.threads_messages(request),
            Method::ThreadsImage => {
                let thread_id = thread_of(&request.payload)?;
                let reference = str_field(&request.payload, "ref")?;
                let image = self.call_image(&thread_id, &reference)?;
                Ok(serde_json::to_value(image).expect("an image is JSON"))
            }
            Method::ThreadsImageFile => {
                let thread_id = thread_of(&request.payload)?;
                let path = str_field(&request.payload, "path")?;
                let image = self.image_file(&thread_id, &path)?;
                Ok(serde_json::to_value(image).expect("an image is JSON"))
            }
            Method::ThreadsReadFile => {
                let thread_id = thread_of(&request.payload)?;
                let path = str_field(&request.payload, "path")?;
                let file = self.read_file(&thread_id, &path)?;
                Ok(serde_json::to_value(file).expect("a thread file is JSON"))
            }
            Method::PiGetMessages => self.pi_get_messages(request),
            Method::PiAvailableModels => self.query_available_models(request),
            Method::PiJobOutput => self.pi_job_output(request),
            Method::PiHarnessCredentials => self.query_harness_credentials(),
            Method::PiAvailableAgentPresets => self.query_available_agent_presets(request),
            Method::PiAvailableSessions => self.query_available_sessions(),
            Method::PiAvailableCommands => self.query_available_commands(request),
            Method::PiAvailableWorkModes => self.query_available_work_modes(request),
            Method::PiAvailableThinkingLevels => self.query_available_thinking_levels(request),
            Method::ProjectsBrowse => self.projects_browse(request),
            Method::ProjectsRepository => self.projects_repository(request),
            Method::ProjectsScripts => self.query_project_scripts(request),
            Method::WorkspaceProbe => {
                let directory = str_field(&request.payload, "workspace")?;
                Ok(self.workspace.probe(&directory))
            }
            Method::WorkspaceBranches => {
                let directory = str_field(&request.payload, "workspace")?;
                Ok(json!({ "branches": self.workspace.branches(&directory) }))
            }
            Method::WorkspaceChanges | Method::WorkspaceChangePatch => {
                self.query_workspace_changes(request)
            }
            Method::WorkspaceFiles => self.query_workspace_files(request),
            Method::WorkspaceDeliveryStatus | Method::WorkspacePullRequest => {
                self.deliver_workspace(request)
            }
            Method::ThreadsSearchMessages => self.threads_search_messages(request),
            Method::ThreadsSearchMessage => self.threads_search_message(request),
            Method::UsageList => self.usage_list(request),
            Method::EnvironmentInfo => {
                let info = self.store.info()?;
                Ok(serde_json::to_value(info).expect("store info is JSON"))
            }
            Method::EnvironmentPing => Ok(json!({ "atMs": self.now() })),
            Method::EnvironmentPiProgram => {
                let program = self.pi_program()?;
                Ok(serde_json::to_value(program).expect("a Pi program is JSON"))
            }
            Method::EnvironmentAgents => {
                let settings = self.agent_settings()?;
                Ok(serde_json::to_value(settings).expect("agent settings are JSON"))
            }
            Method::ProjectsList => self.projects_list(),
            other => Err(ServiceError::Unsupported(format!(
                "{} is not carried out by this build",
                other.as_str()
            ))),
        }
    }
}

/// What a repeated command id is answered with.
fn replay_response(command_id: &str, replay: Replay) -> Response {
    match replay {
        Replay::Replay(stored) => stored,
        Replay::Conflict => Response::failed(
            command_id,
            Error::new(
                ErrorCode::Conflict,
                "that command id was already used for different content",
                Retry::Never,
            ),
        ),
        Replay::InFlight => Response::failed(
            command_id,
            Error::new(
                ErrorCode::Conflict,
                "the daemon is still running that command; wait for its answer rather than \
                 sending it again",
                Retry::Never,
            ),
        ),
        Replay::OutcomeUnknown => Response::failed(
            command_id,
            Error::outcome_unknown("the earlier attempt")
                .with_details(json!({ "commandId": command_id })),
        ),
    }
}
