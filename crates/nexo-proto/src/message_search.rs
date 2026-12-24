use serde::Serialize;
use ts_rs::TS;

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct MessageSearchHit {
    pub thread_id: String,
    pub message_id: String,
    pub title: String,
    pub project: String,
    #[ts(type = "number | null")]
    pub at_ms: Option<i64>,
    pub snippet: String,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct SearchMessage {
    pub role: String,
    pub body: String,
    #[ts(type = "number | null")]
    pub at_ms: Option<i64>,
    pub truncated: bool,
}
