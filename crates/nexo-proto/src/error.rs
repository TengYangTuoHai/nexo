//! Errors a client can act on.
//!
//! A code is not a message: the message is for a person, the code and the retry
//! hint are for the client's next move. The retry hint is the part that matters
//! most after a reconnect, because resending a prompt the daemon already handed
//! to Pi would run the turn twice.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

/// Why a request failed. The strings are part of the wire format: a client matches
/// on them, so a new one is added, never renamed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    /// The payload did not parse, or a required field was missing.
    BadRequest,
    /// No method of that name exists in this protocol version.
    UnknownMethod,
    /// The client's protocol version is not one the daemon serves.
    ProtocolVersionUnsupported,
    /// The token or ticket was wrong, or it has been used already.
    Unauthorized,
    /// The ticket outlived its short validity.
    TicketExpired,
    /// The thread, project, runtime or subscription is not known.
    NotFound,
    /// The same `commandId` arrived with a different payload, or the change it
    /// asks for collides with the current state.
    Conflict,
    /// The thread has no live Pi process, so the action cannot run now.
    RuntimeGone,
    /// Pi did not answer within the daemon's timeout.
    Timeout,
    /// The action may have happened; inspect its receipt and thread before acting again.
    OutcomeUnknown,
    /// The client cancelled, or the daemon stopped the action on the client's behalf.
    Cancelled,
    /// A per-connection or per-subscription budget was reached.
    Capacity,
    /// The cursor is too old to resume from; a fresh snapshot is needed.
    ResyncRequired,
    /// The store behind the cursor is not the one the client was reading.
    StoreMismatch,
    /// The method needs a capability this client did not declare.
    UnsupportedCapability,
    /// Something the protocol does not describe went wrong.
    Internal,
}

/// Whether the client may send this command again, and with which id.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum Retry {
    /// Do not resend: the request itself is wrong, or nothing will change.
    Never,
    /// Resend with the same `commandId` once the cause is gone. The daemon replays
    /// the receipt rather than running the action twice.
    SameCommand,
    /// Resend with a **new** `commandId`: the old one is spent, and its outcome is
    /// not known to the client.
    NewCommand,
}

/// A failed response's payload.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Error {
    pub code: ErrorCode,
    /// For a person to read. Never parsed by a client.
    pub message: String,
    pub retry: Retry,
    /// Machine-readable extras for the codes that have them: the versions a daemon
    /// serves, the newest sequence available, which field was wrong.
    pub details: Option<Value>,
}

impl Error {
    pub fn new(code: ErrorCode, message: impl Into<String>, retry: Retry) -> Self {
        Self {
            code,
            message: message.into(),
            retry,
            details: None,
        }
    }

    pub fn with_details(mut self, details: Value) -> Self {
        self.details = Some(details);
        self
    }

    /// The error a daemon answers with when the client's protocol version is not
    /// one it serves. Nothing else may be sent on that connection.
    pub fn version_unsupported(requested: u32, served: &[u32], daemon_version: &str) -> Self {
        Self::new(
            ErrorCode::ProtocolVersionUnsupported,
            format!(
                "this daemon serves {}, not protocol {requested}",
                served
                    .iter()
                    .map(|version| format!("protocol {version}"))
                    .collect::<Vec<String>>()
                    .join(" and "),
            ),
            Retry::Never,
        )
        .with_details(serde_json::json!({
            "requestedProtocol": requested,
            "servedProtocols": served,
            "daemonVersion": daemon_version,
        }))
    }

    /// The error a client gets when a command's outcome could not be established —
    /// the daemon restarted, or Pi died before answering. The action may or may
    /// not have happened, so the client must not resend the same id blindly.
    pub fn outcome_unknown(what: &str) -> Self {
        Self::new(
            ErrorCode::OutcomeUnknown,
            format!("whether {what} happened is not known; check the thread before sending again"),
            Retry::Never,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_arrive_as_the_strings_a_client_matches_on() {
        let error = Error::new(ErrorCode::ResyncRequired, "cursor too old", Retry::Never);
        let text = serde_json::to_string(&error).unwrap();
        assert!(text.contains(r#""code":"RESYNC_REQUIRED""#), "{text}");
        assert!(text.contains(r#""retry":"never""#), "{text}");
        assert!(text.contains(r#""details":null"#), "{text}");
    }

    #[test]
    fn an_unknown_code_is_a_bad_payload_not_a_panic() {
        let text = r#"{"code":"SOMETHING_NEW","message":"x","retry":"never","details":null}"#;
        assert!(serde_json::from_str::<Error>(text).is_err());
    }

    #[test]
    fn a_version_refusal_names_what_the_daemon_serves() {
        let error = Error::version_unsupported(2, &[1], "0.1.0");
        assert_eq!(error.code, ErrorCode::ProtocolVersionUnsupported);
        assert_eq!(error.retry, Retry::Never);
        let details = error.details.unwrap();
        assert_eq!(details["servedProtocols"], serde_json::json!([1]));
    }
}
