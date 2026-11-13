//! Directory listings for the project picker, on the machine that owns the projects.
use crate::ServiceError;
use serde_json::{json, Value};
use std::path::PathBuf;

pub(crate) fn browse(input: &str) -> Result<Value, ServiceError> {
    let path = if input.is_empty() || input == "~" || input == "~/" {
        PathBuf::from(
            std::env::var_os("HOME")
                .ok_or_else(|| ServiceError::BadRequest("Home directory is unavailable".into()))?,
        )
    } else if let Some(rest) = input.strip_prefix("~/") {
        PathBuf::from(
            std::env::var_os("HOME")
                .ok_or_else(|| ServiceError::BadRequest("Home directory is unavailable".into()))?,
        )
        .join(rest)
    } else {
        PathBuf::from(input)
    };
    if !path.is_absolute() {
        return Err(ServiceError::BadRequest(
            "Enter an absolute directory path".into(),
        ));
    }
    let path = path.canonicalize().map_err(|error| {
        ServiceError::BadRequest(format!("Cannot open {}: {error}", path.display()))
    })?;
    let entries = std::fs::read_dir(&path).map_err(|error| {
        ServiceError::BadRequest(format!("Cannot read {}: {error}", path.display()))
    })?;
    let mut names = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| {
            ServiceError::BadRequest(format!("Cannot read {}: {error}", path.display()))
        })?;
        // File types avoid a metadata call for ordinary entries; follow symlinks.
        let is_directory = entry
            .file_type()
            .map(|kind| {
                kind.is_dir()
                    || (kind.is_symlink()
                        && std::fs::metadata(entry.path())
                            .map(|metadata| metadata.is_dir())
                            .unwrap_or(false))
            })
            .unwrap_or(false);
        if is_directory {
            if let Ok(name) = entry.file_name().into_string() {
                names.push(name);
            }
        }
    }
    names.sort_by_key(|name| name.to_lowercase());
    let path = path
        .to_str()
        .ok_or_else(|| ServiceError::BadRequest("Directory path is not valid Unicode".into()))?;
    Ok(json!({ "path": path, "entries": names }))
}
