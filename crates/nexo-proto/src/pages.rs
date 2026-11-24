//! Paging: how a client gets history without the daemon loading a whole thread.
//!
//! A page is bounded twice — by item count and by bytes — because one tool result
//! can be megabytes while a title is a dozen characters. The cursor is opaque: a
//! client passes it back unchanged and never reads it, which is what lets the
//! daemon change how it indexes without breaking a client.

use crate::entities::{Call, Message, Run, ThreadShell};
use crate::seq::Seq;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// What a page request asks for. Both bounds are optional; the daemon applies its
/// own defaults and never exceeds the crate's limits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PageRequest {
    /// A cursor from an earlier page of the same query. `null` asks for the first.
    pub cursor: Option<String>,
    pub limit: Option<u32>,
    pub max_bytes: Option<u32>,
}

/// A page of sidebar rows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadPage {
    pub items: Vec<ThreadShell>,
    /// `null` once the end is reached.
    pub next_cursor: Option<String>,
    /// The highest event sequence reflected in this page. A client that subscribes
    /// after reading a page resumes from here and loses nothing.
    pub through_seq: Seq,
    /// Whether the byte bound stopped the page before the item bound did.
    pub truncated: bool,
    #[ts(type = "number")]
    pub total: u64,
}

/// A page of one thread's transcript. Messages and their calls travel together: a
/// page that ended between a call and its result would show a call that never
/// finished, which is the one thing the transcript must not do.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptPage {
    pub thread_id: String,
    pub messages: Vec<Message>,
    /// The calls belonging to the messages on this page, in the order their
    /// messages asked for them.
    pub calls: Vec<Call>,
    /// Outcomes for the runs referenced by this page's messages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub runs: Option<Vec<Run>>,
    pub next_cursor: Option<String>,
    pub through_seq: Seq,
    pub truncated: bool,
    #[ts(type = "number")]
    pub total_messages: u64,
}

#[cfg(test)]
mod tests {
    use crate::fixtures;

    #[test]
    fn a_page_carries_the_position_a_subscriber_would_resume_from() {
        let page = fixtures::transcript_page();
        assert_eq!(page.messages.len(), 2);
        assert_eq!(page.calls.len(), 1);
        assert_eq!(page.calls[0].message_id, page.messages[1].id);
        assert_eq!(page.through_seq.get(), 12);
        assert_eq!(page.next_cursor.as_deref(), Some("t-1;12"));
        assert!(!page.truncated);
    }

    #[test]
    fn a_byte_bound_page_says_it_was_cut_short() {
        let page = fixtures::transcript_page_truncated();
        assert!(page.truncated);
        assert!(page.next_cursor.is_some());
    }

    #[test]
    fn an_empty_transcript_is_a_page_not_an_absence() {
        let page = fixtures::transcript_page_empty();
        assert!(page.messages.is_empty());
        assert!(page.calls.is_empty());
        assert_eq!(page.next_cursor, None);
        assert_eq!(page.total_messages, 0);
    }
}
