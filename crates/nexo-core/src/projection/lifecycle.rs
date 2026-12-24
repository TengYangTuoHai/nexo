//! Thread lifecycle mutations, prompt admission bookkeeping, and RPC responses.

use super::history::{apply_get_messages, prompt_content, push_message};
use super::stream::{drop_draft, finalize_draft};
use super::tools::end_dialog_wait;
use super::{
    LiveTurn, MILLIS_PER_DAY, PENDING_PROMPTS_MAX, PendingPrompt, Projector, ThreadState,
    is_open, last_activity_ms, raw, run_for, run_upsert, runtime_upsert, thread_upsert, touch,
};
use nexo_proto::AUTO_SETTLE_AFTER_DAYS;
use nexo_proto::entities::{
    AgentKind, MessageRole, Model, PromptImage, PromptIntent, RunStatus, RuntimeState, StoredFile,
    ThreadStatus, work_mode_for_agent,
};
use nexo_proto::events::EventBody;
use serde_json::Value;

impl Projector {
    /// Adds a thread, and returns the row the daemon should publish. The store
    /// needs that row before anything else about the thread can be recorded.
    pub fn open(
        &mut self,
        thread_id: &str,
        project: &str,
        title: &str,
        agent: AgentKind,
        at_ms: i64,
    ) -> Option<EventBody> {
        if self.threads.contains_key(thread_id) {
            return None;
        }
        // A thread starts on the strictest mode its agent can honour: Pi cannot
        // ask before a tool, so its threads start on what they ran with before the
        // field existed.
        let work_mode = work_mode_for_agent(agent);
        let state = ThreadState::new(thread_id, project, title, agent, work_mode, at_ms);
        let row = thread_upsert(&state).clone();
        self.threads.insert(thread_id.to_owned(), state);
        self.order.push(thread_id.to_owned());
        Some(row)
    }


    /// Records a prompt this client is sending, before Pi has seen it. The user
    /// should see their own words immediately; Pi's echo of them is suppressed.
    pub fn record_prompt(
        &mut self,
        thread_id: &str,
        text: &str,
        images: &[PromptImage],
        intent: Option<PromptIntent>,
        at_ms: i64,
    ) -> Vec<EventBody> {
        self.record_prompt_attached(thread_id, text, text, images, &[], intent, at_ms)
    }

    /// Records a prompt with files and the text the agent was actually sent.
    /// The row keeps the user's text and file cards; `agent_text` is only what
    /// the echo is matched against.
    #[allow(clippy::too_many_arguments)]
    pub fn record_prompt_attached(
        &mut self,
        thread_id: &str,
        text: &str,
        agent_text: &str,
        images: &[PromptImage],
        files: &[StoredFile],
        intent: Option<PromptIntent>,
        at_ms: i64,
    ) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        let message = push_message(
            state,
            MessageRole::User,
            prompt_content(text, images, files),
            at_ms,
            intent,
            None,
        );
        // The row is on screen now, so the echo has nothing left to add.
        remember(state, agent_text, text, images, files, None);
        // A settled thread a user just wrote into is not settled any more.
        let mut events = vec![EventBody::MessageUpsert { message }];
        if state.shell.settled_at_ms.is_some() {
            state.shell.settled_at_ms = None;
            state.shell.unsettled_at_ms = Some(at_ms);
        }
        touch(state, at_ms);
        events.push(thread_upsert(state));
        events
    }

    /// Remembers a prompt Pi is holding in its queue and has not shown yet. The
    /// echo is the row: it appears when the prompt is delivered, marked with the
    /// intent it went out with.
    pub fn expect_prompt(&mut self, thread_id: &str, text: &str, intent: PromptIntent) {
        self.expect_prompt_attached(thread_id, text, text, &[], &[], intent);
    }

    /// Remembers a queued prompt with the files its eventual echo must show.
    pub fn expect_prompt_attached(
        &mut self,
        thread_id: &str,
        agent_text: &str,
        display_text: &str,
        images: &[PromptImage],
        files: &[StoredFile],
        intent: PromptIntent,
    ) {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return;
        };
        remember(state, agent_text, display_text, images, files, Some(intent));
    }

    /// Drops the memory of a prompt whose echo will never come, because Pi
    /// consumed the prompt itself (`disposition: "handled"`) instead of running it.
    /// The row the user typed stays; only the expected echo goes.
    pub fn forget_prompt(&mut self, thread_id: &str, text: &str) {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return;
        };
        if let Some(index) = state
            .pending_prompts
            .iter()
            .position(|pending| pending.text == text)
        {
            state.pending_prompts.remove(index);
        }
    }

    /// Drops the memory of every prompt Pi's *queue* was holding.
    ///
    /// A queue change reaches Pi as clear-and-re-send, and a process that dies
    /// takes its queue with it, so the prompts remembered for the queue it had will
    /// never echo. Leaving them behind would let a later echo be answered by a
    /// prompt that is no longer queued. Prompts already on screen are not the
    /// queue's, so they stay.
    pub fn forget_queued_prompts(&mut self, thread_id: &str) {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return;
        };
        forget_queued(state);
    }

    pub fn set_workspace(
        &mut self,
        thread_id: &str,
        branch: Option<String>,
        worktree_path: Option<String>,
        at_ms: i64,
    ) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        state.shell.branch = branch;
        state.shell.worktree_path = worktree_path;
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    /// T3 Code's rename rule, kept so every caller shares it: a blank title is
    /// rejected, and an unchanged one is a no-op rather than a fresh `updatedAt`.
    pub fn rename(&mut self, thread_id: &str, title: &str, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        let next = title.trim();
        if next.is_empty() || state.shell.title == next {
            return Vec::new();
        }
        state.shell.title = next.to_owned();
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    pub fn set_model(&mut self, thread_id: &str, model: Model, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        state.shell.model = Some(model);
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    /// Changes what this thread may do without asking. The store keeps it with the
    /// row; the runtime is told separately, because the value outlives a process.
    pub fn set_work_mode(&mut self, thread_id: &str, mode: &str, at_ms: i64) -> Vec<EventBody> {
        let mode = mode.to_owned();
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.work_mode == mode {
            return Vec::new();
        }
        state.shell.work_mode = mode;
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    pub fn set_thinking_level(
        &mut self,
        thread_id: &str,
        level: &str,
        at_ms: i64,
    ) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        state.shell.thinking_level = Some(level.to_owned());
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    pub fn settle(&mut self, thread_id: &str, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.settled_at_ms.is_some() && state.shell.pinned_at_ms.is_none() {
            return Vec::new();
        }
        state.shell.settled_at_ms = Some(at_ms);
        state.shell.pinned_at_ms = None;
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    pub fn unsettle(&mut self, thread_id: &str, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.settled_at_ms.is_none() {
            return Vec::new();
        }
        state.shell.settled_at_ms = None;
        state.shell.unsettled_at_ms = Some(at_ms);
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    /// Pins a thread, or unpins it if it was pinned.
    pub fn toggle_pin(&mut self, thread_id: &str, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get(thread_id) else {
            return Vec::new();
        };
        self.set_pinned(thread_id, state.shell.pinned_at_ms.is_none(), at_ms)
    }

    /// An explicit menu action stays idempotent even when two windows act on a stale row.
    pub fn set_pinned(&mut self, thread_id: &str, pinned: bool, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.pinned_at_ms.is_some() == pinned
            && (!pinned || state.shell.settled_at_ms.is_none())
        {
            return Vec::new();
        }
        state.shell.pinned_at_ms = if pinned {
            Some(state.shell.pinned_at_ms.unwrap_or(at_ms))
        } else {
            None
        };
        if pinned && state.shell.settled_at_ms.take().is_some() {
            state.shell.unsettled_at_ms = Some(at_ms);
        }
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    /// Moves a thread out of, or back into, the sidebar's list.
    ///
    /// Idempotent for the same reason pinning is: a menu can outlive another
    /// window's change, and a second archive must not rewrite `archivedAtMs` or
    /// publish a row that says the same thing twice. A deleted thread has no
    /// archive state to change — deletion is the end of what can be done to it.
    pub fn set_archived(&mut self, thread_id: &str, archived: bool, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.is_deleted() || state.shell.is_archived() == archived {
            return Vec::new();
        }
        state.shell.archived_at_ms = if archived { Some(at_ms) } else { None };
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    /// Ends a thread.
    ///
    /// The row is not removed: it gains a timestamp saying when it stopped being a
    /// thread, because the event log points at it (`events.thread_id` is a foreign
    /// key) and that update is the only thing a client behind on its cursor can
    /// replay to learn the row is gone. Removing the row would remove the answer.
    ///
    /// A run still going is closed as cancelled in the same batch. The daemon's
    /// recovery sweep and the sidebar's Working shelf both key on a run being open,
    /// so a deleted thread that left one behind would keep reading as work in
    /// progress that nobody can reach.
    pub fn remove(&mut self, thread_id: &str, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.is_deleted() {
            return Vec::new();
        }
        let mut bodies = Vec::new();
        if let Some(run) = state.shell.run.as_mut().filter(|run| run.is_open()) {
            run.status = RunStatus::Cancelled;
            run.completed_at_ms = Some(at_ms);
            state.shell.status = ThreadStatus::Cancelled;
            bodies.push(EventBody::RunUpsert { run: run.clone() });
        }
        state.shell.deleted_at_ms = Some(at_ms);
        touch(state, at_ms);
        bodies.push(thread_upsert(state));
        bodies
    }

    /// Records that a dialog was answered, and returns what to publish.
    ///
    /// `None` means there is nothing to answer: the thread is unknown, or it is
    /// not blocked on a question, or the question it is blocked on is a different
    /// one. The last case matters — Pi matches an answer by id, so forwarding an
    /// answer for a dialog that has gone would be a write whose effect nobody can
    /// say. The caller refuses instead.
    ///
    /// The write to Pi happens before this is called: the daemon should not claim
    /// a question is answered until the answer has actually reached the process.
    pub fn answer_dialog(
        &mut self,
        thread_id: &str,
        dialog_id: &str,
        at_ms: i64,
    ) -> Option<Vec<EventBody>> {
        let state = self.threads.get_mut(thread_id)?;
        if state
            .runtime
            .dialog
            .as_ref()
            .is_none_or(|dialog| dialog.id != dialog_id)
        {
            return None;
        }
        Some(end_dialog_wait(state, at_ms))
    }

    /// Marks every run that was going when the daemon stopped as interrupted. A
    /// run cannot outlive the process that ran it, and the daemon must not pretend
    /// it can still tell how it ended.
    pub fn recover(&mut self, at_ms: i64) -> Vec<(String, Vec<EventBody>)> {
        let mut out = Vec::new();
        for thread_id in self.order.clone() {
            let Some(state) = self.threads.get_mut(&thread_id) else {
                continue;
            };
            let Some(run) = state.shell.run.clone() else {
                continue;
            };
            if !is_open(run.status) {
                continue;
            }
            let mut events = Vec::new();
            finalize_draft(state, at_ms, &mut events);
            state.live = LiveTurn::default();
            let run_id = run.id.clone();
            if let Some(run) = state.shell.run.as_mut() {
                run.status = RunStatus::Interrupted;
                run.completed_at_ms = Some(at_ms);
                // The process that could still have answered went with the
                // daemon. Nothing can settle this run later, so it must not keep
                // the thread closed to another submission.
                run.outcome_unknown = false;
            }
            state.shell.status = ThreadStatus::Interrupted;
            state.runtime.state = RuntimeState::Gone;
            state.runtime.last_error =
                Some("the daemon restarted; the Pi process did not survive it".to_owned());
            // A question belongs to the process that asked it. Nothing is waiting
            // for an answer any more, and a client that sent one would have it
            // refused.
            state.runtime.dialog = None;
            touch(state, at_ms);
            events.push(EventBody::Interrupted {
                runtime_id: state.runtime.id.clone(),
                run_id: Some(run_id),
                reason: "the daemon restarted while this run was going".to_owned(),
            });
            events.push(thread_upsert(state));
            events.push(EventBody::RuntimeUpsert {
                runtime: Box::new(state.runtime.clone()),
            });
            out.push((thread_id, events));
        }
        out
    }

    /// Settles the threads that have been idle long enough, returning what to
    /// publish for each.
    ///
    /// The sidebar is a to-do list, so a thread nobody has touched for
    /// [`AUTO_SETTLE_AFTER_DAYS`] days is not something they are working on. This
    /// is the daemon's decision rather than a window's: a thread has to settle the
    /// same whether or not someone is looking at it, and two windows that each ran
    /// their own sweep would put different rows on the shelf.
    ///
    /// What is skipped, and why:
    ///
    /// * pinned — a pin means "keep this where I can see it";
    /// * already settled — there is nothing to do;
    /// * settled once and then brought back — a person put that thread in the list
    ///   deliberately, and the daemon does not overrule them again;
    /// * blocked on a dialog — the same reason the sidebar keeps it out of Working;
    /// * a run that is still open — the thread is doing something, or is blocked
    ///   waiting for a person to answer, which is the same kind of not-idle. This is
    ///   the guard that matters: a run that started days ago and is still going has
    ///   old timestamps, so the activity cutoff alone would settle the row out from
    ///   under the agent. A dialog cannot outlive an open run, so the run says this
    ///   on its own.
    /// * a thread with recent activity, by [`last_activity_ms`]. A run that ended a
    ///   moment ago is covered by this, because a fold stamps the row at the same
    ///   instant it stamps the run.
    ///
    /// The candidates are collected before anything is written so the rule is read
    /// once over a stable projection; [`Projector::settle`] stays the only place
    /// that knows how a row becomes settled.
    pub fn auto_settle(&mut self, now_ms: i64) -> Vec<(String, Vec<EventBody>)> {
        let cutoff = now_ms - AUTO_SETTLE_AFTER_DAYS * MILLIS_PER_DAY;
        let idle: Vec<String> = self
            .order
            .iter()
            .filter(|thread_id| {
                self.threads
                    .get(thread_id.as_str())
                    .is_some_and(|state| is_auto_settle_candidate(state, cutoff))
            })
            .cloned()
            .collect();

        idle.into_iter()
            .map(|thread_id| {
                let events = self.settle(&thread_id, now_ms);
                (thread_id, events)
            })
            .filter(|(_, events)| !events.is_empty())
            .collect()
    }
}


/// Whether a thread is due to be settled by itself. See [`Projector::auto_settle`].
fn is_auto_settle_candidate(state: &ThreadState, cutoff: i64) -> bool {
    // A deleted thread has no shelf to be settled into, and writing a row nobody
    // can read again is work with no reader.
    if state.shell.is_deleted() {
        return false;
    }
    if state.shell.pinned_at_ms.is_some() || state.shell.settled_at_ms.is_some() {
        return false;
    }
    if state.shell.unsettled_at_ms.is_some() {
        return false;
    }
    if state.shell.run.as_ref().is_some_and(|run| run.is_open()) {
        return false;
    }
    last_activity_ms(state) < cutoff
}


/// Remembers a prompt whose echo from Pi has not arrived yet.
fn remember(
    state: &mut ThreadState,
    agent_text: &str,
    display_text: &str,
    images: &[PromptImage],
    files: &[StoredFile],
    intent: Option<PromptIntent>,
) {
    state.pending_prompts.push(PendingPrompt {
        text: agent_text.to_owned(),
        display_text: display_text.to_owned(),
        images: images.to_vec(),
        files: files.to_vec(),
        intent,
    });
    if state.pending_prompts.len() > PENDING_PROMPTS_MAX {
        let excess = state.pending_prompts.len() - PENDING_PROMPTS_MAX;
        state.pending_prompts.drain(0..excess);
    }
}

/// Answers one echoed user message with what this daemon remembers sending.
///
/// `Some(None)` says the echo duplicates a row already on screen; `Some(Some(_))`
/// says the echo *is* the row and carries the intent it was queued with; `None`
/// says this daemon never sent the prompt, so the row is Pi's to show unmarked.
///
/// Matching is by text rather than by position because Pi delivers a steer before
/// a follow-up sent earlier: position would mark each row with the other one's
/// intent. Pi's own additions to the text are answered: after the prompt it took,
/// it writes a note on a blank line — the dimensions it resized an image to, or
/// that it left one out — so an echo whose first paragraph is a prompt this daemon
/// remembers is that prompt, and the row on screen keeps the user's own words.
/// A prompt whose text Pi replaced outright — a skill command or template is
/// expanded before it is sent — is still not recognised, and its row is shown
/// unmarked rather than given an intent this daemon cannot point at.
pub(super) fn take_pending(state: &mut ThreadState, text: &str) -> Option<PendingPrompt> {
    let index = state
        .pending_prompts
        .iter()
        .position(|pending| pending.text == text)
        .or_else(|| {
            state
                .pending_prompts
                .iter()
                .enumerate()
                .filter(|(_, pending)| has_note_after(&pending.text, text))
                .max_by_key(|(_, pending)| pending.text.len())
                .map(|(index, _)| index)
        })?;
    Some(state.pending_prompts.remove(index))
}

/// Whether an echo is the prompt plus a note Pi wrote after a blank line.
fn has_note_after(prompt: &str, echo: &str) -> bool {
    echo.strip_prefix(prompt)
        .is_some_and(|rest| rest.starts_with("\n\n"))
}

/// Drops the memory of every prompt Pi's queue was holding.
fn forget_queued(state: &mut ThreadState) {
    state
        .pending_prompts
        .retain(|pending| pending.intent.is_none());
}


/* ------------------------------------------------------------- record folds ---- */

pub(super) fn apply_response(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let command = record.get("command").and_then(Value::as_str).unwrap_or("");
    let succeeded = record
        .get("success")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let data = record.get("data");
    if command == "prompt"
        && let Some(run_id) = record
            .get("id")
            .and_then(Value::as_str)
            .and_then(|id| id.strip_prefix("nexo-submit:"))
        && state.shell.run.as_ref().is_none_or(|run| run.id != run_id)
    {
        return Vec::new();
    }

    match command {
        "get_state" if succeeded => {
            if let Some(file) = data
                .and_then(|d| d.get("sessionFile"))
                .and_then(Value::as_str)
            {
                state.shell.session_file = Some(file.to_owned());
            }
            if let Some(id) = data
                .and_then(|d| d.get("sessionId"))
                .and_then(Value::as_str)
            {
                state.shell.session_id = Some(id.to_owned());
            }
            // A thread still called "New thread" takes Pi's own session name.
            let session_name = data
                .and_then(|d| d.get("sessionName"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            if state.shell.title == "New thread" && !session_name.is_empty() {
                state.shell.title = session_name.to_owned();
            }
            // Pi is the source of truth for what a session runs with, so the row
            // mirrors its answer rather than keeping a choice the client made.
            if let Some(model) = raw::model_from_pi(data.and_then(|d| d.get("model"))) {
                state.shell.model = Some(model);
            }
            if let Some(level) = data
                .and_then(|d| d.get("thinkingLevel"))
                .and_then(Value::as_str)
            {
                state.shell.thinking_level = Some(level.to_owned());
            }
            touch(state, at_ms);
            vec![thread_upsert(state)]
        }
        "set_model" if succeeded => {
            let model = raw::model_from_pi(data.and_then(|d| d.get("model")).or(data));
            match model {
                Some(model) => {
                    state.shell.model = Some(model);
                    touch(state, at_ms);
                    vec![thread_upsert(state)]
                }
                None => Vec::new(),
            }
        }
        "prompt" if succeeded => {
            let handled = data
                .and_then(|d| d.get("disposition"))
                .and_then(Value::as_str)
                == Some("handled");
            if handled {
                // Pi consumed the prompt itself; no run is coming, so whatever the
                // live turn had accumulated is finished.
                let mut events = Vec::new();
                finalize_draft(state, at_ms, &mut events);
                state.live = LiveTurn::default();
                if let Some(run) = state.shell.run.as_mut().filter(|run| {
                    matches!(run.status, RunStatus::Preparing | RunStatus::Starting | RunStatus::Queued)
                        || (run.status == RunStatus::Interrupted && run.outcome_unknown)
                }) {
                    run.status = RunStatus::Completed;
                    run.completed_at_ms = Some(at_ms);
                    run.outcome_unknown = false;
                    state.pending_prompts.clear();
                    state.shell.status = ThreadStatus::Completed;
                    touch(state, at_ms);
                    events.extend(run_upsert(state));
                    events.push(thread_upsert(state));
                }
                return events;
            }
            // A fast turn may already have settled before the transport's prompt
            // acknowledgement arrives. That response belongs to the closed run.
            if state.shell.run.as_ref().is_some_and(|run| !run.is_open()) {
                return Vec::new();
            }
            let run = run_for(state, at_ms);
            if run.requested_at_ms.is_none() {
                run.requested_at_ms = Some(at_ms);
            }
            // agent_start can precede this acknowledgement. Never move a running
            // or waiting turn back into the queue when that late response arrives.
            if matches!(run.status, RunStatus::Preparing | RunStatus::Starting | RunStatus::Queued) {
                run.status = RunStatus::Queued;
                state.shell.status = ThreadStatus::Queued;
            }
            touch(state, at_ms);
            let mut events: Vec<_> = run_upsert(state).into_iter().collect();
            events.push(thread_upsert(state));
            events
        }
        "prompt" if !succeeded => {
            // The turn never started; nothing it had begun should stay on screen —
            // including a row a client was already shown as still being written.
            let mut events = Vec::new();
            drop_draft(state, &mut events);
            state.live = LiveTurn::default();
            if let Some(run) = state.shell.run.as_mut().filter(|run| {
                matches!(run.status, RunStatus::Preparing | RunStatus::Starting | RunStatus::Queued)
                    && run.started_at_ms.is_none()
            }) {
                run.status = RunStatus::Failed;
                run.completed_at_ms = Some(at_ms);
                state.shell.status = ThreadStatus::Failed;
                state.pending_prompts.clear();
                touch(state, at_ms);
                events.extend(run_upsert(state));
                events.push(thread_upsert(state));
            }
            events
        }
        "abort" => {
            let aborted = record
                .get("aborted")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if !aborted {
                return Vec::new();
            }
            let mut events = Vec::new();
            finalize_draft(state, at_ms, &mut events);
            state.live = LiveTurn::default();
            if let Some(run) = state.shell.run.as_mut() {
                run.status = RunStatus::Cancelled;
                run.completed_at_ms = Some(at_ms);
                run.outcome_unknown = false;
            }
            state.shell.status = ThreadStatus::Cancelled;
            touch(state, at_ms);
            events.extend(run_upsert(state));
            events.push(thread_upsert(state));
            events
        }
        "get_messages" if succeeded => apply_get_messages(state, data, at_ms),
        _ => Vec::new(),
    }
}


/// A cancelled turn is a stop the person asked for, not a provider failure: the
/// row keeps what was already streamed and the run ends interrupted.
pub(super) fn apply_agent_aborted(state: &mut ThreadState, at_ms: i64) -> Vec<EventBody> {
    let mut events = Vec::new();
    finalize_draft(state, at_ms, &mut events);
    state.live = LiveTurn::default();
    if let Some(run) = state
        .shell
        .run
        .as_mut()
        .filter(|run| run.is_open() || run.outcome_unknown)
    {
        run.status = RunStatus::Interrupted;
        run.completed_at_ms = Some(at_ms);
        run.outcome_unknown = false;
    }
    state.shell.status = ThreadStatus::Interrupted;
    touch(state, at_ms);
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events
}


pub(super) fn apply_process_exit(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    // Whatever this process was going to echo dies with it: Pi's queue is not part
    // of the session file, and a prompt it had accepted but not written is not
    // coming back. They are dropped rather than kept, because a runtime with a
    // remembered prompt is one the daemon will not reclaim — it reads as a turn
    // about to start — and an echo that never arrives would leave it that way for
    // good.
    state.pending_prompts.clear();
    // Two different things reach here. The daemon may have retired an idle
    // runtime to make room for another thread, which is a decision: nothing was
    // interrupted, nothing went wrong, and the next command resumes the same
    // session. Or the process died, which is a failure the user has to see. The
    // bridge knows which, because only the daemon calls `close`, and it says so on
    // this record.
    if record.get("stopped").and_then(Value::as_bool) == Some(true)
        && !state.shell.run.as_ref().is_some_and(|run| run.is_open())
    {
        let mut events = Vec::new();
        drop_draft(state, &mut events);
        state.live = LiveTurn::default();
        // A retired process cannot settle an unknown turn either. The run stays
        // interrupted; only the reason another submission waits is gone.
        let resolved_unknown = state
            .shell
            .run
            .as_mut()
            .is_some_and(|run| std::mem::take(&mut run.outcome_unknown));
        state.runtime.state = RuntimeState::Absent;
        state.runtime.epoch = None;
        state.runtime.started_at_ms = None;
        // A question belongs to the process that asked it, and that process is
        // gone; the runtime row has no error, because nothing failed.
        state.runtime.dialog = None;
        state.runtime.last_error = None;
        touch(state, at_ms);
        if resolved_unknown {
            events.extend(run_upsert(state));
            events.push(thread_upsert(state));
        }
        events.push(runtime_upsert(state));
        return events;
    }

    let mut events = Vec::new();
    finalize_draft(state, at_ms, &mut events);
    state.live = LiveTurn::default();
    state.runtime.dialog = None;
    let mut interrupted_run = None;
    if let Some(run) = state
        .shell
        .run
        .as_mut()
        .filter(|run| run.is_open() || run.outcome_unknown)
    {
        if run.is_open() {
            // No prompt has been dispatched during preparation. A process dying
            // there is a known failed submission, even if its exit races the
            // worker.
            let preparing = run.status == RunStatus::Preparing;
            run.status = if preparing { RunStatus::Failed } else { RunStatus::Interrupted };
            run.completed_at_ms = Some(at_ms);
            if !preparing {
                interrupted_run = Some(run.id.clone());
            }
        }
        // Whether this exit closed the turn or arrived after a dispatch timeout,
        // the process that could still report the turn is gone. An interrupted
        // run is history from here on, not a reason to refuse the next prompt.
        run.outcome_unknown = false;
        state.shell.status = run.status.into();
    }
    state.runtime.state = RuntimeState::Gone;
    state.runtime.epoch = record
        .get("epoch")
        .and_then(Value::as_str)
        .map(str::to_owned);
    state.runtime.last_error = Some(
        if record.get("stopped").and_then(Value::as_bool) == Some(true) {
            // Retired while a turn was still open: the daemon stopped the process, so
            // the run cannot finish, and no answer is coming for it.
            "the daemon stopped this thread's Pi process while a run was still going".to_owned()
        } else {
            "Pi closed the RPC connection. Restart the app to reconnect.".to_owned()
        },
    );
    touch(state, at_ms);
    if let Some(run_id) = interrupted_run {
        events.push(EventBody::Interrupted {
            runtime_id: state.runtime.id.clone(),
            run_id: Some(run_id),
            reason: "Pi closed the RPC connection.".to_owned(),
        });
    } else {
        events.push(EventBody::BridgeError {
            message: state.runtime.last_error.clone().unwrap_or_default(),
        });
    }
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events.push(runtime_upsert(state));
    events
}


pub(super) fn apply_bridge_error(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let mut events = Vec::new();
    drop_draft(state, &mut events);
    state.live = LiveTurn::default();
    events.push(EventBody::BridgeError {
        message: record
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Pi's RPC stream returned an error.")
            .to_owned(),
    });
    events
}


/// The agent changed the work mode itself — a `/permission` line, or a switch its
/// own UI made. The row follows the agent, because the agent is what enforces it.
pub(super) fn apply_work_mode(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let Some(mode) = record.get("mode").and_then(Value::as_str) else {
        return Vec::new();
    };
    if mode.is_empty() || state.shell.work_mode == mode {
        return Vec::new();
    }
    state.shell.work_mode = mode.to_owned();
    vec![thread_upsert(state)]
}

/// The agent chose a new thinking level on its own — an effort line run from its
/// own UI, for example, or a switch the host made. The row follows the agent: the
/// composer and the mobile shell show the level the agent is actually running.
pub(super) fn apply_thinking_level(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let Some(level) = record.get("level").and_then(Value::as_str).filter(|level| !level.is_empty()) else {
        return Vec::new();
    };
    if state.shell.thinking_level.as_deref() == Some(level) {
        return Vec::new();
    }
    state.shell.thinking_level = Some(level.to_owned());
    vec![thread_upsert(state)]
}
