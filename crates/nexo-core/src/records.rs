//! The bounded record stream every agent transport writes into.
//!
//! A transport stamps each record with the epoch of the process generation that
//! produced it, plus a per-stream sequence. The store dedupes on that pair for the
//! life of a state directory, so the rule is not cosmetic: an epoch has to name one
//! process generation for good, and two streams must never mint the same pair.
//!
//! The channel is bounded. When the fold stops reading, the transport must not
//! silently drop records — a transcript that looks complete is worse than one that
//! says it lost its place — so a full queue is reported once, through the same
//! queue, and the writer waits a bounded time for the notice to land.

use crate::bridge::{MAX_BUFFERED_RECORDS, Record};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, TrySendError, sync_channel};
use std::time::Duration;

/// The one sink type a transport writes records into.
pub type RecordSink = Arc<dyn Fn(Value) + Send + Sync>;

/// How long the record that reports overflow waits for a slot in a full queue.
const FINAL_DELIVERY_WAIT: Duration = Duration::from_secs(5);

/// A record stream for one process generation, named by `epoch`.
///
/// Returns the sink, the receiver the fold takes, and the epoch for the transport.
pub fn record_stream(epoch: String) -> (RecordSink, Receiver<Record>) {
    let (sender, receiver) = sync_channel(MAX_BUFFERED_RECORDS);
    let sequence = Arc::new(AtomicU64::new(0));
    let sink: RecordSink = Arc::new(move |record: Value| {
        let record = Record {
            epoch: epoch.clone(),
            epoch_seq: sequence.fetch_add(1, Ordering::SeqCst) + 1,
            value: record,
        };
        match sender.try_send(record) {
            Ok(()) => {}
            // The fold stopped reading. Saying so once, on the stream, is what
            // turns a stalled consumer into a visible gap instead of a session
            // that quietly stopped recording.
            Err(TrySendError::Full(record)) => {
                let final_record = Record {
                    epoch: record.epoch.clone(),
                    // A number of its own: reusing the refused record's position
                    // would have the next record deduped as a repeat.
                    epoch_seq: sequence.fetch_add(1, Ordering::SeqCst) + 1,
                    value: json!({
                        "type": "bridge_error",
                        "error": "the daemon's fold is not keeping up with this session",
                    }),
                };
                let deadline = std::time::Instant::now() + FINAL_DELIVERY_WAIT;
                let mut pending = final_record;
                loop {
                    match sender.try_send(pending) {
                        Ok(()) => break,
                        Err(TrySendError::Full(given)) => {
                            pending = given;
                            if std::time::Instant::now() >= deadline {
                                eprintln!(
                                    "nexo: the fold never took this session's overflow notice"
                                );
                                return;
                            }
                            std::thread::sleep(Duration::from_millis(2));
                        }
                        Err(TrySendError::Disconnected(_)) => return,
                    }
                }
            }
            Err(TrySendError::Disconnected(_)) => {}
        }
    });
    (sink, receiver)
}
