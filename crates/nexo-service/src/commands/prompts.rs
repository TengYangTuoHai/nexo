//! Prompt dispatch, dialog answers, session/job/credential RPC actions, and
//! runtime RPC helpers.

use super::attachments::{check_attachment_budget, files_of, images_of, prompt_text_with_files};
use super::parse::{
    boolean_field, credential_reference, disposition_of, payload_string, pi_text, prompt_of,
    prompt_record, str_field, thread_of,
};
use crate::Service;
use crate::error::ServiceError;
use nexo_core::runtime::RuntimeHandle;
use nexo_proto::entities::{DialogKind, PromptFile, PromptImage, PromptIntent};
use nexo_proto::envelope::Request;
use nexo_proto::error::{Error, ErrorCode, Retry};
use nexo_proto::methods::Method;
use serde_json::{Value, json};

impl Service {
    pub(super) fn pi_set_harness_credential(
        &self,
        request: &Request,
    ) -> Result<Value, ServiceError> {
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

    pub(super) fn pi_clear_harness_credential(
        &self,
        request: &Request,
    ) -> Result<Value, ServiceError> {
        let reference = credential_reference(&request.payload)?;
        let config = self.harness_host()?;
        nexo_core::dshweb::clear_credential(&config, &reference)
            .map_err(ServiceError::BadRequest)?;
        Ok(json!({ "reference": reference }))
    }

    pub(super) fn pi_set_agent_preset(&self, request: &Request) -> Result<Value, ServiceError> {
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

    pub(super) fn pi_job_input(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let job_id = str_field(&request.payload, "jobId")?;
        let input = str_field(&request.payload, "input")?;
        let close = boolean_field(&request.payload, "close").unwrap_or(false);
        let answer = self.ask_live_pi(
            &thread_id,
            json!({ "type": "job_input", "jobId": job_id, "input": input, "close": close }),
        )?;
        Ok(json!({ "threadId": thread_id, "jobId": job_id, "data": answer.get("data") }))
    }

    pub(super) fn pi_kill_job(&self, request: &Request) -> Result<Value, ServiceError> {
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

    pub(super) fn pi_job_output(&self, request: &Request) -> Result<Value, ServiceError> {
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

    pub(super) fn pi_abort(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let answer = self.ask_live_pi(&thread_id, json!({ "type": "abort" }))?;
        Ok(json!({
            "threadId": thread_id,
            "aborted": answer.get("aborted").cloned().unwrap_or(json!(false)),
        }))
    }

    pub(super) fn pi_new_session(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let answer = self.ask_pi(&thread_id, json!({ "type": "new_session" }))?;
        Ok(json!({ "threadId": thread_id, "data": answer.get("data") }))
    }

    pub(super) fn pi_switch_session(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let path = str_field(&request.payload, "sessionPath")?;
        let answer = self.ask_pi(
            &thread_id,
            json!({ "type": "switch_session", "sessionPath": path }),
        )?;
        Ok(json!({ "threadId": thread_id, "data": answer.get("data") }))
    }

    pub(super) fn pi_set_session_name(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let name = str_field(&request.payload, "name")?;
        self.ask_pi(
            &thread_id,
            json!({ "type": "set_session_name", "name": name }),
        )?;
        Ok(json!({ "threadId": thread_id }))
    }

    pub(super) fn pi_set_model(&self, request: &Request) -> Result<Value, ServiceError> {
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

    pub(super) fn pi_set_thinking_level(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let level = str_field(&request.payload, "level")?;
        self.ask_pi(
            &thread_id,
            json!({ "type": "set_thinking_level", "level": level }),
        )?;
        Ok(json!({ "threadId": thread_id }))
    }

    pub(super) fn pi_refresh_state(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        self.ask_live_pi(&thread_id, json!({ "type": "get_state" }))?;
        Ok(json!({ "threadId": thread_id }))
    }

    pub(super) fn pi_get_messages(&self, request: &Request) -> Result<Value, ServiceError> {
        self.guard_preparation(request)?;
        let thread_id = thread_of(&request.payload)?;
        let answer = self.ask_live_pi(&thread_id, json!({ "type": "get_messages" }))?;
        Ok(json!({ "threadId": thread_id, "data": answer.get("data") }))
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
    pub(super) fn pi_send(&self, request: &Request) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        let text = prompt_of(&request.payload)?;
        let images = images_of(&request.payload)?;
        let files = files_of(&request.payload)?;
        check_attachment_budget(&images, &files)?;
        let answer = self.send_turn_prompt(&thread_id, &text, &images, &files, &request.command_id)?;
        Ok(json!({ "threadId": thread_id, "disposition": disposition_of(&answer) }))
    }

    /// Whether a run is open on this thread right now: what a steer has to aim at.
    pub(super) fn run_in_flight(&self, thread_id: &str) -> bool {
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
    pub(super) fn send_turn_prompt(
        &self,
        thread_id: &str,
        text: &str,
        images: &[PromptImage],
        files: &[PromptFile],
        command_id: &str,
    ) -> Result<Value, ServiceError> {
        let submit_via_admission = || -> Result<Value, ServiceError> {
            // Legacy entry points share the same admission and failure rules.
            // Only threads.submit asks its transport to publish progress frames.
            let request = Request {
                request_id: command_id.to_owned(),
                command_id: command_id.to_owned(),
                method: Method::ThreadsSubmit,
                payload: if files.is_empty() {
                    json!({"threadId": thread_id, "text": text, "images": images})
                } else {
                    json!({"threadId": thread_id, "text": text, "images": images, "files": files})
                },
            };
            let answer = self.submit_prompt(&request, &mut |_| {})?;
            Ok(json!({"success": true, "data": {"disposition": answer.get("disposition")}}))
        };
        if !self.run_in_flight(thread_id) {
            return submit_via_admission();
        }
        let handle = self.runtime(thread_id)?;
        let stored = self.save_prompt_files(thread_id, files.to_vec())?;
        let agent_text = prompt_text_with_files(text, &stored);
        let mut run_id = None;
        let mut run_closed_before_lock = false;
        let at_ms = self.now();
        self.mutate(thread_id, at_ms, Some(command_id), None, |projector| {
            let open = projector
                .thread(thread_id)
                .and_then(|state| state.shell.run.as_ref())
                .is_some_and(|run| run.is_open());
            if !open {
                // The in-flight turn finished between `run_in_flight()` and
                // acquiring the projector lock. Never call `prepare_prompt_attached`
                // here (which sets `RunStatus::Preparing` and clears `runtime.epoch`)
                // because `send_turn_prompt` does not drive `bind_submission_runtime`
                // / `start_submission` / `fail_submission`.
                run_closed_before_lock = true;
                return Ok(Vec::new());
            }
            let events = projector.record_prompt_attached(
                thread_id,
                text,
                &agent_text,
                images,
                &stored,
                Some(PromptIntent::TurnStart),
                at_ms,
            );
            run_id = projector
                .thread(thread_id)
                .and_then(|state| state.shell.run.as_ref())
                .map(|run| run.id.clone());
            Ok(events)
        })?;
        if run_closed_before_lock {
            self.remove_stored_files(&stored);
            return submit_via_admission();
        }

        let mut record = prompt_record("prompt", &agent_text, images);
        if let Some(run_id) = run_id {
            record["id"] = json!(format!("nexo-submit:{run_id}"));
        }
        let answer = self.ask_handle(&handle, record)?;
        if answer.get("success").and_then(Value::as_bool) != Some(true) {
            self.forget_echo(thread_id, &agent_text);
            return Err(ServiceError::Pi(pi_text(&answer)));
        }
        self.forget_handled_echo(thread_id, &answer, &agent_text);
        Ok(answer)
    }

    /// Asks a process this command already has a handle for.
    pub(super) fn ask_handle(
        &self,
        handle: &RuntimeHandle,
        record: Value,
    ) -> Result<Value, ServiceError> {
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
    pub(crate) fn forget_echo(&self, thread_id: &str, text: &str) {
        self.projector_lock().forget_prompt(thread_id, text);
    }

    pub(crate) fn forget_handled_echo(&self, thread_id: &str, answer: &Value, text: &str) {
        if answer
            .get("data")
            .and_then(|data| data.get("disposition"))
            .and_then(Value::as_str)
            == Some("handled")
        {
            self.forget_echo(thread_id, text);
        }
    }

    /// Asks a thread one question and checks the answer, bringing its process up
    /// if the thread has a checkout the daemon can start one in.
    pub(super) fn ask_pi(&self, thread_id: &str, record: Value) -> Result<Value, ServiceError> {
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
    pub(super) fn ask_live_pi(&self, thread_id: &str, record: Value) -> Result<Value, ServiceError> {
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
    pub(super) fn pi_answer_dialog(&self, request: &Request) -> Result<Value, ServiceError> {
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
            DialogKind::Ask => {
                if cancelled {
                    json!({"type": "extension_ui_response", "id": dialog_id, "cancelled": true})
                } else {
                    // ei decodes a multi-question answer from the `value` string as
                    // `{"answers":[{"id","answer"},...]}`. Send exactly that: every
                    // question the client answered is matched back by its own id.
                    let answers = request
                        .payload
                        .get("answers")
                        .and_then(Value::as_array)
                        .ok_or_else(|| {
                            ServiceError::BadRequest(
                                "the request carries no answers for this question".to_owned(),
                            )
                        })?
                        .iter()
                        .map(|answer| {
                            Ok(json!({
                                "id": str_field(answer, "id")?,
                                "answer": payload_string(answer, "answer").unwrap_or_default(),
                            }))
                        })
                        .collect::<Result<Vec<Value>, ServiceError>>()?;
                    json!({
                        "type": "extension_ui_response",
                        "id": dialog_id,
                        "value": json!({ "answers": answers }).to_string(),
                    })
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
}
