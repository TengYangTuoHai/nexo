//! The method table, carried out.
//!
//! Every action goes through the same shape: claim the receipt, do the work,
//! record the outcome. What differs is the work, and for a few methods the order
//! of that work is the whole point — a queue rewrite that clears before it knows
//! it can re-send loses the user's prompts, and a prompt sent before a session is
//! confirmed goes to the wrong session.

use crate::Service;
use crate::error::ServiceError;
use nexo_core::runtime::RuntimeHandle;
use nexo_proto::DEFAULT_PROJECT_ID;
use nexo_proto::entities::{
    AgentKind, DialogKind, PromptImage, PromptIntent, Queue, WorkModeOption, work_mode_for_agent,
};
use nexo_proto::envelope::{Request, Response};
use nexo_proto::error::{Error, ErrorCode, Retry};
use nexo_proto::methods::Method;
use nexo_proto::pages::PageRequest;
use nexo_proto::receipt::Replay;
use nexo_proto::seq::Seq;
use nexo_proto::{MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_IMAGES};
use nexo_store::Claim;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// One prompt a queue rewrite re-sends, with the intent its transcript row should
/// carry when Pi echoes it back.
struct Rewritten {
    text: String,
    intent: PromptIntent,
}

/// How long a worktree checkout is allowed to take before the daemon gives up on
/// it. The setup keeps running either way; this only bounds how long the command
/// that started it stays open.
const SETUP_TIMEOUT: Duration = Duration::from_secs(120);

/// How a queue rewrite ended. Returned as details so a client can show what is
/// actually queued rather than what it asked for.
#[derive(Debug, Clone, PartialEq)]
pub struct QueueRewrite {
    pub resent: usize,
    pub failed: Option<String>,
}

impl Service {
    /// Runs one request, applying the receipt rules around it.
    pub(crate) fn commands_execute(&self, request: &Request) -> Response {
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
        let outcome = self.action(request);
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

    fn action(&self, request: &Request) -> Result<Value, ServiceError> {
        match request.method {
            Method::PiSend => self.pi_send(request),
            Method::PiSteer => self.pi_queue_prompt(request, "steer", PromptIntent::Steer),
            Method::PiFollowUp => {
                self.pi_queue_prompt(request, "follow_up", PromptIntent::QueuedTurn)
            }
            Method::PiQueueSteer => self.pi_queue_steer(request),
            Method::PiClearQueue => self.pi_clear_queue(request),
            Method::PiAnswerDialog => self.pi_answer_dialog(request),
            Method::PiForkSession => {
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
                    .ok_or_else(|| {
                        ServiceError::Pi("the agent forked no session".to_owned())
                    })?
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
                        projector
                            .open(&fork_id, &shell.project_id, &title, shell.agent, at_ms)
                            .map(|body| vec![body])
                            .ok_or_else(|| {
                                ServiceError::BadRequest("a thread needs a title".to_owned())
                            })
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
            Method::PiSetHarnessCredential => {
                let reference = credential_reference(&request.payload)?;
                let value = str_field(&request.payload, "value")?;
                if value.trim().is_empty() {
                    return Err(ServiceError::BadRequest(
                        "a credential needs a value".to_owned(),
                    ));
                }
                let config = self.harness_host()?;
                nexo_core::dshweb::set_credential(&config, &reference, &value)
                    .map_err(ServiceError::BadRequest)?;
                Ok(json!({ "reference": reference }))
            }
            Method::PiClearHarnessCredential => {
                let reference = credential_reference(&request.payload)?;
                let config = self.harness_host()?;
                nexo_core::dshweb::clear_credential(&config, &reference)
                    .map_err(ServiceError::BadRequest)?;
                Ok(json!({ "reference": reference }))
            }
            Method::PiKillJob => {
                let thread_id = thread_of(&request.payload)?;
                let job_id = str_field(&request.payload, "jobId")?;
                let answer = self.ask_pi(
                    &thread_id,
                    json!({ "type": "kill_job", "jobId": job_id }),
                )?;
                if answer.get("success").and_then(Value::as_bool) != Some(true) {
                    return Err(ServiceError::Pi(pi_text(&answer)));
                }
                Ok(json!({ "threadId": thread_id, "jobId": job_id, "data": answer.get("data") }))
            }
            Method::PiAbort => {
                let thread_id = thread_of(&request.payload)?;
                let answer = self.ask_live_pi(&thread_id, json!({ "type": "abort" }))?;
                Ok(json!({
                    "threadId": thread_id,
                    "aborted": answer.get("aborted").cloned().unwrap_or(json!(false)),
                }))
            }
            Method::PiNewSession => {
                let thread_id = thread_of(&request.payload)?;
                let answer = self.ask_pi(&thread_id, json!({ "type": "new_session" }))?;
                Ok(json!({ "threadId": thread_id, "data": answer.get("data") }))
            }
            Method::PiSwitchSession => {
                let thread_id = thread_of(&request.payload)?;
                let path = str_field(&request.payload, "sessionPath")?;
                let answer = self.ask_pi(
                    &thread_id,
                    json!({ "type": "switch_session", "sessionPath": path }),
                )?;
                Ok(json!({ "threadId": thread_id, "data": answer.get("data") }))
            }
            Method::PiSetSessionName => {
                let thread_id = thread_of(&request.payload)?;
                let name = str_field(&request.payload, "name")?;
                self.ask_pi(
                    &thread_id,
                    json!({ "type": "set_session_name", "name": name }),
                )?;
                Ok(json!({ "threadId": thread_id }))
            }
            Method::PiSetModel => {
                let thread_id = thread_of(&request.payload)?;
                let provider = str_field(&request.payload, "provider")?;
                let model_id = str_field(&request.payload, "modelId")?;
                self.ask_pi(
                    &thread_id,
                    json!({ "type": "set_model", "provider": provider, "modelId": model_id }),
                )?;
                // Pi owns what a session runs with, and the thinking levels belong
                // to the model, so both are re-read rather than assumed.
                self.ask_pi(&thread_id, json!({ "type": "get_state" }))?;
                Ok(json!({ "threadId": thread_id }))
            }
            Method::PiSetThinkingLevel => {
                let thread_id = thread_of(&request.payload)?;
                let level = str_field(&request.payload, "level")?;
                self.ask_pi(
                    &thread_id,
                    json!({ "type": "set_thinking_level", "level": level }),
                )?;
                Ok(json!({ "threadId": thread_id }))
            }
            Method::PiRefreshState => {
                let thread_id = thread_of(&request.payload)?;
                self.ask_live_pi(&thread_id, json!({ "type": "get_state" }))?;
                Ok(json!({ "threadId": thread_id }))
            }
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
            Method::ProjectsRegister => self.projects_register(request),
            Method::EnvironmentSetPiProgram => self.environment_set_pi_program(request),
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

    /// Sends a prompt, and shows the user their own copy of it.
    ///
    /// What the transcript does with the prompt depends on where it goes. A prompt
    /// that starts a turn is appended immediately — the user should not wait on Pi —
    /// and Pi's echo of the same words is then suppressed by the projector's
    /// pending-prompt list rather than by a client-side guess. A prompt that goes
    /// into Pi's queue has no row yet: the queue card is what shows it, and its
    /// transcript row is Pi's own echo, which the projector marks with the intent it
    /// went out with. Recording a row for a queued prompt as well would put the same
    /// words in the transcript twice.
    fn pi_send(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let text = prompt_of(&request.payload)?;
        let images = images_of(&request.payload)?;
        let answer = self.send_turn_prompt(&thread_id, &text, &images, &request.command_id)?;
        Ok(json!({ "threadId": thread_id, "disposition": disposition_of(&answer) }))
    }

    /// Queues one prompt with Pi, as steering or as a follow-up.
    fn pi_queue_prompt(
        &self,
        request: &Request,
        kind: &str,
        intent: PromptIntent,
    ) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let text = prompt_of(&request.payload)?;
        let images = images_of(&request.payload)?;

        // Steering needs a turn to steer into. Pi holds a steer until the run it was
        // aimed at reaches its next step, and with no run in flight there is no next
        // step: the prompt would sit in Pi's queue, shown nowhere but the queue, and
        // run only once something else started a turn. The window that sent it cannot
        // answer this — it decided from a row that may already have moved on — so the
        // daemon does, and what the user asked for becomes the turn it was meant for.
        if intent == PromptIntent::Steer && !self.run_in_flight(&thread_id) {
            return self
                .send_turn_prompt(&thread_id, &text, &images, &request.command_id)
                .map(|answer| {
                    json!({ "threadId": thread_id, "disposition": disposition_of(&answer) })
                });
        }

        // The prompt is remembered *before* Pi is asked. The fold runs on its own
        // thread, so Pi's echo can reach the projector before this call's answer
        // does; expecting it afterwards would let the echo through as a row with no
        // intent of its own.
        let handle = self.runtime(&thread_id)?;
        self.projector_lock()
            .expect_prompt(&thread_id, &text, intent);
        let answer = self.ask_handle(&handle, prompt_record(kind, &text, &images))?;
        if answer.get("success").and_then(Value::as_bool) != Some(true) {
            // Pi never took the prompt, so its echo is never coming.
            self.forget_echo(&thread_id, &text);
            return Err(ServiceError::Pi(pi_text(&answer)));
        }
        self.forget_handled_echo(&thread_id, &answer, &text);
        Ok(json!({ "threadId": thread_id, "disposition": disposition_of(&answer) }))
    }

    /// Whether a run is open on this thread right now: what a steer has to aim at.
    fn run_in_flight(&self, thread_id: &str) -> bool {
        let projector = self.projector_lock();
        projector
            .thread(thread_id)
            .and_then(|state| state.shell.run.as_ref())
            .is_some_and(|run| run.is_open())
    }

    /// Sends one prompt that starts a turn, showing the user their own copy of it
    /// before Pi has answered.
    ///
    /// One place carries the rule, because three commands send a first prompt:
    /// `pi.send`, `threads.create`, and `workspace.createWorktree`. The row goes in
    /// first so the transcript does not wait on Pi, and the projector then expects
    /// Pi's echo of the same words and skips it.
    fn send_turn_prompt(
        &self,
        thread_id: &str,
        text: &str,
        images: &[PromptImage],
        command_id: &str,
    ) -> Result<Value, ServiceError> {
        let handle = self.runtime(thread_id)?;

        let at_ms = self.now();
        self.mutate(thread_id, at_ms, Some(command_id), None, |projector| {
            Ok(projector.record_prompt(
                thread_id,
                text,
                images,
                Some(PromptIntent::TurnStart),
                at_ms,
            ))
        })?;

        let answer = self.ask_handle(&handle, prompt_record("prompt", text, images))?;
        if answer.get("success").and_then(Value::as_bool) != Some(true) {
            self.forget_echo(thread_id, text);
            return Err(ServiceError::Pi(pi_text(&answer)));
        }
        self.forget_handled_echo(thread_id, &answer, text);
        Ok(answer)
    }

    /// Asks a process this command already has a handle for.
    fn ask_handle(&self, handle: &RuntimeHandle, record: Value) -> Result<Value, ServiceError> {
        let answer = handle
            .request(record, self.request_timeout())
            .map_err(ServiceError::Runtime)?;
        Ok(answer)
    }

    /// Lets go of the echo the projector is waiting for, once it is known that Pi
    /// will not send one.
    ///
    /// Two answers mean that. Pi refused the prompt, so it was never queued; or Pi
    /// consumed it itself (`disposition: "handled"` — an extension command or an
    /// input handler took it), so no run is coming and no echo with it. Either way
    /// the row the user typed stays and the *echo* has to be released, or the next
    /// prompt's echo would be answered by this one.
    ///
    /// This is the service's job rather than the fold's because only the caller
    /// still has the text: Pi's response names the command, not the message.
    fn forget_echo(&self, thread_id: &str, text: &str) {
        self.projector_lock().forget_prompt(thread_id, text);
    }

    fn forget_handled_echo(&self, thread_id: &str, answer: &Value, text: &str) {
        if answer
            .get("data")
            .and_then(|data| data.get("disposition"))
            .and_then(Value::as_str)
            == Some("handled")
        {
            self.forget_echo(thread_id, text);
        }
    }

    /// Promotes a queued prompt to steering by rewriting Pi's queue.
    ///
    /// The order is the safety property: clear only after the new list is known,
    /// re-send in order, and if a re-send fails, stop and report the queue Pi
    /// actually has. Blindly re-sending after a failure would duplicate a prompt
    /// that may already have landed.
    fn pi_queue_steer(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let item_id = str_field(&request.payload, "itemId")?;

        let (promoted, rest) = {
            let projector = self.projector_lock();
            let state = projector
                .thread(&thread_id)
                .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
            let steering = state.queue.steering.clone();
            let follow_up = state.queue.follow_up.clone();
            let promoted = steering
                .iter()
                .chain(follow_up.iter())
                .find(|item| item.id == item_id)
                .cloned()
                .ok_or_else(|| {
                    ServiceError::BadRequest(format!(
                        "{item_id} is no longer in that thread's queue; it may have already run"
                    ))
                })?;
            let rest: Vec<String> = steering
                .iter()
                .chain(follow_up.iter())
                .filter(|item| item.id != item_id)
                .map(|item| item.text.clone())
                .collect();
            (promoted, rest)
        };

        // The promoted prompt is the one whose row says "Steer": it left the queue
        // to be delivered into the running turn. Everything else keeps the intent of
        // the queue it ends up in.
        let promoted = Rewritten {
            text: promoted.text,
            intent: PromptIntent::PromotedQueuedToSteer,
        };
        let rest = rest
            .into_iter()
            .map(|text| Rewritten {
                text,
                intent: PromptIntent::QueuedTurn,
            })
            .collect::<Vec<_>>();
        self.replace_queue(&thread_id, &[promoted], &rest)
    }

    /// Makes Pi's queue hold exactly what is asked for, and reports what it ended
    /// up holding.
    ///
    /// Pi has no RPC for one queued message, so a new queue is always clear and
    /// re-send. The order is the safety property, and it is stated once here
    /// because every queue change needs it: build the whole list before touching
    /// Pi, clear only then, re-send in order, and if a re-send fails stop at once
    /// and report the queue Pi actually has. Blindly continuing would duplicate a
    /// prompt that may already have landed, and clearing before the list is known
    /// would lose the user's words.
    fn replace_queue(
        &self,
        thread_id: &str,
        steering: &[Rewritten],
        follow_up: &[Rewritten],
    ) -> Result<Value, ServiceError> {
        self.ask_live_pi(thread_id, json!({ "type": "clear_queue" }))?;
        // The clear ends the prompts Pi was holding: their echoes will never come,
        // and a remembered prompt whose echo never comes answers the *next* echo
        // with the wrong intent.
        self.projector_lock().forget_queued_prompts(thread_id);

        let mut resent = 0usize;
        for item in steering.iter().chain(follow_up.iter()) {
            let kind = if item.intent == PromptIntent::QueuedTurn {
                "follow_up"
            } else {
                "steer"
            };
            if let Err(error) =
                self.ask_live_pi(thread_id, json!({ "type": kind, "message": &item.text }))
            {
                return Err(self.rewrite_failed(thread_id, resent, Some(item.text.clone()), error));
            }
            // Each accepted prompt has an echo coming, marked with the queue it went
            // into — which is what lets the transcript mark a row "Steer" once the
            // prompt is delivered.
            self.projector_lock()
                .expect_prompt(thread_id, &item.text, item.intent);
            resent += 1;
        }

        Ok(json!({
            "threadId": thread_id,
            "queue": self.queue_value(thread_id),
            "resent": resent,
        }))
    }

    /// `threads.replaceQueue`: a client's whole desired queue, guarded by the
    /// revision it was written from.
    ///
    /// The guard is what lets two windows edit the same queue. A client sends the
    /// `throughSeq` of the queue it saw; if the daemon has moved on, someone else
    /// changed it and this request is built on a queue that no longer exists, so
    /// it is refused with the real queue attached rather than applied on top.
    fn threads_replace_queue(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let steering = string_list(&request.payload, "steering")?;
        let follow_up = string_list(&request.payload, "followUp")?;
        if self.store.thread(&thread_id)?.is_none() {
            return Err(ServiceError::NotFound(format!("no thread {thread_id}")));
        }

        // A thread that has never had a queue has no row, which is an empty queue
        // at revision zero rather than a missing thread: replacing the queue of a
        // thread that has just been created is a normal thing to do.
        let current = self.store.queue(&thread_id)?.unwrap_or_else(|| Queue {
            thread_id: thread_id.clone(),
            steering: Vec::new(),
            follow_up: Vec::new(),
            through_seq: Seq::ZERO,
        });
        if let Some(expected) = request.payload.get("expectedQueueRevision") {
            // A sequence number, so the protocol's own bound applies: a client
            // that misread a cursor must be refused, not compared against.
            let expected = Seq::new(expected.as_u64().ok_or_else(|| {
                ServiceError::BadRequest(
                    "expectedQueueRevision has to be a sequence number".to_owned(),
                )
            })?)
            .map_err(|_| {
                ServiceError::BadRequest(
                    "expectedQueueRevision is past what this protocol can carry".to_owned(),
                )
            })?;
            if current.through_seq != expected {
                let mut error = Error::new(
                    ErrorCode::Conflict,
                    "that queue has changed since it was read; the queue attached is what Pi \
                     holds now",
                    Retry::NewCommand,
                );
                error.details = Some(json!({
                    "queue": serde_json::to_value(&current).expect("a queue is JSON"),
                    "revision": current.through_seq.get(),
                }));
                return Err(ServiceError::Refused(error));
            }
        }

        // A client's desired queue says what each prompt is: the steering list is
        // delivered into the run, the follow-up list after it.
        let steer = steering
            .into_iter()
            .map(|text| Rewritten {
                text,
                intent: PromptIntent::Steer,
            })
            .collect::<Vec<_>>();
        let later = follow_up
            .into_iter()
            .map(|text| Rewritten {
                text,
                intent: PromptIntent::QueuedTurn,
            })
            .collect::<Vec<_>>();
        self.replace_queue(&thread_id, &steer, &later)
    }

    /// Empties a thread's queue and hands back what was in it.
    ///
    /// The texts are the point of the call: a person who hits Esc wants the
    /// prompts they had queued where their own draft was, and a daemon that
    /// answers "cleared, here is nothing" loses words that only Pi was holding.
    /// They are read *before* Pi is asked, because the queue arrives through the
    /// fold — reading afterwards would race the very record the clear produces.
    /// What is returned is therefore the queue as the daemon last knew it, which
    /// is also what every subscriber was shown.
    fn pi_clear_queue(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let cleared = self.queued_texts(&thread_id);
        self.ask_live_pi(&thread_id, json!({ "type": "clear_queue" }))?;
        self.projector_lock().forget_queued_prompts(&thread_id);
        Ok(json!({ "threadId": thread_id, "cleared": cleared }))
    }

    /// The queue's text, steering first, in the order Pi would run it.
    fn queued_texts(&self, thread_id: &str) -> Vec<String> {
        self.projector_lock()
            .thread(thread_id)
            .map(|state| {
                state
                    .queue
                    .steering
                    .iter()
                    .chain(state.queue.follow_up.iter())
                    .map(|item| item.text.clone())
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Turns a half-finished rewrite into an error that carries the real queue.
    fn rewrite_failed(
        &self,
        thread_id: &str,
        resent: usize,
        failed: Option<String>,
        error: ServiceError,
    ) -> ServiceError {
        let queue = self.queue_value(thread_id);
        let mut error_body = error.into_error();
        error_body.details = Some(json!({
            "resent": resent,
            "failed": failed,
            "queue": queue,
            "resend": "do not resend automatically; the queue shown is what Pi holds",
        }));
        ServiceError::Refused(error_body)
    }

    fn threads_create(&self, request: &Request) -> Result<Value, ServiceError> {
        let title = str_field(&request.payload, "title")?;
        let requested_project = request
            .payload
            .get("projectId")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty());
        let workspace = request
            .payload
            .get("workspace")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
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
            self.store
                .resolve_project(&canonical.to_string_lossy(), &label, requested_project)?
                .id
        } else {
            requested_project.unwrap_or(DEFAULT_PROJECT_ID).to_owned()
        };

        // Which agent runs this thread is a creation-time decision: each speaks a
        // different transport and keeps its own session identity, so a thread
        // cannot change its mind later without losing its conversation.
        let agent = agent_field(&request.payload)?;
        let thread_id = format!("t{}", uuid::Uuid::new_v4());
        let at_ms = self.now();
        self.mutate(
            &thread_id,
            at_ms,
            Some(&request.command_id),
            None,
            |projector| {
                projector
                    .open(&thread_id, &project_id, &title, agent, at_ms)
                    .map(|body| vec![body])
                    .ok_or_else(|| ServiceError::BadRequest("a thread needs a title".to_owned()))
            },
        )?;

        // A thread is only useful once it has a process. The order matters: the
        // row exists before the runtime starts, so records arriving from Pi land
        // on a thread the projector already knows.
        if let Some(workspace) = workspace {
            // Each agent names a conversation its own way: a Pi session file, or a
            // session id for the agents that keep one (Harness and Claude Code). A
            // thread can start on one the daemon has never seen — that is what
            // resuming a stored conversation means.
            let resume = match agent {
                AgentKind::Pi => request
                    .payload
                    .get("sessionFile")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                AgentKind::Dsh | AgentKind::Claude => request
                    .payload
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
            };
            self.open_runtime(
                &thread_id,
                &workspace,
                agent,
                work_mode_for_agent(agent),
                resume.as_deref(),
                agent_preset_of(&request.payload),
            )?;
        }

        // A thread created with a first prompt sends it only after the runtime is
        // up and its session confirmed, which `open_runtime` has just done.
        if let Some(text) = request
            .payload
            .get("prompt")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
        {
            let images = images_of(&request.payload)?;
            self.send_turn_prompt(&thread_id, text, &images, &request.command_id)?;
        }

        let shell = self.store.thread(&thread_id)?;
        Ok(json!({
            "threadId": thread_id,
            "thread": shell.map(serde_json::to_value).transpose().expect("a shell is JSON"),
        }))
    }

    /// `threads.setWorkMode`: how much this thread may do without asking.
    ///
    /// The ids belong to the agent, so they are checked against the catalog it
    /// offers right now — a host's presets are the host's to name, and a daemon
    /// that kept its own list would refuse the ones it has not heard of. The
    /// process is told first and the row second: a row that says one thing while
    /// the running agent does another would be a claim about work that is not going
    /// to happen that way.
    fn threads_set_work_mode(&self, request: &Request) -> Result<Value, ServiceError> {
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
        if let Some(handle) = self.live_runtime(&thread_id) {
            self.ask_handle(
                &handle,
                json!({ "type": "set_work_mode", "mode": mode.as_str() }),
            )?;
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

    /// What a thread's agent offers as work modes right now.
    ///
    /// Pi's three are this app's own vocabulary — it enforces none of them. An
    /// agent that defines its own presets answers for itself, and its answer can
    /// only come from a live process: the catalog lives in the agent, not in this
    /// build. A thread with no live process answers with the agent's shipped list
    /// until the agent starts, which is what the picker shows before anything has
    /// run.
    fn work_modes_for(
        &self,
        agent: &AgentKind,
        thread_id: &str,
    ) -> Result<Vec<WorkModeOption>, ServiceError> {
        if *agent == AgentKind::Pi {
            return Ok(WorkModeOption::pi_catalog());
        }
        let fallback = match agent {
            AgentKind::Dsh => WorkModeOption::dsh_catalog(),
            AgentKind::Claude => WorkModeOption::claude_catalog(),
            AgentKind::Pi => WorkModeOption::pi_catalog(),
        };
        match self.live_runtime(thread_id) {
            Some(handle) => {
                let modes = handle.work_modes();
                // An agent that composes no permission service answers nothing;
                // the shipped list is what such a thread can be given.
                Ok(if modes.is_empty() { fallback } else { modes })
            }
            None => Ok(fallback),
        }
    }

    fn threads_rename(&self, request: &Request) -> Result<Value, ServiceError> {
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

    fn threads_local(&self, request: &Request, change: LocalChange) -> Result<Value, ServiceError> {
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
    fn threads_delete(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let at_ms = self.now();
        self.mutate(
            &thread_id,
            at_ms,
            Some(&request.command_id),
            None,
            |projector| {
                if projector
                    .thread(&thread_id)
                    .is_none_or(|state| state.shell.is_deleted())
                {
                    return Err(ServiceError::NotFound(format!("no thread {thread_id}")));
                }
                Ok(projector.remove(&thread_id, at_ms))
            },
        )?;
        self.close_runtime(&thread_id);
        Ok(json!({ "threadId": thread_id }))
    }

    fn workspace_create_worktree(&self, request: &Request) -> Result<Value, ServiceError> {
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

        // The setup is started and then waited for on its own handle, not by
        // reading the progress queue: the snapshots belong to every subscriber,
        // and holding the workspace lock for the whole checkout would keep
        // `workspace.probe` from answering for two minutes.
        let worktree_path = {
            let mut workspace = self.workspace_lock();
            workspace
                .create_worktree(&repo, base_ref, &branch, start_from_origin, &thread_id)
                .map_err(ServiceError::BadRequest)?
        }
        .wait(SETUP_TIMEOUT);
        let worktree_path = worktree_path.map_err(ServiceError::BadRequest)?;

        // Record the checkout before the runtime starts, so a crash between the
        // two leaves a thread that points at the worktree rather than one that
        // silently runs in the original checkout.
        let at_ms = self.now();
        self.mutate(
            &thread_id,
            at_ms,
            Some(&request.command_id),
            None,
            |projector| {
                Ok(projector.set_workspace(
                    &thread_id,
                    Some(branch.clone()),
                    Some(worktree_path.clone()),
                    at_ms,
                ))
            },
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
            self.send_turn_prompt(&thread_id, text, &images, &request.command_id)?;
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
    fn workspace_remove_worktree(&self, request: &Request) -> Result<Value, ServiceError> {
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
        let other = self
            .store
            .threads()?
            .into_iter()
            .find(|row| row.id != thread_id && row.worktree_path.as_deref() == Some(path.as_str()))
            .map(|row| row.id);
        if let Some(other) = other {
            let mut error = Error::new(
                ErrorCode::Conflict,
                "another thread is still using that worktree",
                Retry::NewCommand,
            );
            error.details = Some(json!({ "threadId": other, "path": path }));
            return Err(ServiceError::Refused(error));
        }

        // The runtime goes first: removing a checkout under a running Pi leaves a
        // process whose working directory no longer exists.
        self.close_runtime(&thread_id);
        {
            let mut workspace = self.workspace_lock();
            workspace
                .remove_worktree(&repo, &path)
                .map_err(ServiceError::BadRequest)?;
        }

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
    fn workspace_attach_worktree(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let repo = str_field(&request.payload, "workspace")?;
        let path = str_field(&request.payload, "path")?;

        let shell = self
            .store
            .thread(&thread_id)?
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;

        let probe = {
            let mut workspace = self.workspace_lock();
            workspace.probe(&repo)
        };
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
        // The branch is Git's fact about that checkout, not something the client
        // gets to assert, and not the shortened name `workspace.probe` reports for a
        // menu — a thread's row has to name the branch the way Git does.
        let branch = {
            let mut workspace = self.workspace_lock();
            workspace.worktree_branch(&path)
        };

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
                Ok(projector.set_workspace(&thread_id, branch.clone(), Some(path.clone()), at_ms))
            },
        )?;

        // `ensure` retires a process rooted in another checkout, so this both
        // starts the right one and stops the one that no longer matches the row.
        self.open_runtime(
            &thread_id,
            std::path::Path::new(&path),
            shell.agent,
            shell.work_mode.clone(),
            crate::resume_of(&shell).as_deref(),
            None,
        )?;

        Ok(json!({
            "threadId": thread_id,
            "worktreePath": path,
            "branch": branch,
        }))
    }

    /* ------------------------------------------------------------- projects ---- */

    /// Says which checkout a project is.
    ///
    /// The path has to exist: a project whose checkout is missing would let a
    /// thread be created that can never start a process, and the failure would
    /// surface much later as a Pi error the user cannot connect to what they
    /// typed. A non-Git directory is still a valid project — chatting in a plain
    /// folder is a thing people do — so this checks the directory, not the repo.
    fn projects_register(&self, request: &Request) -> Result<Value, ServiceError> {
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

    /// Names (or clears) the Pi program the daemon starts.
    ///
    /// A path that is not an executable file is refused here rather than
    /// remembered: a setting that cannot work only surfaces later as "Pi will not
    /// start", far from the field that caused it. An empty value clears the
    /// setting, which means "find `pi` on the PATH" — the same as never having set
    /// it. The interpreter a named `pi` needs is *not* checked here: the login-shell
    /// PATH probe may not have run yet, and refusing a real program because the
    /// probe is pending would be the daemon lying about the user's own file.
    fn environment_set_pi_program(&self, request: &Request) -> Result<Value, ServiceError> {
        let named = match request.payload.get("program") {
            None | Some(Value::Null) => None,
            Some(value) => Some(value.as_str().ok_or_else(|| {
                ServiceError::BadRequest("program has to be a path, or null to clear it".to_owned())
            })?),
        };
        let trimmed = named.unwrap_or_default().trim();
        if !trimmed.is_empty() && !nexo_core::env::is_executable(Path::new(trimmed)) {
            return Err(ServiceError::BadRequest(format!(
                "there is no executable file at {trimmed}"
            )));
        }
        let setting = (!trimmed.is_empty()).then(|| trimmed.to_owned());
        self.store.set_pi_program(setting.as_deref())?;

        // The runtime manager's environment is the mirror of that row, not a second
        // answer: it decides what the *next* process execs, and a setting that only
        // reached the store would sit unused until the daemon restarted. Processes
        // already running keep the program they started with — replacing a Pi under
        // a thread that is mid-turn is not what "change the setting" means.
        let mut environment = self.environment();
        environment.set_configured_pi(setting.as_deref());
        self.set_environment(environment);

        let program = self.pi_program()?;
        Ok(serde_json::to_value(program).expect("a Pi program is JSON"))
    }

    /* ------------------------------------------------------------- queries ---- */

    fn query(&self, request: &Request) -> Result<Value, ServiceError> {
        match request.method {
            Method::CommandsGet => {
                let id = str_field(&request.payload, "commandId")?;
                Ok(serde_json::to_value(self.store.receipt(&id)?).expect("a receipt is JSON"))
            }
            Method::ThreadsList => {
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
            Method::ThreadsMessages => {
                let thread_id = thread_of(&request.payload)?;
                let page = self
                    .store
                    .transcript_page(&thread_id, page_request(&request.payload))?;
                Ok(serde_json::to_value(page).expect("a page is JSON"))
            }
            Method::PiGetMessages => {
                let thread_id = thread_of(&request.payload)?;
                let answer = self.ask_live_pi(&thread_id, json!({ "type": "get_messages" }))?;
                Ok(json!({ "threadId": thread_id, "data": answer.get("data") }))
            }
            Method::PiAvailableModels => {
                /* A thread's catalog is its agent's own answer. A composer for a
                 * thread that does not exist yet names an agent and a workspace
                 * instead, and gets what that agent offers there — no thread, no
                 * session, nothing left behind. Both shapes answer as `data` so a
                 * picker reads one field either way. */
                if let Some(thread_id) = request.payload.get("threadId").and_then(Value::as_str) {
                    let answer =
                        self.ask_pi(thread_id, json!({ "type": "get_available_models" }))?;
                    /* The same rows the threadless probe answers with, so a row means
                     * the same thing whichever half of a picker asked: Pi's own
                     * `thinkingLevelMap` becomes the route's `levels` here too. */
                    let models: Vec<Value> = answer
                        .get("data")
                        .and_then(|data| data.get("models"))
                        .and_then(Value::as_array)
                        .map(|rows| rows.iter().filter_map(nexo_core::catalog::model_row).collect())
                        .unwrap_or_default();
                    return Ok(json!({ "threadId": thread_id, "data": { "models": models } }));
                }
                let agent = agent_field(&request.payload)?;
                let workspace = request
                    .payload
                    .get("workspace")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                /* A cache-only read answers what the last live read kept, and starts
                 * nothing. It is how a picker opens with rows instead of waiting for
                 * a host to boot; the live read that follows is what keeps them true.
                 * `threadId` reads have no cache: a session is the answer there and it
                 * costs nothing to ask. */
                let cache_only = request
                    .payload
                    .get("cacheOnly")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                Ok(json!({
                    "data": self.catalog_without_thread(agent, workspace.as_deref(), cache_only),
                }))
            }
            Method::PiJobOutput => {
                let thread_id = thread_of(&request.payload)?;
                let job_id = str_field(&request.payload, "jobId")?;
                // A read: the panel may ask again, and asking again must not start a
                // process or write a receipt.
                let output = match self.live_runtime(&thread_id) {
                    Some(handle) => handle.job_output(&job_id),
                    None => None,
                };
                Ok(json!({ "threadId": thread_id, "jobId": job_id, "output": output }))
            }
            Method::PiHarnessCredentials => {
                /* The host's own settings name the providers and the references
                 * they read; the host's credential store says which are set.
                 * Values never come back, so this is a state read, not a secret. */
                match self.harness_credentials() {
                    Ok(credentials) => Ok(json!({ "data": { "credentials": credentials } })),
                    Err(problem) => Ok(json!({
                        "data": { "credentials": Vec::<Value>::new(), "problem": problem },
                    })),
                }
            }
            Method::PiAvailableAgentPresets => {
                /* With a thread, the answer is its session's: what the host
                 * recorded, and what it can build. Without one — a composer whose
                 * thread does not exist yet — it is the host's own roster, asked
                 * the same way a session asks when it opens. */
                if let Some(thread_id) = request.payload.get("threadId").and_then(Value::as_str) {
                    let answer = self.ask_pi(
                        thread_id,
                        json!({ "type": "available_agent_presets" }),
                    )?;
                    return Ok(json!({ "threadId": thread_id, "data": answer.get("data") }));
                }
                let config = self.harness_host()?;
                let data = nexo_core::dshweb::presets(&config).unwrap_or_else(|problem| {
                    json!({ "presets": Vec::<Value>::new(), "selected": Value::Null, "problem": problem })
                });
                Ok(json!({ "data": data }))
            }
            Method::PiSetAgentPreset => {
                let thread_id = thread_of(&request.payload)?;
                let preset = str_field(&request.payload, "preset")?;
                let answer = self.ask_pi(
                    &thread_id,
                    json!({ "type": "set_agent_preset", "preset": preset }),
                )?;
                Ok(json!({
                    "threadId": thread_id,
                    "data": answer.get("data"),
                }))
            }
            Method::PiAvailableSessions => {
                /* Host-wide, so it asks the harness host this environment would
                 * start rather than any one thread: the conversations live in the
                 * host's own store. A machine with no harness answers with none
                 * rather than an error, because "no sessions yet" is the truth. */
                let environment = self.environment();
                let config = match environment.resolve_agent(AgentKind::Dsh) {
                    Ok(launch) => nexo_core::dshweb::host::HostConfig {
                        program: launch.program,
                        path: launch.path,
                    },
                    Err(error) => {
                        return Ok(json!({
                            "data": { "sessions": Vec::<Value>::new(), "problem": error.to_string() },
                        }));
                    }
                };
                match nexo_core::dshweb::list_sessions(&config) {
                    Ok(sessions) => Ok(json!({ "data": { "sessions": sessions } })),
                    Err(problem) => Ok(json!({
                        "data": { "sessions": Vec::<Value>::new(), "problem": problem },
                    })),
                }
            }
            Method::PiAvailableCommands => {
                let thread_id = thread_of(&request.payload)?;
                self.store
                    .thread(&thread_id)?
                    .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
                /* Both agents answer for themselves, from their own transport: Pi
                 * pushes its list once its process is up, a harness host names its
                 * own. A thread with no process yet has nothing to offer, and
                 * starting one to list commands is not what a composer asks for. */
                let commands = match self.live_runtime(&thread_id) {
                    Some(handle) => handle
                        .commands()
                        .into_iter()
                        .map(|command| {
                            json!({ "name": command.name, "description": command.description })
                        })
                        .collect::<Vec<Value>>(),
                    None => Vec::new(),
                };
                Ok(json!({ "threadId": thread_id, "data": { "commands": commands } }))
            }
            Method::PiAvailableWorkModes => {
                let thread_id = thread_of(&request.payload)?;
                let shell = self
                    .store
                    .thread(&thread_id)?
                    .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
                let modes = self.work_modes_for(&shell.agent, &thread_id)?;
                Ok(json!({
                    "threadId": thread_id,
                    "data": { "modes": modes, "current": shell.work_mode },
                }))
            }
            Method::PiAvailableThinkingLevels => {
                let thread_id = thread_of(&request.payload)?;
                let answer = self.ask_pi(
                    &thread_id,
                    json!({ "type": "get_available_thinking_levels" }),
                )?;
                Ok(json!({ "threadId": thread_id, "data": answer.get("data") }))
            }
            Method::ProjectsBrowse => {
                let path = str_field(&request.payload, "path")?;
                crate::project_browser::browse(&path)
            }
            Method::ProjectsRepository => {
                let id = str_field(&request.payload, "projectId")?;
                let project = self
                    .store
                    .project(&id)?
                    .ok_or_else(|| ServiceError::NotFound(format!("project {id} was not found")))?;
                Ok(
                    json!({ "repositoryKey": crate::project_repository::repository_key(&project.path) }),
                )
            }
            Method::WorkspaceProbe => {
                let directory = str_field(&request.payload, "workspace")?;
                let mut workspace = self.workspace_lock();
                Ok(workspace.probe(&directory))
            }
            Method::WorkspaceBranches => {
                let directory = str_field(&request.payload, "workspace")?;
                let mut workspace = self.workspace_lock();
                Ok(json!({ "branches": workspace.branches(&directory) }))
            }
            Method::EnvironmentInfo => {
                let info = self.store.info()?;
                Ok(serde_json::to_value(info).expect("store info is JSON"))
            }
            Method::EnvironmentPing => Ok(json!({ "atMs": self.now() })),
            Method::EnvironmentPiProgram => {
                let program = self.pi_program()?;
                Ok(serde_json::to_value(program).expect("a Pi program is JSON"))
            }
            Method::ProjectsList => {
                let projects = self.store.projects()?;
                Ok(json!({ "projects": projects }))
            }
            other => Err(ServiceError::Unsupported(format!(
                "{} is not carried out by this build",
                other.as_str()
            ))),
        }
    }

    /* -------------------------------------------------------------- shared ---- */

    /// Asks a thread one question and checks the answer, bringing its process up
    /// if the thread has a checkout the daemon can start one in.
    fn ask_pi(&self, thread_id: &str, record: Value) -> Result<Value, ServiceError> {
        self.ask_with(|| self.runtime(thread_id), record)
    }

    /// The same question, of a process that has to be running already.
    ///
    /// This is what an interrupt, and a read of something only a running process
    /// can have, asks: there is no queue to clear and nothing to abort when no
    /// process is running. Starting one to answer these would let a client fork a
    /// Pi process for every idle thread it looks at.
    ///
    /// The two catalog questions are deliberately *not* here. A model list has no
    /// other source — Pi's configured models live in Pi, not in a row the daemon
    /// keeps — and the thinking levels belong to the model a session is running
    /// with, so another thread's process cannot answer for this one. They are
    /// asked when the user opens the picker for the thread on screen, which is the
    /// same explicit action that already brings a session up to change its model.
    fn ask_live_pi(&self, thread_id: &str, record: Value) -> Result<Value, ServiceError> {
        self.ask_with(|| self.require_live_runtime(thread_id), record)
    }

    fn ask_with(
        &self,
        handle: impl FnOnce() -> Result<RuntimeHandle, ServiceError>,
        record: Value,
    ) -> Result<Value, ServiceError> {
        let handle = handle()?;
        let answer = handle.request(record, self.request_timeout())?;
        if answer.get("success").and_then(Value::as_bool) != Some(true) {
            return Err(ServiceError::Pi(pi_text(&answer)));
        }
        Ok(answer)
    }

    /// Answers the question a thread's Pi process is blocked on.
    ///
    /// The order is the safety property: check that the daemon is holding exactly
    /// the question the client names, write the answer to Pi, and only then record
    /// that nobody is waiting. Writing first means a client is never told a
    /// question was answered when the process that asked it has gone.
    ///
    /// The answer's *shape* is the daemon's decision, not the client's: the
    /// projection knows whether Pi asked a `confirm` or a `select`, so a client
    /// cannot send a `value` where Pi wanted `confirmed` and have Pi ignore it.
    /// An `extension_ui_response` is matched by id inside Pi and never answered on
    /// the stream, so this is a write, not a request — waiting for a reply would
    /// time out and report an outcome that is not in doubt.
    fn pi_answer_dialog(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let dialog_id = str_field(&request.payload, "dialogId")?;
        let cancelled = boolean_field(&request.payload, "cancelled").unwrap_or(false);

        let (kind, expired) = {
            let projector = self.projector_lock();
            let state = projector
                .thread(&thread_id)
                .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
            let Some(dialog) = state.runtime.dialog.as_ref() else {
                return Err(ServiceError::NotFound(
                    "that thread is not waiting on a question".to_owned(),
                ));
            };
            if dialog.id != dialog_id {
                return Err(ServiceError::Refused(Error::new(
                    ErrorCode::Conflict,
                    "that question has already been answered or replaced".to_owned(),
                    Retry::Never,
                )));
            }
            (dialog.kind, dialog.is_expired(self.now()))
        };
        if expired {
            // Pi resolves an expired dialog itself, so the process is already
            // moving again and an answer now would be a write nobody is waiting
            // for. The projection learns this from Pi's own record.
            return Err(ServiceError::Refused(Error::new(
                ErrorCode::Conflict,
                "Pi answered that question on its own when its timeout passed".to_owned(),
                Retry::Never,
            )));
        }

        let answer = match kind {
            DialogKind::Confirm => json!({
                "type": "extension_ui_response",
                "id": dialog_id,
                "confirmed": !cancelled && boolean_field(&request.payload, "confirmed").unwrap_or(false),
            }),
            DialogKind::Select | DialogKind::Input | DialogKind::Editor => {
                if cancelled {
                    json!({"type": "extension_ui_response", "id": dialog_id, "cancelled": true})
                } else {
                    // An empty answer is still an answer: Pi's `input` resolves to
                    // the text typed, and typing nothing is a thing a person does.
                    let value = payload_string(&request.payload, "value").ok_or_else(|| {
                        ServiceError::BadRequest(
                            "the request carries no value to answer with".to_owned(),
                        )
                    })?;
                    json!({"type": "extension_ui_response", "id": dialog_id, "value": value})
                }
            }
        };

        self.require_live_runtime(&thread_id)?.write(answer)?;

        let at_ms = self.now();
        self.mutate(
            &thread_id,
            at_ms,
            Some(&request.command_id),
            None,
            |projector| {
                projector
                    .answer_dialog(&thread_id, &dialog_id, at_ms)
                    .ok_or_else(|| {
                        ServiceError::Refused(Error::new(
                            ErrorCode::Conflict,
                            "that question was answered while this request was in flight"
                                .to_owned(),
                            Retry::Never,
                        ))
                    })
            },
        )?;
        Ok(json!({ "threadId": thread_id, "dialogId": dialog_id }))
    }

    /// The queue as the projector currently mirrors it.
    fn queue_value(&self, thread_id: &str) -> Value {
        self.projector_lock()
            .thread(thread_id)
            .map(|state| {
                json!({
                    "steering": state.queue.steering.iter().map(|item| &item.text).collect::<Vec<_>>(),
                    "followUp": state.queue.follow_up.iter().map(|item| &item.text).collect::<Vec<_>>(),
                })
            })
            .unwrap_or_else(|| json!({ "steering": [], "followUp": [] }))
    }
}

#[derive(Clone, Copy)]
enum LocalChange {
    Settle,
    Unsettle,
    Pin,
    Archive,
    Unarchive,
}

/* ---------------------------------------------------------------- credentials ---- */

impl Service {
    /// Where this environment's harness host is, or why there is none.
    fn harness_host(&self) -> Result<nexo_core::dshweb::host::HostConfig, ServiceError> {
        let environment = self.environment();
        let launch = environment
            .resolve_agent(AgentKind::Dsh)
            .map_err(|error| ServiceError::BadRequest(error.to_string()))?;
        Ok(nexo_core::dshweb::host::HostConfig {
            program: launch.program,
            path: launch.path,
        })
    }

    fn harness_credentials(&self) -> Result<Vec<Value>, String> {
        let config = self
            .harness_host()
            .map_err(|error| error.to_string())?;
        nexo_core::dshweb::credentials(&config)
    }

    /// What one agent offers without a thread: the models a composer shows before
    /// its first prompt, and, for an agent that composes sessions, the compositions
    /// a draft could be built from.
    ///
    /// A missing or unwell agent is not a failed read — the picker still has the
    /// other agents' rows — so the answer carries the models it has and a
    /// `problem` naming what it could not get, the same shape a host that cannot be
    /// started already answers `pi.availableSessions` with. `workspace` is the
    /// checkout the prompt would run in; Pi and Claude Code are asked there because
    /// that is where a thread of theirs would start, and the daemon's own directory
    /// is the answer for a draft that has no project yet.
    ///
    /// The harness answers `presets` as well, in the shape its own
    /// `pi.availableAgentPresets` report uses. Routes and compositions are one read
    /// of one host, and a draft chooses both in the same place: asking twice would
    /// take a second lease on the same answer.
    ///
    /// `cache_only` is the other half of that: the same answer, from the catalog the
    /// last live read kept (`catalog_cache`), without starting anything. Every agent
    /// has one — a Pi probe is a process too — so a picker opens with rows whichever
    /// agent it is about, and an empty cache is what "nothing is known yet" means. An
    /// agent added later needs only its live read here; the file, the cache-only
    /// answer and the picker are already the same for all of them.
    fn catalog_without_thread(
        &self,
        agent: AgentKind,
        workspace: Option<&str>,
        cache_only: bool,
    ) -> Value {
        let environment = self.environment();
        let launch = match environment.resolve_agent(agent) {
            Ok(launch) => launch,
            Err(error) => return json!({ "models": Vec::<Value>::new(), "problem": error.to_string() }),
        };
        let kept_at = self.catalog_cache_path(agent);
        if cache_only {
            return match nexo_core::catalog_cache::read(&kept_at, &launch.program) {
                Some(kept) => catalog_answer(&kept),
                None => json!({ "models": Vec::<Value>::new() }),
            };
        }
        let cwd = workspace
            .filter(|path| !path.is_empty())
            .map(PathBuf::from)
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(|| PathBuf::from("/"));
        let live = match agent {
            AgentKind::Pi => nexo_core::catalog::pi_models(&launch.program, &launch.path, &cwd).map(
                |models| nexo_core::catalog_cache::Catalog {
                    models,
                    presets: None,
                },
            ),
            AgentKind::Dsh => nexo_core::dshweb::offer(&nexo_core::dshweb::host::HostConfig {
                program: launch.program.clone(),
                path: launch.path.clone(),
            })
            .map(|offer| nexo_core::catalog_cache::Catalog {
                models: offer.models,
                presets: Some(offer.presets),
            }),
            AgentKind::Claude => nexo_core::claude::models(&nexo_core::claude::ClaudeConfig {
                program: launch.program.clone(),
                path: launch.path.clone(),
                cwd: cwd.clone(),
                work_mode: work_mode_for_agent(AgentKind::Claude),
                resume_session: None,
                // A catalog read must leave no session behind.
                persist_session: false,
            })
            .map(|models| nexo_core::catalog_cache::Catalog {
                models,
                presets: None,
            }),
        };
        match live {
            Ok(catalog) => {
                // The next picker may open when the agent is gone: what it said is
                // worth keeping, and a read that answered nothing is not.
                nexo_core::catalog_cache::keep(&kept_at, &launch.program, &catalog);
                catalog_answer(&catalog)
            }
            Err(problem) => json!({ "models": Vec::<Value>::new(), "problem": problem }),
        }
    }

    /// Where this daemon keeps what an agent last offered. Beside the store, so a
    /// state directory is the unit that owns it: switching environments switches the
    /// cache with the threads it describes.
    fn catalog_cache_path(&self, agent: AgentKind) -> PathBuf {
        self.store
            .path()
            .with_file_name(format!("agent-catalog-{}.json", agent.as_str()))
    }
}

/* ------------------------------------------------------------------ helpers ---- */

/// A draft's catalog answer: the rows, and the compositions when the agent has any.
fn catalog_answer(catalog: &nexo_core::catalog_cache::Catalog) -> Value {
    let mut answer = json!({ "models": catalog.models });
    if let Some(presets) = catalog.presets.clone() {
        answer["presets"] = presets;
    }
    answer
}

/// What a fork is called: the conversation it branched from, and that it is one.
fn fork_title(source: &str) -> String {
    let trimmed = source.trim();
    let kept: String = trimmed.chars().take(28).collect();
    format!("{kept} (fork)")
}

/// A credential reference the way a host names one: an upper-case environment-
/// variable-shaped word. Anything else is a settings bug, not a key.
fn credential_reference(payload: &Value) -> Result<String, ServiceError> {
    let reference = str_field(payload, "reference")?;
    let valid = reference
        .chars()
        .all(|character| character.is_ascii_uppercase() || character.is_ascii_digit() || character == '_')
        && reference
            .chars()
            .next()
            .is_some_and(|first| first.is_ascii_uppercase());
    if !valid {
        return Err(ServiceError::BadRequest(format!(
            "{reference} is not a credential reference; a host names them like environment variables"
        )));
    }
    Ok(reference)
}

fn thread_id_of(payload: &Value) -> Option<String> {
    payload
        .get("threadId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn thread_of(payload: &Value) -> Result<String, ServiceError> {
    thread_id_of(payload)
        .ok_or_else(|| ServiceError::BadRequest("the request names no thread".to_owned()))
}

fn str_field(payload: &Value, key: &str) -> Result<String, ServiceError> {
    payload
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned)
        .ok_or_else(|| ServiceError::BadRequest(format!("the request carries no {key}")))
}

/// The prompt a send, steer or follow-up request carries. Pi's own limit is checked
/// by the caller that has a thread to refuse; this only rejects an empty one, which
/// would otherwise reach Pi as a turn with nothing in it.
fn prompt_of(payload: &Value) -> Result<String, ServiceError> {
    let text = str_field(payload, "text")?;
    if text.trim().is_empty() {
        return Err(ServiceError::BadRequest(
            "there is nothing to send; enter a message first".to_owned(),
        ));
    }
    Ok(text)
}

/// The composition a request asks a fresh harness session to be built from.
///
/// It is only an instruction for the call that opens the session: once the host has
/// composed one, its log carries the preset and later starts pass none. A word
/// this build knows nothing about is the host's to refuse, not this function's to
/// filter — the roster is the host's.
fn agent_preset_of(payload: &Value) -> Option<String> {
    payload
        .get("agentPreset")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|preset| !preset.is_empty())
        .map(str::to_owned)
}

/// Which agent a request asks a new thread to run.
///
/// Absent means Pi: every client written before the field existed was creating Pi
/// threads, and a client that leaves it out is asking for the same thing. A word
/// this build does not know is refused rather than defaulted, because starting the
/// wrong agent would write a transcript nobody can resume.
fn agent_field(payload: &Value) -> Result<AgentKind, ServiceError> {
    match payload.get("agent") {
        None | Some(Value::Null) => Ok(AgentKind::Pi),
        Some(value) => {
            let word = value.as_str().ok_or_else(|| {
                ServiceError::BadRequest("agent has to be a name, or null for pi".to_owned())
            })?;
            AgentKind::from_stored(word).ok_or_else(|| {
                ServiceError::BadRequest(format!("this daemon has no agent called {word}"))
            })
        }
    }
}

/// The images a prompt carries, and the budget they are held to.
///
/// The daemon checks this itself even though the GUI checks a paste before it
/// accepts one: the numbers [`MAX_PROMPT_IMAGES`] and [`MAX_PROMPT_IMAGE_BYTES`]
/// exist because a frame above them cannot be sent at all, so a client that
/// skipped its own check would have its request refused by the socket after the
/// files had been read.
fn images_of(payload: &Value) -> Result<Vec<PromptImage>, ServiceError> {
    let Some(value) = payload.get("images") else {
        return Ok(Vec::new());
    };
    let items = value.as_array().ok_or_else(|| {
        ServiceError::BadRequest("images has to be a list of { data, mimeType }".to_owned())
    })?;
    if items.len() > MAX_PROMPT_IMAGES {
        return Err(ServiceError::BadRequest(format!(
            "a prompt carries at most {MAX_PROMPT_IMAGES} images"
        )));
    }
    let mut images = Vec::with_capacity(items.len());
    let mut bytes = 0;
    for item in items {
        let data = item
            .get("data")
            .and_then(Value::as_str)
            .filter(|data| !data.is_empty())
            .ok_or_else(|| {
                ServiceError::BadRequest("an image carries no base64 data".to_owned())
            })?;
        let mime_type = item
            .get("mimeType")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if !PROMPT_IMAGE_TYPES.contains(&mime_type) {
            return Err(ServiceError::BadRequest(format!(
                "{mime_type:?} is not an image a prompt can carry; use {}",
                PROMPT_IMAGE_TYPES.join(", ")
            )));
        }
        bytes += base64_bytes(data);
        images.push(PromptImage {
            data: data.to_owned(),
            mime_type: mime_type.to_owned(),
        });
    }
    if bytes > MAX_PROMPT_IMAGE_BYTES {
        return Err(ServiceError::BadRequest(format!(
            "a prompt's images total at most {} MiB",
            MAX_PROMPT_IMAGE_BYTES / (1024 * 1024)
        )));
    }
    Ok(images)
}

/// What Pi can be shown. Its `ImageContent` carries these four; anything else
/// fails the whole turn rather than the one attachment, so it is refused here.
const PROMPT_IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/// The bytes a base64 string decodes to, without decoding it: four characters
/// carry three bytes. Padding rounds the other way, which for a budget check is
/// the safe direction.
fn base64_bytes(encoded: &str) -> usize {
    encoded.len() * 3 / 4
}

/// The RPC record that sends a prompt to Pi, with the images it carries.
fn prompt_record(kind: &str, text: &str, images: &[PromptImage]) -> Value {
    let mut record = json!({ "type": kind, "message": text });
    if !images.is_empty() {
        record["images"] = Value::Array(
            images
                .iter()
                .map(|image| {
                    json!({
                        "type": "image",
                        "data": image.data,
                        "mimeType": image.mime_type,
                    })
                })
                .collect(),
        );
    }
    record
}

/// A string that may legitimately be empty, unlike [`str_field`]. Answering an
/// `input` with nothing is an answer, not a malformed request.
fn payload_string(payload: &Value, key: &str) -> Option<String> {
    payload.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// A list of strings a request has to carry. An empty list is a real answer: it
/// asks for an empty queue.
fn string_list(payload: &Value, key: &str) -> Result<Vec<String>, ServiceError> {
    payload
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| {
                    item.as_str().map(str::to_owned).ok_or_else(|| {
                        ServiceError::BadRequest(format!("{key} has to be a list of strings"))
                    })
                })
                .collect()
        })
        .unwrap_or_else(|| {
            Err(ServiceError::BadRequest(format!(
                "the request carries no {key} list"
            )))
        })
}

/// A flag that may be left out, meaning false.
fn boolean_field(payload: &Value, key: &str) -> Option<bool> {
    payload.get(key).and_then(Value::as_bool)
}

fn page_request(payload: &Value) -> PageRequest {
    PageRequest {
        cursor: payload
            .get("cursor")
            .and_then(Value::as_str)
            .map(str::to_owned),
        limit: payload
            .get("limit")
            .and_then(Value::as_u64)
            .and_then(|value| u32::try_from(value).ok()),
        max_bytes: payload
            .get("maxBytes")
            .and_then(Value::as_u64)
            .and_then(|value| u32::try_from(value).ok()),
    }
}

fn pi_text(answer: &Value) -> String {
    answer
        .get("error")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .unwrap_or("Pi refused the request")
        .to_owned()
}

/// What Pi did with a prompt: `"handled"`, `"queued"` or `"started"`.
fn disposition_of(answer: &Value) -> Option<&str> {
    answer
        .get("data")
        .and_then(|data| data.get("disposition"))
        .and_then(Value::as_str)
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
