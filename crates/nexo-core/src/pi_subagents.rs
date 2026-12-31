//! Pi subagent normalization for extension-backed delegation tools (e.g. `pi-subagents`).
//!
//! Pi's core RPC stream already speaks the projector's native vocabulary, including
//! `tool_execution_update` with `partialResult: { content, details }`. Extensions
//! such as `pi-subagents` run `Agent` / `Task` / `subagent` calls whose `details`
//! carry `{ agentId, status: "background" | "running" | ..., type, description }`
//! and persist lifecycle updates in `subagents:record` custom entries. This small
//! stateful translator normalizes those records into the shared `details.subagent`
//! shape so Pi subagents get the same transcript card and live dock as every other
//! agent, while leaving every other Pi record untouched.

use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Debug, Clone)]
struct PiSubagent {
    id: Option<String>,
    role: String,
    kind: Option<String>,
    model: Option<String>,
    status: String,
    prompt: Option<String>,
    background: bool,
}

impl PiSubagent {
    fn to_value(&self) -> Value {
        let mut map = serde_json::Map::new();
        if let Some(id) = &self.id
            && !id.is_empty()
        {
            map.insert("id".to_owned(), json!(id));
        }
        map.insert("role".to_owned(), json!(self.role));
        if let Some(kind) = &self.kind
            && !kind.is_empty()
        {
            map.insert("kind".to_owned(), json!(kind));
        }
        if let Some(model) = &self.model
            && !model.is_empty()
        {
            map.insert("model".to_owned(), json!(model));
        }
        map.insert("status".to_owned(), json!(self.status));
        if self.background {
            map.insert("background".to_owned(), json!(true));
        }
        if let Some(prompt) = &self.prompt
            && !prompt.is_empty()
        {
            map.insert("prompt".to_owned(), json!(prompt));
        }
        Value::Object(map)
    }
}

#[derive(Default)]
pub struct PiTranslator {
    by_call: HashMap<String, PiSubagent>,
    call_by_agent: HashMap<String, String>,
}

fn non_empty<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn is_subagent_tool(name: &str, args: &Value) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "agent" | "task" | "subagent" | "spawn_agent" | "delegate_task"
    ) || (non_empty(args, "subagent_type").is_some() && non_empty(args, "prompt").is_some())
}

fn normalize_status(raw: &str) -> &'static str {
    match raw {
        "background" | "queued" | "pending" | "running" | "in_progress" => "running",
        "completed" | "done" | "success" => "completed",
        "failed" | "error" => "failed",
        "cancelled" | "aborted" | "killed" | "stopped" => "cancelled",
        _ => "running",
    }
}

fn first_line(text: &str) -> String {
    let line = text.lines().next().unwrap_or(text).trim();
    crate::projection::raw::clip(line, 80)
}

fn insert_subagent(slot: &mut Value, subagent: Value) {
    match slot {
        Value::Object(map) => {
            map.insert("subagent".to_owned(), subagent);
        }
        _ => *slot = json!({ "subagent": subagent }),
    }
}

impl PiTranslator {
    pub fn translate(&mut self, mut record: Value) -> Vec<Value> {
        let Some(kind) = record.get("type").and_then(Value::as_str) else {
            return vec![record];
        };
        match kind {
            "tool_execution_start" => {
                self.handle_tool_start(&mut record);
                vec![record]
            }
            "tool_execution_update" => {
                self.handle_tool_update(&mut record);
                vec![record]
            }
            "tool_execution_end" => {
                self.handle_tool_end(&mut record);
                vec![record]
            }
            "custom" => {
                if record.get("customType").and_then(Value::as_str) == Some("subagents:record")
                    && let Some(data) = record.get("data")
                {
                    return self.handle_record_update(data);
                }
                vec![record]
            }
            "entry_appended" => {
                if let Some(entry) = record.get("entry")
                    && entry.get("type").and_then(Value::as_str) == Some("custom")
                    && entry.get("customType").and_then(Value::as_str) == Some("subagents:record")
                    && let Some(data) = entry.get("data")
                {
                    let mut out = vec![record.clone()];
                    out.extend(self.handle_record_update(data));
                    return out;
                }
                vec![record]
            }
            _ => vec![record],
        }
    }

    fn handle_tool_start(&mut self, record: &mut Value) {
        let Some(call_id) = non_empty(record, "toolCallId").map(str::to_owned) else {
            return;
        };
        let Some(tool_name) = non_empty(record, "toolName") else {
            return;
        };
        let args = record.get("args").unwrap_or(&Value::Null);
        if !is_subagent_tool(tool_name, args) {
            return;
        }
        let prompt = non_empty(args, "prompt")
            .or_else(|| non_empty(args, "task"))
            .map(str::to_owned);
        let role = non_empty(args, "description")
            .or_else(|| non_empty(args, "name"))
            .or(prompt.as_deref())
            .map(first_line)
            .unwrap_or_else(|| "Subagent".to_owned());
        let kind = non_empty(args, "subagent_type")
            .or_else(|| non_empty(args, "agent"))
            .or_else(|| non_empty(args, "type"))
            .map(str::to_owned);
        let model = non_empty(args, "model").map(str::to_owned);
        let background = args
            .get("run_in_background")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let id = non_empty(args, "resume").map(str::to_owned);
        let subagent = PiSubagent {
            id: id.clone(),
            role,
            kind,
            model,
            status: "running".to_owned(),
            prompt,
            background,
        };
        if let Some(agent_id) = id {
            self.call_by_agent.insert(agent_id, call_id.clone());
        }
        let value = subagent.to_value();
        self.by_call.insert(call_id, subagent);
        if let Some(object) = record.as_object_mut() {
            let slot = object.entry("details").or_insert(Value::Null);
            insert_subagent(slot, value);
        }
    }

    fn apply_details(&mut self, call_id: &str, details: &Value, is_end: bool, failed: bool) -> Option<Value> {
        let entry = self.by_call.get_mut(call_id)?;
        if let Some(agent_id) = non_empty(details, "agentId").or_else(|| non_empty(details, "id")) {
            entry.id = Some(agent_id.to_owned());
            self.call_by_agent
                .insert(agent_id.to_owned(), call_id.to_owned());
        }
        if let Some(description) = non_empty(details, "description") {
            entry.role = first_line(description);
        }
        if let Some(kind) = non_empty(details, "type").or_else(|| non_empty(details, "agent")) {
            entry.kind = Some(kind.to_owned());
        }
        if let Some(model) = non_empty(details, "model") {
            entry.model = Some(model.to_owned());
        }
        if let Some(raw_status) = non_empty(details, "status") {
            if raw_status == "background" {
                entry.background = true;
            }
            entry.status = normalize_status(raw_status).to_owned();
        } else if is_end {
            entry.status = if failed {
                "failed".to_owned()
            } else {
                "completed".to_owned()
            };
        }
        Some(entry.to_value())
    }

    fn handle_tool_update(&mut self, record: &mut Value) {
        let Some(call_id) = non_empty(record, "toolCallId").map(str::to_owned) else {
            return;
        };
        if !self.by_call.contains_key(&call_id) {
            return;
        }
        let incoming = record
            .pointer("/partialResult/details")
            .or_else(|| record.get("details"))
            .cloned()
            .unwrap_or(Value::Null);
        let Some(value) = self.apply_details(&call_id, &incoming, false, false) else {
            return;
        };
        if let Some(partial) = record
            .get_mut("partialResult")
            .and_then(Value::as_object_mut)
        {
            let slot = partial.entry("details").or_insert(Value::Null);
            insert_subagent(slot, value);
        } else if let Some(object) = record.as_object_mut() {
            let slot = object.entry("details").or_insert(Value::Null);
            insert_subagent(slot, value);
        }
    }

    fn handle_tool_end(&mut self, record: &mut Value) {
        let Some(call_id) = non_empty(record, "toolCallId").map(str::to_owned) else {
            return;
        };
        if !self.by_call.contains_key(&call_id) {
            return;
        }
        let failed = record
            .get("isError")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let incoming = record
            .pointer("/result/details")
            .cloned()
            .unwrap_or(Value::Null);
        let Some(value) = self.apply_details(&call_id, &incoming, true, failed) else {
            return;
        };
        if let Some(result) = record.get_mut("result").and_then(Value::as_object_mut) {
            let slot = result.entry("details").or_insert(Value::Null);
            insert_subagent(slot, value);
        } else if let Some(object) = record.as_object_mut() {
            object.insert("result".to_owned(), json!({ "details": { "subagent": value } }));
        }
    }

    fn handle_record_update(&mut self, data: &Value) -> Vec<Value> {
        let Some(agent_id) = non_empty(data, "id") else {
            return Vec::new();
        };
        let Some(call_id) = self.call_by_agent.get(agent_id).cloned() else {
            return Vec::new();
        };
        let Some(value) = self.apply_details(&call_id, data, false, false) else {
            return Vec::new();
        };
        vec![json!({
            "type": "tool_execution_update",
            "toolCallId": call_id,
            "details": { "subagent": value },
        })]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_pi_subagent_stays_running_until_record_settles() {
        let mut translator = PiTranslator::default();
        let started = translator.translate(json!({
            "type": "tool_execution_start",
            "toolCallId": "pi-agent-1",
            "toolName": "Agent",
            "args": {
                "description": "Audit tests",
                "subagent_type": "Explore",
                "prompt": "Find flaky tests",
                "run_in_background": true,
            },
        }));
        assert_eq!(
            started[0]["details"]["subagent"]["role"],
            json!("Audit tests")
        );
        assert_eq!(
            started[0]["details"]["subagent"]["kind"],
            json!("Explore")
        );
        assert_eq!(
            started[0]["details"]["subagent"]["background"],
            json!(true)
        );

        let ended = translator.translate(json!({
            "type": "tool_execution_end",
            "toolCallId": "pi-agent-1",
            "isError": false,
            "result": {
                "content": [{ "type": "text", "text": "Agent started in background" }],
                "details": { "agentId": "sub-99", "status": "background" },
            },
        }));
        assert_eq!(
            ended[0]["result"]["details"]["subagent"]["id"],
            json!("sub-99")
        );
        assert_eq!(
            ended[0]["result"]["details"]["subagent"]["status"],
            json!("running")
        );

        let settled = translator.translate(json!({
            "type": "custom",
            "customType": "subagents:record",
            "data": { "id": "sub-99", "status": "completed", "type": "Explore" },
        }));
        assert_eq!(settled.len(), 1);
        assert_eq!(settled[0]["type"], json!("tool_execution_update"));
        assert_eq!(settled[0]["toolCallId"], json!("pi-agent-1"));
        assert_eq!(
            settled[0]["details"]["subagent"]["status"],
            json!("completed")
        );
    }

    #[test]
    fn non_subagent_pi_records_pass_through_unchanged() {
        let mut translator = PiTranslator::default();
        let bash = json!({
            "type": "tool_execution_start",
            "toolCallId": "b-1",
            "toolName": "bash",
            "args": { "command": "ls" },
        });
        assert_eq!(translator.translate(bash.clone()), vec![bash]);
    }
}
