//! The single writer.
//!
//! One thread owns the only [`rusqlite::Connection`]. Every operation — reads
//! included — is a closure handed to that thread, so writes are serialised
//! without a lock anyone can forget to take, and no synchronous SQL can run on a
//! UI thread or an async worker by accident.
//!
//! Reads are short indexed queries; the network send that follows one happens
//! outside the closure, so a slow client can never hold up a write.

use crate::error::StoreError;
use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::mpsc::{self, Sender};
use std::thread::JoinHandle;

const MAX_READ_POOL: usize = 4;

/// A small pool of read-only WAL connections so concurrent reads (e.g., FTS5
/// message search) never starve the writer thread or pay open/pragma overhead
/// on every call.
pub struct ReadPool {
    path: PathBuf,
    idle: Mutex<Vec<Connection>>,
}

impl ReadPool {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            idle: Mutex::new(Vec::new()),
        }
    }

    pub fn get(&self) -> Result<PooledRead<'_>, StoreError> {
        let connection = self
            .idle
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .pop();
        let connection = match connection {
            Some(connection) => connection,
            None => open_read_only(&self.path)?,
        };
        Ok(PooledRead {
            pool: self,
            connection: Some(connection),
        })
    }

    /// Drops every idle cached read connection (e.g., before offline VACUUM /
    /// TRUNCATE checkpointing).
    pub fn clear(&self) {
        self.idle
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clear();
    }
}

pub struct PooledRead<'a> {
    pool: &'a ReadPool,
    connection: Option<Connection>,
}

impl std::ops::Deref for PooledRead<'_> {
    type Target = Connection;

    fn deref(&self) -> &Self::Target {
        self.connection.as_ref().expect("connection present")
    }
}

impl std::ops::DerefMut for PooledRead<'_> {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.connection.as_mut().expect("connection present")
    }
}

impl Drop for PooledRead<'_> {
    fn drop(&mut self) {
        if let Some(connection) = self.connection.take() {
            let mut idle = self
                .pool
                .idle
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if idle.len() < MAX_READ_POOL {
                idle.push(connection);
            }
        }
    }
}

fn open_read_only(path: &Path) -> Result<Connection, StoreError> {
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    for pragma in [
        "PRAGMA busy_timeout=5000",
        "PRAGMA cache_size=-16000",
        "PRAGMA temp_store=MEMORY",
    ] {
        connection.execute_batch(pragma)?;
    }
    Ok(connection)
}

type Job = Box<dyn FnOnce(&Connection) + Send + 'static>;

/// A thread that owns the connection and runs one statement batch at a time.
pub struct DbWorker {
    jobs: Option<Sender<Job>>,
    thread: Option<JoinHandle<()>>,
}

impl DbWorker {
    pub fn open(path: &Path) -> Result<DbWorker, StoreError> {
        let connection = Connection::open(path)
            .map_err(|error| StoreError::Io(path.display().to_string(), io_error(&error)))?;
        if connection.pragma_query_value(None, "page_count", |row| row.get::<_, i64>(0))? == 0 {
            connection.pragma_update(None, "auto_vacuum", "INCREMENTAL")?;
        }
        // WAL so a reader never blocks the writer; NORMAL is durable across a
        // process crash and leaves the fsync to the OS, which is the trade a
        // local daemon makes. busy_timeout covers a second process opening the
        // same file, which should not happen but must not hang.
        for pragma in [
            "PRAGMA journal_mode=WAL",
            "PRAGMA synchronous=NORMAL",
            "PRAGMA busy_timeout=5000",
            "PRAGMA foreign_keys=ON",
            "PRAGMA cache_size=-32000",
            "PRAGMA temp_store=MEMORY",
        ] {
            connection
                .execute_batch(pragma)
                .map_err(|error| StoreError::Io(path.display().to_string(), io_error(&error)))?;
        }

        let (jobs, inbox) = mpsc::channel::<Job>();
        let thread = std::thread::Builder::new()
            .name("nexo-store".to_owned())
            .spawn(move || {
                while let Ok(job) = inbox.recv() {
                    job(&connection);
                }
            })
            .map_err(|error| StoreError::Io("nexo-store".to_owned(), error))?;

        Ok(DbWorker {
            jobs: Some(jobs),
            thread: Some(thread),
        })
    }

    /// Runs `work` on the writer thread and waits for its answer.
    pub fn call<T>(&self, work: impl FnOnce(&Connection) -> Result<T, StoreError> + Send + 'static) -> Result<T, StoreError>
    where
        T: Send + 'static,
    {
        let (reply, answers) = mpsc::channel();
        self.send(Box::new(move |connection| {
            let _ = reply.send(work(connection));
        }))?;
        answers.recv().map_err(|_| StoreError::Closed)?
    }

    /// Hands work to the writer thread without waiting. Used by nothing yet; it
    /// exists so a caller that must not block (a Pi reader thread) can queue a
    /// write and carry on.
    pub fn send(&self, job: Job) -> Result<(), StoreError> {
        self.jobs
            .as_ref()
            .ok_or(StoreError::Closed)?
            .send(job)
            .map_err(|_| StoreError::Closed)
    }
}

impl Drop for DbWorker {
    fn drop(&mut self) {
        // Closing the channel ends the loop; the connection goes with the thread.
        self.jobs = None;
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// A SQLite failure surfaced as an I/O failure, which is what it usually is: the
/// file is not there, not writable, or locked by someone else.
fn io_error(error: &rusqlite::Error) -> std::io::Error {
    std::io::Error::other(error.to_string())
}
