//! The frames that cross the WebSocket.
//!
//! Every frame is one JSON object tagged with `kind`, and every frame carries a
//! single payload under its own key (`{"kind":"response","response":{…}}`). That
//! costs a level of nesting and buys two things: no payload field can ever collide
//! with the envelope's, and the generated TypeScript has one type per payload
//! rather than a flattened union of everything.
//!
//! The order on a connection is fixed: `hello` → `welcome` (or a version error,
//! then the socket closes) → requests, subscriptions and events.

use crate::entities::StoreInfo;
use crate::error::Error;
use crate::methods::Method;
use crate::subscribe::{Replay, ResyncRequired, Scope, Snapshot, Subscribe, Synchronized, Update};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

/// What the client says before anything else, so a daemon can refuse a version it
/// does not serve instead of feeding a stranger a broken stream.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    pub protocol_version: u32,
    pub client_version: String,
    /// What this client understands, by name. A daemon degrades to what both sides
    /// have rather than failing: an older GUI keeps working when a newer daemon
    /// adds a capability it never asked for.
    pub capabilities: Vec<String>,
}

/// The daemon's answer, which is also where the store's identity appears: a client
/// that sees a different `storeId` than the last time knows its cursors are void.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Welcome {
    pub protocol_version: u32,
    pub store: StoreInfo,
    pub capabilities: Vec<String>,
}

/// One request. `command_id` is minted by the client and is the idempotency key:
/// the same id with the same payload returns the stored receipt instead of running
/// the action again.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    /// Identifies this transport attempt, never used to deduplicate an action.
    pub request_id: String,
    pub command_id: String,
    #[ts(type = "Method")]
    pub method: Method,
    pub payload: Value,
}

/// A request's answer. Exactly one of `data` and `error` is set.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    // Old persisted receipts predate attempt IDs. The service stamps the current
    // request ID when returning one; protocol-2 clients require it on the wire.
    #[serde(default)]
    pub request_id: String,
    pub command_id: String,
    pub ok: bool,
    pub data: Option<Value>,
    pub error: Option<Error>,
}

impl Response {
    pub fn ok(command_id: impl Into<String>, data: Value) -> Self {
        let command_id = command_id.into();
        Self {
            request_id: command_id.clone(),
            command_id,
            ok: true,
            data: Some(data),
            error: None,
        }
    }

    pub fn failed(command_id: impl Into<String>, error: Error) -> Self {
        let command_id = command_id.into();
        Self {
            request_id: command_id.clone(),
            command_id,
            ok: false,
            data: None,
            error: Some(error),
        }
    }
}

/// A submission durably accepted before workspace or agent preparation starts.
/// This is progress for one transport attempt; its final response and receipt
/// still report whether the prompt reached the agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SubmissionAccepted {
    pub request_id: String,
    pub command_id: String,
    pub thread_id: String,
    pub run_id: String,
    pub message_id: String,
}

/// What a client may send.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ClientFrame {
    Hello {
        hello: Hello,
    },
    Request {
        request: Request,
    },
    Subscribe {
        subscribe: Subscribe,
    },
    Unsubscribe {
        subscription_id: String,
    },
    Ping {
        #[ts(type = "number")]
        at_ms: i64,
    },
}

/// What the daemon may send.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ServerFrame {
    Welcome {
        welcome: Welcome,
    },
    /// A version this daemon does not serve. Nothing else follows on the socket.
    VersionUnsupported {
        error: Error,
    },
    Response {
        response: Response,
    },
    Accepted {
        accepted: SubmissionAccepted,
    },
    // Boxed, as the thread row is in [`crate::events::EventBody`]: a snapshot is
    // the largest thing the daemon sends, and a frame is copied through the hub,
    // the outbound queue and the encoder. One allocation, and every other frame
    // stays the size of a pointer.
    Snapshot {
        snapshot: Box<Snapshot>,
    },
    Replay {
        replay: Replay,
    },
    Synchronized {
        synchronized: Synchronized,
    },
    ResyncRequired {
        resync_required: ResyncRequired,
    },
    Update {
        update: Update,
    },
    Pong {
        #[ts(type = "number")]
        at_ms: i64,
    },
}

impl ClientFrame {
    /// The scope a subscription request opens, for the daemon's routing.
    pub fn scope(&self) -> Option<&Scope> {
        match self {
            ClientFrame::Subscribe { subscribe } => Some(&subscribe.scope),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::subscribe::Scope;
    use crate::{fixtures, methods::Method};

    #[test]
    fn a_request_names_its_method_and_keeps_its_payload_opaque() {
        let frame = ClientFrame::Request {
            request: Request {
                request_id: "c-1".to_owned(),
                command_id: "c-1".to_owned(),
                method: Method::PiSend,
                payload: serde_json::json!({ "threadId": "t-1", "message": "hello" }),
            },
        };
        let text = serde_json::to_string(&frame).unwrap();
        assert!(text.contains(r#""kind":"request""#), "{text}");
        assert!(text.contains(r#""method":"pi.send""#), "{text}");
        assert_eq!(serde_json::from_str::<ClientFrame>(&text).unwrap(), frame);
    }

    #[test]
    fn a_subscribe_frame_carries_the_scope_it_opens() {
        let frame = ClientFrame::Subscribe {
            subscribe: Subscribe {
                store_id: None,
                subscription_id: "s-1".to_owned(),
                scope: Scope::Thread {
                    thread_id: "t-1".to_owned(),
                },
                cursor: Some(crate::seq::Seq::new(9).unwrap()),
            },
        };
        let text = serde_json::to_string(&frame).unwrap();
        let parsed: ClientFrame = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed, frame);
        assert_eq!(
            parsed.scope(),
            Some(&Scope::Thread {
                thread_id: "t-1".to_owned()
            })
        );
    }

    #[test]
    fn a_failure_names_a_code_and_a_retry() {
        let response = Response::failed("c-2", crate::error::Error::outcome_unknown("the prompt"));
        let text = serde_json::to_string(&response).unwrap();
        assert!(text.contains(r#""ok":false"#), "{text}");
        assert!(text.contains(r#""retry":"never""#), "{text}");
        assert!(text.contains(r#""data":null"#), "{text}");
    }

    #[test]
    fn every_server_frame_kind_round_trips() {
        let frames = vec![
            ServerFrame::Welcome {
                welcome: fixtures::welcome(),
            },
            ServerFrame::Snapshot {
                snapshot: Box::new(fixtures::snapshot_thread()),
            },
            ServerFrame::Replay {
                replay: fixtures::replay_after_cursor(),
            },
            ServerFrame::Synchronized {
                synchronized: fixtures::synchronized(),
            },
            ServerFrame::ResyncRequired {
                resync_required: fixtures::resync_required(),
            },
            ServerFrame::Update {
                update: fixtures::live_update(fixtures::event_message_upsert()),
            },
            ServerFrame::Response {
                response: Response::ok("c-3", serde_json::json!({ "queued": true })),
            },
            ServerFrame::Pong { at_ms: 1 },
        ];

        for frame in frames {
            let text = serde_json::to_string(&frame).unwrap();
            assert_eq!(
                serde_json::from_str::<ServerFrame>(&text).unwrap(),
                frame,
                "kind did not round trip: {text}"
            );
        }
    }

    #[test]
    fn an_unknown_kind_is_a_protocol_problem_not_a_silent_skip() {
        let text = r#"{"kind":"telepathy","payload":{}}"#;
        assert!(serde_json::from_str::<ServerFrame>(text).is_err());
    }
}
