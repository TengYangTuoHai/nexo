//! Stopping a child process: the one rule every agent's teardown follows.
//!
//! The caller closes the child's input first — every agent here exits on that, and it
//! is the one teardown that works when this daemon dies without running any code — and
//! this signals the process group at once for an agent that does not. The group
//! matters because an agent's own children (a shell tool call, a subagent) belong to
//! the same one.
//!
//! The wait is bounded, and there is only one of them: a stop with no deadline is how
//! a wedged agent ends up holding the daemon's runtime table forever, and "it always
//! exits" is a property of the current builds rather than of the protocol. `SIGTERM`
//! rather than a wait for the pipe is what keeps a stop at milliseconds instead of the
//! full grace — an agent that ignores its input, as the fake one in the tests does, is
//! otherwise a two-second stop every time.

use std::io::{self, Read};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

/// How long a child gets after `SIGTERM` before it is killed.
pub const STOP_GRACE: Duration = Duration::from_secs(2);

pub(crate) struct Captured {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub truncated: bool,
}

pub(crate) fn capture(
    command: &mut Command,
    limit: usize,
    deadline: Instant,
    drain: bool,
) -> io::Result<Captured> {
    capture_with_input(command, limit, deadline, drain, None)
}

pub(crate) fn capture_with_input(
    command: &mut Command,
    limit: usize,
    deadline: Instant,
    drain: bool,
    input: Option<Vec<u8>>,
) -> io::Result<Captured> {
    let timeout = || io::Error::new(io::ErrorKind::TimedOut, "the command timed out");
    if Instant::now() >= deadline {
        return Err(timeout());
    }
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    crate::platform::track_child(&child);
    let input_writer = input.map(|input| {
        use std::io::Write;
        let mut stdin = child.stdin.take().expect("stdin is piped");
        std::thread::spawn(move || stdin.write_all(&input))
    });
    let stdout = child.stdout.take().expect("stdout is piped");
    let stderr = child.stderr.take().expect("stderr is piped");
    let output = std::thread::spawn(move || read_bounded(stdout, limit, drain));
    let errors = std::thread::spawn(move || read_bounded(stderr, 4096, true));
    let status = loop {
        let status = if output.is_finished() && errors.is_finished() {
            child.try_wait()
        } else {
            Ok(None)
        };
        match status {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(4)),
            result => {
                signal(&mut child, Signal::Kill);
                let _ = child.wait();
                return Err(result.err().unwrap_or_else(timeout));
            }
        }
    };
    let (stdout, truncated) = output
        .join()
        .map_err(|_| io::Error::other("stdout reader stopped"))??;
    let (stderr, _) = errors
        .join()
        .map_err(|_| io::Error::other("stderr reader stopped"))??;
    if let Some(writer) = input_writer {
        let written = writer.join().map_err(|_| io::Error::other("stdin writer stopped"))?;
        if status.success() {
            written?;
        }
    }
    crate::platform::release_child(child.id());
    Ok(Captured {
        status,
        stdout,
        stderr,
        truncated,
    })
}

fn read_bounded(mut stream: impl Read, limit: usize, drain: bool) -> io::Result<(Vec<u8>, bool)> {
    let mut bytes = Vec::new();
    stream
        .by_ref()
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    let truncated = bytes.len() > limit;
    bytes.truncate(limit);
    if truncated && drain {
        io::copy(&mut stream, &mut io::sink())?;
    }
    Ok((bytes, truncated))
}

/// Stops the child and reaps it.
pub fn stop(child: &mut Child) {
    // A child that has already gone needs no signal.
    if matches!(child.try_wait(), Ok(Some(_))) {
        crate::platform::release_child(child.id());
        return;
    }
    signal(child, Signal::Term);
    if wait_for_exit(child, STOP_GRACE) {
        crate::platform::release_child(child.id());
        return;
    }
    signal(child, Signal::Kill);
    let _ = child.wait();
    crate::platform::release_child(child.id());
}

/// Attaches a freshly spawned child to the process-tree cleanup its teardown uses.
///
/// Unix already got that from `process_group(0)` at spawn; Windows gets it from a
/// Job Object here, right after the process exists.
pub fn track_child(child: &Child) {
    crate::platform::track_child(child);
}

/// Polls for the child's exit until `grace` runs out. `true` when it is gone.
fn wait_for_exit(child: &mut Child, grace: Duration) -> bool {
    let deadline = Instant::now() + grace;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => return false,
        }
    }
}

/// The two signals a stop escalates through.
#[derive(Clone, Copy)]
enum Signal {
    Term,
    Kill,
}

#[cfg(unix)]
fn signal(child: &mut Child, signal: Signal) {
    let signal = match signal {
        Signal::Term => libc::SIGTERM,
        Signal::Kill => libc::SIGKILL,
    };
    unsafe {
        // The negative pid signals the group the agent was started in, which takes
        // the children of a tool call with it.
        libc::kill(-(child.id() as i32), signal);
    }
}

#[cfg(not(unix))]
fn signal(child: &mut Child, _signal: Signal) {
    // Windows has no SIGTERM/SIGKILL channel to a detached tree: terminate the
    // Job Object the child was attached to, which takes its descendants with it.
    crate::platform::terminate_tree(child);
}
