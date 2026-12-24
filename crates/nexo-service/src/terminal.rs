use crate::{Service, ServiceError};
use nexo_core::terminal::{Archive, Pty, Size};
use nexo_proto::envelope::Request;
use nexo_proto::methods::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use uuid::Uuid;

const MAX_TERMINALS: usize = 64;
const MAX_PER_THREAD: usize = 16;
const MAX_PER_TAB: usize = 4;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Axis {
    Horizontal,
    Vertical,
}

#[derive(Clone, Deserialize, Serialize)]
struct SessionInfo {
    id: Uuid,
    thread_id: String,
    tab_id: Uuid,
    axis: Axis,
    number: usize,
    cwd: String,
}

#[derive(Clone)]
enum Process {
    Live(Arc<Pty>),
    Archived(Arc<Archive>),
}

struct Session {
    info: SessionInfo,
    process: Process,
}

impl Session {
    fn summary(&self) -> Value {
        let exit_code = match &self.process {
            Process::Live(pty) => pty.exit_code(),
            Process::Archived(archive) => Some(archive.exit_code()),
        };
        json!({
            "id": self.info.id.to_string(),
            "tabId": self.info.tab_id.to_string(),
            "axis": self.info.axis,
            "number": self.info.number,
            "cwd": self.info.cwd,
            "exitCode": exit_code,
        })
    }

    fn close(&self) {
        if let Process::Live(pty) = &self.process {
            pty.close();
        }
    }

    fn join(&self) {
        if let Process::Live(pty) = &self.process {
            pty.join();
        }
    }
}

pub(crate) struct Terminals {
    sessions: Vec<Session>,
    opening: HashSet<Uuid>,
    directory: PathBuf,
    stopping: bool,
    restored: bool,
}

impl Terminals {
    pub(crate) fn new(state_dir: &Path) -> Self {
        Self {
            sessions: Vec::new(),
            opening: HashSet::new(),
            directory: state_dir.join("terminals"),
            stopping: false,
            restored: false,
        }
    }

    fn index(&self) -> PathBuf {
        self.directory.join("sessions.json")
    }

    fn journal(&self, id: Uuid) -> PathBuf {
        self.directory.join(format!("{id}.log"))
    }

    fn save<'a>(
        &self,
        sessions: impl Iterator<Item = &'a SessionInfo>,
    ) -> Result<(), ServiceError> {
        let index = json!(sessions.collect::<Vec<_>>());
        nexo_core::private_file::write_json(&self.index(), &index).map_err(terminal_error)
    }

    pub(crate) fn restore(&mut self, threads: &[nexo_proto::entities::ThreadShell]) {
        if self.restored {
            return;
        }
        self.restored = true;
        if let Err(error) = self.load(threads) {
            eprintln!("could not restore terminal sessions: {error}");
        }
    }

    fn load(&mut self, threads: &[nexo_proto::entities::ThreadShell]) -> io::Result<()> {
        let index = match File::open(self.index()) {
            Ok(file) => serde_json::from_reader::<_, Vec<SessionInfo>>(file.take(1024 * 1024))?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(error) => return Err(error),
        };
        let threads: HashSet<_> = threads
            .iter()
            .filter(|thread| !thread.is_deleted())
            .map(|thread| thread.id.as_str())
            .collect();
        let mut kept = HashSet::new();
        for info in index.into_iter().take(MAX_TERMINALS) {
            let path = self.journal(info.id);
            if threads.contains(info.thread_id.as_str()) && path.is_file() && kept.insert(info.id) {
                let process = Process::Archived(Arc::new(Archive::new(path)));
                self.sessions.push(Session { info, process });
            }
        }
        if self.directory.exists() {
            for entry in fs::read_dir(&self.directory)? {
                let entry = entry?;
                let path = entry.path();
                let orphan = path
                    .file_stem()
                    .and_then(|stem| Uuid::parse_str(stem.to_str()?).ok())
                    .is_some_and(|id| !kept.contains(&id));
                if path.extension().is_some_and(|ext| ext == "log") && orphan {
                    remove_journal(&path);
                }
            }
        }
        Ok(())
    }

    fn take_removed(
        &mut self,
        keep: impl Fn(&SessionInfo) -> bool,
        thread_deleted: bool,
    ) -> (Vec<(PathBuf, Process)>, Result<(), ServiceError>) {
        if self.sessions.iter().all(|session| keep(&session.info)) {
            return (Vec::new(), Ok(()));
        }
        let saved = self.save(
            self.sessions
                .iter()
                .map(|session| &session.info)
                .filter(|info| keep(info)),
        );
        if saved.is_err() && !thread_deleted {
            return (Vec::new(), saved);
        }
        let mut removed = Vec::new();
        let directory = self.directory.clone();
        self.sessions.retain(|session| {
            if keep(&session.info) {
                return true;
            }
            session.close();
            removed.push((
                directory.join(format!("{}.log", session.info.id)),
                session.process.clone(),
            ));
            false
        });
        (removed, saved)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    thread_id: String,
    #[serde(default)]
    terminal_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Open {
    tab_id: Option<String>,
    axis: Option<Axis>,
}

#[derive(Deserialize)]
struct Read {
    cursor: Option<u64>,
}

#[derive(Deserialize)]
struct Write {
    data: String,
}

#[derive(Deserialize)]
struct Resize {
    cols: u16,
    rows: u16,
}

impl Service {
    pub(crate) fn terminal_command(&self, request: &Request) -> Result<Value, ServiceError> {
        let target: Target = payload(&request.payload)?;
        let thread_id = target.thread_id.as_str();
        match request.method {
            Method::TerminalList => {
                let terminals = self.terminals.lock().unwrap();
                let sessions: Vec<_> = terminals
                    .sessions
                    .iter()
                    .filter(|session| session.info.thread_id == thread_id)
                    .map(Session::summary)
                    .collect();
                Ok(json!({ "sessions": sessions }))
            }
            Method::TerminalOpen => {
                self.guard_preparation(request)?;
                let open: Open = payload(&request.payload)?;
                self.open_terminal(thread_id, terminal_id(&target)?, open)
            }
            Method::TerminalClose => {
                let id = terminal_id(&target)?;
                self.remove_terminals(|info| info.thread_id != thread_id || info.id != id, false)?;
                Ok(json!({}))
            }
            method => {
                let id = terminal_id(&target)?;
                let process = self
                    .terminals
                    .lock()
                    .unwrap()
                    .sessions
                    .iter()
                    .find(|session| session.info.thread_id == thread_id && session.info.id == id)
                    .map(|session| session.process.clone())
                    .ok_or_else(|| ServiceError::NotFound("the terminal is closed".into()))?;
                match method {
                    Method::TerminalRead => {
                        let read: Read = payload(&request.payload)?;
                        let page = match process {
                            Process::Live(pty) => pty.read(read.cursor).map_err(terminal_error)?,
                            Process::Archived(archive) => {
                                archive.read(read.cursor).map_err(terminal_error)?
                            }
                        };
                        Ok(json!(page))
                    }
                    Method::TerminalWrite => {
                        let write: Write = payload(&request.payload)?;
                        match process {
                            Process::Live(pty) => pty.write(write.data).map_err(terminal_error)?,
                            Process::Archived(_) => {
                                return Err(terminal_error("the terminal has exited"))
                            }
                        }
                        Ok(json!({}))
                    }
                    Method::TerminalResize => {
                        let Resize { cols, rows } = payload(&request.payload)?;
                        let size = Size { cols, rows };
                        if !size.valid() {
                            return Err(ServiceError::BadRequest(
                                "invalid terminal dimensions".into(),
                            ));
                        }
                        if let Process::Live(pty) = process {
                            pty.resize(size);
                        }
                        Ok(json!({}))
                    }
                    _ => unreachable!("only terminal methods are dispatched here"),
                }
            }
        }
    }

    fn remove_terminals(
        &self,
        keep: impl Fn(&SessionInfo) -> bool,
        thread_deleted: bool,
    ) -> Result<(), ServiceError> {
        let (removed, saved) = self
            .terminals
            .lock()
            .unwrap()
            .take_removed(keep, thread_deleted);
        finish_removed(removed);
        saved
    }

    fn open_terminal(&self, thread_id: &str, id: Uuid, open: Open) -> Result<Value, ServiceError> {
        let shell = self
            .store
            .thread(thread_id)?
            .filter(|shell| !shell.is_deleted())
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
        let cwd = self.workspace_for(&shell)?;
        let axis = open.axis.unwrap_or(Axis::Horizontal);
        let requested_tab = open.tab_id.as_deref().map(parse_id).transpose()?;

        let (directory, path, tab_id) = {
            let mut terminals = self.terminals.lock().unwrap();
            if terminals.stopping {
                return Err(terminal_error("the daemon is stopping"));
            }
            let sessions: Vec<_> = terminals
                .sessions
                .iter()
                .filter(|session| session.info.thread_id == thread_id)
                .collect();
            if let Some(existing) = sessions.iter().find(|session| session.info.id == id) {
                return Ok(existing.summary());
            }
            if terminals
                .sessions
                .iter()
                .any(|session| session.info.id == id)
                || terminals.opening.contains(&id)
            {
                return Err(ServiceError::BadRequest(
                    "terminal identifier is already in use".into(),
                ));
            }
            if sessions.len() + terminals.opening.len() >= MAX_PER_THREAD
                || terminals.sessions.len() + terminals.opening.len() >= MAX_TERMINALS
            {
                return Err(terminal_error("too many open terminals"));
            }
            let tab_id = match requested_tab {
                Some(tab) => {
                    let count = sessions
                        .iter()
                        .filter(|session| session.info.tab_id == tab)
                        .count();
                    if count == 0 {
                        return Err(ServiceError::NotFound("the terminal tab is closed".into()));
                    }
                    if count >= MAX_PER_TAB {
                        return Err(terminal_error("this tab already has four terminal panes"));
                    }
                    tab
                }
                None => id,
            };
            terminals.opening.insert(id);
            (terminals.directory.clone(), terminals.journal(id), tab_id)
        };

        let spawned = nexo_core::platform::create_private_dir_all(&directory)
            .map_err(|error| terminal_error(error.to_string()))
            .and_then(|()| {
                Pty::spawn(&cwd, &path).map_err(|error| {
                    remove_journal(&path);
                    terminal_error(error)
                })
            });
        let pty = match spawned {
            Ok(pty) => Arc::new(pty),
            Err(error) => {
                self.terminals.lock().unwrap().opening.remove(&id);
                return Err(error);
            }
        };

        let commit = {
            let mut terminals = self.terminals.lock().unwrap();
            terminals.opening.remove(&id);
            if terminals.stopping {
                Err(terminal_error("the daemon is stopping"))
            } else {
                let sessions: Vec<_> = terminals
                    .sessions
                    .iter()
                    .filter(|session| session.info.thread_id == thread_id)
                    .collect();
                if sessions.len() >= MAX_PER_THREAD || terminals.sessions.len() >= MAX_TERMINALS {
                    Err(terminal_error("too many open terminals"))
                } else if requested_tab.is_some()
                    && {
                        let count = sessions
                            .iter()
                            .filter(|session| session.info.tab_id == tab_id)
                            .count();
                        count == 0 || count >= MAX_PER_TAB
                    }
                {
                    let count = sessions
                        .iter()
                        .filter(|session| session.info.tab_id == tab_id)
                        .count();
                    if count == 0 {
                        Err(ServiceError::NotFound("the terminal tab is closed".into()))
                    } else {
                        Err(terminal_error("this tab already has four terminal panes"))
                    }
                } else {
                    let number = (1..)
                        .find(|number| {
                            !sessions
                                .iter()
                                .any(|session| session.info.number == *number)
                        })
                        .unwrap();
                    let info = SessionInfo {
                        id,
                        thread_id: thread_id.to_owned(),
                        tab_id,
                        axis,
                        number,
                        cwd: cwd.to_string_lossy().into_owned(),
                    };
                    let same_tab =
                        |info: &SessionInfo| info.thread_id == thread_id && info.tab_id == tab_id;
                    let mut index: Vec<_> = terminals
                        .sessions
                        .iter()
                        .map(|session| session.info.clone())
                        .collect();
                    for existing in index.iter_mut().filter(|info| same_tab(info)) {
                        existing.axis = axis;
                    }
                    index.push(info.clone());
                    if let Err(error) = terminals.save(index.iter()) {
                        Err(error)
                    } else {
                        for session in terminals
                            .sessions
                            .iter_mut()
                            .filter(|session| same_tab(&session.info))
                        {
                            session.info.axis = axis;
                        }
                        let session = Session {
                            info,
                            process: Process::Live(Arc::clone(&pty)),
                        };
                        let summary = session.summary();
                        terminals.sessions.push(session);
                        Ok(summary)
                    }
                }
            }
        };
        match commit {
            Ok(summary) => Ok(summary),
            Err(error) => {
                pty.close();
                pty.join();
                remove_journal(&path);
                Err(error)
            }
        }
    }

    pub(crate) fn close_thread_terminals(&self, thread_id: &str) {
        if let Err(error) = self.remove_terminals(|info| info.thread_id != thread_id, true) {
            eprintln!("could not delete terminal records: {error}");
        }
    }

    pub(crate) fn shutdown_terminals(&self) {
        let removed = {
            let mut terminals = self.terminals.lock().unwrap();
            terminals.stopping = true;
            std::mem::take(&mut terminals.sessions)
        };
        stop(removed);
    }
}

fn finish_removed(removed: Vec<(PathBuf, Process)>) {
    for (path, process) in removed {
        if let Process::Live(pty) = process {
            pty.join();
        }
        remove_journal(&path);
    }
}

fn stop(sessions: Vec<Session>) {
    for session in &sessions {
        session.close();
    }
    for session in &sessions {
        session.join();
    }
}

fn remove_journal(path: &Path) {
    match fs::remove_file(path) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => eprintln!("could not delete terminal journal: {error}"),
    }
}

fn payload<'de, T: Deserialize<'de>>(value: &'de Value) -> Result<T, ServiceError> {
    T::deserialize(value).map_err(|error| ServiceError::BadRequest(error.to_string()))
}

fn terminal_id(target: &Target) -> Result<Uuid, ServiceError> {
    parse_id(target.terminal_id.as_deref().unwrap_or_default())
}

fn parse_id(id: &str) -> Result<Uuid, ServiceError> {
    Uuid::parse_str(id).map_err(|_| ServiceError::BadRequest("invalid terminal identifier".into()))
}

fn terminal_error(error: impl Into<String>) -> ServiceError {
    ServiceError::Refused(nexo_proto::error::Error::new(
        nexo_proto::error::ErrorCode::RuntimeGone,
        error,
        nexo_proto::error::Retry::Never,
    ))
}
