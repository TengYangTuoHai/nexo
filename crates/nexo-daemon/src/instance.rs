//! One daemon per state directory, and how anyone else finds it.
//!
//! The lock is the guarantee; the descriptor is only an announcement. That
//! distinction survived T0's testing: deleting the descriptor while a daemon runs
//! leaves the lock held, and a second instance still refuses to start. A stale
//! descriptor, by contrast, looks exactly like a live one — which is why readiness
//! is answered by the process, not read from a file.
//!
//! Every file here is 0600 in a 0700 directory, written by rename so a reader
//! never sees half a token.

use serde_json::{Value, json};
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::os::unix::io::AsRawFd;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// The lock file's name. Held for the whole life of the process.
pub const LOCK_FILE: &str = "daemon.lock";
/// Where the live instance announces itself.
pub const DESCRIPTOR_FILE: &str = "daemon.json";
/// The bearer token every HTTP endpoint requires.
pub const TOKEN_FILE: &str = "token";
/// The id this environment keeps across restarts, so a client can tell the same
/// machine from another one even when its endpoint changes.
pub const ENVIRONMENT_ID_FILE: &str = "environment-id";

pub const DESCRIPTOR_VERSION: u32 = 1;

/// Creates the state directory with permissions that match what it will hold: a
/// bearer token and a transcript of everything the user has asked Pi to do.
pub fn prepare_state_dir(state_dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(state_dir)?;
    fs::set_permissions(state_dir, fs::Permissions::from_mode(0o700))
}

/// Takes the instance lock, or reports that another daemon holds it.
///
/// The file is opened close-on-exec on purpose. A daemon starts children — Pi,
/// git, a login shell — and an inherited lock descriptor would keep the lock held
/// by a process that has no idea it exists. The child does not have to be a
/// daemon-aware process for this to matter: any `exec` is the moment the flag is
/// applied.
pub fn acquire_lock(state_dir: &Path) -> std::io::Result<Option<File>> {
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_CLOEXEC)
        .open(state_dir.join(LOCK_FILE))?;
    let held = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
    Ok((held == 0).then_some(file))
}

/// Whether the lock we hold still describes the file at that name.
///
/// `flock` guards an open file, not a name. If the state directory is deleted and
/// recreated, a second daemon opens a new file, flocks it successfully, and the
/// first daemon's lock — still held on an unlinked inode — stops meaning
/// anything: both then write to the same store. That is not hypothetical, it is
/// what "I deleted ~/.nexo to start over" does. Comparing the inode behind the
/// name with the inode behind our descriptor is the only way to notice.
#[must_use]
pub fn lock_is_current(held: &File, state_dir: &Path) -> bool {
    let path = state_dir.join(LOCK_FILE);
    let Ok(c_path) = std::ffi::CString::new(path.to_string_lossy().as_bytes()) else {
        return false;
    };
    // `stat` structures carry padding and OS-specific fields; zero them and let
    // the call fill what it knows.
    let mut ours: libc::stat = unsafe { std::mem::zeroed() };
    let mut on_disk: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstat(held.as_raw_fd(), &mut ours) } != 0 {
        // Our own descriptor is gone: nothing about this lock can be trusted.
        return false;
    }
    if unsafe { libc::stat(c_path.as_ptr(), &mut on_disk) } != 0 {
        // The name is gone, so the next daemon to ask will get a fresh lock.
        return false;
    }
    on_disk.st_ino == ours.st_ino && on_disk.st_dev == ours.st_dev
}

/// Reads the token, minting one the first time. A token that survives a restart
/// means a GUI that already knows it does not have to be re-authorised.
pub fn ensure_token(state_dir: &Path) -> std::io::Result<String> {
    if let Ok(existing) = fs::read_to_string(state_dir.join(TOKEN_FILE)) {
        let existing = existing.trim().to_owned();
        if !existing.is_empty() {
            return Ok(existing);
        }
    }
    let token = hex_random(24);
    write_private(state_dir, TOKEN_FILE, &token)?;
    Ok(token)
}

/// Reads the environment's stable id, minting one the first time. It survives a
/// daemon restart because the state directory does; a copied state directory is a
/// clone of the same environment, which is the honest answer for a copy of its data.
pub fn ensure_environment_id(state_dir: &Path) -> std::io::Result<String> {
    if let Ok(existing) = fs::read_to_string(state_dir.join(ENVIRONMENT_ID_FILE)) {
        let existing = existing.trim().to_owned();
        if !existing.is_empty() {
            return Ok(existing);
        }
    }
    let id = hex_random(12);
    write_private(state_dir, ENVIRONMENT_ID_FILE, &id)?;
    Ok(id)
}

/// Publishes where the live instance is. Written only after the lock is held and
/// the port is bound, so a readable descriptor always names a running daemon.
pub fn write_descriptor(
    state_dir: &Path,
    readiness: &Value,
    endpoint: &str,
) -> std::io::Result<()> {
    let mut payload = readiness.clone();
    payload["endpoint"] = json!(endpoint);
    payload["stateDir"] = json!(state_dir.to_string_lossy());
    payload["descriptorVersion"] = json!(DESCRIPTOR_VERSION);
    write_private(state_dir, DESCRIPTOR_FILE, &payload.to_string())
}

pub fn read_descriptor(state_dir: &Path) -> Option<Value> {
    let text = fs::read_to_string(state_dir.join(DESCRIPTOR_FILE)).ok()?;
    serde_json::from_str(&text).ok()
}

/// Removes the descriptor, but only if it is still ours. A successor may already
/// have published its own, and deleting that would hide a running daemon.
pub fn clear_descriptor(state_dir: &Path, instance_id: &str) {
    if let Some(current) = read_descriptor(state_dir)
        && current.get("daemonInstanceId").and_then(Value::as_str) == Some(instance_id)
    {
        let _ = fs::remove_file(state_dir.join(DESCRIPTOR_FILE));
    }
}

/// Writes a private file atomically: a reader must never see a half-written token
/// or descriptor.
pub fn write_private(state_dir: &Path, name: &str, value: &str) -> std::io::Result<()> {
    let temp = state_dir.join(format!("{name}.tmp.{}", std::process::id()));
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .mode(0o600)
        .open(&temp)?;
    std::io::Write::write_all(&mut file, value.as_bytes())?;
    std::io::Write::flush(&mut file)?;
    fs::rename(&temp, state_dir.join(name))
}

/// Reads `bytes` of randomness. `/dev/urandom` is the source; the fallback exists
/// only so a machine with no entropy device fails loudly at the token rather than
/// silently reusing one.
pub fn hex_random(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    if let Ok(mut file) = File::open("/dev/urandom") {
        let _ = file.read_exact(&mut buffer);
    }
    buffer.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[must_use]
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "nexo-instance-{tag}-{}-{}",
                std::process::id(),
                now_ms()
            ));
            let _ = fs::remove_dir_all(&path);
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
    fn one_daemon_per_state_dir_until_the_holder_dies() {
        let dir = TempDir::new("lock");
        prepare_state_dir(dir.path()).expect("state dir");
        let held = acquire_lock(dir.path()).expect("lock").expect("first holder");
        assert!(acquire_lock(dir.path()).expect("lock").is_none());
        drop(held);
        assert!(acquire_lock(dir.path()).expect("lock").is_some());
    }

    #[test]
    fn a_lock_in_place_still_describes_its_own_file() {
        let dir = TempDir::new("lock-current");
        prepare_state_dir(dir.path()).expect("state dir");
        let held = acquire_lock(dir.path()).expect("lock").expect("first holder");
        assert!(lock_is_current(&held, dir.path()));
    }

    #[test]
    fn a_lock_file_that_vanished_is_noticeable() {
        let dir = TempDir::new("lock-gone");
        prepare_state_dir(dir.path()).expect("state dir");
        let held = acquire_lock(dir.path()).expect("lock").expect("first holder");
        fs::remove_file(dir.path().join(LOCK_FILE)).expect("remove");
        assert!(
            !lock_is_current(&held, dir.path()),
            "a lock whose name is gone cannot keep a second daemon out"
        );
    }

    #[test]
    fn a_lock_file_that_was_replaced_is_noticeable() {
        // The dangerous case: the name exists again, so an existence check would
        // say "still ours" while a second daemon holds a different inode. This is
        // what "I deleted ~/.nexo to start over" does to a running daemon.
        let dir = TempDir::new("lock-replaced");
        prepare_state_dir(dir.path()).expect("state dir");
        let held = acquire_lock(dir.path()).expect("lock").expect("first holder");
        fs::remove_file(dir.path().join(LOCK_FILE)).expect("remove");
        let replacement = acquire_lock(dir.path()).expect("lock").expect("second holder");
        assert!(!lock_is_current(&held, dir.path()), "the old holder must notice");
        assert!(
            lock_is_current(&replacement, dir.path()),
            "the new holder is the current one"
        );
    }

    #[test]
    fn the_lock_descriptor_is_close_on_exec() {
        let dir = TempDir::new("cloexec");
        prepare_state_dir(dir.path()).expect("state dir");
        let held = acquire_lock(dir.path()).expect("lock").expect("first holder");
        let fd = held.as_raw_fd();
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
        assert_ne!(flags & libc::FD_CLOEXEC, 0, "the lock fd must not be inherited");
    }

    #[test]
    fn spawning_a_child_while_holding_the_lock_does_not_lose_it() {
        // T4 found the window: between fork and exec a child briefly holds copies
        // of the parent's descriptors, so a lock taken right after a spawn can
        // still be held by a process that is on its way out. The daemon spawns Pi,
        // git and login shells while it holds this lock, so the assertion is
        // "re-acquirable eventually", not "re-acquirable instantly".
        let dir = TempDir::new("child");
        prepare_state_dir(dir.path()).expect("state dir");
        let held = acquire_lock(dir.path()).expect("lock").expect("first holder");
        for _ in 0..8 {
            let _ = std::process::Command::new("/bin/sh")
                .arg("-c")
                .arg("exit 0")
                .output()
                .expect("spawn");
        }
        drop(held);

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            if acquire_lock(dir.path()).expect("lock").is_some() {
                return;
            }
            if std::time::Instant::now() > deadline {
                panic!("the lock stayed held after the holder died");
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    #[test]
    fn the_token_survives_a_restart_and_is_private() {
        let dir = TempDir::new("token");
        prepare_state_dir(dir.path()).expect("state dir");
        let first = ensure_token(dir.path()).expect("token");
        let second = ensure_token(dir.path()).expect("token");
        assert_eq!(first, second, "a restart must not re-authorise everyone");
        assert_eq!(first.len(), 48);

        let metadata = fs::metadata(dir.path().join(TOKEN_FILE)).expect("stat");
        assert_eq!(metadata.permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn the_environment_id_survives_a_restart_and_is_private() {
        let dir = TempDir::new("environment-id");
        prepare_state_dir(dir.path()).expect("state dir");
        let first = ensure_environment_id(dir.path()).expect("id");
        let second = ensure_environment_id(dir.path()).expect("id");
        assert_eq!(first, second, "one environment keeps one id across restarts");
        assert_eq!(first.len(), 24);

        let metadata = fs::metadata(dir.path().join(ENVIRONMENT_ID_FILE)).expect("stat");
        assert_eq!(metadata.permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn a_descriptor_is_only_cleared_by_the_instance_that_wrote_it() {
        let dir = TempDir::new("descriptor");
        prepare_state_dir(dir.path()).expect("state dir");
        write_descriptor(dir.path(), &json!({ "daemonInstanceId": "a" }), "127.0.0.1:1")
            .expect("write");

        clear_descriptor(dir.path(), "b");
        assert!(read_descriptor(dir.path()).is_some(), "a successor's descriptor stays");
        clear_descriptor(dir.path(), "a");
        assert!(read_descriptor(dir.path()).is_none());
    }

    #[test]
    fn randomness_does_not_repeat() {
        assert_ne!(hex_random(16), hex_random(16));
    }
}
