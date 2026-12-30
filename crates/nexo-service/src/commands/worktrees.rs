//! Worktree lifecycle and workspace change/file queries.

use super::attachments::{check_attachment_budget, files_of, images_of};
use super::parse::{agent_preset_of, boolean_field, str_field, thread_of};
use crate::Service;
use crate::error::ServiceError;
use nexo_core::workspace_changes::ReadError;
use nexo_proto::envelope::Request;
use nexo_proto::error::{Error, ErrorCode, Retry};
use nexo_proto::methods::Method;
use serde_json::{Value, json};
use std::path::PathBuf;

impl Service {
    pub(super) fn workspace_create_worktree(
        &self,
        request: &Request,
    ) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let repo = str_field(&request.payload, "workspace")?;
        let branch = str_field(&request.payload, "branch")?;
        let base_ref = request
            .payload
            .get("baseRef")
            .and_then(Value::as_str)
            .unwrap_or("");
        // Whether the checkout starts at the base branch's remote tip. Left out, it
        // means yes — the product's default, and the safer one to guess wrong about:
        // a new checkout off a stale local branch starts from code the user has
        // already seen. A repository with no `origin` skips the fetch either way, and
        // the setup's own stage list says which happened, so a client is never left
        // wondering whether the network was used.
        let start_from_origin = boolean_field(&request.payload, "startFromOrigin").unwrap_or(true);

        let worktree_path = self.prepare_thread_worktree(
            request, &thread_id, &repo, base_ref, &branch, start_from_origin,
        )?;

        let shell = self
            .store
            .thread(&thread_id)?
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
        self.open_runtime(
            &thread_id,
            std::path::Path::new(&worktree_path),
            shell.agent,
            shell.work_mode.clone(),
            crate::resume_of(&shell).as_deref(),
            agent_preset_of(&request.payload),
        )?;

        // The prompt that made the user want a separate checkout is sent last: a
        // worktree with no runtime would have nowhere to send it.
        if let Some(text) = request
            .payload
            .get("prompt")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
        {
            let images = images_of(&request.payload)?;
            let files = files_of(&request.payload)?;
            check_attachment_budget(&images, &files)?;
            self.send_turn_prompt(&thread_id, text, &images, &files, &request.command_id)?;
        }

        Ok(json!({ "threadId": thread_id, "worktreePath": worktree_path }))
    }

    /// `workspace.removeWorktree`: deletes one managed checkout and takes the
    /// thread's row off it.
    ///
    /// The row is part of the answer. A thread that still points at a deleted
    /// checkout is worse than one that never had it: the next command would start
    /// Pi in a directory that is gone, and the sidebar would keep offering a
    /// checkout the user already removed. So the row is cleared in the same command,
    /// after the deletion succeeded — clearing it first would leave a thread whose
    /// checkout exists but is no longer recorded, which is the same lie the other
    /// way round if Git refuses.
    ///
    /// Two questions are answered from the daemon's own rows rather than from what
    /// the client claims, because both decide what gets deleted:
    ///
    /// * is this path actually this thread's checkout? Without that, a client could
    ///   name any checkout in the repo and have the daemon remove it.
    /// * is this the last thread on it? A second thread running in the same checkout
    ///   would lose its working directory under it.
    pub(super) fn workspace_remove_worktree(
        &self,
        request: &Request,
    ) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let repo = str_field(&request.payload, "workspace")?;
        let path = str_field(&request.payload, "path")?;

        let shell = self
            .store
            .thread(&thread_id)?
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
        if shell.worktree_path.as_deref() != Some(path.as_str()) {
            return Err(ServiceError::BadRequest(format!(
                "that thread has no managed worktree at {path}"
            )));
        }
        let other = self.store.other_thread_on_worktree(&thread_id, &path)?;
        if let Some(other) = other {
            let mut error = Error::new(
                ErrorCode::Conflict,
                "another thread is still using that worktree",
                Retry::NewCommand,
            );
            error.details = Some(json!({ "threadId": other, "path": path }));
            return Err(ServiceError::Refused(error));
        }

        // The runtime and thread terminals go first: removing a checkout under
        // a running agent or shell leaves processes whose working directory no
        // longer exists.
        self.close_runtime(&thread_id);
        self.close_thread_terminals(&thread_id);
        self.workspace
            .remove_worktree(&repo, &path)
            .map_err(ServiceError::BadRequest)?;

        let at_ms = self.now();
        self.mutate(
            &thread_id,
            at_ms,
            Some(&request.command_id),
            None,
            |projector| Ok(projector.set_workspace(&thread_id, None, None, at_ms)),
        )?;
        Ok(json!({ "threadId": thread_id, "removedPath": path }))
    }

    /// `workspace.attachWorktree`: points a thread at a checkout that already
    /// exists.
    ///
    /// Creating a worktree is not the only way to want to work in one. T3 Code's
    /// reuse choice — "work in the checkout another thread already made" — and a
    /// checkout the user made by hand both need a thread's row to name a path the
    /// daemon did not create. Without this method a client could only ever create,
    /// and the reuse row in the menu would have nothing to call.
    ///
    /// The path is verified against Git rather than trusted, because it decides
    /// where a process starts: a client that could name any directory would get Pi
    /// opened somewhere the thread has no claim on. `workspace.probe` is the
    /// daemon's own view of the repository's checkouts, so the branch comes from
    /// the same row Git reports — a client-supplied branch would be a second
    /// answer to a question Git has already answered, and the one that goes stale.
    ///
    /// Attaching to the repository's main checkout is the same operation: Git lists
    /// it first, so "work in the checkout I started from" needs no separate method.
    pub(super) fn workspace_attach_worktree(
        &self,
        request: &Request,
    ) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let repo = str_field(&request.payload, "workspace")?;
        let path = str_field(&request.payload, "path")?;

        let shell = self
            .store
            .thread(&thread_id)?
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;

        let probe = self.workspace.probe(&repo);
        if probe.get("isGitRepo").and_then(Value::as_bool) != Some(true) {
            return Err(ServiceError::BadRequest(format!(
                "{repo} is not a Git repository"
            )));
        }
        // Git's own list is the answer to "is this a checkout of this repo", and
        // the paths are compared as the file system knows them: a scratch checkout
        // reached through a symlink is the same directory Git is describing.
        let wanted = std::fs::canonicalize(&path).unwrap_or_else(|_| PathBuf::from(&path));
        let listed = probe
            .get("worktrees")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|row| row.get("path").and_then(Value::as_str))
            .any(|row| std::fs::canonicalize(row).unwrap_or_else(|_| PathBuf::from(row)) == wanted);
        if !listed {
            return Err(ServiceError::BadRequest(format!(
                "{path} is not a checkout of {repo}"
            )));
        }
        // Persist the canonical path Git knows, so sibling threads referencing
        // the same checkout via a symlink alias share the same identity when
        // `workspace.removeWorktree` checks `other_thread_on_worktree`.
        let canonical = wanted.to_string_lossy().into_owned();
        // The branch is Git's fact about that checkout, not something the client
        // gets to assert, and not the shortened name `workspace.probe` reports for a
        // menu — a thread's row has to name the branch the way Git does.
        let branch = self.workspace.worktree_branch(&canonical);

        // The row moves before the process does, so a crash between the two leaves
        // a thread that points at the checkout the user asked for rather than one
        // whose process is somewhere its row does not mention.
        let at_ms = self.now();
        self.mutate(
            &thread_id,
            at_ms,
            Some(&request.command_id),
            None,
            |projector| {
                Ok(projector.set_workspace(
                    &thread_id,
                    branch.clone(),
                    Some(canonical.clone()),
                    at_ms,
                ))
            },
        )?;

        // `ensure` retires a process rooted in another checkout, so this both
        // starts the right one and stops the one that no longer matches the row.
        self.open_runtime(
            &thread_id,
            std::path::Path::new(&canonical),
            shell.agent,
            shell.work_mode.clone(),
            crate::resume_of(&shell).as_deref(),
            None,
        )?;

        Ok(json!({
            "threadId": thread_id,
            "worktreePath": canonical,
            "branch": branch,
        }))
    }

    /// The paths a thread's checkout holds, for a composer's `@` list.
    pub(super) fn query_workspace_files(&self, request: &Request) -> Result<Value, ServiceError> {
        let checkout = self.thread_checkout(request)?;
        let files =
            nexo_core::workspace_files::Files::read(&checkout).map_err(change_read_error)?;
        Ok(json!(files))
    }

    /// The checkout the payload's thread runs in. Both workspace reads need the
    /// directory and neither needs the row, so the lookup lives here once.
    fn thread_checkout(&self, request: &Request) -> Result<PathBuf, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let shell = self
            .store
            .thread(&thread_id)?
            .filter(|shell| !shell.is_deleted())
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
        self.workspace_for(&shell)
    }

    pub(super) fn query_workspace_changes(&self, request: &Request) -> Result<Value, ServiceError> {
        let checkout = self.thread_checkout(request)?;
        let answer = if request.method == Method::WorkspaceChanges {
            json!(
                self.workspace_changes
                    .changes(&checkout)
                    .map_err(change_read_error)?
            )
        } else {
            let kind = serde_json::from_value(request.payload["kind"].clone())
                .map_err(|_| ServiceError::BadRequest("expected a workspace change kind".into()))?;
            let path = request.payload["path"].as_str().ok_or_else(|| {
                ServiceError::BadRequest("expected a workspace-relative file path".into())
            })?;
            json!(
                self.workspace_changes
                    .patch(&checkout, kind, path)
                    .map_err(change_read_error)?
            )
        };
        Ok(answer)
    }
}

fn change_read_error(error: ReadError) -> ServiceError {
    match error {
        ReadError::Busy => Error::new(
            ErrorCode::Capacity,
            "Git is busy reading workspace changes. Try again shortly.",
            Retry::NewCommand,
        )
        .into(),
        ReadError::InvalidPath => {
            ServiceError::BadRequest("expected a workspace-relative file path".into())
        }
        ReadError::Git(message) => {
            Error::new(ErrorCode::Internal, message, Retry::NewCommand).into()
        }
    }
}
