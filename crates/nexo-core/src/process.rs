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

use std::io::{self, BufRead, Read};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex};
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
                crate::platform::release_child(child.id());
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

/// One result from [`read_bounded_line`].
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum BoundedLine {
    /// A line whose byte length (excluding the terminating `\n`) fit within `limit`.
    Line(Vec<u8>),
    /// A line longer than `limit` bytes; its bytes through `\n` (or EOF) were
    /// discarded without allocating past `limit`. Carries its byte length
    /// excluding the terminating `\n`.
    Oversize(usize),
    /// The reader reached EOF with no remaining bytes.
    Eof,
}

/// Reads one `\n`-delimited line without allocating past `limit` bytes.
///
/// A line longer than `limit` is discarded through its newline (or EOF) and
/// reported as [`BoundedLine::Oversize`] so callers can stay alive for later lines.
pub(crate) fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    limit: usize,
) -> io::Result<BoundedLine> {
    let mut line = Vec::new();
    let mut oversize: Option<usize> = None;
    loop {
        let available = loop {
            match reader.fill_buf() {
                Ok(buf) => break buf,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            }
        };
        if available.is_empty() {
            return Ok(match oversize {
                Some(len) => BoundedLine::Oversize(len),
                None if line.is_empty() => BoundedLine::Eof,
                None => BoundedLine::Line(line),
            });
        }
        if let Some(at) = available.iter().position(|byte| *byte == b'\n') {
            match oversize {
                Some(len) => {
                    reader.consume(at + 1);
                    return Ok(BoundedLine::Oversize(len.saturating_add(at)));
                }
                None if at > limit.saturating_sub(line.len()) => {
                    let total = line.len().saturating_add(at);
                    reader.consume(at + 1);
                    return Ok(BoundedLine::Oversize(total));
                }
                None => {
                    line.extend_from_slice(&available[..at]);
                    reader.consume(at + 1);
                    return Ok(BoundedLine::Line(line));
                }
            }
        }
        let read = available.len();
        match oversize {
            Some(ref mut len) => {
                *len = len.saturating_add(read);
                reader.consume(read);
            }
            None if read > limit.saturating_sub(line.len()) => {
                oversize = Some(line.len().saturating_add(read));
                line = Vec::new();
                reader.consume(read);
            }
            None => {
                line.extend_from_slice(available);
                reader.consume(read);
            }
        }
    }
}

/// Keeps the last `limit` bytes written to `stderr` for diagnostics.
pub(crate) fn drain_stderr(mut stderr: impl Read, tail: Arc<Mutex<Vec<u8>>>, limit: usize) {
    let mut buffer = [0_u8; 8 * 1024];
    loop {
        let read = match stderr.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        let mut tail = tail.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        tail.extend_from_slice(&buffer[..read]);
        let excess = tail.len().saturating_sub(limit);
        if excess > 0 {
            tail.drain(0..excess);
        }
    }
}

/// Waits for `handle` to finish, returning `false` if `timeout` elapses first.
///
/// Polls `is_finished()` rather than spawning a helper thread blocked on
/// `join()`, so a wedged reader does not leave an extra waiter thread behind.
pub fn join_within(handle: std::thread::JoinHandle<()>, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while !handle.is_finished() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return false;
        }
        std::thread::sleep(remaining.min(Duration::from_millis(5)));
    }
    let _ = handle.join();
    true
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn bounded_line_reads_normal_and_trailing_lines() {
        let mut reader = Cursor::new(b"{\"a\":1}\n{\"b\":2}".to_vec());
        assert_eq!(
            read_bounded_line(&mut reader, 1024).expect("first"),
            BoundedLine::Line(b"{\"a\":1}".to_vec())
        );
        assert_eq!(
            read_bounded_line(&mut reader, 1024).expect("second"),
            BoundedLine::Line(b"{\"b\":2}".to_vec())
        );
        assert_eq!(
            read_bounded_line(&mut reader, 1024).expect("eof"),
            BoundedLine::Eof
        );
    }

    #[test]
    fn bounded_line_reports_oversize_and_keeps_following_lines() {
        let mut input = vec![b'x'; 32];
        input.extend_from_slice(b"\n{\"ok\":1}\n");
        let mut reader = std::io::BufReader::with_capacity(5, Cursor::new(input));
        assert_eq!(
            read_bounded_line(&mut reader, 8).expect("oversize"),
            BoundedLine::Oversize(32)
        );
        assert_eq!(
            read_bounded_line(&mut reader, 8).expect("next"),
            BoundedLine::Line(b"{\"ok\":1}".to_vec())
        );
        assert_eq!(
            read_bounded_line(&mut reader, 8).expect("eof"),
            BoundedLine::Eof
        );

        let mut eof_only = std::io::BufReader::with_capacity(5, Cursor::new(vec![b'y'; 19]));
        assert_eq!(
            read_bounded_line(&mut eof_only, 8).expect("oversize eof"),
            BoundedLine::Oversize(19)
        );
        assert_eq!(
            read_bounded_line(&mut eof_only, 8).expect("eof"),
            BoundedLine::Eof
        );
    }

    #[test]
    fn bounded_line_and_drain_stderr_retry_eintr() {
        struct FlakyReader {
            interrupted: bool,
            inner: Cursor<Vec<u8>>,
        }
        impl Read for FlakyReader {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                if !self.interrupted {
                    self.interrupted = true;
                    return Err(io::Error::new(io::ErrorKind::Interrupted, "EINTR"));
                }
                self.inner.read(buf)
            }
        }
        let mut reader = std::io::BufReader::new(FlakyReader {
            interrupted: false,
            inner: Cursor::new(b"hello\n".to_vec()),
        });
        assert_eq!(
            read_bounded_line(&mut reader, 1024).expect("retried line"),
            BoundedLine::Line(b"hello".to_vec())
        );

        let tail = Arc::new(Mutex::new(Vec::new()));
        drain_stderr(
            FlakyReader {
                interrupted: false,
                inner: Cursor::new(b"stderr-ok".to_vec()),
            },
            Arc::clone(&tail),
            64,
        );
        assert_eq!(*tail.lock().expect("tail"), b"stderr-ok");
    }

    #[test]
    fn drain_stderr_keeps_only_the_trailing_limit() {
        let tail = Arc::new(Mutex::new(Vec::new()));
        drain_stderr(Cursor::new(b"0123456789abcdef".to_vec()), Arc::clone(&tail), 6);
        assert_eq!(&*tail.lock().expect("tail"), b"abcdef");
    }
}
