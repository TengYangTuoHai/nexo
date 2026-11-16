//! Turning a service failure into the error a client is given.
//!
//! The protocol's codes are fixed (T2), so the job here is choosing which one
//! matches, and keeping the message something a user can act on. "Pi is not
//! running" and "Pi is not installed on this machine" are different answers, and
//! both are different from "the daemon could not tell whether Pi got your prompt".

use nexo_core::runtime::RuntimeError;
use nexo_proto::error::{Error, ErrorCode, Retry};
use nexo_store::StoreError;

/// Anything that can stop a command from completing.
#[derive(Debug)]
pub enum ServiceError {
    /// The store refused a read or write.
    Store(StoreError),
    /// The runtime could not run the request.
    Runtime(RuntimeError),
    /// The payload was not usable.
    BadRequest(String),
    /// The thread, project or checkout the request named is not there.
    NotFound(String),
    /// Pi refused, and the reason is Pi's words.
    Pi(String),
    /// The protocol declares this method and this build does not carry it out.
    Unsupported(String),
    /// A failure already expressed as a protocol error, because the service added
    /// details no other variant can carry.
    Refused(Error),
}

impl ServiceError {
    /// The error a client is given.
    ///
    /// The `retry` value is the part that matters most: `sameCommand` means the
    /// client may send the identical request again and the daemon will not run it
    /// twice, while `newCommand` means the daemon cannot say what happened and a
    /// repeat under the same id would be a guess.
    pub fn into_error(&self) -> Error {
        match self {
            ServiceError::Store(StoreError::Conflict(message)) => {
                Error::new(ErrorCode::Conflict, message, Retry::Never)
            }
            ServiceError::Store(error) => Error::new(
                ErrorCode::Internal,
                format!("the daemon could not use its own store: {error}"),
                Retry::SameCommand,
            ),
            ServiceError::BadRequest(message) => {
                Error::new(ErrorCode::BadRequest, message, Retry::Never)
            }
            ServiceError::NotFound(message) => {
                Error::new(ErrorCode::NotFound, message, Retry::Never)
            }
            ServiceError::Pi(message) => Error::new(ErrorCode::Internal, message, Retry::Never),
            ServiceError::Unsupported(message) => {
                Error::new(ErrorCode::UnsupportedCapability, message, Retry::Never)
            }
            ServiceError::Refused(error) => error.clone(),
            ServiceError::Runtime(error) => match error {
                RuntimeError::WorkspaceMissing(path) => Error::new(
                    ErrorCode::NotFound,
                    format!("that thread's checkout is gone: {path}"),
                    Retry::Never,
                )
                .with_details(serde_json::json!({ "path": path })),
                RuntimeError::PiMissing(reason) => Error::new(
                    ErrorCode::UnsupportedCapability,
                    reason,
                    // Installing Pi is a fix a user can make, and the retry is a
                    // fresh action rather than the same one.
                    Retry::NewCommand,
                ),
                RuntimeError::Startup(reason) => Error::new(
                    ErrorCode::RuntimeGone,
                    format!("Pi could not be started: {reason}"),
                    Retry::NewCommand,
                ),
                RuntimeError::AtCapacity { limit } => Error::new(
                    nexo_proto::error::ErrorCode::Capacity,
                    format!("{limit} threads already have a running Pi process"),
                    Retry::NewCommand,
                ),
                RuntimeError::Gone(reason) => Error::new(
                    ErrorCode::RuntimeGone,
                    format!("Pi is no longer running: {reason}"),
                    Retry::NewCommand,
                ),
                RuntimeError::NotStarted => Error::new(
                    ErrorCode::RuntimeGone,
                    "that thread has no running Pi process yet",
                    Retry::NewCommand,
                ),
                RuntimeError::Pi(reason) => Error::new(ErrorCode::Internal, reason, Retry::Never),
                // The one case where the daemon must not claim to know.
                RuntimeError::Timeout(_) => Error::new(
                    ErrorCode::Timeout,
                    "Pi did not answer, so the daemon cannot say whether the action happened",
                    Retry::Never,
                ),
            },
        }
    }

    /// Whether this failure leaves the outcome unknown, which is the case that
    /// must not be recorded as a plain failure.
    #[must_use]
    pub fn outcome_unknown(&self) -> bool {
        matches!(self, ServiceError::Runtime(RuntimeError::Timeout(_)))
            || matches!(self, ServiceError::Refused(error) if error.details.as_ref()
                .and_then(|details| details.get("outcomeUnknown"))
                .and_then(serde_json::Value::as_bool) == Some(true))
    }
}

impl std::fmt::Display for ServiceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ServiceError::Store(error) => write!(f, "{error}"),
            ServiceError::Runtime(error) => write!(f, "{error}"),
            ServiceError::BadRequest(message)
            | ServiceError::NotFound(message)
            | ServiceError::Pi(message)
            | ServiceError::Unsupported(message) => write!(f, "{message}"),
            ServiceError::Refused(error) => write!(f, "{}", error.message),
        }
    }
}

impl std::error::Error for ServiceError {}

impl From<StoreError> for ServiceError {
    fn from(error: StoreError) -> Self {
        ServiceError::Store(error)
    }
}

impl From<Error> for ServiceError {
    fn from(error: Error) -> Self {
        ServiceError::Refused(error)
    }
}

impl From<RuntimeError> for ServiceError {
    fn from(error: RuntimeError) -> Self {
        ServiceError::Runtime(error)
    }
}
