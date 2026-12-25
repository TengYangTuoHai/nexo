//! Durable prompt admission followed by workspace, agent and initial selection
//! preparation. The caller keeps its existing request worker and receipt.

use crate::commands::{
    agent_field, agent_preset_of, check_attachment_budget, disposition_of, files_of, images_of,
    pi_text, prompt_of, prompt_record, prompt_text_with_files, stored_files_of, str_field,
    thread_of,
};
use crate::{Service, ServiceError, ServiceProgress};
use nexo_core::projection::Projector;
use nexo_core::runtime::{InitialSessionOptions, RuntimeError};
use nexo_proto::entities::{AgentKind, RunStatus};
use nexo_proto::envelope::{Request, SubmissionAccepted};
use nexo_proto::error::{Error, ErrorCode, Retry};
use nexo_proto::methods::Method;
use nexo_proto::DEFAULT_PROJECT_ID;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;

pub(crate) struct ThreadPlan {
    pub id: String,
    pub title: String,
    pub project_id: String,
    pub agent: AgentKind,
    pub workspace: Option<PathBuf>,
    pub resume: Option<String>,
    pub preset: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorktreePlan {
    workspace: String,
    branch: String,
    #[serde(default)]
    base_ref: String,
    #[serde(default = "default_true")]
    start_from_origin: bool,
}

fn default_true() -> bool {
    true
}

impl Service {
    /// Creation planning is shared with threads.create. It validates paths and
    /// resolves project identity without starting a session or an agent process.
    pub(crate) fn plan_thread(&self, payload: &Value) -> Result<ThreadPlan, ServiceError> {
        let title = str_field(payload, "title")?;
        if title.trim().is_empty() {
            return Err(ServiceError::BadRequest("a thread needs a title".into()));
        }
        let agent = agent_field(payload)?;
        if !self.store.agent_enabled(agent)? {
            return Err(ServiceError::BadRequest(format!(
                "agent {} is disabled in settings",
                agent.as_str()
            )));
        }
        let requested_project = payload
            .get("projectId")
            .and_then(Value::as_str)
            .filter(|id| !id.trim().is_empty());
        let mut workspace = payload
            .get("workspace")
            .and_then(Value::as_str)
            .filter(|path| !path.trim().is_empty())
            .map(PathBuf::from);
        let project_id = if let Some(path) = &workspace {
            let canonical = path
                .canonicalize()
                .map_err(|error| ServiceError::BadRequest(error.to_string()))?;
            if !canonical.is_dir() {
                return Err(ServiceError::BadRequest(
                    "workspace must be a directory".into(),
                ));
            }
            let label = canonical.file_name().unwrap_or_default().to_string_lossy();
            let project = self.store
                .resolve_project(&canonical.to_string_lossy(), &label, requested_project)?;
            // Project identity and runtime reuse must agree on symlink aliases
            // such as macOS /var and /private/var.
            workspace = Some(canonical);
            project.id
        } else {
            requested_project.unwrap_or(DEFAULT_PROJECT_ID).to_owned()
        };
        let resume_key = match agent {
            AgentKind::Pi | AgentKind::Omp | AgentKind::Ei => "sessionFile",
            AgentKind::Dsh | AgentKind::Codex | AgentKind::Claude | AgentKind::Agy => "sessionId",
        };
        Ok(ThreadPlan {
            id: format!("t{}", uuid::Uuid::new_v4()),
            title,
            project_id,
            agent,
            workspace,
            resume: payload
                .get(resume_key)
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .map(str::to_owned),
            preset: agent_preset_of(payload),
        })
    }

    /// Operations that could replace or interrupt preparation are refused before
    /// touching a process. Admission also checks the receipt ledger under the
    /// projection boundary to close the race with actions already past this guard.
    pub(crate) fn guard_preparation(&self, request: &Request) -> Result<(), ServiceError> {
        let Some(thread_id) = request.payload.get("threadId").and_then(Value::as_str) else {
            return Ok(());
        };
        let projector = self.projector_lock();
        ensure_not_preparing(&projector, thread_id)?;
        if matches!(
            request.method,
            Method::ThreadsSubmit
                | Method::PiSend
                | Method::PiSteer
                | Method::PiFollowUp
                | Method::ThreadsReplaceQueue
        ) && projector
            .thread(thread_id)
            .and_then(|state| state.shell.run.as_ref())
            .is_some_and(|run| run.outcome_unknown)
        {
            return Err(busy_error("the preceding submission's outcome is unknown; wait for its agent to settle or start a new thread"));
        }
        Ok(())
    }

    pub(crate) fn submit_prompt(
        &self,
        request: &Request,
        progress: &mut dyn FnMut(ServiceProgress),
    ) -> Result<Value, ServiceError> {
        let text = prompt_of(&request.payload)?;
        let images = images_of(&request.payload)?;
        let files = files_of(&request.payload)?;
        let stored_files = stored_files_of(&request.payload)?;
        check_attachment_budget(&images, &files)?;
        let initial_work_mode = match request.payload.get("initialWorkMode") {
            None | Some(Value::Null) => None,
            Some(Value::String(mode)) if !mode.trim().is_empty() => Some(mode.as_str()),
            Some(_) => {
                return Err(ServiceError::BadRequest(
                    "initialWorkMode must be a nonempty mode id".into(),
                ));
            }
        };
        let options: InitialSessionOptions = request
            .payload
            .get("initialSession")
            .filter(|value| !value.is_null())
            .cloned()
            .map(serde_json::from_value)
            .transpose()
            .map_err(|error| ServiceError::BadRequest(format!("invalid initialSession: {error}")))?
            .unwrap_or_default();
        if options
            .model
            .as_ref()
            .is_some_and(|model| model.provider.trim().is_empty() || model.id.trim().is_empty())
            || options
                .thinking_level
                .as_ref()
                .is_some_and(|level| level.trim().is_empty())
        {
            return Err(ServiceError::BadRequest(
                "initial selection needs a provider/model route and a nonempty thinking level"
                    .into(),
            ));
        }
        let worktree: Option<WorktreePlan> = request
            .payload
            .get("worktree")
            .filter(|value| !value.is_null())
            .cloned()
            .map(serde_json::from_value)
            .transpose()
            .map_err(|error| ServiceError::BadRequest(format!("invalid worktree: {error}")))?;
        if worktree
            .as_ref()
            .is_some_and(|plan| plan.workspace.trim().is_empty() || plan.branch.trim().is_empty())
        {
            return Err(ServiceError::BadRequest(
                "a worktree needs a repository and branch".into(),
            ));
        }
        let existing = request.payload.get("threadId").and_then(Value::as_str);
        if existing.is_some() && worktree.is_some() {
            return Err(ServiceError::BadRequest(
                "a submission can prepare a new worktree only for a new thread".into(),
            ));
        }
        let creation = if existing.is_none() {
            Some(self.plan_thread(&request.payload)?)
        } else {
            None
        };
        if let Some(mode) = initial_work_mode {
            let Some(plan) = &creation else {
                return Err(ServiceError::BadRequest(
                    "a submission can choose a work mode only for a new thread; change an existing one with threads.setWorkMode".into(),
                ));
            };
            let offered = self.work_modes_for(&plan.agent, &plan.id)?;
            if !offered.iter().any(|option| option.id == mode) {
                let names: Vec<&str> = offered.iter().map(|option| option.id.as_str()).collect();
                return Err(ServiceError::BadRequest(format!(
                    "this agent has no work mode called {mode}; it offers {}",
                    names.join(", ")
                )));
            }
        }
        let thread_id = match &creation {
            Some(plan) => plan.id.clone(),
            None => thread_of(&request.payload)?,
        };
        let (stored, newly_saved) =
            self.check_stored_files(&thread_id, existing.is_some(), stored_files, files)?;
        let agent_text = prompt_text_with_files(&text, &stored);
        let at_ms = self.now();
        let mut accepted = SubmissionAccepted {
            request_id: request.request_id.clone(),
            command_id: request.command_id.clone(),
            thread_id: thread_id.clone(),
            run_id: String::new(),
            message_id: String::new(),
        };
        let admission = self.mutate(&thread_id, at_ms, Some(&request.command_id), None, |candidate| {
            let mut events = Vec::new();
            if let Some(plan) = &creation {
                events.push(candidate.open(&thread_id, &plan.project_id, &plan.title, plan.agent, at_ms)
                    .ok_or_else(|| ServiceError::BadRequest("a thread needs a title".into()))?);
                if let Some(mode) = initial_work_mode {
                    events.extend(candidate.set_work_mode(&thread_id, mode, at_ms));
                }
                if let Some(resume) = &plan.resume {
                    events.extend(candidate.set_resume_cursor(&thread_id, resume, at_ms));
                }
            }
            let state = candidate.thread(&thread_id).filter(|state| !state.shell.is_deleted())
                .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
            if state.shell.run.as_ref().is_some_and(|run| run.outcome_unknown) {
                return Err(busy_error("the preceding submission's outcome is unknown; wait for its agent to settle or start a new thread"));
            }
            if state.shell.run.as_ref().is_some_and(|run| run.is_open()) {
                return Err(busy_error("this thread already has a turn in progress"));
            }
            // An action whose preparation guard already passed has a receipt.
            // Checking here while the projector is locked makes admission atomic
            // with every following action's preparation guard.
            if creation.is_none() && self.store.open_commands(&thread_id)? > 1 {
                return Err(busy_error("another action is still changing this thread"));
            }
            // A planned checkout has a branch before it has a path. Preserve
            // that intent across a setup timeout, so retry cannot run in the base
            // checkout while the independent setup finishes.
            if let Some(plan) = &worktree {
                events.extend(candidate.set_workspace(&thread_id, Some(plan.branch.clone()), None, at_ms));
            } else if state.shell.branch.is_some() && state.shell.worktree_path.is_none() {
                let setup = self.store.setup(&thread_id)?;
                match setup {
                    Some(setup) if setup.phase == nexo_proto::entities::SetupPhase::Done && setup.worktree_path.is_some() => {
                        events.extend(candidate.set_workspace(&thread_id, Some(setup.branch), setup.worktree_path, at_ms));
                    }
                    Some(setup) if setup.phase == nexo_proto::entities::SetupPhase::Running => {
                        return Err(busy_error("this thread's worktree is still being prepared"));
                    }
                    _ => return Err(ServiceError::BadRequest("this thread's worktree was not prepared; choose a checkout before sending again".into())),
                }
            }
            events.extend(candidate.prepare_prompt_attached(
                &thread_id,
                &text,
                &agent_text,
                &images,
                &stored,
                at_ms,
            ));
            let state = candidate.thread(&thread_id).expect("admitted thread");
            accepted.run_id = state.shell.run.as_ref().expect("admitted run").id.clone();
            accepted.message_id = state.messages.last().expect("admitted user message").id.clone();
            Ok(events)
        });
        if let Err(error) = admission {
            self.remove_stored_files(&newly_saved);
            return Err(error);
        }
        progress(ServiceProgress::Accepted(accepted.clone()));

        // Every failure beyond this point names the durable entities, so a client
        // can recover its composer without guessing which thread owns the words.
        let mut prompt_dispatched = false;
        let outcome = (|| {
            if let Some(plan) = &worktree {
                self.prepare_thread_worktree(
                    request,
                    &thread_id,
                    &plan.workspace,
                    &plan.base_ref,
                    &plan.branch,
                    plan.start_from_origin,
                )?;
            }
            let shell = self
                .store
                .thread(&thread_id)?
                .filter(|shell| !shell.is_deleted())
                .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
            let workspace = if worktree.is_some() {
                self.workspace_for(&shell)?
            } else if let Some(path) = creation.as_ref().and_then(|plan| plan.workspace.clone()) {
                path
            } else {
                self.workspace_for(&shell)?
            };
            self.open_runtime(
                &thread_id,
                &workspace,
                shell.agent,
                shell.work_mode.clone(),
                crate::resume_of(&shell).as_deref(),
                creation.as_ref().and_then(|plan| plan.preset.clone()),
            )?;
            let handle = self.require_live_runtime(&thread_id)?;
            let now = self.now();
            self.mutate(
                &thread_id,
                now,
                Some(&request.command_id),
                None,
                |candidate| {
                    let state = candidate
                        .thread(&thread_id)
                        .filter(|state| !state.shell.is_deleted())
                        .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
                    if state.shell.run.as_ref().is_none_or(|run| {
                        run.id != accepted.run_id || run.status != RunStatus::Preparing
                    }) {
                        return Err(busy_error("this submission is no longer preparing"));
                    }
                    Ok(candidate.bind_submission_runtime(
                        &thread_id,
                        &accepted.run_id,
                        handle.epoch(),
                    ))
                },
            )?;
            progress(ServiceProgress::RuntimeReady {
                thread_id: thread_id.clone(),
            });
            handle
                .configure_initial(&options, self.request_timeout())
                .map_err(ServiceError::Runtime)?;
            let now = self.now();
            self.mutate(
                &thread_id,
                now,
                Some(&request.command_id),
                None,
                |candidate| {
                    let state = candidate
                        .thread(&thread_id)
                        .filter(|state| !state.shell.is_deleted())
                        .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
                    if state.shell.run.as_ref().is_none_or(|run| {
                        run.id != accepted.run_id || run.status != RunStatus::Preparing
                    }) {
                        return Err(busy_error("this submission is no longer preparing"));
                    }
                    Ok(candidate.start_submission(&thread_id, &accepted.run_id, now))
                },
            )?;
            prompt_dispatched = true;
            let mut prompt = prompt_record("prompt", &agent_text, &images);
            prompt["id"] = json!(format!("nexo-submit:{}", accepted.run_id));
            let answer = handle
                .request(prompt, self.request_timeout())
                .map_err(ServiceError::Runtime)?;
            if answer.get("success").and_then(Value::as_bool) != Some(true) {
                return Err(ServiceError::Pi(pi_text(&answer)));
            }
            self.forget_handled_echo(&thread_id, &answer, &agent_text);
            Ok(json!({ "threadId": thread_id, "runId": accepted.run_id,
                "messageId": accepted.message_id, "disposition": disposition_of(&answer) }))
        })();
        match outcome {
            Ok(answer) => Ok(answer),
            Err(error) => {
                // Startup and model selection timeouts cannot have sent a prompt.
                // Once prompt dispatch begins, a lost acknowledgement is unknown.
                let unknown = prompt_dispatched
                    && matches!(
                        &error,
                        ServiceError::Runtime(RuntimeError::Timeout(_) | RuntimeError::Gone(_))
                    );
                let mut body = error.into_error();
                if !prompt_dispatched && body.code == ErrorCode::Timeout {
                    body = Error::new(
                        ErrorCode::Internal,
                        format!("agent preparation failed before the prompt was sent: {error}"),
                        Retry::NewCommand,
                    );
                }
                body.details = Some(json!({ "threadId": thread_id, "runId": accepted.run_id,
                    "messageId": accepted.message_id, "promptDispatched": prompt_dispatched,
                    "outcomeUnknown": unknown }));
                if !unknown {
                    self.forget_echo(&thread_id, &agent_text);
                }
                let now = self.now();
                if let Err(commit_error) = self.mutate(
                    &thread_id,
                    now,
                    Some(&request.command_id),
                    None,
                    |candidate| {
                        Ok(candidate.fail_submission(
                            &thread_id,
                            &accepted.run_id,
                            &body.message,
                            unknown,
                            now,
                        ))
                    },
                ) {
                    // A secondary projection-write failure cannot turn a possibly
                    // delivered prompt into a known failed receipt.
                    eprintln!("recording submission failure for {thread_id}: {commit_error}");
                }
                Err(ServiceError::Refused(body))
            }
        }
    }
}

fn busy_error(message: &str) -> ServiceError {
    ServiceError::Refused(Error::new(ErrorCode::Conflict, message, Retry::NewCommand))
}

fn ensure_not_preparing(projector: &Projector, thread_id: &str) -> Result<(), ServiceError> {
    if projector
        .thread(thread_id)
        .and_then(|state| state.shell.run.as_ref())
        .is_some_and(|run| matches!(run.status, RunStatus::Preparing | RunStatus::Starting))
    {
        Err(busy_error(
            "this thread is preparing a submission; wait for the agent to start",
        ))
    } else {
        Ok(())
    }
}
