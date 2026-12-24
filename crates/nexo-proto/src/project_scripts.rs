use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct ProjectScripts {
    pub revision: u32,
    pub scripts: Vec<ProjectScript>,
    pub setup: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ProjectScript {
    pub name: String,
    pub command: String,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct ScriptResult {
    pub exit_code: Option<i32>,
    pub output: String,
    pub truncated: bool,
}
