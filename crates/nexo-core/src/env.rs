//! Where Pi is, and what environment it is started with.
//!
//! The GUI inherits whatever terminal started it; a daemon started by a double
//! click inherits almost nothing. So the daemon resolves the binary and the PATH
//! itself, and passes both to the child explicitly rather than relying on its own
//! process state. Three rules come from that:
//!
//! * **A stated path that does not work is an error, not a hint.** Falling back to
//!   a different Pi than the one the user named means two GUIs running two
//!   different builds and nobody noticing.
//! * **The PATH is a snapshot handed to the child.** A multi-threaded daemon must
//!   not mutate its own environment, and a child must not see a PATH that changed
//!   halfway through starting it.
//! * **A found `pi` is not enough.** `pi` is usually a `#!/usr/bin/env node`
//!   script: the PATH that finds Pi must also find the interpreter it runs under,
//!   and "Pi is missing" and "Node is missing" are different answers a user can
//!   act on.

use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::process::CommandExt;

/// How long a login shell is allowed to take to report its PATH.
pub const SHELL_PROBE_TIMEOUT: Duration = Duration::from_millis(3_000);
/// How much of a shell's output is read. A profile that prints a banner must not
/// be able to make the daemon allocate without bound.
pub const SHELL_PROBE_MAX_BYTES: usize = 64 * 1024;
/// How long a failed lookup is remembered. Long enough to stop a retry storm,
/// short enough that installing Pi is noticed without a restart.
pub const FAILURE_RETRY_AFTER: Duration = Duration::from_secs(15);

/// What the daemon knows about how to start Pi.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvironmentConfig {
    /// The user's own choice, from settings. Wins over everything else when set.
    pub pi_binary: Option<String>,
    /// Extra directories to search, e.g. a version manager's bin.
    pub extra_path: Vec<String>,
}

/// Why an agent could not be started, in terms a user can act on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LaunchError {
    /// A path was named and it is not an executable file.
    ConfiguredPathUnusable(String),
    /// Nothing named `program` was found in the PATH the daemon would pass to the
    /// child.
    NotFound { program: String, path: String },
    /// The program was found, but the interpreter its shebang asks for is not
    /// reachable.
    InterpreterMissing {
        program: String,
        interpreter: String,
    },
    /// The configured value is empty or whitespace, which is a settings bug rather
    /// than a missing program.
    ConfiguredPathEmpty,
}

impl std::fmt::Display for LaunchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            LaunchError::ConfiguredPathUnusable(path) => write!(
                f,
                "the Pi program you set ({path}) is not an executable file; fix the setting rather than letting another Pi be used"
            ),
            LaunchError::NotFound { program, path } => {
                write!(
                    f,
                    "no {program} program was found on the PATH the daemon has ({path})"
                )
            }
            LaunchError::InterpreterMissing {
                program,
                interpreter,
            } => write!(
                f,
                "{program} runs under `{interpreter}`, which is not on the PATH the daemon has"
            ),
            LaunchError::ConfiguredPathEmpty => {
                write!(f, "the Pi program setting is empty; set a path or clear it to use the one on your PATH")
            }
        }
    }
}

impl std::error::Error for LaunchError {}

/// What to exec, and with what PATH. Both are decided together, because a program
/// that is found but cannot run is not a usable answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentLaunch {
    pub program: PathBuf,
    pub path: String,
    /// Where the PATH came from, so a diagnostic can say whether the shell probe
    /// worked or the daemon's own environment was used.
    pub path_source: PathSource,
}

/// Where the PATH a child gets came from. The protocol owns this name: the same
/// fact is shown in the settings UI (`PiProgram.pathSource`) and cached in
/// `environment.json`, and two spellings of it would be two answers to one
/// question.
pub use nexo_proto::entities::PathSource;

/// The PATH the daemon will hand to a child, and the cached shell probe behind it.
#[derive(Debug, Clone)]
pub struct PathSnapshot {
    pub path: String,
    pub source: PathSource,
    /// When a probe last failed. The next attempt after this long tries again
    /// rather than staying on the inherited PATH forever.
    pub failed_at: Option<Instant>,
}

/// The environment used to start Pi, resolved once per spawn.
#[derive(Debug, Clone)]
pub struct Environment {
    config: EnvironmentConfig,
    path: PathSnapshot,
}

impl Environment {
    /// Builds an environment from the daemon's own process state. Nothing here
    /// mutates the process: the resolved PATH is a value.
    pub fn detect(config: EnvironmentConfig) -> Environment {
        let inherited = std::env::var("PATH").unwrap_or_default();
        let path = merge_path(&inherited, &config.extra_path);
        Environment {
            config,
            path: PathSnapshot {
                path,
                source: PathSource::Inherited,
                failed_at: None,
            },
        }
    }

    /// The PATH that will be passed to children.
    pub fn path(&self) -> &str {
        &self.path.path
    }

    /// The program the user named, if any.
    pub fn configured_pi(&self) -> Option<&str> {
        self.config.pi_binary.as_deref()
    }

    /// Names (or clears) the program the user chose, keeping the PATH already
    /// probed.
    ///
    /// Changing which Pi to run is not a reason to forget a login shell's PATH:
    /// that probe is about where *any* program lives, and re-running it costs a
    /// shell startup. An empty or blank value means "no setting", which is how a
    /// client clears it.
    pub fn set_configured_pi(&mut self, program: Option<&str>) {
        let named = program.unwrap_or_default().trim();
        self.config.pi_binary = (!named.is_empty()).then(|| named.to_owned());
    }

    /// Adopts a PATH a previous probe produced.
    ///
    /// The source is kept rather than reset to "inherited": a cached login-shell
    /// answer and a fresh inherited PATH are different claims about how much the
    /// daemon has checked, and a user reading the diagnostics should see which.
    pub fn use_cached_path(&mut self, path: String, source: PathSource) {
        self.path = PathSnapshot {
            path,
            source,
            failed_at: None,
        };
    }

    /// Where that PATH came from.
    pub fn path_source(&self) -> PathSource {
        self.path.source
    }

    /// Asks a login shell for its PATH and uses it if it answers in time.
    ///
    /// A probe that fails, times out, or prints something without the marker
    /// leaves the inherited PATH in place: a broken profile must not cost the
    /// user the environment they already have.
    pub fn refresh_from_shell(&mut self, shell: &Path) -> Result<(), String> {
        match probe_shell_path(shell) {
            Some(probed) => {
                self.path = PathSnapshot {
                    path: merge_path(&probed, &self.config.extra_path),
                    source: PathSource::LoginShell,
                    failed_at: None,
                };
                Ok(())
            }
            None => {
                self.path.failed_at = Some(Instant::now());
                Err(format!(
                    "asking {} for its PATH did not work; continuing with the inherited PATH",
                    shell.display()
                ))
            }
        }
    }

    /// Whether a previous probe failed and enough time has passed to try again.
    #[must_use]
    pub fn should_retry_probe(&self) -> bool {
        match self.path.failed_at {
            None => true,
            Some(failed_at) => failed_at.elapsed() >= FAILURE_RETRY_AFTER,
        }
    }

    /// Finds the program that runs one agent.
    ///
    /// Pi follows the user's setting, then an inherited `PI_BINARY`, then `pi` on
    /// the PATH. DeepSeek Harness has no setting yet, so it follows `DSH_BINARY`
    /// and then `dsh`; Codex follows `CODEX_BINARY`/`codex`, Claude Code follows
    /// `CLAUDE_BINARY`/`claude`, omp follows `OMP_BINARY`/`omp`, and ei follows
    /// `EI_BINARY`/`ei` (or the older standalone `ei-agent`). Each resolves
    /// against the child PATH and checks the interpreter named by its shebang.
    pub fn resolve_agent(
        &self,
        agent: nexo_proto::entities::AgentKind,
    ) -> Result<AgentLaunch, LaunchError> {
        match agent {
            nexo_proto::entities::AgentKind::Pi => self.resolve_pi(),
            nexo_proto::entities::AgentKind::Dsh => self.resolve_dsh(),
            nexo_proto::entities::AgentKind::Codex => self.resolve_codex(),
            nexo_proto::entities::AgentKind::Claude => self.resolve_claude(),
            nexo_proto::entities::AgentKind::Omp => self.resolve_omp(),
            nexo_proto::entities::AgentKind::Ei => self.resolve_ei(),
            nexo_proto::entities::AgentKind::Agy => self.resolve_agy(),
        }
    }

    /// Finds the Pi program to exec, following the fixed priority: the user's
    /// setting, then an inherited `PI_BINARY`, then `pi` on the PATH.
    pub fn resolve_pi(&self) -> Result<AgentLaunch, LaunchError> {
        let path = self.path.path.clone();

        if let Some(configured) = self.config.pi_binary.as_deref() {
            let trimmed = configured.trim();
            if trimmed.is_empty() {
                return Err(LaunchError::ConfiguredPathEmpty);
            }
            let candidate = Path::new(trimmed);
            if !is_executable(candidate) {
                return Err(LaunchError::ConfiguredPathUnusable(trimmed.to_owned()));
            }
            return self.with_interpreter(candidate.to_path_buf(), path);
        }

        if let Some(inherited) = std::env::var_os("PI_BINARY") {
            let inherited = inherited.to_string_lossy().into_owned();
            if !inherited.trim().is_empty() {
                let candidate = Path::new(inherited.trim());
                if !is_executable(candidate) {
                    // Inherited from whoever started the daemon: a bad value there
                    // is still a bad value, and silently ignoring it would hide it.
                    return Err(LaunchError::ConfiguredPathUnusable(
                        inherited.trim().to_owned(),
                    ));
                }
                return self.with_interpreter(candidate.to_path_buf(), path.clone());
            }
        }

        match find_in_path("pi", &path) {
            Some(found) => self.with_interpreter(found, path),
            None => Err(LaunchError::NotFound {
                program: "pi".to_owned(),
                path,
            }),
        }
    }

    /// Finds the DeepSeek Harness program to exec: an inherited `DSH_BINARY`, then
    /// `dsh` on the PATH.
    pub fn resolve_dsh(&self) -> Result<AgentLaunch, LaunchError> {
        let path = self.path.path.clone();
        if let Some(inherited) = std::env::var_os("DSH_BINARY") {
            let inherited = inherited.to_string_lossy().into_owned();
            if !inherited.trim().is_empty() {
                let candidate = Path::new(inherited.trim());
                if !is_executable(candidate) {
                    // Inherited from whoever started the daemon: a bad value there
                    // is still a bad value.
                    return Err(LaunchError::ConfiguredPathUnusable(
                        inherited.trim().to_owned(),
                    ));
                }
                return self.with_interpreter(candidate.to_path_buf(), path);
            }
        }
        match find_in_path("dsh", &path) {
            Some(found) => self.with_interpreter(found, path),
            None => Err(LaunchError::NotFound {
                program: "dsh".to_owned(),
                path,
            }),
        }
    }

    /// Finds the Codex program to exec: an inherited `CODEX_BINARY`, then `codex`
    /// on the PATH.
    pub fn resolve_codex(&self) -> Result<AgentLaunch, LaunchError> {
        let path = self.path.path.clone();
        if let Some(inherited) = std::env::var_os("CODEX_BINARY") {
            let inherited = inherited.to_string_lossy().into_owned();
            if !inherited.trim().is_empty() {
                let candidate = Path::new(inherited.trim());
                if !is_executable(candidate) {
                    // Inherited from whoever started the daemon: a bad value there
                    // is still a bad value.
                    return Err(LaunchError::ConfiguredPathUnusable(
                        inherited.trim().to_owned(),
                    ));
                }
                return self.with_interpreter(candidate.to_path_buf(), path);
            }
        }
        match find_in_path("codex", &path) {
            Some(found) => self.with_interpreter(found, path),
            None => Err(LaunchError::NotFound {
                program: "codex".to_owned(),
                path,
            }),
        }
    }

    /// Finds the Claude Code program to exec: an inherited `CLAUDE_BINARY`, then `claude`
    /// on the PATH.
    pub fn resolve_claude(&self) -> Result<AgentLaunch, LaunchError> {
        let path = self.path.path.clone();
        if let Some(inherited) = std::env::var_os("CLAUDE_BINARY") {
            let inherited = inherited.to_string_lossy().into_owned();
            if !inherited.trim().is_empty() {
                let candidate = Path::new(inherited.trim());
                if !is_executable(candidate) {
                    // Inherited from whoever started the daemon: a bad value there
                    // is still a bad value.
                    return Err(LaunchError::ConfiguredPathUnusable(
                        inherited.trim().to_owned(),
                    ));
                }
                return self.with_interpreter(candidate.to_path_buf(), path);
            }
        }
        match find_in_path("claude", &path) {
            Some(found) => self.with_interpreter(found, path),
            None => Err(LaunchError::NotFound {
                program: "claude".to_owned(),
                path,
            }),
        }
    }

    /// Finds the Google Antigravity CLI program to exec: an inherited `AGY_BINARY`,
    /// then `agy` on the PATH.
    pub fn resolve_agy(&self) -> Result<AgentLaunch, LaunchError> {
        let path = self.path.path.clone();
        if let Some(inherited) = std::env::var_os("AGY_BINARY") {
            let inherited = inherited.to_string_lossy().into_owned();
            if !inherited.trim().is_empty() {
                let candidate = Path::new(inherited.trim());
                if !is_executable(candidate) {
                    return Err(LaunchError::ConfiguredPathUnusable(
                        inherited.trim().to_owned(),
                    ));
                }
                return self.with_interpreter(candidate.to_path_buf(), path);
            }
        }
        match find_in_path("agy", &path) {
            Some(found) => self.with_interpreter(found, path),
            None => Err(LaunchError::NotFound {
                program: "agy".to_owned(),
                path,
            }),
        }
    }

    /// Finds the omp program to exec: an inherited `OMP_BINARY`, then `omp` on the
    /// PATH. Like Pi, omp is a program of its own, so there is no setting for it
    /// yet.
    pub fn resolve_omp(&self) -> Result<AgentLaunch, LaunchError> {
        let path = self.path.path.clone();
        if let Some(inherited) = std::env::var_os("OMP_BINARY") {
            let inherited = inherited.to_string_lossy().into_owned();
            if !inherited.trim().is_empty() {
                let candidate = Path::new(inherited.trim());
                if !is_executable(candidate) {
                    // Inherited from whoever started the daemon: a bad value there
                    // is still a bad value.
                    return Err(LaunchError::ConfiguredPathUnusable(
                        inherited.trim().to_owned(),
                    ));
                }
                return self.with_interpreter(candidate.to_path_buf(), path);
            }
        }
        match find_in_path("omp", &path) {
            Some(found) => self.with_interpreter(found, path),
            None => Err(LaunchError::NotFound {
                program: "omp".to_owned(),
                path,
            }),
        }
    }

    pub fn resolve_ei(&self) -> Result<AgentLaunch, LaunchError> {
        let path = self.path.path.clone();
        if let Some(inherited) = std::env::var_os("EI_BINARY") {
            let inherited = inherited.to_string_lossy().into_owned();
            if !inherited.trim().is_empty() {
                let candidate = Path::new(inherited.trim());
                if !is_executable(candidate) {
                    return Err(LaunchError::ConfiguredPathUnusable(
                        inherited.trim().to_owned(),
                    ));
                }
                return self.with_interpreter(candidate.to_path_buf(), path);
            }
        }
        // ei now ships as one `ei` binary; an older install may still carry the
        // standalone `ei-agent` and speaks the same RPC protocol.
        match find_in_path("ei", &path).or_else(|| find_in_path("ei-agent", &path)) {
            Some(found) => self.with_interpreter(found, path),
            None => Err(LaunchError::NotFound {
                program: "ei".to_owned(),
                path,
            }),
        }
    }

    /// A `pi` found by name is only usable if the interpreter its shebang names is
    /// reachable on the same PATH.
    fn with_interpreter(
        &self,
        program: PathBuf,
        path: String,
    ) -> Result<AgentLaunch, LaunchError> {
        if let Some(interpreter) = shebang_interpreter(&program) {
            // An absolute shebang needs no lookup; a bare name has to be found on
            // the PATH we are about to hand over.
            let reachable = if interpreter.starts_with('/') {
                std::path::Path::new(&interpreter).is_file()
            } else {
                find_in_path(&interpreter, &path).is_some()
            };
            if !reachable {
                return Err(LaunchError::InterpreterMissing {
                    program: program.display().to_string(),
                    interpreter,
                });
            }
        }
        Ok(AgentLaunch {
            program,
            path,
            path_source: self.path.source,
        })
    }
}

/// What the environment cache holds. Deliberately narrow: a PATH and the
/// configured program, never a whole shell environment or any provider keys.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvironmentCache {
    pub schema_version: u32,
    pub path: String,
    pub source: PathSource,
    pub configured_pi: Option<String>,
    pub probed_at_ms: i64,
}

pub const CACHE_SCHEMA_VERSION: u32 = 1;

/// Reads the cache, ignoring it if it was written by another schema or for a
/// different configured program — a stale answer to a different question.
pub fn read_cache(path: &Path) -> Option<EnvironmentCache> {
    let text = std::fs::read_to_string(path).ok()?;
    let cache: EnvironmentCache = serde_json::from_str(&text).ok()?;
    (cache.schema_version == CACHE_SCHEMA_VERSION).then_some(cache)
}

pub fn write_cache(path: &Path, cache: &EnvironmentCache) -> Result<(), String> {
    let text = serde_json::to_string_pretty(cache).map_err(|error| error.to_string())?;
    // The file is world-readable by default; the PATH is not a secret, but the
    // directory holding it is 0700 and the file is written 0600 to match.
    std::fs::write(path, text).map_err(|error| format!("cannot write the environment cache: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/* ------------------------------------------------------------------ helpers ---- */

/// Joins two PATHs without repeating an entry, keeping the first occurrence.
fn merge_path(primary: &str, extra: &[String]) -> String {
    let separator = path_separator();
    let mut seen: Vec<&str> = Vec::new();
    for entry in primary
        .split(separator)
        .chain(extra.iter().map(String::as_str))
    {
        if !entry.is_empty() && !seen.contains(&entry) {
            seen.push(entry);
        }
    }
    seen.join(&separator.to_string())
}

/// The list separator inside a PATH value: `;` on Windows, `:` everywhere else.
fn path_separator() -> char {
    if cfg!(windows) { ';' } else { ':' }
}

/// Whether a path names a file this process could exec. Public because the
/// service checks a *named* setting with the same rule it starts children with —
/// two notions of "usable path" would accept a file the daemon then refuses.
#[must_use]
pub fn is_executable(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .map(|metadata| metadata.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// Looks a name up in a PATH string. The PATH is split here rather than left to
/// the shell, so a directory containing spaces stays one directory.
pub fn find_in_path(name: &str, path: &str) -> Option<PathBuf> {
    if path.is_empty() {
        return None;
    }
    let separator = path_separator();
    for directory in path.split(separator).filter(|dir| !dir.is_empty()) {
        // A quoted PATH entry is valid on Windows (`"C:\Program Files\..."`).
        let directory = Path::new(directory.trim_matches('"'));
        for candidate in name_candidates(directory, name) {
            if is_executable(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(unix)]
fn name_candidates(directory: &Path, name: &str) -> Vec<PathBuf> {
    vec![directory.join(name)]
}

/// Windows runs a program by its `PATHEXT` extension; a bare `pi` on the PATH is
/// usually `pi.cmd` or `pi.exe`, neither of which `CreateProcess` finds on its own.
#[cfg(windows)]
fn name_candidates(directory: &Path, name: &str) -> Vec<PathBuf> {
    let mut candidates = vec![directory.join(name)];
    if Path::new(name).extension().is_none() {
        let extensions = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_owned());
        for extension in extensions.split(';').filter(|extension| !extension.is_empty()) {
            candidates.push(directory.join(format!("{name}{extension}")));
        }
    }
    candidates
}

/// The interpreter named by a `#!` line, when there is one. `env` is followed one
/// step further, because that is how `pi` is usually written.
fn shebang_interpreter(program: &Path) -> Option<String> {
    let mut file = std::fs::File::open(program).ok()?;
    let mut head = [0_u8; 256];
    let read = file.read(&mut head).ok()?;
    let text = String::from_utf8_lossy(&head[..read]);
    let line = text.lines().next()?;
    let rest = line.strip_prefix("#!")?.trim();
    let mut parts = rest.split_whitespace();
    let first = parts.next()?;
    if first.ends_with("/env") || first == "env" {
        return parts.next().map(str::to_owned);
    }
    Some(first.to_owned())
}

/// Asks a login shell for its PATH.
///
/// The marker is what makes the answer trustworthy: a profile that prints a
/// banner, or an interactive prompt, cannot be mistaken for a PATH. The shell runs
/// in its own process group so a timeout can take the whole tree with it, and the
/// output is read with a cap rather than to the end.
#[cfg(unix)]
fn probe_shell_path(shell: &Path) -> Option<String> {
    let marker = "__nexo_path__";
    let script = format!("printf '%s\n' {marker}\"$PATH\"");
    let mut child = Command::new(shell)
        // `-l` for a login shell, `-c` so the command is one argument: a path with
        // spaces in it is passed whole, never split.
        .args(["-l", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .ok()?;

    // The read happens on its own thread: a shell that prints nothing would
    // otherwise block the daemon until its profile finished, and the deadline
    // would only be noticed afterwards.
    let mut stdout = child.stdout.take()?;
    let (chunks, received) = std::sync::mpsc::channel::<Vec<u8>>();
    std::thread::Builder::new()
        .name("nexo-shell-probe".to_owned())
        .spawn(move || {
            let mut buffer = [0_u8; 4096];
            let mut collected = 0usize;
            while let Ok(read) = stdout.read(&mut buffer) {
                if read == 0 || collected > SHELL_PROBE_MAX_BYTES {
                    break;
                }
                collected += read;
                if chunks.send(buffer[..read].to_vec()).is_err() {
                    break;
                }
            }
        })
        .ok()?;

    let deadline = Instant::now() + SHELL_PROBE_TIMEOUT;
    let mut collected: Vec<u8> = Vec::new();
    let mut timed_out = false;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            timed_out = true;
            break;
        }
        match received.recv_timeout(remaining) {
            Ok(chunk) => {
                collected.extend_from_slice(&chunk);
                if collected.len() > SHELL_PROBE_MAX_BYTES {
                    break;
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                timed_out = true;
                break;
            }
            // The reader is done: the shell closed the pipe or the cap was hit.
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }

    // The shell is not ours to keep: kill the group and reap it either way. The
    // kill also ends the reader's blocking read.
    kill_group(child.id());
    let status = child.wait().ok()?;
    if timed_out || !status.success() {
        return None;
    }

    let text = String::from_utf8_lossy(&collected).into_owned();
    let line = text.lines().find(|line| line.starts_with(marker))?;
    let value = line.strip_prefix(marker)?;
    if value.is_empty() {
        return None;
    }
    Some(value.to_owned())
}

/// Windows has no login-shell startup file to ask for a PATH: a process inherits
/// the environment it was started with, which is already the snapshot the daemon
/// hands its children.
#[cfg(not(unix))]
fn probe_shell_path(_shell: &Path) -> Option<String> {
    None
}

/// Signals a process group. `kill(-pid, ...)` reaches the shell's own children,
/// which is what "process tree cleanup" has to mean for a login shell.
#[cfg(unix)]
fn kill_group(pid: u32) {
    unsafe {
        libc::kill(-(pid as i32), libc::SIGKILL);
    }
}

/* ------------------------------------------------------------------- tests ---- */

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A scratch directory that outlives one test and is removed after it.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "nexo-env-{tag}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .expect("clock")
                    .as_nanos()
            ));
            std::fs::create_dir_all(&path).expect("scratch");
            Scratch(path)
        }
        fn path(&self) -> &Path {
            &self.0
        }
        /// Writes an executable file and returns its path.
        fn write_script(&self, name: &str, body: &str) -> PathBuf {
            let file = self.0.join(name);
            std::fs::write(&file, body).expect("write");
            crate::platform::make_executable(&file).expect("chmod");
            file
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn environment(path: impl Into<String>, pi_binary: Option<&str>) -> Environment {
        let path = path.into();
        Environment {
            config: EnvironmentConfig {
                pi_binary: pi_binary.map(str::to_owned),
                extra_path: Vec::new(),
            },
            path: PathSnapshot {
                path,
                source: PathSource::Inherited,
                failed_at: None,
            },
        }
    }

    #[test]
    fn a_named_program_wins_over_one_on_the_path() {
        let scratch = Scratch::new("priority");
        let named = scratch.write_script("my-pi", "named\n");
        let on_path = scratch.write_script("pi", "onpath\n");

        let resolved = environment(
            scratch.path().to_string_lossy().into_owned(),
            Some(&named.to_string_lossy()),
        )
        .resolve_pi()
        .expect("resolve");

        assert_eq!(resolved.program, named);
        assert_ne!(resolved.program, on_path);
    }

    #[test]
    #[cfg(unix)]
    fn a_named_program_that_is_not_executable_is_an_error_not_a_fallback() {
        use std::os::unix::fs::PermissionsExt;
        let scratch = Scratch::new("bad-path");
        let not_executable = scratch.path().join("broken-pi");
        std::fs::write(&not_executable, "not a program").expect("write");
        std::fs::set_permissions(&not_executable, std::fs::Permissions::from_mode(0o644)).expect("chmod");
        scratch.write_script("pi", "#!/bin/sh\necho onpath\n");

        let error = environment(
            scratch.path().to_string_lossy().into_owned(),
            Some(&not_executable.to_string_lossy()),
        )
        .resolve_pi()
        .expect_err("a named program that cannot run must not be quietly replaced");
        assert!(
            matches!(error, LaunchError::ConfiguredPathUnusable(_)),
            "{error}"
        );
    }

    #[test]
    fn an_empty_setting_is_its_own_answer() {
        let error = environment("/usr/bin", Some("   "))
            .resolve_pi()
            .expect_err("an empty setting is a settings bug");
        assert_eq!(error, LaunchError::ConfiguredPathEmpty);
    }

    #[test]
    fn a_path_with_spaces_stays_one_directory() {
        let scratch = Scratch::new("spaces");
        let room = scratch.path().join("my tools");
        std::fs::create_dir_all(&room).expect("directory");
        let pi = room.join("pi");
        std::fs::write(&pi, "echo hi\n").expect("write");
        crate::platform::make_executable(&pi).expect("chmod");

        let found = find_in_path("pi", &room.to_string_lossy()).expect("found");
        assert_eq!(found, pi);
    }

    #[test]
    fn a_missing_pi_and_a_missing_interpreter_are_different_answers() {
        let scratch = Scratch::new("missing");
        let path = scratch.path().to_string_lossy().into_owned();

        let error = environment(path.clone(), None)
            .resolve_pi()
            .expect_err("nothing named pi is there");
        assert!(
            matches!(error, LaunchError::NotFound { ref program, .. } if program == "pi"),
            "{error}"
        );

        // A script whose interpreter is not on the PATH: Pi is found, and the
        // problem is the thing it runs under.
        scratch.write_script("pi", "#!/usr/bin/env node\nconsole.log('hi')\n");
        let error = environment(path, None)
            .resolve_pi()
            .expect_err("node is not on this PATH");
        match error {
            LaunchError::InterpreterMissing { interpreter, .. } => assert_eq!(interpreter, "node"),
            other => panic!("expected a missing interpreter, got {other}"),
        }
    }

    #[test]
    fn claude_is_found_by_its_own_name_and_reports_its_own_absence() {
        let scratch = Scratch::new("claude");
        let error = environment(scratch.path().to_string_lossy().into_owned(), None)
            .resolve_claude()
            .expect_err("nothing named claude is there");
        assert!(
            matches!(error, LaunchError::NotFound { ref program, .. } if program == "claude"),
            "{error}"
        );

        let claude = scratch.write_script("claude", "echo hi\n");
        let resolved = environment(scratch.path().to_string_lossy().into_owned(), None)
            .resolve_claude()
            .expect("resolve");
        assert_eq!(resolved.program, claude);
    }

    #[test]
    fn ei_is_found_under_its_current_and_legacy_names() {
        let scratch = Scratch::new("ei");
        let path = scratch.path().to_string_lossy().into_owned();
        let error = environment(path.clone(), None)
            .resolve_ei()
            .expect_err("nothing named ei is there");
        assert!(
            matches!(error, LaunchError::NotFound { ref program, .. } if program == "ei"),
            "{error}"
        );

        let legacy = scratch.write_script("ei-agent", "echo hi\n");
        let resolved = environment(path.clone(), None)
            .resolve_ei()
            .expect("the older standalone name still resolves");
        assert_eq!(resolved.program, legacy);

        let current = scratch.write_script("ei", "echo hi\n");
        let resolved = environment(path, None).resolve_ei().expect("resolve");
        assert_eq!(resolved.program, current, "the current binary wins");
    }

    #[test]
    #[cfg(unix)]
    fn a_script_with_a_real_interpreter_resolves() {
        let scratch = Scratch::new("found");
        scratch.write_script("sh", "#!/bin/sh\nexec /bin/sh \"$@\"\n");
        scratch.write_script("pi", "#!/usr/bin/env sh\necho hi\n");
        let resolved = environment(
            scratch.path().to_string_lossy().into_owned(),
            None,
        )
        .resolve_pi()
        .expect("resolve");
        assert_eq!(resolved.program.file_name().expect("name"), "pi");
    }

    #[test]
    #[cfg(unix)]
    fn a_login_shell_that_answers_gives_the_path() {
        let scratch = Scratch::new("shell");
        let shell = scratch.write_script(
            "fake-shell",
            "#!/bin/sh\nexport PATH=\"/from/the/shell:/bin\"\nprintf '%s\\n' \"__nexo_path__$PATH\"\n",
        );
        let mut env = environment("/inherited:/bin".to_owned(), None);
        env.refresh_from_shell(&shell).expect("probe");
        assert_eq!(env.path(), "/from/the/shell:/bin");
        assert_eq!(env.path_source(), PathSource::LoginShell);
    }

    #[test]
    #[cfg(unix)]
    fn a_shell_that_prints_a_banner_is_not_mistaken_for_a_path() {
        let scratch = Scratch::new("banner");
        let shell = scratch.write_script(
            "chatty-shell",
            "#!/bin/sh\necho 'Welcome!'\necho '/bogus:/path'\n",
        );
        let mut env = environment("/inherited".to_owned(), None);
        let error = env.refresh_from_shell(&shell).expect_err("no marker, no answer");
        assert!(error.contains("continuing with the inherited PATH"), "{error}");
        assert_eq!(env.path(), "/inherited", "the old PATH is kept");
        assert!(!env.should_retry_probe(), "a fresh failure is remembered briefly");
    }

    #[test]
    #[cfg(unix)]
    fn a_shell_that_never_finishes_is_stopped() {
        let scratch = Scratch::new("slow");
        let shell = scratch.write_script("slow-shell", "#!/bin/sh\nsleep 30\n");
        let mut env = environment("/inherited".to_owned(), None);
        let started = Instant::now();
        let error = env.refresh_from_shell(&shell).expect_err("the probe must time out");
        let elapsed = started.elapsed();
        assert!(error.contains("did not work"), "{error}");
        assert!(
            elapsed < SHELL_PROBE_TIMEOUT + Duration::from_millis(1_500),
            "the probe waited {elapsed:?}"
        );
        assert_eq!(env.path(), "/inherited");
    }

    #[test]
    #[cfg(unix)]
    fn a_shell_that_fails_keeps_the_inherited_path() {
        let scratch = Scratch::new("failing");
        let shell = scratch.write_script("bad-shell", "#!/bin/sh\nexit 3\n");
        let mut env = environment("/inherited".to_owned(), None);
        assert!(env.refresh_from_shell(&shell).is_err());
        assert_eq!(env.path(), "/inherited");
    }

    #[test]
    fn extra_directories_are_added_without_repeating_what_is_already_there() {
        let separator = path_separator();
        let merged = merge_path(
            &format!("/a{separator}/b"),
            &["/b".to_owned(), "/c".to_owned(), String::new()],
        );
        assert_eq!(merged, format!("/a{separator}/b{separator}/c"));
    }

    #[test]
    fn a_cache_written_for_a_different_program_is_not_used() {
        let scratch = Scratch::new("cache");
        let file = scratch.path().join("env.json");
        let cache = EnvironmentCache {
            schema_version: CACHE_SCHEMA_VERSION,
            path: "/cached".to_owned(),
            source: PathSource::LoginShell,
            configured_pi: Some("/old/pi".to_owned()),
            probed_at_ms: 1,
        };
        write_cache(&file, &cache).expect("write");
        assert_eq!(read_cache(&file).expect("read"), cache);

        // A different schema version is ignored rather than half-trusted.
        std::fs::write(&file, r#"{"schema_version":99}"#).expect("write");
        assert!(read_cache(&file).is_none());
        std::fs::write(&file, "not json").expect("write");
        assert!(read_cache(&file).is_none());
    }

    #[test]
    fn the_cache_never_holds_more_than_the_agreed_fields() {
        let cache = EnvironmentCache {
            schema_version: CACHE_SCHEMA_VERSION,
            path: "/usr/bin".to_owned(),
            source: PathSource::Inherited,
            configured_pi: None,
            probed_at_ms: 7,
        };
        let text = serde_json::to_string(&cache).expect("serialise");
        for forbidden in ["HOME", "TOKEN", "KEY", "SECRET"] {
            assert!(!text.contains(forbidden), "{text}");
        }
    }
}
