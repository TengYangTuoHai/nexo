//! Import the self-hosted relay configuration from the Alma desktop app on this
//! machine.
//!
//! Alma keeps `settings.mobileRelay` inside `app_settings.settings_data` of its
//! SQLite database (`chat_threads.db`). A self-hosted relay commonly protects
//! registration with a shared key (`RELAY_REGISTRATION_KEY`); the same key lets
//! this machine's Nexo daemon register on that relay with its own connect code.
//! Reading Alma's settings is only done on an explicit user action (the Import
//! button or `nexo-daemon relay import-alma`), never at startup; the key is
//! passed straight to the local daemon and is not returned to the script side.

use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// The relay fields read from Alma's settings.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AlmaRelaySettings {
    pub enabled: bool,
    pub server_url: String,
    pub registration_key: Option<String>,
}

/// Reads Alma's current relay settings from the standard app-data location for
/// this platform, or from `ALMA_DB_PATH` when set.
pub fn read_alma_relay_settings() -> Result<AlmaRelaySettings, String> {
    let candidates = alma_db_candidates();
    let mut last_error = String::from("no Alma database found on this computer");
    for path in candidates {
        if !path.is_file() {
            continue;
        }
        match read_from_db(&path) {
            Ok(Some(settings)) => return Ok(settings),
            Ok(None) => {
                last_error = format!("{} has no relay settings", path.display());
            }
            Err(error) => {
                last_error = format!("could not read {}: {error}", path.display());
            }
        }
    }
    Err(last_error)
}

/// Builds the local daemon's relay configure request from Alma's settings,
/// enabling the tunnel so the import takes effect at once.
pub fn relay_request_from_alma() -> Result<Value, String> {
    let settings = read_alma_relay_settings()?;
    let mut request = json!({
        "enabled": true,
        "serverUrl": settings.server_url,
    });
    if let Some(key) = settings.registration_key {
        request["registrationKey"] = Value::String(key);
    } else {
        // Clear any old key so it is not sent to the imported relay.
        request["registrationKey"] = Value::String(String::new());
    }
    let _ = settings.enabled;
    Ok(request)
}

fn alma_db_candidates() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(explicit) = std::env::var_os("ALMA_DB_PATH") {
        paths.push(PathBuf::from(explicit));
    }
    let Some(home) = home_dir() else {
        return paths;
    };
    #[cfg(target_os = "macos")]
    {
        paths.push(home.join("Library/Application Support/alma/chat_threads.db"));
        paths.push(home.join("Library/Application Support/Alma/chat_threads.db"));
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(config) = std::env::var_os("XDG_CONFIG_HOME") {
            paths.push(PathBuf::from(config).join("alma/chat_threads.db"));
        }
        paths.push(home.join(".config/alma/chat_threads.db"));
        paths.push(home.join(".config/Alma/chat_threads.db"));
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            paths.push(PathBuf::from(appdata).join("alma/chat_threads.db"));
        }
        paths.push(home.join("AppData/Roaming/alma/chat_threads.db"));
    }
    paths
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn read_from_db(path: &Path) -> Result<Option<AlmaRelaySettings>, String> {
    let connection = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| error.to_string())?;
    let mut statement = connection
        .prepare("SELECT settings_data FROM app_settings ORDER BY updated_at DESC LIMIT 1")
        .or_else(|_| connection.prepare("SELECT settings_data FROM app_settings LIMIT 1"))
        .map_err(|error| error.to_string())?;
    let row: Option<String> = statement
        .query_row([], |row| row.get(0))
        .map(Some)
        .or_else(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(other),
        })
        .map_err(|error| error.to_string())?;
    let Some(text) = row else {
        return Ok(None);
    };
    parse_settings(&text)
}

/// Parses one `settings_data` JSON document into the relay fields.
pub fn parse_settings(text: &str) -> Result<Option<AlmaRelaySettings>, String> {
    let document: Value =
        serde_json::from_str(text).map_err(|error| format!("settings are not JSON: {error}"))?;
    let Some(relay) = document.get("mobileRelay").and_then(Value::as_object) else {
        return Ok(None);
    };
    let Some(server_url) = relay
        .get("serverUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .map(|url| url.trim_end_matches('/'))
        .filter(|url| !url.is_empty())
    else {
        return Ok(None);
    };
    let registration_key = relay
        .get("registrationKey")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .map(str::to_owned);
    Ok(Some(AlmaRelaySettings {
        enabled: relay.get("enabled").and_then(Value::as_bool) == Some(true),
        server_url: server_url.to_owned(),
        registration_key,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_relay_fields_and_ignores_alma_e2e() {
        let settings = parse_settings(
            r#"{"mobileRelay":{"enabled":true,"serverUrl":"https://relay.example.com:40443/","e2eEncryption":true,"connectCode":"abc","registrationKey":"  key-123  "}}"#,
        )
        .expect("parse")
        .expect("relay present");
        assert_eq!(settings.server_url, "https://relay.example.com:40443");
        assert_eq!(settings.registration_key.as_deref(), Some("key-123"));
        assert!(settings.enabled);
    }

    #[test]
    fn a_settings_row_without_a_relay_is_not_an_error() {
        assert!(parse_settings("{}").expect("parse").is_none());
        assert!(parse_settings(r#"{"mobileRelay":{"enabled":true}}"#).expect("parse").is_none());
    }

    #[test]
    fn reads_a_sqlite_settings_row_when_present() {
        let scratch = tempfile::tempdir().expect("temp dir");
        let path = scratch.path().join("chat_threads.db");
        {
            let connection = rusqlite::Connection::open(&path).expect("open");
            connection
                .execute(
                    "CREATE TABLE app_settings (id TEXT PRIMARY KEY DEFAULT 'default', settings_data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
                    [],
                )
                .expect("schema");
            connection
                .execute(
                    "INSERT INTO app_settings (id, settings_data, created_at, updated_at) VALUES ('default', ?1, '2026-01-01', '2026-01-01')",
                    [r#"{"mobileRelay":{"enabled":true,"serverUrl":"https://relay.example.com","registrationKey":"k"}}"#],
                )
                .expect("insert");
        }
        let settings = read_from_db(&path).expect("read").expect("settings");
        assert_eq!(settings.server_url, "https://relay.example.com");
        assert_eq!(settings.registration_key.as_deref(), Some("k"));
    }
}
