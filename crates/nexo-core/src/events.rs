//! The one queue every native event source shares.
//!
//! A producer thread (Pi's RPC reader, a worktree setup) pushes records; the UI
//! polls them in batches. The queue is bounded so a GUI that stops polling cannot
//! make native grow without limit.

use serde_json::Value;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

/// How many records one source keeps before it starts dropping the oldest.
///
/// Dropping is silent, which is a known gap: a GUI that polls too slowly loses
/// events and cannot tell. T3a/T5 replace this with the store's durable sequence,
/// where a lagging reader resumes from a cursor instead of losing records.
pub const MAX_QUEUED_EVENTS: usize = 2_000;

pub type EventQueue = Arc<Mutex<VecDeque<Value>>>;

/// A new, empty queue.
pub fn new_queue() -> EventQueue {
    Arc::new(Mutex::new(VecDeque::new()))
}

/// Appends one record, dropping the oldest until there is room.
pub fn push(queue: &EventQueue, event: Value) {
    if let Ok(mut events) = queue.lock() {
        while events.len() >= MAX_QUEUED_EVENTS {
            events.pop_front();
        }
        events.push_back(event);
    }
}

/// Takes every pending record, in the order it arrived.
pub fn drain(queue: &EventQueue) -> Vec<Value> {
    let mut batch = Vec::new();
    if let Ok(mut events) = queue.lock() {
        while let Some(event) = events.pop_front() {
            batch.push(event);
        }
    }
    batch
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_batch_drains_in_arrival_order_and_empties_the_queue() {
        let queue = new_queue();
        push(&queue, json!({ "n": 1 }));
        push(&queue, json!({ "n": 2 }));

        let batch = drain(&queue);
        assert_eq!(batch.len(), 2);
        assert_eq!(batch[0]["n"], json!(1));
        assert_eq!(batch[1]["n"], json!(2));
        assert!(drain(&queue).is_empty());
    }

    #[test]
    fn a_slow_reader_loses_the_oldest_and_keeps_the_newest() {
        let queue = new_queue();
        for n in 0..(MAX_QUEUED_EVENTS + 5) {
            push(&queue, json!({ "n": n }));
        }

        let batch = drain(&queue);
        assert_eq!(batch.len(), MAX_QUEUED_EVENTS);
        assert_eq!(batch.first().unwrap()["n"], json!(5));
        assert_eq!(batch.last().unwrap()["n"], json!(MAX_QUEUED_EVENTS as u64 + 4));
    }

    #[test]
    fn a_producer_can_hand_the_queue_to_another_thread() {
        let queue = new_queue();
        let producer = Arc::clone(&queue);
        let handle = std::thread::spawn(move || push(&producer, json!({ "from": "thread" })));
        handle.join().unwrap();

        let batch = drain(&queue);
        assert_eq!(batch.len(), 1);
        assert_eq!(batch[0]["from"], json!("thread"));
    }
}
