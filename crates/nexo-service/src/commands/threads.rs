//! Thread CRUD, lifecycle, fork, transcript/search queries, and project CRUD.

use super::attachments::{check_attachment_budget, files_of, images_of};
use super::parse::{page_request, pi_text, str_field, thread_of};
use crate::Service;
use crate::error::ServiceError;
use nexo_proto::DEFAULT_PROJECT_ID;
use nexo_proto::entities::{AGY_BYPASS, AgentKind, work_mode_for_agent};
use nexo_proto::envelope::Request;
use serde_json::{Value, json};
use std::path::PathBuf;

#[derive(Clone, Copy)]
pub(super) enum LocalChange {
    Settle,
    Unsettle,
    Pin,
    Archive,
    Unarchive,
}

impl Service {
    pub(super) fn pi_fork_session(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let at_seq = request.payload.get("atSeq").and_then(Value::as_u64);
        let shell = self
            .store
            .thread(&thread_id)?
            .filter(|shell| !shell.is_deleted())
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
        let workspace = self.workspace_for(&shell)?;
        let record = match at_seq {
            Some(at) => json!({ "type": "fork_session", "atSeq": at }),
            None => json!({ "type": "fork_session" }),
        };
        let answer = self.ask_pi(&thread_id, record)?;
        if answer.get("success").and_then(Value::as_bool) != Some(true) {
            return Err(ServiceError::Pi(pi_text(&answer)));
        }
        let forked = answer
            .get("data")
            .and_then(|data| data.get("sessionId"))
            .and_then(Value::as_str)
            .ok_or_else(|| ServiceError::Pi("the agent forked no session".to_owned()))?
            .to_owned();

        // The branch is a thread of its own, in the same checkout and with
        // the same agent: a fork is another way to continue the same work.
        let fork_id = format!("t{}", uuid::Uuid::new_v4());
        let at_ms = self.now();
        let title = fork_title(&shell.title);
        self.mutate(
            &fork_id,
            at_ms,
            Some(&request.command_id),
            None,
            |projector| {
                let mut events = Vec::new();
                events.push(
                    projector
                        .open(&fork_id, &shell.project_id, &title, shell.agent, at_ms)
                        .ok_or_else(|| ServiceError::BadRequest("a thread needs a title".to_owned()))?,
                );
                if shell.branch.is_some() || shell.worktree_path.is_some() {
                    events.extend(projector.set_workspace(
                        &fork_id,
                        shell.branch.clone(),
                        shell.worktree_path.clone(),
                        at_ms,
                    ));
                }
                events.extend(projector.set_work_mode(&fork_id, &shell.work_mode, at_ms));
                events.extend(projector.set_resume_cursor(&fork_id, &forked, at_ms));
                Ok(events)
            },
        )?;
        self.open_runtime(
            &fork_id,
            &workspace,
            shell.agent,
            shell.work_mode.clone(),
            Some(&forked),
            None,
        )?;
        Ok(json!({ "threadId": fork_id, "sourceThreadId": thread_id }))
    }

    pub(super) fn threads_create(&self, request: &Request) -> Result<Value, ServiceError> {
        let plan = self.plan_thread(&request.payload)?;
        let thread_id = &plan.id;
        let at_ms = self.now();
        self.mutate(
            thread_id,
            at_ms,
            Some(&request.command_id),
            None,
            |projector| {
                projector
                    .open(thread_id, &plan.project_id, &plan.title, plan.agent, at_ms)
                    .map(|body| vec![body])
                    .ok_or_else(|| ServiceError::BadRequest("a thread needs a title".into()))
            },
        )?;
        if let Some(workspace) = &plan.workspace {
            self.open_runtime(
                thread_id,
                workspace,
                plan.agent,
                work_mode_for_agent(plan.agent),
                plan.resume.as_deref(),
                plan.preset,
            )?;
        }
        if let Some(text) = request
            .payload
            .get("prompt")
            .and_then(Value::as_str)
            .filter(|text| !text.trim().is_empty())
        {
            let images = images_of(&request.payload)?;
            let files = files_of(&request.payload)?;
            check_attachment_budget(&images, &files)?;
            self.send_turn_prompt(thread_id, text, &images, &files, &request.command_id)?;
        }
        let shell = self.store.thread(thread_id)?;
        Ok(json!({ "threadId": thread_id, "thread": shell }))
    }

    /// `threads.setWorkMode`: how much this thread may do without asking.
    ///
    /// The ids belong to the agent, so they are checked against the catalog it
    /// offers right now — a host's presets are the host's to name, and a daemon
    /// that kept its own list would refuse the ones it has not heard of. The
    /// process is told first and the row second: a row that says one thing while
    /// the running agent does another would be a claim about work that is not going
    /// to happen that way. A mode chosen while a turn is running is the next turn's:
    /// Codex sends its sandbox/approval pair with every `turn/start`, so the turn
    /// already in flight keeps the pair it was sent.
    pub(super) fn threads_set_work_mode(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let mode = str_field(&request.payload, "workMode")?;
        let shell = self
            .store
            .thread(&thread_id)?
            .filter(|shell| !shell.is_deleted())
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;

        let offered = self.work_modes_for(&shell.agent, &thread_id)?;
        if !offered.iter().any(|option| option.id == mode) {
            let names: Vec<&str> = offered.iter().map(|option| option.id.as_str()).collect();
            return Err(ServiceError::BadRequest(format!(
                "this thread's agent has no work mode called {mode}; it offers {}",
                names.join(", ")
            )));
        }

        // An agent that cannot ask has nothing to be told. Pi ignores the value, so
        // the runtime is only written to when there is a live process that acts on it.
        // omp reads its approval mode when its process starts and has no record that
        // changes it, so its process is retired instead; Antigravity's `bypass` mode
        // (`--dangerously-skip-permissions`) is likewise a launch flag, so entering or
        // leaving `bypass` retires the idle process while non-bypass modes still switch
        // live over ACP `session/set_mode`.
        match shell.agent {
            AgentKind::Pi => {}
            AgentKind::Omp => self.retire_for_approval_mode(shell.agent, &thread_id, &mode)?,
            AgentKind::Ei => {}
            AgentKind::Agy if shell.work_mode == AGY_BYPASS || mode == AGY_BYPASS => {
                if shell.work_mode != mode {
                    self.retire_for_approval_mode(shell.agent, &thread_id, &mode)?;
                }
            }
            AgentKind::Dsh | AgentKind::Codex | AgentKind::Claude | AgentKind::Agy => {
                if let Some(handle) = self.live_runtime(&thread_id) {
                    let answer = self.ask_handle(
                        &handle,
                        json!({ "type": "set_work_mode", "mode": mode.as_str() }),
                    )?;
                    if answer.get("success").and_then(Value::as_bool) != Some(true) {
                        return Err(ServiceError::Pi(pi_text(&answer)));
                    }
                }
            }
        }

        let at_ms = self.now();
        self.mutate(
            &thread_id,
            at_ms,
            Some(&request.command_id),
            None,
            |projector| Ok(projector.set_work_mode(&thread_id, &mode, at_ms)),
        )?;
        Ok(json!({ "threadId": thread_id, "workMode": mode }))
    }

    pub(super) fn threads_rename(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let title = str_field(&request.payload, "title")?;
        if title.trim().is_empty() {
            return Err(ServiceError::BadRequest(
                "a thread needs a title".to_owned(),
            ));
        }
        let at_ms = self.now();
        self.mutate(
            &thread_id,
            at_ms,
            Some(&request.command_id),
            None,
            |projector| Ok(projector.rename(&thread_id, &title, at_ms)),
        )?;

        // Pi names its own session, so the title survives a session reload. A
        // thread with no live process simply has nothing to tell, which is not a
        // reason to refuse the rename the user asked for — nor a reason to start
        // a process just to pass a title along.
        let notified = match self.live_runtime(&thread_id) {
            Some(handle) => handle
                .request(
                    json!({ "type": "set_session_name", "name": &title }),
                    self.request_timeout(),
                )
                .map(|answer| answer.get("success").and_then(Value::as_bool) == Some(true))
                .unwrap_or(false),
            None => false,
        };
        Ok(json!({ "threadId": thread_id, "piNotified": notified }))
    }

    pub(super) fn threads_local(
        &self,
        request: &Request,
        change: LocalChange,
    ) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let pinned = if matches!(change, LocalChange::Pin) {
            request
                .payload
                .get("pinned")
                .map(|value| {
                    value
                        .as_bool()
                        .ok_or_else(|| ServiceError::BadRequest("pinned must be a boolean".into()))
                })
                .transpose()?
        } else {
            None
        };
        let at_ms = self.now();
        self.mutate(
            &thread_id,
            at_ms,
            Some(&request.command_id),
            None,
            |projector| {
                // A thread the projector has never heard of is a thread the daemon
                // does not have: answering "ok" would let a client believe its pin or
                // settle took, and the sidebar would disagree on the next read. A
                // deleted thread is the same kind of answer — the row is still there
                // for its history, but nothing may be done to it.
                if projector
                    .thread(&thread_id)
                    .is_none_or(|state| state.shell.is_deleted())
                {
                    return Err(ServiceError::NotFound(format!("no thread {thread_id}")));
                }
                Ok(match change {
                    LocalChange::Settle => projector.settle(&thread_id, at_ms),
                    LocalChange::Unsettle => projector.unsettle(&thread_id, at_ms),
                    LocalChange::Pin => match pinned {
                        Some(pinned) => projector.set_pinned(&thread_id, pinned, at_ms),
                        None => projector.toggle_pin(&thread_id, at_ms),
                    },
                    LocalChange::Archive => projector.set_archived(&thread_id, true, at_ms),
                    LocalChange::Unarchive => projector.set_archived(&thread_id, false, at_ms),
                })
            },
        )?;
        Ok(json!({ "threadId": thread_id }))
    }

    /// Ends a thread for good.
    ///
    /// The order is the whole care here. The row is retired in the store first, so
    /// a failure leaves a thread that still works rather than a process killed for
    /// nothing; the Pi process is retired after that, and a failure there costs a
    /// child the daemon stops on its way out, not a thread the user has lost.
    ///
    /// The checkout is deliberately left alone. Another thread may be working in it,
    /// and deleting a directory is a separate decision with its own rules — that is
    /// what `workspace.removeWorktree` and its "last thread on this path" check are
    /// for, and a delete that quietly removed a checkout would be two answers to the
    /// same question.
    pub(super) fn threads_delete(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        self.retire_thread(&thread_id, Some(&request.command_id))?;
        Ok(json!({ "threadId": thread_id }))
    }

    /// Retire one thread for good, in the order `threads.delete` lives by: the row
    /// is retired first, so a failure leaves a thread that still works, and the
    /// process is retired after, a failure of which costs a child the daemon
    /// stops on its way out rather than a thread the user has lost.
    ///
    /// The checkout is left alone: another thread may be working in it, and
    /// deleting a directory is a separate decision with its own rules.
    fn retire_thread(&self, thread_id: &str, command_id: Option<&str>) -> Result<(), ServiceError> {
        let at_ms = self.now();
        self.mutate(thread_id, at_ms, command_id, None, |projector| {
            if projector
                .thread(thread_id)
                .is_none_or(|state| state.shell.is_deleted())
            {
                return Err(ServiceError::NotFound(format!("no thread {thread_id}")));
            }
            Ok(projector.remove(thread_id, at_ms))
        })?;
        self.close_runtime(thread_id);
        self.close_thread_terminals(thread_id);
        self.remove_thread_attachments(thread_id);
        Ok(())
    }

    pub(super) fn threads_list(&self, request: &Request) -> Result<Value, ServiceError> {
        let page = self.store.thread_page_in_project(
            page_request(&request.payload),
            request
                .payload
                .get("projectId")
                .and_then(Value::as_str)
                .map(str::to_owned),
        )?;
        Ok(serde_json::to_value(page).expect("a page is JSON"))
    }

    pub(super) fn threads_messages(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let page = self
            .store
            .transcript_page(&thread_id, page_request(&request.payload))?;
        Ok(serde_json::to_value(page).expect("a page is JSON"))
    }

    pub(super) fn threads_search_messages(&self, request: &Request) -> Result<Value, ServiceError> {
        let query = str_field(&request.payload, "query")?;
        if !(3..=160).contains(&query.chars().count()) {
            return Err(ServiceError::BadRequest(
                "Search requires 3 to 160 characters.".into(),
            ));
        }
        Ok(json!({ "hits": self.store.search_messages(&query)? }))
    }

    pub(super) fn threads_search_message(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread = thread_of(&request.payload)?;
        let message = str_field(&request.payload, "messageId")?;
        let found = self
            .store
            .search_message(&thread, &message)?
            .ok_or_else(|| ServiceError::NotFound("That message is no longer available.".into()))?;
        Ok(json!(found))
    }

    /* ------------------------------------------------------------- projects ---- */

    /// Says which checkout a project is.
    ///
    /// The path has to exist: a project whose checkout is missing would let a
    /// thread be created that can never start a process, and the failure would
    /// surface much later as a Pi error the user cannot connect to what they
    /// typed. A non-Git directory is still a valid project — chatting in a plain
    /// folder is a thing people do — so this checks the directory, not the repo.
    pub(super) fn projects_register(&self, request: &Request) -> Result<Value, ServiceError> {
        let path = str_field(&request.payload, "path")?;
        let path = PathBuf::from(&path);
        if !path.is_dir() {
            return Err(ServiceError::NotFound(format!(
                "there is no folder at {}",
                path.display()
            )));
        }
        let label = request
            .payload
            .get("label")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .or_else(|| {
                path.file_name()
                    .map(|name| name.to_string_lossy().into_owned())
            })
            .unwrap_or_else(|| DEFAULT_PROJECT_ID.to_owned());
        let canonical = path
            .canonicalize()
            .map_err(|error| ServiceError::BadRequest(error.to_string()))?;
        let project = self.store.resolve_project(
            &canonical.to_string_lossy(),
            &label,
            request
                .payload
                .get("projectId")
                .and_then(Value::as_str)
                .filter(|id| !id.trim().is_empty()),
        )?;
        Ok(serde_json::to_value(project).expect("a project is JSON"))
    }

    /// Deletes a project and every thread that runs in it.
    ///
    /// Threads go first, durably, so a cascade that fails partway leaves a
    /// project whose threads still exist — a retry re-reads the same list and
    /// finishes what was left. The checkout is never touched: the row the
    /// project names is the user's, and removing files is not this command's
    /// decision.
    pub(super) fn projects_delete(&self, request: &Request) -> Result<Value, ServiceError> {
        let project_id = str_field(&request.payload, "projectId")?;
        if self.store.project(&project_id)?.is_none() {
            return Err(ServiceError::NotFound(format!(
                "project {project_id} was not found"
            )));
        }
        let threads = self.store.threads_in_project(&project_id)?;
        for thread in &threads {
            let command_id = format!("{}:delete-thread:{}", request.command_id, thread.id);
            self.retire_thread(&thread.id, Some(&command_id))?;
        }
        self.store.delete_project(&project_id)?;
        Ok(json!({ "projectId": project_id }))
    }

    pub(super) fn projects_list(&self) -> Result<Value, ServiceError> {
        let projects = self.store.projects()?;
        Ok(json!({ "projects": projects }))
    }

    pub(super) fn projects_browse(&self, request: &Request) -> Result<Value, ServiceError> {
        let path = str_field(&request.payload, "path")?;
        crate::project_browser::browse(&path)
    }

    pub(super) fn projects_repository(&self, request: &Request) -> Result<Value, ServiceError> {
        let id = str_field(&request.payload, "projectId")?;
        let project = self
            .store
            .project(&id)?
            .ok_or_else(|| ServiceError::NotFound(format!("project {id} was not found")))?;
        Ok(json!({ "repositoryKey": crate::project_repository::repository_key(&project.path) }))
    }
}

/// What a fork is called: the conversation it branched from, and that it is one.
fn fork_title(source: &str) -> String {
    let trimmed = source.trim();
    let kept: String = trimmed.chars().take(28).collect();
    format!("{kept} (fork)")
}
