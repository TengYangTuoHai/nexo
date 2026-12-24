//! The bounded record stream every agent transport writes into.
//!
//! A transport stamps each record with the epoch of the process generation that
//! produced it, plus a per-stream sequence. The store dedupes on that pair for the
//! life of a state directory, so the rule is not cosmetic: an epoch has to name one
//! process generation for good, and two streams must never mint the same pair.
//!
//! A sink never waits for queue space: resident hosts share their reader across
//! sessions and RPC responses. The first overflow starts one bounded delivery of a
//! gap notice. Until it lands, incoming payloads are released; later records cannot
//! overtake the notice. Each generation starts at most one such worker.

use crate::bridge::{MAX_BUFFERED_RECORDS, Record};
use serde_json::{Value, json};
use std::sync::mpsc::{Receiver, SyncSender, TrySendError, sync_channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The one sink type a transport writes records into.
pub type RecordSink = Arc<dyn Fn(Value) + Send + Sync>;

/// How long the record that reports overflow waits for a slot in a full queue.
const FINAL_DELIVERY_WAIT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Overflow {
    Unreported,
    Pending,
    Reported,
}

struct Delivery {
    sender: Option<SyncSender<Record>>,
    sequence: u64,
    overflow: Overflow,
}

impl Delivery {
    fn next_sequence(&mut self) -> Option<u64> {
        let next = self.sequence.checked_add(1);
        if let Some(sequence) = next {
            self.sequence = sequence;
        } else {
            // Exhausting an epoch must close it, never reuse a stored position.
            self.sender = None;
        }
        next
    }
}

struct RecordStream {
    epoch: String,
    delivery: Mutex<Delivery>,
}

impl RecordStream {
    fn new(epoch: String) -> (Arc<Self>, Receiver<Record>) {
        let (sender, receiver) = sync_channel(MAX_BUFFERED_RECORDS);
        let stream = Arc::new(Self {
            epoch,
            delivery: Mutex::new(Delivery {
                sender: Some(sender),
                sequence: 0,
                overflow: Overflow::Unreported,
            }),
        });
        (stream, receiver)
    }

    fn sink(self: &Arc<Self>) -> RecordSink {
        let stream = self.clone();
        Arc::new(move |value| stream.push(value))
    }

    fn push(self: &Arc<Self>, value: Value) {
        let mut delivery = self.delivery.lock().unwrap();
        let Some(sequence) = delivery.next_sequence() else {
            return;
        };
        if delivery.overflow == Overflow::Pending {
            return;
        }
        let Some(sender) = delivery.sender.as_ref() else {
            return;
        };
        let record = Record {
            epoch: self.epoch.clone(),
            epoch_seq: sequence,
            value,
        };
        let rejected = match sender.try_send(record) {
            Ok(()) => return,
            Err(error) => error,
        };
        let notice = match &rejected {
            TrySendError::Full(_) if delivery.overflow == Overflow::Unreported => {
                // Reserve the notice's own position before any later producer can
                // enter. Pending producers consume positions but retain no payload.
                let sequence = delivery.next_sequence();
                delivery.overflow = Overflow::Pending;
                sequence.map(|sequence| Record {
                    epoch: self.epoch.clone(),
                    epoch_seq: sequence,
                    value: json!({
                        "type": "bridge_error",
                        "error": "the daemon's fold is not keeping up with this session",
                    }),
                })
            }
            TrySendError::Disconnected(_) => {
                delivery.sender = None;
                None
            }
            TrySendError::Full(_) => None,
        };
        let deadline = Instant::now() + FINAL_DELIVERY_WAIT;
        drop(delivery);
        // Releasing a rejected payload can itself be work; keep it outside the
        // lock, just like spawning, waiting, and the worker's stderr diagnostic.
        drop(rejected);
        if let Some(notice) = notice {
            let stream = self.clone();
            if std::thread::Builder::new()
                .name("nexo-record-overflow".into())
                .spawn(move || stream.deliver_notice(notice, deadline))
                .is_err()
            {
                self.delivery.lock().unwrap().sender = None;
            }
        }
    }

    fn deliver_notice(&self, mut notice: Record, deadline: Instant) {
        loop {
            let mut delivery = self.delivery.lock().unwrap();
            if Instant::now() >= deadline {
                // A stream that cannot report its gap must not resume as though
                // its transcript were complete. Let the receiver see it close.
                delivery.sender = None;
                drop(delivery);
                eprintln!("nexo: the fold never took this session's overflow notice");
                return;
            }
            let Some(sender) = delivery.sender.as_ref() else {
                return;
            };
            match sender.try_send(notice) {
                Ok(()) => {
                    // The same lock orders the notice before every resumed push.
                    delivery.overflow = Overflow::Reported;
                    return;
                }
                Err(TrySendError::Full(record)) => notice = record,
                Err(TrySendError::Disconnected(_)) => {
                    delivery.sender = None;
                    return;
                }
            }
            drop(delivery);
            std::thread::sleep(Duration::from_millis(2));
        }
    }
}

/// A record stream for one process generation, named by `epoch`.
///
/// Returns the sink and the receiver the fold takes. A delivered overflow notice
/// allows the stream to resume; further gaps use sequence skips without starting
/// another worker. An undeliverable notice closes the stream after five seconds.
pub fn record_stream(epoch: String) -> (RecordSink, Receiver<Record>) {
    let (stream, receiver) = RecordStream::new(epoch);
    (stream.sink(), receiver)
}

/// Stamps a command's answer with `type: "response"`, `command`, and optional
/// `id`, then hands it to `emit`.
pub(crate) fn emit_response(
    emit: impl FnOnce(Value),
    command: &str,
    answer: &Value,
    id: Option<&Value>,
) {
    let mut record = answer.clone();
    if let Value::Object(ref mut object) = record {
        object.insert("type".to_owned(), json!("response"));
        object.insert("command".to_owned(), json!(command));
        if let Some(id) = id {
            object.insert("id".to_owned(), id.clone());
        }
    }
    emit(record);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{RecvTimeoutError, channel};
    use std::thread;

    fn fill(sink: &RecordSink) {
        for index in 0..MAX_BUFFERED_RECORDS {
            sink(json!({ "type": "record", "index": index }));
        }
    }

    #[test]
    fn saturated_session_does_not_block_a_shared_producer() {
        let (slow, slow_rx) = record_stream("slow".into());
        let (healthy, healthy_rx) = record_stream("healthy".into());
        fill(&slow);
        let (done, completed) = channel();
        let producer = thread::spawn(move || {
            for index in 0..256 {
                slow(json!({ "type": "record", "index": index }));
                healthy(json!({ "type": "record", "index": index }));
            }
            done.send(()).unwrap();
        });
        let result = completed.recv_timeout(Duration::from_secs(1));
        // Release a regressed blocking producer before asserting the time bound.
        drop(slow_rx);
        producer.join().unwrap();
        assert!(result.is_ok(), "a full session stalled the shared producer");
        let records: Vec<_> = healthy_rx.into_iter().collect();
        assert_eq!(records.len(), 256);
        for (index, record) in records.iter().enumerate() {
            assert_eq!(record.epoch, "healthy");
            assert_eq!(record.epoch_seq, index as u64 + 1);
            assert_eq!(record.value["index"], index);
        }
    }

    #[test]
    fn saturation_reports_once_then_resumes_with_unique_ordered_sequences() {
        let (sink, receiver) = record_stream("epoch".into());
        fill(&sink);
        let producers: Vec<_> = (0..4)
            .map(|producer| {
                let sink = sink.clone();
                thread::spawn(move || {
                    for index in 0..64 {
                        sink(json!({ "type": "dropped", "producer": producer, "index": index }));
                    }
                })
            })
            .collect();
        for producer in producers {
            producer.join().unwrap();
        }

        let mut records: Vec<_> = (0..MAX_BUFFERED_RECORDS)
            .map(|_| receiver.recv_timeout(Duration::from_secs(1)).unwrap())
            .collect();
        let notice = receiver.recv_timeout(Duration::from_secs(1)).unwrap();
        assert_eq!(notice.value["type"], "bridge_error");
        assert_eq!(notice.epoch_seq, MAX_BUFFERED_RECORDS as u64 + 2);
        records.push(notice);

        sink(json!({ "type": "recovered" }));
        let recovered = receiver.recv_timeout(Duration::from_secs(1)).unwrap();
        assert_eq!(recovered.value["type"], "recovered");
        assert_eq!(recovered.epoch_seq, MAX_BUFFERED_RECORDS as u64 + 258);
        records.push(recovered);

        // A second saturation must not create another notice or delivery worker.
        fill(&sink);
        for _ in 0..64 {
            sink(json!({ "type": "dropped_again" }));
        }
        drop(sink);
        records.extend(receiver);
        assert_eq!(records.len(), MAX_BUFFERED_RECORDS * 2 + 2);
        assert_eq!(
            records
                .iter()
                .filter(|record| record.value["type"] == "bridge_error")
                .count(),
            1
        );
        assert!(records.iter().all(|record| record.epoch == "epoch"));
        assert!(
            records
                .windows(2)
                .all(|pair| pair[0].epoch_seq < pair[1].epoch_seq),
            "delivered positions must increase, including across a gap"
        );
    }

    #[test]
    fn disconnect_releases_the_pending_notice_worker() {
        let (stream, receiver) = RecordStream::new("epoch".into());
        let lifetime = Arc::downgrade(&stream);
        let sink = stream.sink();
        fill(&sink);
        sink(json!({ "type": "overflow" }));
        drop(sink);
        drop(stream);
        assert!(
            lifetime.upgrade().is_some(),
            "notice worker must own its stream"
        );

        drop(receiver);
        let deadline = Instant::now() + Duration::from_secs(1);
        while lifetime.strong_count() != 0 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(
            lifetime.strong_count(),
            0,
            "notice worker retained a dead stream"
        );
    }

    #[test]
    fn concurrent_producers_deliver_in_sequence_order() {
        let (sink, receiver) = record_stream("epoch".into());
        let producers: Vec<_> = (0..4)
            .map(|producer| {
                let sink = sink.clone();
                thread::spawn(move || {
                    for index in 0..128 {
                        sink(json!({ "producer": producer, "index": index }));
                    }
                })
            })
            .collect();
        for producer in producers {
            producer.join().unwrap();
        }
        drop(sink);
        for sequence in 1..=512 {
            let record = receiver.recv_timeout(Duration::from_secs(1)).unwrap();
            assert_eq!(record.epoch, "epoch");
            assert_eq!(record.epoch_seq, sequence);
        }
        assert_eq!(
            receiver.recv_timeout(Duration::from_secs(1)),
            Err(RecvTimeoutError::Disconnected)
        );
    }
}
