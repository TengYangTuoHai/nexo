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
use rusqlite::Connection;
use std::path::Path;
use std::sync::mpsc::{self, Sender};
use std::thread::JoinHandle;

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
