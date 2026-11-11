//! What can go wrong with the store, and what the caller should do about it.

use std::fmt;

/// A store operation failed.
#[derive(Debug)]
pub enum StoreError {
    /// The database could not be opened or created.
    Io(String, std::io::Error),
    /// SQLite refused a statement. The message is SQLite's own, which is the part
    /// worth reading in a log.
    Sql(String),
    /// A migration could not be applied. The file is left untouched: a failed
    /// migration must never be papered over by starting from an empty database.
    Migration(String),
    /// The file holds something this build cannot make sense of — a newer schema,
    /// a sequence that does not fit, a row whose JSON is not the entity it claims.
    Corrupt(String),
    /// The writer thread is gone, so the store is closed.
    Closed,
    Conflict(String),
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StoreError::Io(path, error) => write!(f, "cannot reach {path}: {error}"),
            StoreError::Sql(message) => write!(f, "sqlite refused the statement: {message}"),
            StoreError::Migration(message) => {
                write!(f, "the store's schema could not be updated: {message}")
            }
            StoreError::Corrupt(message) => {
                write!(f, "the store holds something unreadable: {message}")
            }
            StoreError::Conflict(message) => write!(f, "{message}"),
            StoreError::Closed => write!(f, "the store is closed"),
        }
    }
}

impl std::error::Error for StoreError {}

impl From<serde_json::Error> for StoreError {
    fn from(error: serde_json::Error) -> Self {
        StoreError::Corrupt(error.to_string())
    }
}

impl From<rusqlite::Error> for StoreError {
    fn from(error: rusqlite::Error) -> Self {
        StoreError::Sql(error.to_string())
    }
}
