//! Command receipts: what the daemon remembers about an action.
//!
//! A receipt exists so a reconnect can resend a request without the action
//! happening twice. The rules that make that safe are protocol rules, not daemon
//! details, so they live here:
//!
//! * the receipt is written **before** the action is handed to Pi, in
//!   [`ReceiptState::Dispatched`];
//! * the same `commandId` with the same payload returns the stored response
//!   instead of running the action again;
//! * the same `commandId` with a **different** payload is a conflict, never a
//!   silent overwrite — it means a client reused an id it should not have;
//! * if the daemon dies while a receipt is still `dispatched`, it comes back
//!   `unknown`: the action may or may not have reached Pi, and the daemon will not
//!   guess. A client seeing `unknown` must not resend the same id.

use crate::envelope::Response;
use crate::error::{Error, ErrorCode, Retry};
use crate::methods::Method;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

/// Where an action got to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ReceiptState {
    /// Recorded, and handed to the runtime; no answer yet.
    Dispatched,
    /// The daemon cannot say whether it happened — it restarted, or the runtime
    /// died before answering.
    Unknown,
    /// It happened, and the answer is stored.
    Completed,
    /// It was refused or failed, and the reason is stored.
    Failed,
}

/// One remembered action.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CommandReceipt {
    pub command_id: String,
    /// The thread the action was about, when it was about one.
    pub thread_id: Option<String>,
    #[ts(type = "Method")]
    pub method: Method,
    pub state: ReceiptState,
    /// The answer the client got, once there is one. Replaying a completed or
    /// failed action returns this rather than a fresh answer.
    pub response: Option<Response>,
    #[ts(type = "number")]
    pub created_at_ms: i64,
    #[ts(type = "number")]
    pub updated_at_ms: i64,
    /// The payload the action carried, kept so a repeat can be recognised. It is
    /// the daemon's own bookkeeping, never sent to a client.
    #[serde(skip)]
    pub payload: Option<Value>,
}

/// What to do when a request arrives with an id the daemon has seen before.
#[derive(Debug, Clone, PartialEq)]
pub enum Replay {
    /// Send the stored answer again; the action does not run twice.
    Replay(Response),
    /// The id was reused with different content.
    Conflict,
    /// The action is still in flight; the client should wait rather than resend.
    InFlight,
    /// The outcome was never established. The client needs a new id, and the
    /// thread's current state, before it tries again.
    OutcomeUnknown,
}

impl CommandReceipt {
    /// Decide what a repeated `commandId` means.
    pub fn replay_for(&self, payload: &Value) -> Replay {
        if !self.matches(payload) {
            return Replay::Conflict;
        }
        match self.state {
            ReceiptState::Dispatched => Replay::InFlight,
            ReceiptState::Unknown => Replay::OutcomeUnknown,
            ReceiptState::Completed | ReceiptState::Failed => match &self.response {
                Some(response) => Replay::Replay(response.clone()),
                None => Replay::OutcomeUnknown,
            },
        }
    }

    /// Whether this request is the same action the receipt recorded. The method is
    /// part of the identity: the same id on two different methods is a bug in the
    /// client, not a retry.
    pub fn matches(&self, payload: &Value) -> bool {
        self.payload.as_ref() == Some(payload)
    }

    /// The error a client gets for an id it should not have reused.
    pub fn conflict_error(&self) -> Error {
        Error::new(
            ErrorCode::Conflict,
            format!(
                "command {} was already sent, with different content",
                self.command_id
            ),
            Retry::NewCommand,
        )
        .with_details(serde_json::json!({
            "commandId": self.command_id,
            "method": self.method.to_string(),
            "state": self.state,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn receipt(state: ReceiptState, payload: Value, response: Option<Response>) -> CommandReceipt {
        CommandReceipt {
            command_id: "c-1".to_owned(),
            thread_id: Some("t-1".to_owned()),
            method: Method::PiSend,
            state,
            response,
            created_at_ms: 1,
            updated_at_ms: 2,
            payload: Some(payload),
        }
    }

    #[test]
    fn a_repeat_of_a_completed_action_returns_the_stored_answer() {
        let stored = Response::ok("c-1", json!({ "accepted": true }));
        let receipt = receipt(
            ReceiptState::Completed,
            json!({ "threadId": "t-1", "message": "hi" }),
            Some(stored.clone()),
        );
        assert_eq!(
            receipt.replay_for(&json!({ "threadId": "t-1", "message": "hi" })),
            Replay::Replay(stored)
        );
    }

    #[test]
    fn the_same_id_with_different_content_is_a_conflict() {
        let receipt = receipt(
            ReceiptState::Completed,
            json!({ "threadId": "t-1", "message": "hi" }),
            Some(Response::ok("c-1", json!({}))),
        );
        assert_eq!(
            receipt.replay_for(&json!({ "threadId": "t-1", "message": "hi again" })),
            Replay::Conflict
        );
        assert_eq!(
            receipt.conflict_error().code,
            ErrorCode::Conflict
        );
    }

    #[test]
    fn an_action_still_in_flight_is_not_resendable() {
        let receipt = receipt(ReceiptState::Dispatched, json!({"a": 1}), None);
        assert_eq!(receipt.replay_for(&json!({"a": 1})), Replay::InFlight);
    }

    #[test]
    fn an_action_the_daemon_cannot_account_for_needs_a_new_id() {
        let receipt = receipt(ReceiptState::Unknown, json!({"a": 1}), None);
        let outcome = receipt.replay_for(&json!({"a": 1}));
        assert_eq!(outcome, Replay::OutcomeUnknown);

        let error = Error::outcome_unknown("the prompt");
        assert_eq!(error.retry, Retry::NewCommand);
    }

    #[test]
    fn a_receipt_serializes_without_its_payload() {
        let receipt = receipt(ReceiptState::Completed, json!({"a": 1}), None);
        let text = serde_json::to_string(&receipt).unwrap();
        assert!(!text.contains("\"payload\""), "{text}");
        assert!(text.contains(r#""state":"completed""#), "{text}");
    }
}
