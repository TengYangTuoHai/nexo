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

use std::process::Child;
use std::time::{Duration, Instant};

/// How long a child gets after `SIGTERM` before it is killed.
pub const STOP_GRACE: Duration = Duration::from_secs(2);

/// Stops the child and reaps it.
pub fn stop(child: &mut Child) {
    // A child that has already gone needs no signal.
    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }
    signal(child, Signal::Term);
    if wait_for_exit(child, STOP_GRACE) {
        return;
    }
    signal(child, Signal::Kill);
    let _ = child.wait();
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
    let _ = child.kill();
}
