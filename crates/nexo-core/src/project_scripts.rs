use nexo_proto::project_scripts::ScriptResult;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MAX_SCRIPTS_RUNNING: usize = 4;
const OUTPUT_BYTES: usize = 32 * 1024;
pub const SCRIPT_TIMEOUT: Duration = Duration::from_secs(90);

#[derive(Clone, Default)]
pub struct ScriptRunner {
    running: Arc<Mutex<HashSet<PathBuf>>>,
}

struct Running<'a> {
    runner: &'a ScriptRunner,
    path: PathBuf,
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.runner
            .running
            .lock()
            .expect("script table")
            .remove(&self.path);
    }
}

impl ScriptRunner {
    pub fn run(&self, checkout: &Path, command: &str, path: &str) -> Result<ScriptResult, String> {
        let checkout = checkout
            .canonicalize()
            .map_err(|error| format!("Checkout is unavailable: {error}"))?;
        let running = {
            let mut active = self.running.lock().expect("script table");
            if active.contains(&checkout) {
                return Err("A project script is already running in this checkout.".into());
            }
            if active.len() >= MAX_SCRIPTS_RUNNING {
                return Err("This environment is already running four project scripts.".into());
            }
            active.insert(checkout.clone());
            Running {
                runner: self,
                path: checkout,
            }
        };
        let mut shell = shell_command(command);
        shell.current_dir(&running.path).env("PATH", path);
        let capture = crate::process::capture(
            &mut shell,
            OUTPUT_BYTES,
            Instant::now() + SCRIPT_TIMEOUT,
            true,
        )
        .map_err(|error| format!("Project script could not finish: {error}"))?;
        Ok(ScriptResult {
            exit_code: capture.status.code(),
            output: String::from_utf8_lossy(&capture.stdout).into_owned(),
            truncated: capture.truncated,
        })
    }
}

#[cfg(unix)]
fn shell_command(command: &str) -> Command {
    let mut shell = Command::new("/bin/sh");
    shell.arg("-c").arg(format!("exec 2>&1\n{command}"));
    shell
}

#[cfg(windows)]
fn shell_command(command: &str) -> Command {
    let program = std::env::var_os("COMSPEC").unwrap_or_else(|| "cmd.exe".into());
    let mut shell = Command::new(program);
    shell
        .args(["/D", "/C"])
        .arg(format!("{command} 2>&1"));
    shell
}

pub struct WorktreeInit {
    pub script: nexo_proto::project_scripts::ProjectScript,
    pub path: String,
    pub runner: ScriptRunner,
}
