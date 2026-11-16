//! The three shapes an app-server line can have.
//!
//! Codex speaks JSON-RPC over one JSON object per line. A response carries the id
//! of the request it answers; a notification carries a method and no id; a server
//! request carries both, because it expects an answer of its own. The reader has to
//! tell them apart before it can route anything, and doing that here keeps the
//! transport's own tests free of a child process.

use serde_json::{Value, json};

/// A JSON-RPC id. Codex uses numbers for its own requests and accepts either when
/// a client picks one, so both are kept exact: the answer has to echo the id it was
/// asked with.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum RequestId {
    Number(i64),
    String(String),
}

impl RequestId {
    /// The id a message carries, `None` when it names none.
    #[must_use]
    pub fn from_value(value: &Value) -> Option<RequestId> {
        match value {
            Value::Number(number) => number.as_i64().map(RequestId::Number),
            Value::String(text) => Some(RequestId::String(text.clone())),
            _ => None,
        }
    }

    /// The id as the wire speaks it.
    #[must_use]
    pub fn value(&self) -> Value {
        match self {
            RequestId::Number(number) => json!(number),
            RequestId::String(text) => json!(text),
        }
    }
}

impl std::fmt::Display for RequestId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RequestId::Number(number) => write!(f, "{number}"),
            RequestId::String(text) => write!(f, "{text}"),
        }
    }
}

/// The error body of a refused request.
#[derive(Debug, Clone, PartialEq)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    pub data: Option<Value>,
}

impl RpcError {
    fn from_value(value: &Value) -> RpcError {
        RpcError {
            code: value.get("code").and_then(Value::as_i64).unwrap_or(0),
            message: value
                .get("message")
                .and_then(Value::as_str)
                .filter(|message| !message.is_empty())
                .unwrap_or("Codex refused the request")
                .to_owned(),
            data: value.get("data").cloned(),
        }
    }
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

/// Why a request got no answer.
#[derive(Debug, Clone, PartialEq)]
pub enum RpcFailure {
    /// The server answered with an error.
    Refused(RpcError),
    /// The host is no longer running, or the answer never came before it stopped.
    Closed(String),
    /// The answer did not arrive in time. The request may still be running.
    Timeout(RequestId),
}

impl std::fmt::Display for RpcFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RpcFailure::Refused(error) => write!(f, "{error}"),
            RpcFailure::Closed(reason) => write!(f, "Codex is no longer running: {reason}"),
            RpcFailure::Timeout(id) => write!(
                f,
                "Codex did not answer request {id} in time; whether it ran is not known"
            ),
        }
    }
}

impl std::error::Error for RpcFailure {}

/// One parsed server line.
#[derive(Debug, Clone)]
pub enum ServerMessage {
    Response {
        id: RequestId,
        result: Result<Value, RpcError>,
    },
    Notification {
        method: String,
        params: Value,
    },
    Request {
        id: RequestId,
        method: String,
        params: Value,
    },
}

/// Reads one line into the shape it has, `None` for something this client has no
/// use for.
#[must_use]
pub fn classify(value: &Value) -> Option<ServerMessage> {
    let method = value.get("method").and_then(Value::as_str);
    let id = value.get("id").and_then(RequestId::from_value);
    match (method, id) {
        (Some(method), Some(id)) => Some(ServerMessage::Request {
            id,
            method: method.to_owned(),
            params: value.get("params").cloned().unwrap_or(Value::Null),
        }),
        (Some(method), None) => Some(ServerMessage::Notification {
            method: method.to_owned(),
            params: value.get("params").cloned().unwrap_or(Value::Null),
        }),
        (None, Some(id)) => {
            let result = match value.get("error") {
                Some(error) if !error.is_null() => Err(RpcError::from_value(error)),
                _ => Ok(value.get("result").cloned().unwrap_or(Value::Null)),
            };
            Some(ServerMessage::Response { id, result })
        }
        (None, None) => None,
    }
}

/// The thread a message is about, when it names one. Approvals on a loaded thread
/// carry `threadId`; the legacy approval methods call the same thing
/// `conversationId`.
#[must_use]
pub fn thread_of(params: &Value) -> Option<&str> {
    params
        .get("threadId")
        .and_then(Value::as_str)
        .or_else(|| params.get("conversationId").and_then(Value::as_str))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_with_an_id_and_no_method_is_an_answer() {
        let value = json!({ "id": 4, "result": { "ok": true } });
        match classify(&value).expect("a message") {
            ServerMessage::Response { id, result } => {
                assert_eq!(id, RequestId::Number(4));
                assert_eq!(result.expect("an answer"), json!({ "ok": true }));
            }
            other => panic!("wrong shape: {other:?}"),
        }
    }

    #[test]
    fn an_error_body_is_an_error_answer() {
        let value = json!({
            "id": "abc",
            "error": { "code": -32601, "message": "no such method" }
        });
        match classify(&value).expect("a message") {
            ServerMessage::Response { id, result } => {
                assert_eq!(id, RequestId::String("abc".to_owned()));
                let error = result.expect_err("refused");
                assert_eq!(error.code, -32601);
                assert_eq!(error.message, "no such method");
            }
            other => panic!("wrong shape: {other:?}"),
        }
    }

    #[test]
    fn a_method_without_an_id_is_a_notification() {
        let value = json!({ "method": "turn/started", "params": { "threadId": "t1" } });
        match classify(&value).expect("a message") {
            ServerMessage::Notification { method, params } => {
                assert_eq!(method, "turn/started");
                assert_eq!(params["threadId"], json!("t1"));
            }
            other => panic!("wrong shape: {other:?}"),
        }
    }

    #[test]
    fn a_method_with_an_id_is_a_request_for_an_answer() {
        let value = json!({
            "id": 9,
            "method": "item/commandExecution/requestApproval",
            "params": { "threadId": "t1", "itemId": "i1" }
        });
        match classify(&value).expect("a message") {
            ServerMessage::Request { id, method, params } => {
                assert_eq!(id, RequestId::Number(9));
                assert_eq!(method, "item/commandExecution/requestApproval");
                assert_eq!(params["itemId"], json!("i1"));
            }
            other => panic!("wrong shape: {other:?}"),
        }
    }

    #[test]
    fn a_legacy_approval_names_its_thread_as_a_conversation() {
        assert_eq!(thread_of(&json!({ "conversationId": "c1" })), Some("c1"));
        assert_eq!(thread_of(&json!({ "threadId": "t1" })), Some("t1"));
        assert_eq!(thread_of(&json!({})), None);
    }
}
