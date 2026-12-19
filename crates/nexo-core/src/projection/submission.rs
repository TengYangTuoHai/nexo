//! The daemon's admission and preparation stages, before the agent starts a turn.

use super::*;

impl Projector {
    /// Opens the run before recording its prompt, so the durable user row belongs
    /// to the admitted run rather than the thread's preceding turn.
    pub fn prepare_prompt(
        &mut self,
        thread_id: &str,
        text: &str,
        images: &[PromptImage],
        at_ms: i64,
    ) -> Vec<EventBody> {
        self.prepare_prompt_attached(thread_id, text, text, images, &[], at_ms)
    }

    /// Opens the run and records a prompt carrying files.
    pub fn prepare_prompt_attached(
        &mut self,
        thread_id: &str,
        text: &str,
        agent_text: &str,
        images: &[PromptImage],
        files: &[StoredFile],
        at_ms: i64,
    ) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.is_deleted()
            || state
                .shell
                .run
                .as_ref()
                .is_some_and(|run| run.is_open() || run.outcome_unknown)
        {
            return Vec::new();
        }
        let run = run_for(state, at_ms);
        run.status = RunStatus::Preparing;
        state.shell.status = ThreadStatus::Preparing;
        // The previous process does not own this newly admitted run. Bind the
        // runtime that actually prepares it before consuming that process's stream.
        state.runtime.epoch = None;
        state.runtime.last_error = None;
        let mut events: Vec<_> = run_upsert(state).into_iter().collect();
        events.push(runtime_upsert(state));
        events.extend(self.record_prompt_attached(
            thread_id,
            text,
            agent_text,
            images,
            files,
            Some(PromptIntent::TurnStart),
            at_ms,
        ));
        events
    }

    /// Saves an explicitly selected conversation before booting its agent.
    pub fn set_resume_cursor(
        &mut self,
        thread_id: &str,
        resume: &str,
        at_ms: i64,
    ) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        match state.shell.agent {
            AgentKind::Pi | AgentKind::Omp | AgentKind::Ei => state.shell.session_file = Some(resume.to_owned()),
            AgentKind::Dsh | AgentKind::Codex | AgentKind::Claude | AgentKind::Agy => state.shell.session_id = Some(resume.to_owned()),
        }
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    /// Associates only the still-preparing submission with the process that
    /// opened its confirmed session. Late records from earlier processes cannot
    /// acquire ownership of the new run.
    pub fn bind_submission_runtime(
        &mut self,
        thread_id: &str,
        run_id: &str,
        epoch: &str,
    ) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.is_deleted()
            || state.shell.run.as_ref().is_none_or(|run| {
                run.id != run_id || run.status != RunStatus::Preparing
            })
        {
            return Vec::new();
        }
        state.runtime.epoch = Some(epoch.to_owned());
        vec![runtime_upsert(state)]
    }

    pub fn start_submission(
        &mut self,
        thread_id: &str,
        run_id: &str,
        at_ms: i64,
    ) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        let Some(run) = state
            .shell
            .run
            .as_mut()
            .filter(|run| run.id == run_id && run.status == RunStatus::Preparing)
        else {
            return Vec::new();
        };
        run.status = RunStatus::Starting;
        state.shell.status = ThreadStatus::Starting;
        touch(state, at_ms);
        let mut events: Vec<_> = run_upsert(state).into_iter().collect();
        events.push(thread_upsert(state));
        events
    }

    /// Settles only the submission this worker owns. A send timeout is explicitly
    /// interrupted/unknown; a failure before dispatch is a known failed attempt.
    pub fn fail_submission(
        &mut self,
        thread_id: &str,
        run_id: &str,
        message: &str,
        outcome_unknown: bool,
        at_ms: i64,
    ) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        let Some(run) =
            state.shell.run.as_mut().filter(|run| {
                run.id == run_id && (run.is_open() || run.status == RunStatus::Failed)
            })
        else {
            return Vec::new();
        };
        run.status = if outcome_unknown {
            RunStatus::Interrupted
        } else {
            RunStatus::Failed
        };
        run.completed_at_ms = Some(at_ms);
        run.outcome_unknown = outcome_unknown;
        state.shell.status = run.status.into();
        state.runtime.last_error = Some(message.to_owned());
        // An unknown prompt may still arrive on the live stream. Its echo must
        // continue to answer the durable user row rather than duplicate it.
        if !outcome_unknown {
            state.pending_prompts.clear();
        }
        let mut events = Vec::new();
        finalize_draft(state, at_ms, &mut events);
        state.live = LiveTurn::default();
        touch(state, at_ms);
        events.extend(run_upsert(state));
        events.push(thread_upsert(state));
        events.push(runtime_upsert(state));
        events.push(EventBody::BridgeError {
            message: message.to_owned(),
        });
        events
    }
}
