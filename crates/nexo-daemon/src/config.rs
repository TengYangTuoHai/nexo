//! Startup configuration for the daemon.
//!
//! The loopback port is fixed by default so a tool outside the window — a
//! terminal given the state directory, an operator's script, a test that knows
//! the port — can name the daemon without reading its descriptor first. It is
//! configurable because two state directories on one machine (the person's own
//! and a test's, or two installs) cannot share one port.
//!
//! Precedence is `--port`, then `NEXO_PORT`, then `config.json` in the state
//! directory, then the default. Port `0` is an explicit request for an
//! OS-assigned port, never a fallback: a fixed port that is taken must fail
//! loudly so a client never reaches an unrelated service on the port it expects.

use serde::Deserialize;
use std::fs;
use std::path::Path;

/// The loopback port the daemon listens on unless configuration names another.
pub const DEFAULT_PORT: u16 = 47821;
/// Environment variable naming the loopback port.
pub const PORT_ENV: &str = "NEXO_PORT";
/// File in the state directory holding persistent startup configuration.
pub const CONFIG_FILE: &str = "config.json";

#[derive(Debug, Default, Deserialize)]
struct FileConfig {
    #[serde(default)]
    port: Option<u16>,
}

/// Chooses the loopback port from the command line, environment and state
/// directory config, in that order of precedence.
pub fn resolve_port(
    cli: Option<&str>,
    env: Option<&str>,
    state_dir: &Path,
) -> Result<u16, String> {
    if let Some(value) = cli {
        return parse_port(value, "--port");
    }
    if let Some(value) = env.map(str::trim).filter(|value| !value.is_empty()) {
        return parse_port(value, PORT_ENV);
    }
    if let Some(port) = read_config_port(state_dir)? {
        return Ok(port);
    }
    Ok(DEFAULT_PORT)
}

fn parse_port(value: &str, origin: &str) -> Result<u16, String> {
    let trimmed = value.trim();
    trimmed
        .parse::<u16>()
        .map_err(|_| format!("{origin} {trimmed:?} is not a port (expected 0-65535)"))
}

fn read_config_port(state_dir: &Path) -> Result<Option<u16>, String> {
    let path = state_dir.join(CONFIG_FILE);
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("could not read {}: {error}", path.display())),
    };
    let config: FileConfig = serde_json::from_str(&text)
        .map_err(|error| format!("{} is not valid daemon config: {error}", path.display()))?;
    Ok(config.port)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDir(std::path::PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "nexo-config-{tag}-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .expect("clock")
                    .as_nanos()
            ));
            fs::create_dir_all(&path).expect("temp dir");
            TempDir(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn the_default_port_is_fixed_when_nothing_configures_one() {
        let dir = TempDir::new("default");
        assert_eq!(resolve_port(None, None, dir.path()).unwrap(), DEFAULT_PORT);
    }

    #[test]
    fn command_line_and_environment_outrank_the_config_file() {
        let dir = TempDir::new("precedence");
        fs::write(dir.path().join(CONFIG_FILE), r#"{"port": 41000}"#).unwrap();
        assert_eq!(resolve_port(None, None, dir.path()).unwrap(), 41000);
        assert_eq!(resolve_port(None, Some("0"), dir.path()).unwrap(), 0);
        assert_eq!(resolve_port(None, Some(" "), dir.path()).unwrap(), 41000);
        assert_eq!(
            resolve_port(Some("42000"), Some("43000"), dir.path()).unwrap(),
            42000
        );
    }

    #[test]
    fn bad_configuration_is_an_error_not_a_silent_default() {
        let dir = TempDir::new("bad");
        assert!(resolve_port(Some("70000"), None, dir.path()).is_err());
        assert!(resolve_port(None, Some("abc"), dir.path()).is_err());
        fs::write(dir.path().join(CONFIG_FILE), r#"{"port": "47821"}"#).unwrap();
        let error = resolve_port(None, None, dir.path()).unwrap_err();
        assert!(error.contains(CONFIG_FILE), "{error}");
        fs::write(dir.path().join(CONFIG_FILE), "{").unwrap();
        assert!(resolve_port(None, None, dir.path()).is_err());
    }
}
