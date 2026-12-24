//! Reading Pi's RPC records without assuming what they contain.
//!
//! Pi's own shapes are looser than nexo's types: a message body is a list of
//! blocks *or* one plain string, a tool result is a string, a list of blocks, or
//! whatever an extension's tool returned, and a model object carries more fields
//! than nexo keeps. Every reader here returns the empty value rather than failing,
//! because one unreadable field must not drop the record it came in — the current
//! client learned that the hard way when a plain-string body threw and lost a whole
//! batch (`src/threads.ts`).
//!
//! Nothing in this module decides what a record *means*; that is `projection`'s
//! job. These are the shapes.

use nexo_proto::entities::Model;
use serde_json::Value;

/// A message's text: blocks joined, or the string Pi sent instead of blocks.
pub fn content_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(text)) => text.clone(),
        // A body is its blocks run together: Pi splits a reply into blocks for
        // structure, not for line breaks.
        Some(Value::Array(blocks)) => blocks
            .iter()
            .map(|block| content_text(Some(block)))
            .collect::<Vec<String>>()
            .join(""),
        Some(Value::Object(block)) => match block.get("type").and_then(Value::as_str) {
            Some("text") => block
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            // A thought, a call and a result are part of the row but not part of
            // what the model said; they are read by their own readers.
            Some("thinking") | Some("toolCall") | Some("toolResult") => String::new(),
            // A wrapper rather than a block: read through it.
            _ => block
                .get("content")
                .map_or_else(String::new, |inner| content_text(Some(inner))),
        },
        _ => String::new(),
    }
}

/// One tool call a message asked for, in source order.
#[derive(Debug, Clone, PartialEq)]
pub struct CallSpec {
    pub id: String,
    pub name: String,
    pub arguments: Option<Value>,
}

/// The calls a message asked for. A block with no name is not a call: it cannot
/// be shown as one, and guessing a name would invent a row the user never saw.
pub fn content_calls(content: Option<&Value>) -> Vec<CallSpec> {
    let Value::Array(blocks) = content.unwrap_or(&Value::Null) else {
        return Vec::new();
    };
    blocks
        .iter()
        .filter(|block| block.get("type").and_then(Value::as_str) == Some("toolCall"))
        .filter_map(|block| {
            let name = block.get("name").and_then(Value::as_str)?;
            Some(CallSpec {
                id: block
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                name: name.to_owned(),
                arguments: block.get("arguments").filter(|args| args.is_object()).cloned(),
            })
        })
        .collect()
}

/// What the model thought before it spoke, in source order, blank thoughts dropped.
pub fn content_thoughts(content: Option<&Value>) -> Vec<String> {
    let Value::Array(blocks) = content.unwrap_or(&Value::Null) else {
        return Vec::new();
    };
    blocks
        .iter()
        .filter(|block| block.get("type").and_then(Value::as_str) == Some("thinking"))
        .filter_map(|block| block.get("thinking").and_then(Value::as_str))
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
        .collect()
}

/// A tool's output as text. Pi wraps it as `{ "content": blocks }`; an extension's
/// tool can return a string, a list, or anything else, and the last case still has
/// to show *something* rather than a blank row.
pub fn result_text(result: Option<&Value>) -> String {
    match result {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(text)) => text.clone(),
        // A result body is a list of content blocks, the same shape a message body
        // uses — except that some of Pi's results wrap each block in its own
        // `content`. Two blocks are two parts of an output, so they keep a line
        // between them.
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| match item.get("content") {
                Some(content) => result_text(Some(content)),
                None => content_text(Some(item)),
            })
            .collect::<Vec<String>>()
            .join("\n"),
        Some(Value::Object(_)) => {
            let value = result.expect("matched above");
            if let Some(content) = value.get("content") {
                return content_text(Some(content));
            }
            serde_json::to_string(value).unwrap_or_default()
        }
        Some(other) => other.to_string(),
    }
}

/// Pi's `Model`, narrowed to what a row can show and aim at again. A model with no
/// provider or id cannot be selected, so it is not kept.
pub fn model_from_pi(raw: Option<&Value>) -> Option<Model> {
    let raw = raw?;
    let id = raw.get("id").and_then(Value::as_str)?;
    let provider = raw.get("provider").and_then(Value::as_str)?;
    let name = raw.get("name").and_then(Value::as_str).unwrap_or_default();
    Some(Model {
        provider: provider.to_owned(),
        id: id.to_owned(),
        name: if name.is_empty() { id.to_owned() } else { name.to_owned() },
    })
}

/// What a finished response generated and how long Pi measured it taking.
///
/// Pi stamps `durationMs` on the final message of a response it watched start,
/// and reports the response's own `usage.output`; together they are the rate the
/// row states. A zero on either side is not a rate — cached or legacy rows have
/// no clock — so it reads as unknown rather than as an infinite or zero speed.
pub fn response_timing(message: Option<&Value>) -> (Option<u64>, Option<u64>) {
    let message = message.unwrap_or(&Value::Null);
    let output = message
        .get("usage")
        .and_then(|usage| usage.get("output"))
        .and_then(Value::as_u64)
        .filter(|tokens| *tokens > 0);
    let duration = message
        .get("durationMs")
        .and_then(Value::as_f64)
        .filter(|ms| ms.is_finite() && *ms > 0.0)
        .map(|ms| ms.round() as u64)
        .filter(|ms| *ms > 0);
    (output, duration)
}

/// Keeps the start of a long text. Both a tool's output and a thought are only
/// ever read one at a time, and Pi hands the whole thing back when the thread is
/// read again, so a row holds the beginning rather than the bulk.
pub fn clip(text: &str, max_chars: usize) -> String {
    match text.char_indices().nth(max_chars) {
        None => text.to_owned(),
        Some((byte_idx, _)) => {
            let mut out = String::with_capacity(byte_idx + 4);
            out.push_str(&text[..byte_idx]);
            out.push_str("\n…");
            out
        }
    }
}

/// A title from a first prompt: one line, short enough to fit a row.
pub fn shorten_title(text: &str) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<&str>>().join(" ");
    let count = collapsed.chars().count();
    if count > 32 {
        let kept: String = collapsed.chars().take(32).collect();
        return format!("{kept}…");
    }
    if collapsed.is_empty() {
        "New thread".to_owned()
    } else {
        collapsed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_body_is_blocks_or_one_plain_string() {
        assert_eq!(
            content_text(Some(&json!("Review this repository"))),
            "Review this repository"
        );
        assert_eq!(
            content_text(Some(&json!([
                {"type": "text", "text": "One. "},
                {"type": "text", "text": "Two."},
                {"type": "thinking", "thinking": "not spoken"},
            ]))),
            "One. Two."
        );
        assert_eq!(content_text(None), "");
        assert_eq!(content_text(Some(&json!(null))), "");
    }

    #[test]
    fn calls_come_from_the_message_in_source_order() {
        let calls = content_calls(Some(&json!([
            {"type": "toolCall", "id": "c-2", "name": "bash", "arguments": {"command": "ls"}},
            {"type": "text", "text": "between"},
            {"type": "toolCall", "id": "c-1", "name": "read"},
        ])));
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].id, "c-2");
        assert_eq!(calls[0].arguments, Some(json!({"command": "ls"})));
        assert_eq!(calls[1].name, "read");
        assert_eq!(calls[1].arguments, None);
    }

    #[test]
    fn a_call_without_a_name_is_not_a_row() {
        assert!(content_calls(Some(&json!([{"type": "toolCall", "id": "c-1"}]))).is_empty());
        assert!(content_calls(Some(&json!("a string body"))).is_empty());
    }

    #[test]
    fn thoughts_are_trimmed_and_blanks_dropped() {
        assert_eq!(
            content_thoughts(Some(&json!([
                {"type": "thinking", "thinking": "  one  "},
                {"type": "thinking", "thinking": "   "},
                {"type": "thinking", "thinking": "two"},
            ]))),
            vec!["one", "two"]
        );
    }

    #[test]
    fn a_tool_result_survives_every_shape_pi_sends() {
        assert_eq!(result_text(Some(&json!("plain"))), "plain");
        assert_eq!(
            result_text(Some(&json!({"content": [{"type": "text", "text": "wrapped"}]}))),
            "wrapped"
        );
        // Two blocks are two parts of an output, so they keep a line between them.
        assert_eq!(
            result_text(Some(&json!([{"content": [{"type": "text", "text": "a"}]}, {"content": [{"type": "text", "text": "b"}]}]))),
            "a\nb"
        );
        assert_eq!(result_text(Some(&json!({"odd": 1}))), r#"{"odd":1}"#);
        assert_eq!(result_text(Some(&json!(null))), "");
        assert_eq!(result_text(Some(&json!(7))), "7");
    }

    #[test]
    fn a_model_needs_a_provider_and_an_id_to_be_useful() {
        assert_eq!(
            model_from_pi(Some(&json!({"id": "gpt", "provider": "codex", "name": "GPT"}))),
            Some(Model {
                provider: "codex".to_owned(),
                id: "gpt".to_owned(),
                name: "GPT".to_owned()
            })
        );
        assert_eq!(
            model_from_pi(Some(&json!({"id": "gpt", "provider": "codex"}))).unwrap().name,
            "gpt"
        );
        assert_eq!(model_from_pi(Some(&json!({"id": "gpt"}))), None);
        assert_eq!(model_from_pi(None), None);
    }

    #[test]
    fn a_response_rate_needs_both_a_count_and_a_clock() {
        assert_eq!(
            response_timing(Some(&json!({
                "usage": {"output": 154, "input": 13686},
                "durationMs": 5588,
            }))),
            (Some(154), Some(5588))
        );
        // Fractional clocks are rounded to the millisecond Pi displays.
        assert_eq!(
            response_timing(Some(&json!({"usage": {"output": 12}, "durationMs": 1000.6}))),
            (Some(12), Some(1001))
        );
        // A missing half, or a zero, is not a rate.
        assert_eq!(response_timing(Some(&json!({"usage": {"output": 12}}))), (Some(12), None));
        assert_eq!(response_timing(Some(&json!({"durationMs": 5588}))), (None, Some(5588)));
        assert_eq!(
            response_timing(Some(&json!({"usage": {"output": 0}, "durationMs": 0}))),
            (None, None)
        );
        assert_eq!(response_timing(None), (None, None));
    }

    #[test]
    fn clipping_counts_characters_not_bytes() {
        let clipped = clip("日本語のテキストです", 4);
        assert_eq!(clipped, "日本語の\n…");
        assert_eq!(clip("short", 10), "short");
    }

    #[test]
    fn a_title_collapses_whitespace_and_stays_short() {
        assert_eq!(shorten_title("Add  the\ndaemon\ntransport"), "Add the daemon transport");
        assert_eq!(shorten_title(""), "New thread");
        assert_eq!(shorten_title(&"x".repeat(40)).chars().count(), 33);
    }
}
