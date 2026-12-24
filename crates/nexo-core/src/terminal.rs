use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use std::collections::VecDeque;
use std::io::{self, Read, Write};
#[cfg(unix)]
use std::os::fd::AsRawFd;
#[cfg(unix)]
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, SyncSender, sync_channel};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

mod journal;

pub use journal::Archive;

const HISTORY_BYTES: usize = 8 * 1024 * 1024;
const HISTORY_LINES: usize = 5_000;
const HISTORY_CHUNKS: usize = 4096;
const PAGE_BYTES: usize = 64 * 1024;
#[cfg(unix)]
const POLL_MS: i32 = 1_000;
#[cfg(windows)]
const POLL_INTERVAL: Duration = Duration::from_millis(20);
const IDLE_READ: Duration = Duration::from_secs(2);
const HANGUP_EXIT: u32 = 129;
pub const MAX_INPUT_BYTES: usize = 64 * 1024;

type ChildProcess = Box<dyn Child + Send + Sync>;

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Size {
    pub cols: u16,
    pub rows: u16,
}

impl From<Size> for PtySize {
    fn from(size: Size) -> Self {
        Self {
            rows: size.rows,
            cols: size.cols,
            pixel_width: 0,
            pixel_height: 0,
        }
    }
}

impl Size {
    pub const INITIAL: Self = Self { cols: 80, rows: 24 };

    pub fn valid(self) -> bool {
        (1..=512).contains(&self.cols) && (1..=512).contains(&self.rows)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Output {
    cursor: u64,
    data: String,
    size: Size,
    reset: bool,
    caught_up: bool,
    exit_code: Option<u32>,
}

struct Chunk {
    offset: u64,
    size: Size,
    text: String,
}

impl Chunk {
    fn end(&self) -> u64 {
        self.offset + self.text.len().max(1) as u64
    }
}

struct History {
    chunks: VecDeque<Chunk>,
    start: u64,
    end: u64,
    lines: usize,
    size: Size,
    exit_code: Option<u32>,
}

impl Default for History {
    fn default() -> Self {
        Self {
            chunks: VecDeque::new(),
            start: 0,
            end: 0,
            lines: 0,
            size: Size::INITIAL,
            exit_code: None,
        }
    }
}

impl History {
    fn append(&mut self, text: String) {
        self.lines += text.bytes().filter(|&byte| byte == b'\n').count();
        let end = self.end + text.len().max(1) as u64;
        if let Some(last) = self.chunks.back_mut().filter(|last| {
            last.size == self.size
                && !text.is_empty()
                && !last.text.is_empty()
                && last.text.len() + text.len() <= PAGE_BYTES
        }) {
            last.text.push_str(&text);
        } else {
            self.chunks.push_back(Chunk {
                offset: self.end,
                size: self.size,
                text,
            });
        }
        self.end = end;
        while (self.end - self.start) as usize > HISTORY_BYTES
            || self.lines > HISTORY_LINES
            || self.chunks.len() > HISTORY_CHUNKS
        {
            let chunk = self.chunks.front().expect("history is nonempty");
            let Chunk { offset, text, .. } = chunk;
            let begin = (self.start - offset) as usize;
            let excess_bytes =
                (self.end - self.start).saturating_sub(HISTORY_BYTES as u64) as usize;
            let excess_lines = self.lines.saturating_sub(HISTORY_LINES);
            let mut cut = if self.chunks.len() > HISTORY_CHUNKS {
                text.len()
            } else {
                begin + excess_bytes.min(text.len() - begin)
            };
            while !text.is_char_boundary(cut) {
                cut += 1;
            }
            let mut removed = text[begin..cut]
                .bytes()
                .filter(|&byte| byte == b'\n')
                .count();
            while removed < excess_lines && cut < text.len() {
                match text[cut..].find('\n') {
                    Some(index) => {
                        cut += index + 1;
                        removed += 1;
                    }
                    None => cut = text.len(),
                }
            }
            self.lines -= removed;
            if cut == text.len() {
                self.start = chunk.end();
                self.chunks.pop_front();
            } else {
                self.start = offset + cut as u64;
            }
        }
    }

    fn page(&self, after: Option<u64>) -> Output {
        let requested = after.unwrap_or(self.start);
        let reset = requested < self.start || requested > self.end;
        let mut cursor = if reset { self.start } else { requested };
        let first = self.chunks.partition_point(|chunk| chunk.end() <= cursor);
        let size = self.chunks.get(first).map_or(self.size, |chunk| chunk.size);
        let mut data = String::new();
        for Chunk {
            offset,
            text: chunk,
            size: chunk_size,
        } in self.chunks.range(first..)
        {
            if *chunk_size != size {
                break;
            }
            if chunk.is_empty() {
                cursor = offset + 1;
                continue;
            }
            let mut start = (cursor - offset) as usize;
            while !chunk.is_char_boundary(start) {
                start += 1;
            }
            let mut end = (start + PAGE_BYTES - data.len()).min(chunk.len());
            while !chunk.is_char_boundary(end) {
                end -= 1;
            }
            data.push_str(&chunk[start..end]);
            cursor = offset + end as u64;
            if end < chunk.len() || data.len() == PAGE_BYTES {
                break;
            }
        }
        let caught_up = cursor == self.end;
        Output {
            cursor,
            data,
            size,
            reset,
            caught_up,
            exit_code: self.exit_code.filter(|_| caught_up),
        }
    }
}

#[derive(Default)]
struct Shared {
    history: Mutex<History>,
    changed: Condvar,
    readers: AtomicUsize,
}

pub struct Pty {
    shared: Arc<Shared>,
    input: SyncSender<String>,
    size: Arc<Mutex<Size>>,
    #[cfg(unix)]
    wake: UnixStream,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl Pty {
    pub fn spawn(cwd: &Path, journal_path: &Path) -> Result<Self, String> {
        Self::start(shell_command(cwd), Size::INITIAL, Some(journal_path))
    }

    fn start(
        command: CommandBuilder,
        size: Size,
        journal_path: Option<&Path>,
    ) -> Result<Self, String> {
        let pair = native_pty_system()
            .openpty(size.into())
            .map_err(|error| error.to_string())?;
        #[cfg(unix)]
        let (wake, notifications) = {
            let fd = pair
                .master
                .as_raw_fd()
                .ok_or("this terminal has no file descriptor")?;
            let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
            if flags == -1
                || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } == -1
            {
                return Err(io::Error::last_os_error().to_string());
            }
            let (wake, notifications) =
                UnixStream::pair().map_err(|error| error.to_string())?;
            wake.set_nonblocking(true)
                .map_err(|error| error.to_string())?;
            notifications
                .set_nonblocking(true)
                .map_err(|error| error.to_string())?;
            (wake, notifications)
        };
        let journal = journal_path
            .map(|path| journal::Journal::create(path, size))
            .transpose()
            .map_err(|error| error.to_string())?;
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| error.to_string())?;
        drop(pair.slave);
        let shared = Arc::new(Shared::default());
        shared.history.lock().unwrap().size = size;
        let dimensions = Arc::new(Mutex::new(size));
        let (input, incoming) = sync_channel(16);
        #[cfg(windows)]
        let reply = input.clone();
        #[cfg(windows)]
        let (reader, writer) = {
            let reader = pair
                .master
                .try_clone_reader()
                .map_err(|error| error.to_string())?;
            let writer = pair
                .master
                .take_writer()
                .map_err(|error| error.to_string())?;
            (reader, writer)
        };
        let process = Process {
            child,
            master: Some(pair.master),
        };
        let output = shared.clone();
        let requested_size = dimensions.clone();
        let journal = Arc::new(Mutex::new(journal));
        let worker = thread::Builder::new()
            .name("nexo-terminal".into())
            .spawn(move || {
                #[cfg(unix)]
                process.run(
                    incoming,
                    size,
                    requested_size,
                    output,
                    notifications,
                    journal,
                );
                #[cfg(windows)]
                process.run_windows(
                    incoming,
                    reply,
                    size,
                    requested_size,
                    output,
                    reader,
                    writer,
                    journal,
                );
            })
            .map_err(|error| error.to_string())?;
        Ok(Self {
            shared,
            input,
            size: dimensions,
            #[cfg(unix)]
            wake,
            worker: Mutex::new(Some(worker)),
        })
    }

    pub fn read(&self, after: Option<u64>) -> Result<Output, &'static str> {
        let _reader = Reader::enter(&self.shared.readers)?;
        let history = self.shared.history.lock().unwrap();
        let (history, _) = self
            .shared
            .changed
            .wait_timeout_while(history, IDLE_READ, |history| {
                after == Some(history.end) && history.exit_code.is_none()
            })
            .unwrap();
        Ok(history.page(after))
    }

    pub fn write(&self, data: String) -> Result<(), &'static str> {
        if data.len() > MAX_INPUT_BYTES {
            return Err("terminal input is too large");
        }
        self.input.try_send(data).map_err(|error| match error {
            std::sync::mpsc::TrySendError::Full(_) => "the terminal input queue is full",
            std::sync::mpsc::TrySendError::Disconnected(_) => "the terminal has exited",
        })?;
        self.notify();
        Ok(())
    }

    pub fn resize(&self, size: Size) {
        *self.size.lock().unwrap() = size;
        self.notify();
    }

    pub fn exit_code(&self) -> Option<u32> {
        self.shared.history.lock().unwrap().exit_code
    }

    pub fn close(&self) {
        let mut history = self.shared.history.lock().unwrap();
        history.exit_code.get_or_insert(HANGUP_EXIT);
        self.shared.changed.notify_all();
        self.notify();
    }

    pub fn join(&self) {
        if let Some(worker) = self.worker.lock().unwrap().take() {
            let _ = worker.join();
        }
    }

    #[cfg(unix)]
    fn notify(&self) {
        let _ = (&self.wake).write(&[1]);
    }

    #[cfg(windows)]
    fn notify(&self) {}
}

impl Drop for Pty {
    fn drop(&mut self) {
        self.close();
        self.join();
    }
}

struct Reader<'a>(&'a AtomicUsize);

impl<'a> Reader<'a> {
    fn enter(count: &'a AtomicUsize) -> Result<Self, &'static str> {
        if count.fetch_add(1, Ordering::Relaxed) < 8 {
            Ok(Self(count))
        } else {
            count.fetch_sub(1, Ordering::Relaxed);
            Err("too many clients are reading this terminal")
        }
    }
}

impl Drop for Reader<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

struct Process {
    child: ChildProcess,
    master: Option<Box<dyn MasterPty + Send>>,
}

#[cfg(unix)]
fn shell_command(cwd: &Path) -> CommandBuilder {
    let shell = std::env::var_os("SHELL")
        .filter(|path| {
            Path::new(path).is_absolute() && crate::env::is_executable(Path::new(path))
        })
        .unwrap_or_else(|| "/bin/sh".into());
    let is_fish = Path::new(&shell)
        .file_name()
        .is_some_and(|name| name == "fish");
    let mut command = CommandBuilder::new(shell);
    command.args(["-l", "-i"]);
    command.cwd(cwd);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    if is_fish {
        let flags = std::env::var("fish_features").unwrap_or_default();
        if !flags
            .split(',')
            .any(|flag| matches!(flag, "query-term" | "no-query-term"))
        {
            let flags = if flags.is_empty() {
                "no-query-term".into()
            } else {
                format!("{flags},no-query-term")
            };
            command.env("fish_features", flags);
        }
    }
    command
}

#[cfg(windows)]
fn shell_command(cwd: &Path) -> CommandBuilder {
    let shell = std::env::var_os("SHELL")
        .filter(|path| Path::new(path).is_absolute() && crate::env::is_executable(Path::new(path)))
        .or_else(|| {
            std::env::var_os("COMSPEC").filter(|path| {
                Path::new(path).is_absolute() && crate::env::is_executable(Path::new(path))
            })
        })
        .unwrap_or_else(|| "cmd.exe".into());
    let name = Path::new(&shell)
        .file_name()
        .map(|name| name.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let mut command = CommandBuilder::new(shell);
    if matches!(name.as_str(), "powershell.exe" | "pwsh.exe" | "pwsh") {
        command.arg("-NoLogo");
    }
    command.cwd(cwd);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command
}

impl Process {
    #[cfg(unix)]
    fn run(
        mut self,
        incoming: Receiver<String>,
        mut size: Size,
        requested_size: Arc<Mutex<Size>>,
        shared: Arc<Shared>,
        mut notifications: UnixStream,
        journal: Arc<Mutex<Option<journal::Journal>>>,
    ) {
        let mut input = String::new();
        let mut sent = 0;
        let mut utf8 = Vec::with_capacity(PAGE_BYTES + 4);
        let mut block = [0; PAGE_BYTES];
        let master_fd = self
            .master
            .as_ref()
            .expect("pty master")
            .as_raw_fd()
            .unwrap();
        let mut fds = [
            libc::pollfd {
                fd: master_fd,
                events: 0,
                revents: 0,
            },
            libc::pollfd {
                fd: notifications.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            },
        ];
        let exit = loop {
            if shared.history.lock().unwrap().exit_code.is_some() {
                break HANGUP_EXIT;
            }
            let requested = *requested_size.lock().unwrap();
            if size != requested
                && self
                    .master
                    .as_ref()
                    .is_some_and(|master| master.resize(requested.into()).is_ok())
            {
                size = requested;
                publish(&shared, &journal, size, String::new());
            }
            if sent == input.len() {
                input = incoming.try_recv().unwrap_or_default();
                sent = 0;
            }
            fds[0].events = libc::POLLIN | if input.is_empty() { 0 } else { libc::POLLOUT };
            let ready = unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as _, POLL_MS) };
            if ready < 0 {
                if io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                break 1;
            }
            if fds[1].revents & libc::POLLIN != 0 {
                let mut scratch = [0; 256];
                loop {
                    match notifications.read(&mut scratch) {
                        Ok(0) => break,
                        Ok(_) => continue,
                        Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                        Err(error) if error.kind() == io::ErrorKind::WouldBlock => break,
                        Err(_) => break,
                    }
                }
            }
            if fds[0].revents & libc::POLLOUT != 0
                && fds[0].revents & (libc::POLLHUP | libc::POLLERR) == 0
                && shared.history.lock().unwrap().exit_code.is_none()
            {
                let bytes = &input.as_bytes()[sent..];
                let count = unsafe { libc::write(fds[0].fd, bytes.as_ptr().cast(), bytes.len()) };
                if count >= 0 {
                    sent += count as usize;
                } else if !retry_io(&io::Error::last_os_error()) {
                    input.clear();
                    sent = 0;
                }
            }
            if fds[0].revents & (libc::POLLIN | libc::POLLHUP | libc::POLLERR) != 0 {
                let count =
                    unsafe { libc::read(fds[0].fd, block.as_mut_ptr().cast(), block.len()) };
                if count > 0 {
                    utf8.extend_from_slice(&block[..count as usize]);
                    let text = decode_output(&mut utf8);
                    if !text.is_empty() {
                        publish(&shared, &journal, size, text);
                    }
                    continue;
                }
                if count < 0 {
                    let error = io::Error::last_os_error();
                    if !retry_io(&error) && error.raw_os_error() != Some(libc::EIO) {
                        break 1;
                    }
                }
            }
            match self.child.try_wait() {
                Ok(Some(status)) => break status.exit_code(),
                Ok(None) => {}
                Err(_) => break 1,
            }
        };
        if !utf8.is_empty() {
            publish(
                &shared,
                &journal,
                size,
                String::from_utf8_lossy(&utf8).into_owned(),
            );
        }
        let exit = *shared.history.lock().unwrap().exit_code.get_or_insert(exit);
        if let Some(journal) = journal.lock().unwrap().as_mut() {
            journal.finish(exit);
        }
        shared.changed.notify_all();
    }

    /// Windows ConPTY has no pollable file descriptor: a reader thread blocks on
    /// the output pipe, a writer thread drains the input queue, and this thread
    /// polls the child and resize requests.
    #[cfg(windows)]
    fn run_windows(
        mut self,
        incoming: Receiver<String>,
        reply: SyncSender<String>,
        mut size: Size,
        requested_size: Arc<Mutex<Size>>,
        shared: Arc<Shared>,
        mut reader: Box<dyn Read + Send>,
        mut writer: Box<dyn Write + Send>,
        journal: Arc<Mutex<Option<journal::Journal>>>,
    ) {
        use std::sync::atomic::AtomicBool;
        let stop = Arc::new(AtomicBool::new(false));
        let applied = Arc::new(Mutex::new(size));
        let reader_shared = Arc::clone(&shared);
        let reader_journal = Arc::clone(&journal);
        let reader_applied = Arc::clone(&applied);
        let reader_handle = thread::Builder::new()
            .name("nexo-terminal-reader".into())
            .spawn(move || {
                let mut block = [0; PAGE_BYTES];
                let mut utf8 = Vec::with_capacity(PAGE_BYTES + 4);
                const HANDSHAKE: &[u8] = b"\x1b[6n";
                let mut handshake_pending = true;
                let mut handshake = Vec::new();
                let mut feed = |bytes: &[u8]| {
                    utf8.extend_from_slice(bytes);
                    let text = decode_output(&mut utf8);
                    if !text.is_empty() {
                        let size = *reader_applied.lock().unwrap();
                        publish(&reader_shared, &reader_journal, size, text);
                    }
                };
                loop {
                    match reader.read(&mut block) {
                        Ok(0) => break,
                        Ok(read) => {
                            let bytes = &block[..read];
                            if handshake_pending {
                                handshake.extend_from_slice(bytes);
                                if handshake.starts_with(HANDSHAKE) {
                                    // ConPTY asks the terminal for the cursor
                                    // position when it starts; answer it here so
                                    // the handshake is not replayed into the UI
                                    // history as program output.
                                    let _ = reply.try_send("\x1b[1;1R".to_owned());
                                    let rest = handshake[HANDSHAKE.len()..].to_vec();
                                    handshake.clear();
                                    handshake_pending = false;
                                    if rest.is_empty() {
                                        continue;
                                    }
                                    feed(&rest);
                                } else if handshake.len() < HANDSHAKE.len()
                                    && HANDSHAKE.starts_with(&handshake)
                                {
                                    continue;
                                } else {
                                    let rest = std::mem::take(&mut handshake);
                                    handshake_pending = false;
                                    feed(&rest);
                                }
                            } else {
                                feed(bytes);
                            }
                        }
                        Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
                if !handshake.is_empty() {
                    feed(&handshake);
                }
                if !utf8.is_empty() {
                    let size = *reader_applied.lock().unwrap();
                    publish(
                        &reader_shared,
                        &reader_journal,
                        size,
                        String::from_utf8_lossy(&utf8).into_owned(),
                    );
                }
                reader_shared.changed.notify_all();
            })
            .ok();
        let writer_stop = Arc::clone(&stop);
        let writer_handle = thread::Builder::new()
            .name("nexo-terminal-writer".into())
            .spawn(move || {
                loop {
                    match incoming.recv_timeout(Duration::from_millis(50)) {
                        Ok(text) => {
                            if writer.write_all(text.as_bytes()).is_err()
                                || writer.flush().is_err()
                            {
                                break;
                            }
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                            if writer_stop.load(Ordering::SeqCst) {
                                break;
                            }
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                }
            })
            .ok();
        let exit = loop {
            if shared.history.lock().unwrap().exit_code.is_some() {
                break HANGUP_EXIT;
            }
            let requested = *requested_size.lock().unwrap();
            if size != requested
                && self
                    .master
                    .as_ref()
                    .is_some_and(|master| master.resize(requested.into()).is_ok())
            {
                size = requested;
                *applied.lock().unwrap() = size;
                publish(&shared, &journal, size, String::new());
            }
            match self.child.try_wait() {
                Ok(Some(status)) => break status.exit_code(),
                Ok(None) => {}
                Err(_) => break 1,
            }
            thread::sleep(POLL_INTERVAL);
        };
        stop.store(true, Ordering::SeqCst);
        // Release the pseudo console before joining the reader: its output pipe
        // reaches EOF only once the side that writes it is gone.
        self.master.take();
        if let Some(pid) = self.child.process_id() {
            crate::platform::terminate_pid(pid);
            crate::platform::release_child(pid);
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(handle) = reader_handle {
            let _ = handle.join();
        }
        if let Some(handle) = writer_handle {
            let _ = handle.join();
        }
        let exit = *shared.history.lock().unwrap().exit_code.get_or_insert(exit);
        if let Some(journal) = journal.lock().unwrap().as_mut() {
            journal.finish(exit);
        }
        shared.changed.notify_all();
    }
}

fn publish(
    shared: &Shared,
    journal: &Mutex<Option<journal::Journal>>,
    size: Size,
    text: String,
) {
    let disk = {
        let mut journal = journal.lock().unwrap();
        journal.as_mut().map(|journal| journal.append(size, &text))
    };
    let snapshot = {
        let mut history = shared.history.lock().unwrap();
        history.size = size;
        history.append(text);
        if matches!(disk, Some(Ok(true))) {
            Some(journal::Snapshot::capture(&history))
        } else {
            None
        }
    };
    shared.changed.notify_all();
    let result = match (disk, snapshot) {
        (Some(Err(error)), _) => Err(error),
        (Some(Ok(true)), Some(snapshot)) => {
            let mut journal = journal.lock().unwrap();
            match journal.as_mut() {
                Some(journal) => journal.compact(snapshot),
                None => Ok(()),
            }
        }
        _ => Ok(()),
    };
    if let Err(error) = result {
        eprintln!("could not save terminal history: {error}");
        *journal.lock().unwrap() = None;
    }
}

#[cfg(unix)]
fn retry_io(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
    )
}

impl Drop for Process {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(Some(_))) {
            #[cfg(windows)]
            if let Some(pid) = self.child.process_id() {
                crate::platform::release_child(pid);
            }
            return;
        }
        #[cfg(unix)]
        {
            if let Some(group) = self
                .master
                .as_ref()
                .and_then(|master| master.process_group_leader())
            {
                unsafe { libc::kill(-group, libc::SIGHUP) };
            }
            if let Some(pid) = self.child.process_id() {
                unsafe { libc::kill(pid as i32, libc::SIGKILL) };
            }
        }
        #[cfg(windows)]
        if let Some(pid) = self.child.process_id() {
            crate::platform::terminate_pid(pid);
            crate::platform::release_child(pid);
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn decode_output(bytes: &mut Vec<u8>) -> String {
    let incomplete = match std::str::from_utf8(bytes) {
        Ok(_) => 0,
        Err(error) if error.error_len().is_none() => bytes.len() - error.valid_up_to(),
        Err(_) => (1..=3.min(bytes.len()))
            .rev()
            .find(|&count| {
                std::str::from_utf8(&bytes[bytes.len() - count..])
                    .is_err_and(|error| error.valid_up_to() == 0 && error.error_len().is_none())
            })
            .unwrap_or(0),
    };
    let end = bytes.len() - incomplete;
    let text = String::from_utf8_lossy(&bytes[..end]).into_owned();
    bytes.copy_within(end.., 0);
    bytes.truncate(incomplete);
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    #[cfg(unix)]
    fn an_interactive_pty_reads_input_resizes_and_drains_before_exit() {
        let cwd = tempfile::tempdir().unwrap();
        let initial = Size { rows: 24, cols: 80 };
        let mut command = CommandBuilder::new("/bin/sh");
        command.cwd(cwd.path());
        command.args(["-c", "stty -echo; printf 'READY\\n'; read input; printf 'answer=%s\\n' \"$input\"; stty size; pwd -P; exit 9"]);
        let pty = Pty::start(command, initial, None).unwrap();
        let mut cursor = None;
        let mut output = String::new();
        let deadline = Instant::now() + Duration::from_secs(6);
        loop {
            assert!(Instant::now() < deadline, "{output:?}");
            let page = pty.read(cursor).unwrap();
            cursor = Some(page.cursor);
            output.push_str(&page.data);
            if output.contains("READY") {
                break;
            }
            assert!(page.exit_code.is_none());
        }
        pty.resize(Size { rows: 41, cols: 96 });
        pty.write("你好\r".to_owned()).unwrap();
        loop {
            assert!(Instant::now() < deadline, "{output:?}");
            let page = pty.read(cursor).unwrap();
            cursor = Some(page.cursor);
            output.push_str(&page.data);
            if let Some(code) = page.exit_code {
                assert_eq!(code, 9);
                break;
            }
        }
        assert!(output.contains("answer=你好"), "{output:?}");
        assert!(output.contains("41 96"), "{output:?}");
        assert!(
            output.contains(cwd.path().canonicalize().unwrap().to_str().unwrap()),
            "{output:?}"
        );
    }

    #[test]
    #[cfg(windows)]
    fn a_windows_conpty_reads_input_resizes_and_exits() {
        let cwd = tempfile::tempdir().unwrap();
        let initial = Size { rows: 24, cols: 80 };
        let mut command = CommandBuilder::new("cmd.exe");
        command.arg("/D");
        command.cwd(cwd.path());
        let pty = Pty::start(command, initial, None).unwrap();
        let mut cursor = None;
        let mut output = String::new();
        let deadline = Instant::now() + Duration::from_secs(10);
        pty.write("echo READY\r\n".to_owned()).unwrap();
        loop {
            assert!(Instant::now() < deadline, "{output:?}");
            let page = pty.read(cursor).unwrap();
            cursor = Some(page.cursor);
            output.push_str(&page.data);
            if output.to_ascii_lowercase().contains("ready") {
                break;
            }
            assert!(page.exit_code.is_none());
        }
        pty.resize(Size { rows: 41, cols: 96 });
        pty.write("exit 9\r\n".to_owned()).unwrap();
        loop {
            assert!(Instant::now() < deadline, "{output:?}");
            let page = pty.read(cursor).unwrap();
            cursor = Some(page.cursor);
            output.push_str(&page.data);
            if let Some(code) = page.exit_code {
                assert_eq!(code, 9);
                break;
            }
        }
    }

    #[test]
    fn history_replays_bounded_pages_and_refuses_expired_cursors() {
        let mut history = History::default();
        for sequence in 0..HISTORY_LINES + 2 {
            history.append(format!("line {sequence:05}\n"));
        }
        let page = history.page(Some(0));
        assert!(page.reset);
        assert!(page.data.starts_with("line 00002\n"));
        assert!(page.caught_up);

        let mut history = History::default();
        let block = "好".repeat(16 * 1024);
        for _ in 0..200 {
            history.append(block.clone());
        }
        assert!(history.end - history.start <= HISTORY_BYTES as u64);
        let page = history.page(Some(0));
        assert!(page.reset && !page.caught_up);
        assert!(page.data.len() <= PAGE_BYTES);
        assert!(page.data.chars().all(|value| value == '好'));
        assert!(!history.page(Some(page.cursor)).reset);
    }

    #[test]
    fn output_decoding_carries_a_partial_character_across_reads() {
        let mut bytes = b"first \xff\xe4\xbd".to_vec();
        assert_eq!(decode_output(&mut bytes), "first �");
        bytes.extend_from_slice(b"\xa0 and next");
        assert_eq!(decode_output(&mut bytes), "你 and next");
        assert!(bytes.is_empty());
    }

    #[test]
    #[ignore = "focused terminal scrollback workload"]
    fn full_history_output_throughput() {
        let mut history = History::default();
        let block = "a".repeat(PAGE_BYTES);
        for _ in 0..128 {
            history.append(block.clone());
        }
        let started = Instant::now();
        for _ in 0..1024 {
            let cursor = history.end;
            history.append(block.clone());
            let page = history.page(Some(cursor));
            assert_eq!(page.data.len(), PAGE_BYTES);
        }
        assert_eq!(history.end - history.start, HISTORY_BYTES as u64);
        println!(
            "64 MiB appended and read with 8 MiB retained in {:?}",
            started.elapsed()
        );
    }

    #[test]
    #[ignore = "focused terminal journal workload"]
    fn bounded_journal_output_throughput() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("throughput.log");
        let shared = Shared::default();
        let journal = Mutex::new(Some(
            journal::Journal::create(&path, Size::INITIAL).unwrap(),
        ));
        let block = "a".repeat(PAGE_BYTES);
        let started = Instant::now();
        for _ in 0..1024 {
            let cursor = shared.history.lock().unwrap().end;
            publish(&shared, &journal, Size::INITIAL, block.clone());
            assert_eq!(
                shared.history.lock().unwrap().page(Some(cursor)).data.len(),
                PAGE_BYTES
            );
        }
        let elapsed = started.elapsed();
        assert!(journal.lock().unwrap().is_some());
        let restore_started = Instant::now();
        let archived = Archive::new(path);
        assert!(archived.read(Some(0)).unwrap().reset);
        println!(
            "64 MiB journaled and read in {elapsed:?}, first archive page in {:?}",
            restore_started.elapsed()
        );
    }
}
