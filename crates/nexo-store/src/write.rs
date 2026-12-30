//! Writing: the log, the projections over it, and the command receipts.
//!
//! An append is one transaction: the event rows, the affected-entity index and
//! the entity projections either all happened or none did. That is what makes
//! "nothing is published before it is committed" true rather than a hope — the
//! events a caller gets back are the events that were committed.

use crate::error::StoreError;
use crate::rows;
use crate::rows::StoredReceipt;
use crate::{read, sources};
use nexo_proto::entities::{IdCounters, Runtime, ThreadShell, ThreadStatus};
use nexo_proto::events::{EntityKey, EventBody, ThreadEvent};
use nexo_proto::receipt::{CommandReceipt, ReceiptState, Replay};
use nexo_proto::seq::Seq;
use rusqlite::{Transaction, params};
use serde_json::Value;
use sha2::{Digest, Sha256};

/// Where a batch came from, when a Pi process did.
///
/// The pair is the deduplication key: the same record read twice — because a
/// bridge retried, or a process was reattached and replayed its tail — must not
/// become two events and must not double-count a transcript row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    /// The Pi process generation, as the runtime reported it.
    pub epoch: String,
    /// Pi's own counter inside that generation.
    pub epoch_seq: u64,
}

/// One append: everything the projector produced from one input, at one time.
#[derive(Debug, Clone)]
pub struct Append {
    pub thread_id: String,
    /// When the daemon recorded it. The caller supplies this rather than the
    /// store reading a clock, so a replay of the same records produces the same
    /// events.
    pub at_ms: i64,
    /// The user action that caused it, when one did.
    pub command_id: Option<String>,
    pub source: Option<Source>,
    earlier_sources: Vec<u64>,
    pub bodies: Vec<EventBody>,
    /// The projector's id counters for this thread, carried along so a restarted
    /// daemon mints ids that do not collide with rows already in the store. The
    /// store never invents them and never lowers them.
    pub counters: Option<IdCounters>,
}

impl Append {
    pub fn new(thread_id: impl Into<String>, at_ms: i64, bodies: Vec<EventBody>) -> Self {
        Append {
            thread_id: thread_id.into(),
            at_ms,
            command_id: None,
            source: None,
            earlier_sources: Vec::new(),
            bodies,
            counters: None,
        }
    }

    /// An append caused by a user action, which a receipt can be matched to.
    #[must_use]
    pub fn commanded(mut self, command_id: impl Into<String>) -> Self {
        self.command_id = Some(command_id.into());
        self
    }

    /// An append caused by one Pi record, tagged so a repeat can be recognised.
    #[must_use]
    pub fn from_pi(mut self, epoch: impl Into<String>, epoch_seq: u64) -> Self {
        self.source = Some(Source {
            epoch: epoch.into(),
            epoch_seq,
        });
        self.earlier_sources.clear();
        self
    }

    /// Claims the ordered records represented by one draft. Its event carries
    /// the sequence of the last record included in the draft.
    pub fn from_stream(mut self, epoch: String, mut sequences: Vec<u64>) -> Self {
        if let Some(last) = sequences.pop() {
            self = self.from_pi(epoch, last);
            self.earlier_sources = sequences;
        }
        self
    }

    /// Carries the projector's counters for this thread.
    #[must_use]
    pub fn with_counters(mut self, counters: IdCounters) -> Self {
        self.counters = Some(counters);
        self
    }
}

/// What an append produced.
#[derive(Debug, Clone, PartialEq)]
pub struct Appended {
    /// The events, in the order they were written, each carrying its sequence.
    /// Empty when the append was a duplicate.
    pub events: Vec<ThreadEvent>,
    /// True when the source record was already in the log, so nothing was added.
    pub duplicate: bool,
}

/// What happened when a client asked for an action to run.
#[derive(Debug, Clone, PartialEq)]
pub enum Claim {
    /// The action is recorded as received. Claim dispatch before running it.
    Claimed(CommandReceipt),
    /// The id was seen before, and the protocol says what to do instead of
    /// running it again.
    Seen(Replay),
}

impl crate::Store {
    /// Appends a batch in one transaction and returns what it committed.
    pub fn append(&self, mut append: Append) -> Result<Appended, StoreError> {
        extract_append_images(&mut append, &self.state_dir);
        let listener = self.listener_slot();
        self.worker.call(move |connection| {
            let transaction = connection.unchecked_transaction()?;
            let appended = append_batch(&transaction, &append)?;
            transaction.commit()?;
            notify(&listener, &appended.events);
            Ok(appended)
        })
    }

    /// Appends several batches in one transaction, for a caller that produced
    /// them together and must not be half-visible.
    pub fn append_all(&self, mut batches: Vec<Append>) -> Result<Vec<Appended>, StoreError> {
        for batch in &mut batches {
            extract_append_images(batch, &self.state_dir);
        }
        let listener = self.listener_slot();
        self.worker.call(move |connection| {
            let transaction = connection.unchecked_transaction()?;
            let mut out = Vec::with_capacity(batches.len());
            let mut committed = Vec::new();
            for batch in &batches {
                let appended = append_batch(&transaction, batch)?;
                committed.extend(appended.events.iter().cloned());
                out.push(appended);
            }
            transaction.commit()?;
            // One notification for one visible step: a batch that landed as four
            // appends must not reach a subscriber as four partial views.
            notify(&listener, &committed);
            Ok(out)
        })
    }

    /// Records an action before it is handed to the runtime, and says what to do
    /// if the client has asked for it before.
    ///
    /// The write happens before the action, which is what lets a restart say
    /// "this may or may not have reached Pi" instead of guessing.
    pub fn claim_command(
        &self,
        command_id: &str,
        method: &str,
        thread_id: Option<&str>,
        payload: &Value,
        at_ms: i64,
    ) -> Result<Claim, StoreError> {
        let command_id = command_id.to_owned();
        let method = method.to_owned();
        let thread_id = thread_id.map(str::to_owned);
        let payload = payload.clone();
        self.worker.call(move |connection| {
            let transaction = connection.unchecked_transaction()?;
            let incoming_fingerprint = fingerprint(&method, &payload);
            if let Some(existing) = rows::read_receipt(&transaction, &command_id)? {
                let receipt = to_receipt(&existing)?;
                let matches = existing.method == method
                    && if let Some(stored_payload) = &existing.payload {
                        stored_payload == &payload
                    } else {
                        existing.fingerprint == incoming_fingerprint
                    };
                let answer = receipt.replay_for_match(matches);
                transaction.commit()?;
                return if receipt.state == ReceiptState::Received && answer != Replay::Conflict {
                    Ok(Claim::Claimed(receipt))
                } else {
                    Ok(Claim::Seen(answer))
                };
            }
            let stored = StoredReceipt {
                command_id: command_id.clone(),
                thread_id: thread_id.clone(),
                method: method.clone(),
                state: tag_state(ReceiptState::Received)?,
                fingerprint: incoming_fingerprint,
                payload: Some(payload.clone()),
                response: None,
                created_at_ms: at_ms,
                updated_at_ms: at_ms,
            };
            rows::write_receipt(&transaction, &stored)?;
            transaction.commit()?;
            Ok(Claim::Claimed(to_receipt(&stored)?))
        })
    }

    /// Atomically claims permission for side effects. Receiving/retrying a request
    /// alone never grants that permission; concurrent workers compete here.
    pub fn dispatch_command(&self, command_id: &str, at_ms: i64) -> Result<bool, StoreError> {
        let command_id = command_id.to_owned();
        self.worker.call(move |connection| {
            Ok(connection
                .prepare_cached(
                    "UPDATE command_receipts SET state = 'dispatching', updated_at_ms = ?2 \
                     WHERE command_id = ?1 AND state = 'received'",
                )?
                .execute(params![command_id, at_ms])?
                == 1)
        })
    }

    /// How many commands the daemon has claimed for a thread and not yet
    /// answered.
    ///
    /// A caller that wants to stop a thread's Pi process asks this first: a
    /// receipt still sitting at `dispatched` means an action is mid-flight, and
    /// killing the process under it leaves an outcome nobody can account for.
    pub fn open_commands(&self, thread_id: &str) -> Result<usize, StoreError> {
        let thread_id = thread_id.to_owned();
        self.worker.call(move |connection| {
            let count: i64 = connection
                .prepare_cached(
                    "SELECT COUNT(*) FROM command_receipts \
                     WHERE thread_id = ?1 AND state IN ('received', 'dispatching')",
                )?
                .query_row([&thread_id], |row| row.get(0))?;
            Ok(usize::try_from(count).unwrap_or(usize::MAX))
        })
    }

    /// Records how an action ended, and returns the receipt a client can be given.
    pub fn finish_command(
        &self,
        command_id: &str,
        response: &nexo_proto::envelope::Response,
        at_ms: i64,
    ) -> Result<CommandReceipt, StoreError> {
        let command_id = command_id.to_owned();
        let response = response.clone();
        self.worker.call(move |connection| {
            let transaction = connection.unchecked_transaction()?;
            let existing = rows::read_receipt(&transaction, &command_id)?
                .ok_or_else(|| StoreError::Corrupt(format!("no receipt for {command_id}")))?;
            // An action already answered is not answered twice: the first answer
            // is the one clients hold, and a second would contradict it.
            if matches!(existing.state.as_str(), "completed" | "failed") {
                return Err(StoreError::Corrupt(format!(
                    "command {command_id} was already finished"
                )));
            }
            let state = if response.ok {
                ReceiptState::Completed
            } else {
                ReceiptState::Failed
            };
            transaction.execute(
                "UPDATE command_receipts SET state = ?1, response_json = ?2, payload_json = NULL, \
                 updated_at_ms = ?3 WHERE command_id = ?4",
                params![
                    tag_state(state)?,
                    serde_json::to_string(&response)?,
                    at_ms,
                    command_id,
                ],
            )?;
            let updated = rows::read_receipt(&transaction, &command_id)?
                .ok_or_else(|| StoreError::Corrupt(format!("no receipt for {command_id}")))?;
            transaction.commit()?;
            to_receipt(&updated)
        })
    }

    /// Records that an action's outcome could not be established — Pi did not
    /// answer, or its process died mid-request.
    ///
    /// This is not the same as a failure. A failed receipt says the action did not
    /// happen; an unknown one says nobody knows, which is why a client must not
    /// resend the same id. Leaving the receipt `dispatched` instead would be worse:
    /// a client would be told to wait for something that will never answer.
    pub fn mark_command_unknown(
        &self,
        command_id: &str,
        reason: &str,
        at_ms: i64,
    ) -> Result<CommandReceipt, StoreError> {
        let command_id = command_id.to_owned();
        let reason = reason.to_owned();
        self.worker.call(move |connection| {
            let transaction = connection.unchecked_transaction()?;
            let existing = rows::read_receipt(&transaction, &command_id)?
                .ok_or_else(|| StoreError::Corrupt(format!("no receipt for {command_id}")))?;
            if matches!(existing.state.as_str(), "completed" | "failed") {
                return Err(StoreError::Corrupt(format!(
                    "command {command_id} already had an outcome"
                )));
            }
            let response = nexo_proto::envelope::Response::failed(
                &command_id,
                nexo_proto::error::Error::new(
                    nexo_proto::error::ErrorCode::Timeout,
                    format!("the daemon cannot say whether this reached Pi: {reason}"),
                    nexo_proto::error::Retry::Never,
                ),
            );
            transaction.execute(
                "UPDATE command_receipts SET state = ?1, response_json = ?2, payload_json = NULL, \
                 updated_at_ms = ?3 WHERE command_id = ?4",
                params![
                    tag_state(ReceiptState::Unknown)?,
                    serde_json::to_string(&response)?,
                    at_ms,
                    command_id,
                ],
            )?;
            let updated = rows::read_receipt(&transaction, &command_id)?
                .ok_or_else(|| StoreError::Corrupt(format!("no receipt for {command_id}")))?;
            transaction.commit()?;
            to_receipt(&updated)
        })
    }

    /// How far the projector has got minting one thread's ids.
    pub fn thread_counters(&self, thread_id: &str) -> Result<IdCounters, StoreError> {
        let thread_id = thread_id.to_owned();
        self.worker.call(move |connection| {
            let (next_message, next_run) = connection
                .prepare_cached("SELECT next_message, next_run FROM threads WHERE id = ?1")?
                .query_row([&thread_id], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
                })?;
            Ok(IdCounters {
                next_message: next_message.max(0) as u64,
                next_run: next_run.max(0) as u64,
            })
        })
    }

    /// What the daemon remembers about an action.
    pub fn receipt(&self, command_id: &str) -> Result<Option<CommandReceipt>, StoreError> {
        let command_id = command_id.to_owned();
        self.worker.call(move |connection| {
            rows::read_receipt(connection, &command_id)?
                .map(|stored| to_receipt(&stored))
                .transpose()
        })
    }

    /// Marks everything the previous daemon left mid-flight.
    ///
    /// A run cannot outlive the process that ran it, so an open one becomes an
    /// interruption. An action cannot be claimed to have reached Pi when the daemon
    /// that was sending it died, so its receipt stays unknown rather than guessed
    /// at. Both land in one transaction, so a client reading the store afterwards
    /// sees a consistent picture.
    pub fn recover(&self, at_ms: i64) -> Result<Vec<ThreadEvent>, StoreError> {
        let listener = self.listener_slot();
        self.worker.call(move |connection| {
            let transaction = connection.unchecked_transaction()?;

            let open = rows::open_run_statuses()?;
            let placeholders = open.iter().map(|_| "?").collect::<Vec<&str>>().join(",");
            let mut statement = transaction.prepare(&format!(
                "SELECT id FROM threads \
                 WHERE deleted_at_ms IS NULL AND run_id IS NOT NULL AND status IN ({placeholders})"
            ))?;
            let interrupted_threads: Vec<String> = statement
                .query_map(rusqlite::params_from_iter(open.iter()), |row| row.get(0))?
                .collect::<Result<Vec<String>, _>>()?;
            drop(statement);

            let mut published = Vec::new();
            for thread_id in interrupted_threads {
                let shell = read_shell(&transaction, &thread_id)?.ok_or_else(|| {
                    StoreError::Corrupt(format!("thread {thread_id} vanished mid-recovery"))
                })?;
                let run = shell.run.clone().ok_or_else(|| {
                    StoreError::Corrupt(format!("thread {thread_id} named no run"))
                })?;
                let runtime_id = format!("{thread_id}-rt");

                let run_id = run.id.clone();
                let ended = run.interrupted(at_ms);
                let mut bodies = vec![EventBody::Interrupted {
                    runtime_id: runtime_id.clone(),
                    run_id: Some(run_id),
                    reason: "the daemon restarted while this run was going".to_owned(),
                }];
                bodies.push(EventBody::RunUpsert { run: ended.clone() });
                let mut shell = shell;
                shell.status = ThreadStatus::Interrupted;
                shell.run = Some(ended);
                bodies.push(EventBody::ThreadUpsert {
                    thread: Box::new(shell),
                });
                let mut statement = transaction.prepare(&format!(
                    "SELECT {} FROM messages WHERE thread_id = ?1 AND streaming = 1",
                    rows::MESSAGE_COLUMNS
                ))?;
                let mut message_rows = statement.query([&thread_id])?;
                while let Some(row) = message_rows.next()? {
                    let mut message = rows::read_message(row)?;
                    message.streaming = false;
                    bodies.push(EventBody::MessageUpsert { message });
                }
                drop(message_rows);
                drop(statement);
                if let Some(mut runtime) = read_runtime(&transaction, &thread_id)? {
                    runtime.state = nexo_proto::entities::RuntimeState::Gone;
                    runtime.last_error =
                        Some("the daemon restarted; the Pi process did not survive it".to_owned());
                    // The question died with the process that asked it. Leaving it
                    // on the row would offer a client a dialog nothing can answer.
                    runtime.dialog = None;
                    bodies.push(EventBody::RuntimeUpsert {
                        runtime: Box::new(runtime),
                    });
                }
                published.extend(
                    append_batch(&transaction, &Append::new(thread_id, at_ms, bodies))?.events,
                );
            }

            // A run marked unknown by a previous build had no process left to
            // settle it, but the flag still closed its thread. The daemon that
            // owned that process is gone, so clear it here and let the thread take
            // another prompt.
            let mut statement = transaction.prepare(
                "SELECT r.id FROM runs r JOIN threads t ON t.id = r.thread_id \
                 WHERE r.outcome_unknown = 1 AND t.deleted_at_ms IS NULL",
            )?;
            let unresolved: Vec<String> = statement
                .query_map([], |row| row.get(0))?
                .collect::<Result<_, _>>()?;
            drop(statement);
            for run_id in unresolved {
                let mut run = rows::read_run_by_id(&transaction, &run_id)?;
                run.outcome_unknown = false;
                let mut bodies = vec![EventBody::RunUpsert { run: run.clone() }];
                if let Some(mut shell) = read_shell(&transaction, &run.thread_id)? {
                    if shell.run.as_ref().is_some_and(|current| current.id == run.id) {
                        shell.run = Some(run.clone());
                        bodies.push(EventBody::ThreadUpsert {
                            thread: Box::new(shell),
                        });
                    }
                }
                published.extend(
                    append_batch(
                        &transaction,
                        &Append::new(run.thread_id.clone(), at_ms, bodies),
                    )?
                    .events,
                );
            }

            let mut statement =
                transaction.prepare("SELECT thread_id FROM runtimes WHERE state <> 'gone'")?;
            let stale: Vec<String> = statement
                .query_map([], |row| row.get(0))?
                .collect::<Result<_, _>>()?;
            drop(statement);
            for thread_id in stale {
                if let Some(mut runtime) = read_runtime(&transaction, &thread_id)? {
                    runtime.state = nexo_proto::entities::RuntimeState::Gone;
                    runtime.dialog = None;
                    runtime.last_error =
                        Some("the daemon restarted; reconnect the session to resume".to_owned());
                    published.extend(
                        append_batch(
                            &transaction,
                            &Append::new(
                                thread_id,
                                at_ms,
                                vec![EventBody::RuntimeUpsert {
                                    runtime: Box::new(runtime),
                                }],
                            ),
                        )?
                        .events,
                    );
                }
            }

            // An action that was in flight when the daemon died may or may not
            // have reached Pi. It is not "failed", and it is not retried.
            transaction.execute(
                "UPDATE command_receipts SET state = ?1, payload_json = NULL, updated_at_ms = ?2 \
                 WHERE state = ?3",
                params![
                    tag_state(ReceiptState::Unknown)?,
                    at_ms,
                    tag_state(ReceiptState::Dispatching)?,
                ],
            )?;
            // A receipt still in `received` never crossed `dispatch_command`, so
            // no side effect occurred; removing it prevents `open_commands` from
            // permanently locking the thread out of future submissions.
            transaction.execute(
                "DELETE FROM command_receipts WHERE state = ?1",
                params![tag_state(ReceiptState::Received)?],
            )?;

            transaction.commit()?;
            notify(&listener, &published);
            Ok(published)
        })
    }
}

/* ------------------------------------------------------------------ internals ---- */

/// Hands a committed batch to whoever is listening.
///
/// This runs on the writer thread, after the commit, and must not block and must
/// not call back into the store. A listener that cannot keep up drops work; it
/// does not slow a commit down.
fn notify(slot: &std::sync::Mutex<Option<crate::CommitListener>>, events: &[ThreadEvent]) {
    if events.is_empty() {
        return;
    }
    let guard = slot.lock().expect("listener lock");
    if let Some(listener) = guard.as_ref() {
        listener(events);
    }
}

/// Pulls inline call screenshots out to content-addressed files beside the
/// thread before the SQLite write transaction begins, so base64 decoding,
/// SHA-256 hashing and disk writes never block concurrent store operations.
fn extract_append_images(append: &mut Append, state_dir: &std::path::Path) {
    for body in &mut append.bodies {
        if let EventBody::CallUpsert { call } = body {
            if let Some(details) = call.details.as_mut() {
                crate::blobs::extract_inline_images(details, state_dir, &append.thread_id);
            }
        }
    }
}

fn append_batch(transaction: &Transaction, append: &Append) -> Result<Appended, StoreError> {
    if let Some(source) = &append.source {
        if !sources::claim(transaction, &source.epoch, &append.earlier_sources, source.epoch_seq)? {
            return Ok(Appended {
                events: Vec::new(),
                duplicate: true,
            });
        }
    }

    // Creation-time actions learn their thread id only at admission. Associate
    // the receipt in the same transaction as the first durable entities, so an
    // in-flight submission is visible to recovery and runtime reclamation.
    if let Some(command_id) = &append.command_id {
        transaction
            .prepare_cached(
                "UPDATE command_receipts SET thread_id = ?2 WHERE command_id = ?1 AND thread_id IS NULL",
            )?
            .execute(params![command_id, append.thread_id])?;
    }

    let mut events = Vec::with_capacity(append.bodies.len());
    let mut seq = if append.bodies.is_empty() {
        Seq::ZERO
    } else {
        read::newest_seq(transaction)?
    };
    let mut insert_event = transaction.prepare_cached(
        "INSERT INTO events(seq, thread_id, kind, epoch, epoch_seq, schema_version, \
         payload_json, occurred_at_ms, command_id) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
    )?;
    let mut insert_entity = transaction.prepare_cached(
        "INSERT INTO event_entities(seq, entity_kind, entity_id) VALUES(?1,?2,?3)",
    )?;
    for body in &append.bodies {
        seq = seq
            .next()
            .map_err(|error| StoreError::Corrupt(error.to_string()))?;
        let mut body = body.clone();
        // The store, not the projector, is what gives an entity its position.
        body.set_through_seq(seq);
        let event = ThreadEvent {
            seq,
            epoch: append.source.as_ref().map(|source| source.epoch.clone()),
            epoch_seq: append
                .source
                .as_ref()
                .map(|source| Seq::new(source.epoch_seq))
                .transpose()
                .map_err(|error| StoreError::Corrupt(error.to_string()))?,
            thread_id: append.thread_id.clone(),
            at_ms: append.at_ms,
            command_id: append.command_id.clone(),
            body,
        };
        let payload = serde_json::to_string(&event)
            .map_err(|error| StoreError::Corrupt(error.to_string()))?;
        insert_event.execute(params![
            seq.get() as i64,
            event.thread_id,
            kind_of(&event.body),
            event.epoch,
            event.epoch_seq.map(|value| value.get() as i64),
            nexo_proto::PROTOCOL_VERSION as i64,
            payload,
            event.at_ms,
            event.command_id,
        ])?;
        // The index records every entity the event speaks about, including one it
        // removes: a resync has to be told about a row that stopped existing.
        if let Some((kind, id)) = affected(&event.body) {
            insert_entity.execute(params![seq.get() as i64, kind, id])?;
        }
        project(transaction, &event.body, event.at_ms)?;
        events.push(event);
    }
    drop(insert_entity);
    drop(insert_event);

    if let Some(counters) = append.counters {
        // Monotonic on purpose: a caller that somehow reports a lower value must
        // not send the counters backwards and cause an id to be minted twice.
        transaction
            .prepare_cached(
                "UPDATE threads SET next_message = MAX(next_message, ?1), next_run = MAX(next_run, ?2) WHERE id = ?3",
            )?
            .execute(params![
                i64::try_from(counters.next_message).unwrap_or(i64::MAX),
                i64::try_from(counters.next_run).unwrap_or(i64::MAX),
                append.thread_id,
            ])?;
    }

    Ok(Appended {
        events,
        duplicate: false,
    })
}

/// Writes the entity rows an event describes. The log is the truth; these rows
/// are why reading a page does not mean folding the thread's whole history.
fn project(transaction: &Transaction, body: &EventBody, at_ms: i64) -> Result<(), StoreError> {
    match body {
        EventBody::ThreadUpsert { thread } => rows::write_thread(transaction, thread),
        EventBody::RunUpsert { run } => rows::write_run(transaction, run),
        EventBody::RuntimeUpsert { runtime } => rows::write_runtime(transaction, runtime),
        EventBody::MessageUpsert { message } => rows::write_message(transaction, message),
        EventBody::CallUpsert { call } => rows::write_call(transaction, call),
        EventBody::QueueReplace { queue } => rows::write_queue(transaction, queue),
        EventBody::UsageReplace { usage } => rows::write_usage(transaction, usage, at_ms),
        EventBody::TodoReplace { todos } => rows::write_todos(transaction, todos),
        EventBody::JobUpsert { job } => rows::write_job(transaction, job),
        EventBody::JobRemove { job_id } => {
            transaction.execute("DELETE FROM jobs WHERE id = ?1", [job_id])?;
            Ok(())
        }
        EventBody::MessageRemove { message_id } => {
            // A row that is no longer in the transcript takes its calls with it:
            // a call whose message is gone has nothing to attach to.
            transaction.execute("DELETE FROM calls WHERE message_id = ?1", [message_id])?;
            transaction.execute("DELETE FROM messages WHERE id = ?1", [message_id])?;
            Ok(())
        }
        // A notification, not a change to an entity.
        EventBody::Interrupted { .. } | EventBody::BridgeError { .. } => Ok(()),
        EventBody::WorktreeSetup { setup } => rows::write_setup(transaction, setup),
    }
}

fn kind_of(body: &EventBody) -> &'static str {
    match body {
        EventBody::ThreadUpsert { .. } => "threadUpsert",
        EventBody::RunUpsert { .. } => "runUpsert",
        EventBody::RuntimeUpsert { .. } => "runtimeUpsert",
        EventBody::MessageUpsert { .. } => "messageUpsert",
        EventBody::CallUpsert { .. } => "callUpsert",
        EventBody::QueueReplace { .. } => "queueReplace",
        EventBody::UsageReplace { .. } => "usageReplace",
        EventBody::TodoReplace { .. } => "todoReplace",
        EventBody::JobUpsert { .. } => "jobUpsert",
        EventBody::JobRemove { .. } => "jobRemove",
        EventBody::MessageRemove { .. } => "messageRemove",
        EventBody::Interrupted { .. } => "interrupted",
        EventBody::BridgeError { .. } => "bridgeError",
        EventBody::WorktreeSetup { .. } => "worktreeSetup",
    }
}

/// Which entity an event addresses, for the log's affected-entity index. This is
/// wider than [`EventBody::entity_key`], which names only what may be coalesced.
fn affected(body: &EventBody) -> Option<(&'static str, String)> {
    match body {
        EventBody::MessageRemove { message_id } => Some(("message", message_id.clone())),
        EventBody::JobRemove { job_id } => Some(("job", job_id.clone())),
        _ => body
            .entity_key()
            .map(|key| (kind_of_entity(&key), key.id().to_owned())),
    }
}

fn kind_of_entity(key: &EntityKey) -> &'static str {
    match key {
        EntityKey::Thread(_) => "thread",
        EntityKey::Run(_) => "run",
        EntityKey::Runtime(_) => "runtime",
        EntityKey::Message(_) => "message",
        EntityKey::Call(_) => "call",
        EntityKey::Queue(_) => "queue",
        EntityKey::Usage(_) => "usage",
        EntityKey::Todos(_) => "todos",
        EntityKey::Job(_) => "job",
        EntityKey::Setup(_) => "setup",
    }
}

fn read_shell(
    transaction: &Transaction,
    thread_id: &str,
) -> Result<Option<ThreadShell>, StoreError> {
    rows::one(
        transaction,
        &format!("SELECT {} FROM threads WHERE id = ?1", rows::THREAD_COLUMNS),
        [thread_id],
        |row| rows::read_thread(row, transaction),
    )
}

fn read_runtime(transaction: &Transaction, thread_id: &str) -> Result<Option<Runtime>, StoreError> {
    rows::one(
        transaction,
        &format!(
            "SELECT {} FROM runtimes WHERE thread_id = ?1",
            rows::RUNTIME_COLUMNS
        ),
        [thread_id],
        rows::read_runtime,
    )
}

fn to_receipt(stored: &StoredReceipt) -> Result<CommandReceipt, StoreError> {
    let method: nexo_proto::methods::Method = stored
        .method
        .parse()
        .map_err(|error| StoreError::Corrupt(format!("{}: {error}", stored.method)))?;
    let state = serde_json::from_str(&format!("\"{}\"", stored.state))
        .map_err(|error| StoreError::Corrupt(error.to_string()))?;
    Ok(CommandReceipt {
        command_id: stored.command_id.clone(),
        thread_id: stored.thread_id.clone(),
        method,
        state,
        response: stored
            .response
            .as_ref()
            .map(|value| serde_json::from_value(value.clone()))
            .transpose()
            .map_err(|error| StoreError::Corrupt(error.to_string()))?,
        created_at_ms: stored.created_at_ms,
        updated_at_ms: stored.updated_at_ms,
        payload: stored.payload.clone(),
    })
}

fn tag_state(state: ReceiptState) -> Result<String, StoreError> {
    serde_json::to_string(&state)
        .map(|text| text.trim_matches('"').to_owned())
        .map_err(|error| StoreError::Corrupt(error.to_string()))
}

/// Deterministic SHA-256 hex digest over the method and canonicalized JSON
/// payload (sorted object keys recursively), kept after terminal receipt
/// payloads are stripped so repeats and id-reuse conflicts stay distinguishable.
fn fingerprint(method: &str, payload: &Value) -> String {
    let mut hasher = Sha256::new();
    hasher.update((method.len() as u64).to_le_bytes());
    hasher.update(method.as_bytes());
    hash_canonical_json(&mut hasher, payload);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

fn hash_canonical_json(hasher: &mut Sha256, value: &Value) {
    match value {
        Value::Null => hasher.update(b"null"),
        Value::Bool(true) => hasher.update(b"true"),
        Value::Bool(false) => hasher.update(b"false"),
        Value::Number(number) => {
            hasher.update(b"n:");
            hasher.update(number.to_string().as_bytes());
        }
        Value::String(text) => {
            hasher.update(b"s:");
            hasher.update((text.len() as u64).to_le_bytes());
            hasher.update(text.as_bytes());
        }
        Value::Array(items) => {
            hasher.update(b"a:");
            hasher.update((items.len() as u64).to_le_bytes());
            for item in items {
                hash_canonical_json(hasher, item);
            }
        }
        Value::Object(map) => {
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_unstable_by_key(|(key, _)| *key);
            hasher.update(b"o:");
            hasher.update((entries.len() as u64).to_le_bytes());
            for (key, val) in entries {
                hasher.update((key.len() as u64).to_le_bytes());
                hasher.update(key.as_bytes());
                hash_canonical_json(hasher, val);
            }
        }
    }
}
