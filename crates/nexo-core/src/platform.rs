//! The platform primitives whose Unix and Windows forms differ.
//!
//! Everything here exists so the callers above can state one rule — "only this
//! user opens this file", "one process holds this lock", "stopping a child stops
//! its children", "a stopped daemon cleans up before it exits" — without naming
//! two implementations. On Unix the primitives are the ones the code always used
//! (0700/0600 modes, `flock`, process groups, SIGTERM); on Windows they are the
//! equivalents the OS actually offers (the user profile's own ACL, byte-range
//! locks, Job Objects, a named event, detached creation).

use std::fs::{File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
#[cfg(unix)]
use std::os::unix::io::AsRawFd;

/// The user's home directory: `HOME` first, then `USERPROFILE` on Windows.
///
/// A blank value counts as unset, the same way the state directory treats its
/// own override.
pub fn home_dir() -> Option<PathBuf> {
    for name in ["HOME", "USERPROFILE"] {
        if let Some(value) = std::env::var_os(name).filter(|value| !value.is_empty()) {
            return Some(PathBuf::from(value));
        }
    }
    None
}

/// Makes a directory readable only by its owner.
///
/// Unix carries that in the mode. On Windows the state directory lives under the
/// user profile, whose default ACL already grants only that user and the system's
/// administrators; adding an explicit DACL is left for when a state directory can
/// be placed outside it.
#[cfg(unix)]
pub fn restrict_dir(path: &Path) -> io::Result<()> {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
}

/// Makes a directory readable only by its owner.
#[cfg(not(unix))]
pub fn restrict_dir(_path: &Path) -> io::Result<()> {
    Ok(())
}

/// Creates a directory and its missing parents with owner-only permissions from
/// the start on Unix.
#[cfg(unix)]
pub fn create_private_dir_all(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
}

/// Creates a directory and its missing parents.
#[cfg(not(unix))]
pub fn create_private_dir_all(path: &Path) -> io::Result<()> {
    std::fs::create_dir_all(path)
}

/// Makes a file readable only by its owner.
#[cfg(unix)]
pub fn restrict_file(path: &Path) -> io::Result<()> {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
}

/// Makes a file readable only by its owner.
#[cfg(not(unix))]
pub fn restrict_file(_path: &Path) -> io::Result<()> {
    Ok(())
}

/// Makes a staged helper executable by its owner.
#[cfg(unix)]
pub fn make_executable(path: &Path) -> io::Result<()> {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
}

/// Makes a staged helper executable by its owner.
#[cfg(not(unix))]
pub fn make_executable(_path: &Path) -> io::Result<()> {
    Ok(())
}

/// Applies a private creation mode to an `OpenOptions` being built.
#[cfg(unix)]
pub fn private_mode(options: &mut OpenOptions, mode: u32) {
    options.mode(mode);
}

/// Applies a private creation mode to an `OpenOptions` being built.
#[cfg(not(unix))]
pub fn private_mode(_options: &mut OpenOptions, _mode: u32) {}

/// Takes a non-blocking exclusive lock on an open file.
///
/// `Ok(false)` means another open file holds it; the handle is then still open
/// and unlocked, and the caller drops it rather than using it.
pub fn lock_file_exclusive(file: &File) -> io::Result<bool> {
    #[cfg(unix)]
    {
        let held = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
        if held == 0 {
            return Ok(true);
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::EWOULDBLOCK) {
            Ok(false)
        } else {
            Err(error)
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::{ERROR_LOCK_VIOLATION, HANDLE};
        use windows_sys::Win32::Storage::FileSystem::{
            LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY, LockFileEx,
        };
        use windows_sys::Win32::System::IO::OVERLAPPED;
        let mut overlapped = OVERLAPPED::default();
        let ok = unsafe {
            LockFileEx(
                file.as_raw_handle() as HANDLE,
                LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
                0,
                1,
                0,
                &mut overlapped,
            )
        };
        if ok != 0 {
            return Ok(true);
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(ERROR_LOCK_VIOLATION as i32) {
            Ok(false)
        } else {
            Err(error)
        }
    }
}

/// Whether `held` still locks the file now named by `lock_path`.
///
/// A lock guards an open file, not a name. If the state directory is deleted and
/// recreated, a second daemon opens a new file and locks it successfully, while the
/// first daemon's lock — on the old inode or file index — stops meaning anything.
/// Comparing the file behind the name with the file behind our handle is the only
/// way to notice.
pub fn lock_file_is_current(held: &File, lock_path: &Path) -> bool {
    #[cfg(unix)]
    {
        let Ok(c_path) = std::ffi::CString::new(lock_path.to_string_lossy().as_bytes()) else {
            return false;
        };
        // `stat` structures carry padding and OS-specific fields; zero them and let
        // the call fill what it knows.
        let mut ours: libc::stat = unsafe { std::mem::zeroed() };
        let mut on_disk: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe { libc::fstat(held.as_raw_fd(), &mut ours) } != 0 {
            return false;
        }
        if unsafe { libc::stat(c_path.as_ptr(), &mut on_disk) } != 0 {
            return false;
        }
        on_disk.st_ino == ours.st_ino && on_disk.st_dev == ours.st_dev
    }
    #[cfg(windows)]
    {
        let Ok(other) = OpenOptions::new().read(true).open(lock_path) else {
            return false;
        };
        let (Some(ours), Some(theirs)) = (file_identity(held), file_identity(&other)) else {
            return false;
        };
        ours == theirs
    }
}

#[cfg(windows)]
fn file_identity(file: &File) -> Option<(u32, u32, u32)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
    };
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle() as HANDLE, &mut info) };
    (ok != 0).then_some((info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow))
}

/// Fills `buffer` from the operating system's cryptographic randomness.
#[cfg(unix)]
pub fn random_bytes(buffer: &mut [u8]) -> io::Result<()> {
    use std::io::Read;
    let mut file = File::open("/dev/urandom")?;
    file.read_exact(buffer)
}

/// Fills `buffer` from the operating system's cryptographic randomness.
#[cfg(windows)]
pub fn random_bytes(buffer: &mut [u8]) -> io::Result<()> {
    use windows_sys::Win32::Security::Cryptography::{
        BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom,
    };
    if buffer.is_empty() {
        return Ok(());
    }
    let length = u32::try_from(buffer.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "random buffer is too large"))?;
    let status = unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            buffer.as_mut_ptr(),
            length,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status >= 0 {
        Ok(())
    } else {
        Err(io::Error::other(format!(
            "BCryptGenRandom failed: {status:#x}"
        )))
    }
}

/// Whether a process with this id still exists.
#[cfg(unix)]
pub fn process_alive(pid: u32) -> bool {
    // Signal 0 asks whether the process exists without touching it.
    unsafe { libc::kill(pid as i32, 0) == 0 }
}

/// Whether a process with this id still exists.
#[cfg(windows)]
pub fn process_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return false;
    }
    let mut code = 0u32;
    let ok = unsafe { GetExitCodeProcess(handle, &mut code) };
    unsafe { CloseHandle(handle) };
    ok != 0 && code == STILL_ACTIVE as u32
}

/// Asks the daemon that owns `state_dir` to stop.
///
/// Unix sends `SIGTERM`, which the daemon's signal handler turns into its normal
/// shutdown. A Windows process has no comparable signal; the daemon listens on a
/// named event derived from its state directory, and setting that event is the
/// same request.
#[cfg(unix)]
pub fn signal_daemon_stop(_state_dir: &Path, pid: u32) -> Result<(), String> {
    if unsafe { libc::kill(pid as i32, libc::SIGTERM) } == 0 {
        Ok(())
    } else {
        Err(format!("no process {pid} to signal"))
    }
}

/// Asks the daemon that owns `state_dir` to stop.
#[cfg(windows)]
pub fn signal_daemon_stop(state_dir: &Path, pid: u32) -> Result<(), String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{EVENT_MODIFY_STATE, OpenEventW, SetEvent};
    let name = wide(&daemon_stop_event_name(state_dir));
    let event = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr()) };
    if event.is_null() {
        return Err(format!("no process {pid} to signal"));
    }
    let signaled = unsafe { SetEvent(event) };
    unsafe { CloseHandle(event) };
    if signaled != 0 {
        Ok(())
    } else {
        Err(format!("could not signal process {pid}"))
    }
}

/// A daemon's listener for the stop request named after its state directory.
///
/// On Unix the signal handler owns termination and this is an empty handle; on
/// Windows a waiter thread blocks on the event and flips the daemon's `stopping`
/// flag when another process sets it.
pub struct StopListener {
    #[cfg(windows)]
    handle: isize,
    #[cfg(windows)]
    waiter: Option<std::thread::JoinHandle<()>>,
}

impl StopListener {
    /// Releases the listener, waking and joining its waiter thread.
    pub fn close(mut self) {
        self.shut();
    }

    fn shut(&mut self) {
        #[cfg(windows)]
        if self.handle != 0 {
            use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
            use windows_sys::Win32::System::Threading::SetEvent;
            let handle = self.handle as HANDLE;
            unsafe { SetEvent(handle) };
            if let Some(waiter) = self.waiter.take() {
                let _ = waiter.join();
            }
            unsafe { CloseHandle(handle) };
            self.handle = 0;
        }
    }
}

impl Drop for StopListener {
    fn drop(&mut self) {
        self.shut();
    }
}

/// Starts listening for a stop request, flipping `stopping` when one arrives.
pub fn listen_for_daemon_stop(
    state_dir: &Path,
    stopping: std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> io::Result<StopListener> {
    #[cfg(unix)]
    {
        let _ = (state_dir, stopping);
        Ok(StopListener {})
    }
    #[cfg(windows)]
    {
        use std::sync::atomic::Ordering;
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
        use windows_sys::Win32::System::Threading::{CreateEventW, INFINITE, WaitForSingleObject};
        let name = wide(&daemon_stop_event_name(state_dir));
        // Manual reset: one stop request wakes the waiter and stays set until the
        // daemon closes the handle on its way out.
        let handle = unsafe { CreateEventW(std::ptr::null(), 1, 0, name.as_ptr()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let raw = handle as isize;
        let waiter = std::thread::Builder::new()
            .name("nexo-daemon-stop".to_owned())
            .spawn(move || {
                unsafe { WaitForSingleObject(raw as HANDLE, INFINITE) };
                stopping.store(true, Ordering::SeqCst);
            });
        match waiter {
            Ok(waiter) => Ok(StopListener {
                handle: raw,
                waiter: Some(waiter),
            }),
            Err(error) => {
                unsafe { CloseHandle(handle) };
                Err(error)
            }
        }
    }
}

#[cfg(windows)]
fn daemon_stop_event_name(state_dir: &Path) -> String {
    use sha2::{Digest, Sha256};
    let canonical = std::fs::canonicalize(state_dir).unwrap_or_else(|_| state_dir.to_path_buf());
    let text = canonical.to_string_lossy().to_ascii_lowercase();
    let digest = Sha256::digest(text.as_bytes());
    let hex: String = digest[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("Local\\nexo-daemon-stop-{hex}")
}

#[cfg(windows)]
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Starts a child that outlives the process that spawned it.
///
/// On Unix that is a new session (`setsid`), so a closed terminal or a killed GUI
/// cannot signal it. On Windows it is a new process group with no console, and,
/// when the parent is inside a job that permits it, detached from that job too.
#[cfg(unix)]
pub fn spawn_detached(command: &mut Command) -> io::Result<Child> {
    use std::os::unix::process::CommandExt;
    // `setsid` is async-signal-safe, which `pre_exec` needs.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    command.spawn()
}

/// Starts a child that outlives the process that spawned it.
#[cfg(windows)]
pub fn spawn_detached(command: &mut Command) -> io::Result<Child> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::{
        CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, DETACHED_PROCESS,
    };
    let detached = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
    command.creation_flags(detached | CREATE_BREAKAWAY_FROM_JOB);
    match command.spawn() {
        Ok(child) => Ok(child),
        // A job that forbids breakaway refuses this spawn; the daemon still has to
        // start, so retry without leaving the inherited job.
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
            command.creation_flags(detached);
            command.spawn()
        }
        Err(error) => Err(error),
    }
}

/// The parent process id, for a log line.
pub fn parent_pid() -> u32 {
    #[cfg(unix)]
    {
        unsafe { libc::getppid() as u32 }
    }
    #[cfg(not(unix))]
    {
        0
    }
}

/// Attaches a spawned child to the cleanup that takes its whole process tree.
///
/// On Unix the child already starts a process group of its own
/// (`Command::process_group(0)`), so there is nothing to attach. On Windows the
/// child is placed in a Job Object whose `KILL_ON_JOB_CLOSE` takes children and
/// grandchildren with it when the tree is stopped or this process dies.
#[cfg(windows)]
pub fn track_child(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    jobs::track_handle(child.id(), child.as_raw_handle() as *mut std::ffi::c_void);
}

/// Attaches a spawned child to the cleanup that takes its whole process tree.
#[cfg(not(windows))]
pub fn track_child(_child: &Child) {}

/// Attaches a process given by pid and raw handle to the same tree cleanup.
///
/// The terminal's ConPTY child is owned by `portable-pty`, which does not expose
/// `std::process::Child`; this is the same attachment through its raw handle.
#[cfg(windows)]
pub fn track_raw_child(pid: u32, handle: *mut std::ffi::c_void) {
    jobs::track_handle(pid, handle);
}

/// Attaches a process given by pid and raw handle to the same tree cleanup.
#[cfg(not(windows))]
pub fn track_raw_child(_pid: u32, _handle: *mut std::ffi::c_void) {}

/// Terminates a tracked process tree by pid.
#[cfg(windows)]
pub fn terminate_pid(pid: u32) {
    let _ = jobs::terminate(pid);
}

/// Terminates a tracked process tree by pid.
#[cfg(not(windows))]
pub fn terminate_pid(_pid: u32) {}

/// Releases a tracked child's job after it has been reaped.
#[cfg(windows)]
pub fn release_child(pid: u32) {
    jobs::release(pid);
}

/// Releases a tracked child's job after it has been reaped.
#[cfg(not(windows))]
pub fn release_child(_pid: u32) {}

/// Terminates a tracked child and every process it started.
#[cfg(windows)]
pub fn terminate_tree(child: &mut Child) {
    let _ = jobs::terminate(child.id());
    let _ = child.kill();
}

/// Terminates a tracked child and every process it started.
#[cfg(not(windows))]
pub fn terminate_tree(child: &mut Child) {
    let _ = child.kill();
}

/// Opens a local file or directory in its default operating-system application.
///
/// Desktop only; callers must pass an existing absolute path on this machine.
pub fn open_local_path(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("path must be absolute".to_owned());
    }
    if !path.exists() {
        return Err(format!("{} does not exist", path.display()));
    }
    #[cfg(target_os = "macos")]
    {
        let output = Command::new("open")
            .arg(path)
            .output()
            .map_err(|error| format!("could not launch open: {error}"))?;
        if output.status.success() {
            Ok(())
        } else {
            let detail = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            Err(if detail.is_empty() {
                format!("could not open {}", path.display())
            } else {
                detail
            })
        }
    }
    #[cfg(target_os = "linux")]
    {
        use std::process::Stdio;
        Command::new("xdg-open")
            .arg(path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("could not launch xdg-open: {error}"))
    }
    #[cfg(target_os = "windows")]
    {
        use std::process::Stdio;
        Command::new("explorer.exe")
            .arg(path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("could not launch Explorer: {error}"))
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        Err("Opening local files is only supported on desktop.".to_owned())
    }
}

/// Shows a local file or directory selected in the operating system's file manager
/// (Finder on macOS, File Explorer on Windows, file manager on Linux).
pub fn reveal_local_path(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("path must be absolute".to_owned());
    }
    if !path.exists() {
        return Err(format!("{} does not exist", path.display()));
    }
    #[cfg(target_os = "macos")]
    {
        let output = Command::new("open")
            .arg("-R")
            .arg(path)
            .output()
            .map_err(|error| format!("could not launch Finder: {error}"))?;
        if output.status.success() {
            Ok(())
        } else {
            let detail = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            Err(if detail.is_empty() {
                format!("could not reveal {}", path.display())
            } else {
                detail
            })
        }
    }
    #[cfg(target_os = "linux")]
    {
        use std::process::Stdio;
        let folder = if path.is_dir() {
            path
        } else {
            path.parent().unwrap_or(path)
        };
        Command::new("xdg-open")
            .arg(folder)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("could not open file manager: {error}"))
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Stdio;
        if path.is_dir() {
            return Command::new("explorer.exe")
                .arg(path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map(|_| ())
                .map_err(|error| format!("could not launch Explorer: {error}"));
        }
        let cleaned = path.display().to_string().replace('"', "");
        Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{cleaned}\""))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("could not launch Explorer: {error}"))
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        Err("Revealing local files is only supported on desktop.".to_owned())
    }
}

#[cfg(windows)]
mod jobs {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject,
    };

    static JOBS: OnceLock<Mutex<HashMap<u32, isize>>> = OnceLock::new();

    fn table() -> &'static Mutex<HashMap<u32, isize>> {
        JOBS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn lock() -> std::sync::MutexGuard<'static, HashMap<u32, isize>> {
        table()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Closes jobs whose direct child has exited. A `KILL_ON_JOB_CLOSE` job left
    /// behind by a child that exited on its own is closed here rather than kept
    /// forever; closing it also ends anything the child left running.
    fn prune(open: &mut HashMap<u32, isize>) {
        let dead: Vec<u32> = open
            .keys()
            .copied()
            .filter(|pid| !super::process_alive(*pid))
            .collect();
        for pid in dead {
            if let Some(handle) = open.remove(&pid) {
                unsafe { CloseHandle(handle as HANDLE) };
            }
        }
    }

    pub(super) fn track_handle(pid: u32, process: HANDLE) {
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() {
            return;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let sized = unsafe {
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        let assigned = if sized != 0 {
            unsafe { AssignProcessToJobObject(job, process) }
        } else {
            0
        };
        if assigned == 0 {
            unsafe { CloseHandle(job) };
            return;
        }
        let mut open = lock();
        prune(&mut open);
        if let Some(previous) = open.insert(pid, job as isize) {
            unsafe { CloseHandle(previous as HANDLE) };
        }
    }

    pub(super) fn release(pid: u32) {
        if let Some(handle) = lock().remove(&pid) {
            unsafe { CloseHandle(handle as HANDLE) };
        }
    }

    pub(super) fn terminate(pid: u32) -> bool {
        let handle = lock().remove(&pid);
        let Some(handle) = handle else {
            return false;
        };
        let job = handle as HANDLE;
        let killed = unsafe { TerminateJobObject(job, 1) };
        unsafe { CloseHandle(job) };
        killed != 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_and_reveal_reject_relative_and_missing_paths() {
        let rel = Path::new("relative/file.txt");
        assert!(open_local_path(rel).unwrap_err().contains("absolute"));
        assert!(reveal_local_path(rel).unwrap_err().contains("absolute"));

        let missing = std::env::temp_dir().join("nexo-nonexistent-path-9f4e2a1c.txt");
        let _ = std::fs::remove_file(&missing);
        assert!(open_local_path(&missing).unwrap_err().contains("does not exist"));
        assert!(reveal_local_path(&missing).unwrap_err().contains("does not exist"));
    }
}
