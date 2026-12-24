//! Prompt queue mutations and clear-and-re-send rewrite safety.

use super::attachments::{check_attachment_budget, files_of, images_of, prompt_text_with_files};
use super::parse::{disposition_of, pi_text, prompt_of, prompt_record, str_field, thread_of};
use crate::Service;
use crate::error::ServiceError;
use nexo_proto::entities::{PromptIntent, Queue, QueuedPrompt, StoredFile};
use nexo_proto::envelope::Request;
use nexo_proto::error::{Error, ErrorCode, Retry};
use nexo_proto::seq::Seq;
use serde_json::{Value, json};

/// One prompt a queue rewrite re-sends, with the intent its transcript row should
/// carry when Pi echoes it back.
struct Rewritten {
    text: String,
    prompt_text: String,
    files: Vec<StoredFile>,
    intent: PromptIntent,
}

/// One prompt a client asks the queue to hold. Strings stay accepted for older
/// clients; an object carries the files whose cards the queue row must keep.
struct QueueInput {
    text: String,
    prompt_text: String,
    files: Vec<StoredFile>,
}

/// How a queue rewrite ended. Returned as details so a client can show what is
/// actually queued rather than what it asked for.
#[derive(Debug, Clone, PartialEq)]
pub struct QueueRewrite {
    pub resent: usize,
    pub failed: Option<String>,
}

impl Service {
    /// Queues one prompt with Pi, as steering or as a follow-up.
    pub(super) fn pi_queue_prompt(
        &self,
        request: &Request,
        kind: &str,
        intent: PromptIntent,
    ) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let text = prompt_of(&request.payload)?;
        let images = images_of(&request.payload)?;
        let files = files_of(&request.payload)?;
        check_attachment_budget(&images, &files)?;

        // Steering needs a turn to steer into. Pi holds a steer until the run it was
        // aimed at reaches its next step, and with no run in flight there is no next
        // step: the prompt would sit in Pi's queue, shown nowhere but the queue, and
        // run only once something else started a turn. The window that sent it cannot
        // answer this — it decided from a row that may already have moved on — so the
        // daemon does, and what the user asked for becomes the turn it was meant for.
        if intent == PromptIntent::Steer && !self.run_in_flight(&thread_id) {
            return self
                .send_turn_prompt(&thread_id, &text, &images, &files, &request.command_id)
                .map(|answer| {
                    json!({ "threadId": thread_id, "disposition": disposition_of(&answer) })
                });
        }

        // The prompt is remembered *before* Pi is asked. The fold runs on its own
        // thread, so Pi's echo can reach the projector before this call's answer
        // does; expecting it afterwards would let the echo through as a row with no
        // intent of its own.
        let handle = self.runtime(&thread_id)?;
        let stored = self.save_prompt_files(&thread_id, files)?;
        let agent_text = prompt_text_with_files(&text, &stored);
        self.projector_lock()
            .expect_prompt_attached(&thread_id, &agent_text, &text, &images, &stored, intent);
        let answer = self.ask_handle(&handle, prompt_record(kind, &agent_text, &images))?;
        if answer.get("success").and_then(Value::as_bool) != Some(true) {
            // Pi never took the prompt, so its echo is never coming.
            self.forget_echo(&thread_id, &agent_text);
            self.remove_stored_files(&stored);
            return Err(ServiceError::Pi(pi_text(&answer)));
        }
        self.forget_handled_echo(&thread_id, &answer, &agent_text);
        Ok(json!({ "threadId": thread_id, "disposition": disposition_of(&answer) }))
    }

    /// Promotes a queued prompt to steering by rewriting Pi's queue.
    ///
    /// The order is the safety property: clear only after the new list is known,
    /// re-send in order, and if a re-send fails, stop and report the queue Pi
    /// actually has. Blindly re-sending after a failure would duplicate a prompt
    /// that may already have landed.
    pub(super) fn pi_queue_steer(&self, request: &Request) -> Result<Value, ServiceError> {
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
            let rest: Vec<QueuedPrompt> = steering
                .iter()
                .chain(follow_up.iter())
                .filter(|item| item.id != item_id)
                .cloned()
                .collect();
            (promoted, rest)
        };

        // The promoted prompt is the one whose row says "Steer": it left the queue
        // to be delivered into the running turn. Everything else keeps the intent of
        // the queue it ends up in.
        let promoted = Rewritten {
            text: promoted.text,
            prompt_text: promoted.prompt_text,
            files: promoted.files,
            intent: PromptIntent::PromotedQueuedToSteer,
        };
        let rest = rest
            .into_iter()
            .map(|item| Rewritten {
                text: item.text,
                prompt_text: item.prompt_text,
                files: item.files,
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
            let prompt_text = if item.prompt_text.is_empty() {
                prompt_text_with_files(&item.text, &item.files)
            } else {
                item.prompt_text.clone()
            };
            // Register the expected echo *before* sending so an echo that lands
            // on the fold thread during the RPC round trip still receives its
            // queue intent and attached file cards.
            self.projector_lock().expect_prompt_attached(
                thread_id,
                &prompt_text,
                &item.text,
                &[],
                &item.files,
                item.intent,
            );
            let answer = match self
                .ask_live_pi(thread_id, json!({ "type": kind, "message": &prompt_text }))
            {
                Ok(answer) => answer,
                Err(error) => {
                    self.forget_echo(thread_id, &prompt_text);
                    return Err(self.rewrite_failed(
                        thread_id,
                        resent,
                        Some(item.text.clone()),
                        error,
                    ));
                }
            };
            self.forget_handled_echo(thread_id, &answer, &prompt_text);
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
    pub(super) fn threads_replace_queue(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let steering = queue_inputs(&request.payload, "steering")?;
        let follow_up = queue_inputs(&request.payload, "followUp")?;
        if self
            .store
            .thread(&thread_id)?
            .filter(|shell| !shell.is_deleted())
            .is_none()
        {
            return Err(ServiceError::NotFound(format!("no thread {thread_id}")));
        }
        for item in steering.iter().chain(follow_up.iter()) {
            for file in &item.files {
                self.stored_file_path(Some(&thread_id), &file.path)?;
            }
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
        let current_rows: Vec<&QueuedPrompt> = current
            .steering
            .iter()
            .chain(current.follow_up.iter())
            .collect();
        let rewritten = |input: QueueInput, intent: PromptIntent| {
            let known = current_rows
                .iter()
                .copied()
                .find(|row| row.text == input.text || row.prompt_text == input.text);
            let files = if input.files.is_empty() {
                known.map_or_else(Vec::new, |row| row.files.clone())
            } else {
                input.files
            };
            let prompt_text = if !input.prompt_text.is_empty() {
                input.prompt_text
            } else {
                known
                    .filter(|row| !row.prompt_text.is_empty())
                    .map_or_else(
                        || prompt_text_with_files(&input.text, &files),
                        |row| row.prompt_text.clone(),
                    )
            };
            Rewritten {
                text: input.text,
                prompt_text,
                files,
                intent,
            }
        };
        let steer = steering
            .into_iter()
            .map(|input| rewritten(input, PromptIntent::Steer))
            .collect::<Vec<_>>();
        let later = follow_up
            .into_iter()
            .map(|input| rewritten(input, PromptIntent::QueuedTurn))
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
    pub(super) fn pi_clear_queue(&self, request: &Request) -> Result<Value, ServiceError> {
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

/// The two queue lists a replacement asks for. A string is a text-only prompt;
/// an object keeps the files its card showed, which a clear-and-re-send must
/// carry back to Pi.
fn queue_inputs(payload: &Value, key: &str) -> Result<Vec<QueueInput>, ServiceError> {
    payload
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| match item {
                    Value::String(text) => Ok(QueueInput {
                        text: text.clone(),
                        prompt_text: String::new(),
                        files: Vec::new(),
                    }),
                    Value::Object(fields) => {
                        let text = fields
                            .get("text")
                            .and_then(Value::as_str)
                            .ok_or_else(|| {
                                ServiceError::BadRequest(format!("{key} items need a text"))
                            })?
                            .to_owned();
                        let prompt_text = fields
                            .get("promptText")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_owned();
                        let files = match fields.get("files") {
                            None | Some(Value::Null) => Vec::new(),
                            Some(value) => serde_json::from_value::<Vec<StoredFile>>(value.clone())
                                .map_err(|error| {
                                    ServiceError::BadRequest(format!(
                                        "{key} files are not valid: {error}"
                                    ))
                                })?,
                        };
                        Ok(QueueInput {
                            text,
                            prompt_text,
                            files,
                        })
                    }
                    _ => Err(ServiceError::BadRequest(format!(
                        "{key} has to be a list of strings or {{ text, files }}"
                    ))),
                })
                .collect()
        })
        .unwrap_or_else(|| {
            Err(ServiceError::BadRequest(format!(
                "the request carries no {key} list"
            )))
        })
}
