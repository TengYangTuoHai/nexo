//! JSON payload field extractors and common parsing helpers for commands.

use crate::error::ServiceError;
use nexo_proto::entities::{AgentKind, PromptImage};
use nexo_proto::pages::PageRequest;
use serde_json::{Value, json};

/// A credential reference the way a host names one: an upper-case environment-
/// variable-shaped word. Anything else is a settings bug, not a key.
pub(super) fn credential_reference(payload: &Value) -> Result<String, ServiceError> {
    let reference = str_field(payload, "reference")?;
    let valid = reference
        .chars()
        .all(|character| {
            character.is_ascii_uppercase() || character.is_ascii_digit() || character == '_'
        })
        && reference
            .chars()
            .next()
            .is_some_and(|first| first.is_ascii_uppercase());
    if !valid {
        return Err(ServiceError::BadRequest(format!(
            "{reference} is not a credential reference; a host names them like environment variables"
        )));
    }
    Ok(reference)
}

pub(super) fn thread_id_of(payload: &Value) -> Option<String> {
    payload
        .get("threadId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

pub(crate) fn thread_of(payload: &Value) -> Result<String, ServiceError> {
    thread_id_of(payload)
        .ok_or_else(|| ServiceError::BadRequest("the request names no thread".to_owned()))
}

pub(crate) fn str_field(payload: &Value, key: &str) -> Result<String, ServiceError> {
    payload
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned)
        .ok_or_else(|| ServiceError::BadRequest(format!("the request carries no {key}")))
}

/// The prompt a send, steer or follow-up request carries. Pi's own limit is checked
/// by the caller that has a thread to refuse; this only rejects an empty one, which
/// would otherwise reach Pi as a turn with nothing in it.
pub(crate) fn prompt_of(payload: &Value) -> Result<String, ServiceError> {
    let text = str_field(payload, "text")?;
    if text.trim().is_empty() {
        return Err(ServiceError::BadRequest(
            "there is nothing to send; enter a message first".to_owned(),
        ));
    }
    Ok(text)
}

/// The composition a request asks a fresh harness session to be built from.
///
/// It is only an instruction for the call that opens the session: once the host has
/// composed one, its log carries the preset and later starts pass none. A word
/// this build knows nothing about is the host's to refuse, not this function's to
/// filter — the roster is the host's.
pub(crate) fn agent_preset_of(payload: &Value) -> Option<String> {
    payload
        .get("agentPreset")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|preset| !preset.is_empty())
        .map(str::to_owned)
}

/// Which agent a request asks a new thread to run.
///
/// Absent means Pi: every client written before the field existed was creating Pi
/// threads, and a client that leaves it out is asking for the same thing. A word
/// this build does not know is refused rather than defaulted, because starting the
/// wrong agent would write a transcript nobody can resume.
pub(crate) fn agent_field(payload: &Value) -> Result<AgentKind, ServiceError> {
    match payload.get("agent") {
        None | Some(Value::Null) => Ok(AgentKind::Pi),
        Some(value) => {
            let word = value.as_str().ok_or_else(|| {
                ServiceError::BadRequest("agent has to be a name, or null for pi".to_owned())
            })?;
            AgentKind::from_stored(word).ok_or_else(|| {
                ServiceError::BadRequest(format!("this daemon has no agent called {word}"))
            })
        }
    }
}

/// The RPC record that sends a prompt to Pi, with the images it carries.
pub(crate) fn prompt_record(kind: &str, text: &str, images: &[PromptImage]) -> Value {
    let mut record = json!({ "type": kind, "message": text });
    if !images.is_empty() {
        record["images"] = Value::Array(
            images
                .iter()
                .map(|image| {
                    json!({
                        "type": "image",
                        "data": image.data,
                        "mimeType": image.mime_type,
                    })
                })
                .collect(),
        );
    }
    record
}

/// A string that may legitimately be empty, unlike [`str_field`]. Answering an
/// `input` with nothing is an answer, not a malformed request.
pub(super) fn payload_string(payload: &Value, key: &str) -> Option<String> {
    payload.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// A list of strings a request has to carry. An empty list is a real answer: it
/// asks for an empty queue.
pub(crate) fn string_list(payload: &Value, key: &str) -> Result<Vec<String>, ServiceError> {
    payload
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| {
                    item.as_str().map(str::to_owned).ok_or_else(|| {
                        ServiceError::BadRequest(format!("{key} has to be a list of strings"))
                    })
                })
                .collect()
        })
        .unwrap_or_else(|| {
            Err(ServiceError::BadRequest(format!(
                "the request carries no {key} list"
            )))
        })
}

/// A flag that may be left out, meaning false.
pub(super) fn boolean_field(payload: &Value, key: &str) -> Option<bool> {
    payload.get(key).and_then(Value::as_bool)
}

pub(super) fn page_request(payload: &Value) -> PageRequest {
    PageRequest {
        cursor: payload
            .get("cursor")
            .and_then(Value::as_str)
            .map(str::to_owned),
        limit: payload
            .get("limit")
            .and_then(Value::as_u64)
            .and_then(|value| u32::try_from(value).ok()),
        max_bytes: payload
            .get("maxBytes")
            .and_then(Value::as_u64)
            .and_then(|value| u32::try_from(value).ok()),
    }
}

pub(crate) fn pi_text(answer: &Value) -> String {
    answer
        .get("error")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .unwrap_or("Pi refused the request")
        .to_owned()
}

/// What Pi did with a prompt: `"handled"`, `"queued"` or `"started"`.
pub(crate) fn disposition_of(answer: &Value) -> Option<&str> {
    answer
        .get("data")
        .and_then(|data| data.get("disposition"))
        .and_then(Value::as_str)
}
