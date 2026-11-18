use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageSearchHit {
    pub thread_id: String,
    pub message_id: String,
    pub title: String,
    pub project: String,
    pub at_ms: Option<i64>,
    pub snippet: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMessage {
    pub role: String,
    pub body: String,
    pub at_ms: Option<i64>,
    pub truncated: bool,
}
