//! Thread image reads and prompt image/file attachment validation and storage.

use crate::Service;
use crate::error::ServiceError;
use base64::Engine as _;
use nexo_proto::entities::{CallImage, ImageFile, PromptFile, PromptImage, StoredFile};
use nexo_proto::{
    MAX_FRAME_BYTES, MAX_PROMPT_ATTACHMENT_BYTES, MAX_PROMPT_FILE_BYTES, MAX_PROMPT_FILES,
    MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_IMAGES,
};
use serde_json::Value;
use std::fs;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// The most image bytes one `threads.imageFile` answer carries: base64 spends
/// four bytes on every three, and the envelope has to fit in the frame around
/// them. A file past it is refused before it is read, so the daemon does not hold
/// a picture no socket can send.
const MAX_IMAGE_FILE_BYTES: u64 = (MAX_FRAME_BYTES as u64 - 16 * 1024) / 4 * 3;

/// What Pi can be shown. Its `ImageContent` carries these four; anything else
/// fails the whole turn rather than the one attachment, so it is refused here.
const PROMPT_IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

impl Service {
    /// Writes a prompt's files beside the thread and returns what its row keeps.
    ///
    /// The bytes stay in the daemon's state directory rather than in the event
    /// log: a transcript page carries file cards, while the agent reads the file
    /// through the absolute path named in the prompt.
    pub(crate) fn save_prompt_files(
        &self,
        thread_id: &str,
        files: Vec<PromptFile>,
    ) -> Result<Vec<StoredFile>, ServiceError> {
        if files.is_empty() {
            return Ok(Vec::new());
        }
        let directory = nexo_store::blobs::thread_directory(&self.state_dir, thread_id);
        fs::create_dir_all(&directory).map_err(|error| {
            ServiceError::BadRequest(format!("could not store attached files: {error}"))
        })?;
        let mut stored = Vec::with_capacity(files.len());
        let mut written = Vec::with_capacity(files.len());
        for file in files {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(&file.data)
                .map_err(|error| {
                    ServiceError::BadRequest(format!(
                        "the attached file {:?} is not valid base64: {error}",
                        file.name
                    ))
                })?;
            let path = directory.join(format!("{}-{}", Uuid::new_v4(), safe_file_name(&file.name)));
            if let Err(error) = fs::write(&path, &bytes) {
                for path in written {
                    let _ = fs::remove_file(path);
                }
                return Err(ServiceError::BadRequest(format!(
                    "could not store the attached file {:?}: {error}",
                    file.name
                )));
            }
            written.push(path.clone());
            stored.push(StoredFile {
                name: file.name,
                mime_type: file.mime_type,
                size: bytes.len() as u64,
                path: path.to_string_lossy().into_owned(),
            });
        }
        Ok(stored)
    }

    pub(super) fn remove_thread_attachments(&self, thread_id: &str) {
        let directory = nexo_store::blobs::thread_directory(&self.state_dir, thread_id);
        let _ = fs::remove_dir_all(directory);
    }

    /// The bytes behind one reference in a call's details.
    ///
    /// A read: a window asks when the row is on screen and asks again after a
    /// reconnect, and neither may write a receipt or start anything. The answer
    /// travels in one frame, so an image past that bound is refused with a message
    /// here rather than dropped by the socket halfway through.
    pub(super) fn call_image(
        &self,
        thread_id: &str,
        reference: &str,
    ) -> Result<CallImage, ServiceError> {
        if !nexo_store::blobs::is_ref_name(reference) {
            return Err(ServiceError::BadRequest(format!(
                "{reference:?} is not an image reference"
            )));
        }
        let bytes = nexo_store::blobs::read_image(&self.state_dir, thread_id, reference).map_err(
            |error| {
                ServiceError::NotFound(format!(
                    "this thread holds no image {reference}: {error}"
                ))
            },
        )?;
        let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
        // The frame carries the JSON envelope around the base64, and the envelope
        // is small but not nothing.
        let envelope = 16 * 1024;
        if data.len() + envelope > MAX_FRAME_BYTES {
            return Err(ServiceError::BadRequest(format!(
                "the image is {} bytes, past what one frame carries",
                bytes.len()
            )));
        }
        Ok(CallImage {
            thread_id: thread_id.to_owned(),
            reference: reference.to_owned(),
            mime_type: nexo_store::blobs::image_mime(&bytes)
                .unwrap_or("application/octet-stream")
                .to_owned(),
            bytes: bytes.len() as u64,
            data,
        })
    }

    /// The bytes of one image file a reply named by path.
    ///
    /// A read, like `call_image`: a window asks when the picture is drawn and
    /// again after a reconnect, and neither may write a receipt. A relative
    /// destination is resolved against the thread's workspace — the directory the
    /// agent ran in, which is the one its relative link means.
    ///
    /// What it serves is bounded by what a picture is, not by where it sits: only
    /// a regular file whose own bytes are one of the formats this build reads is
    /// answered, so a reply that names a document, a directory or a device gets a
    /// refusal instead of an opaque blob in an image box.
    pub(super) fn image_file(
        &self,
        thread_id: &str,
        path: &str,
    ) -> Result<ImageFile, ServiceError> {
        if path.is_empty() || path.contains('\0') {
            return Err(ServiceError::BadRequest(
                "an image file needs a path".to_owned(),
            ));
        }
        let shell = self
            .store
            .thread(thread_id)?
            .filter(|shell| !shell.is_deleted())
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
        let named = Path::new(path);
        let candidate = if named.is_absolute() {
            named.to_path_buf()
        } else {
            let workspace = match self.workspace_for(&shell) {
                Ok(workspace) => workspace,
                // A thread that has not been given a place to run has no directory
                // a relative destination could mean.
                Err(ServiceError::Runtime(nexo_core::runtime::RuntimeError::NotStarted)) => {
                    return Err(ServiceError::BadRequest(format!(
                        "{path:?} is relative and this thread has no workspace yet"
                    )));
                }
                Err(error) => return Err(error),
            };
            workspace.join(named)
        };
        let file = fs::canonicalize(&candidate).map_err(|error| {
            ServiceError::NotFound(format!("{}: {error}", candidate.display()))
        })?;
        let info = fs::metadata(&file)
            .map_err(|error| ServiceError::NotFound(format!("{}: {error}", file.display())))?;
        if !info.is_file() {
            return Err(ServiceError::BadRequest(format!(
                "{} is not a regular file",
                file.display()
            )));
        }
        if info.len() > MAX_IMAGE_FILE_BYTES {
            return Err(ServiceError::BadRequest(format!(
                "{} is {} bytes, past the {} bytes one answer carries",
                file.display(),
                info.len(),
                MAX_IMAGE_FILE_BYTES
            )));
        }
        // The read is bounded as well: a file that grows between the stat and the
        // read must not grow the answer.
        let mut bytes = Vec::new();
        fs::File::open(&file)
            .and_then(|handle| handle.take(MAX_IMAGE_FILE_BYTES + 1).read_to_end(&mut bytes))
            .map_err(|error| ServiceError::NotFound(format!("{}: {error}", file.display())))?;
        if bytes.len() as u64 > MAX_IMAGE_FILE_BYTES {
            return Err(ServiceError::BadRequest(format!(
                "{} grew past the {} bytes one answer carries",
                file.display(),
                MAX_IMAGE_FILE_BYTES
            )));
        }
        let mime_type = nexo_store::blobs::image_mime(&bytes).ok_or_else(|| {
            ServiceError::BadRequest(format!(
                "{} is not an image this build reads (PNG, GIF, JPEG or WebP)",
                file.display()
            ))
        })?;
        let (width, height) = match nexo_store::blobs::image_dimensions(&bytes) {
            Some((width, height)) => (Some(width), Some(height)),
            None => (None, None),
        };
        let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
        Ok(ImageFile {
            thread_id: thread_id.to_owned(),
            path: file.to_string_lossy().into_owned(),
            mime_type: mime_type.to_owned(),
            bytes: bytes.len() as u64,
            width,
            height,
            data,
        })
    }

    /// Resolves a `storedFiles` path to the file it names, refusing anything
    /// that is not a real file inside this daemon's attachments directory (and
    /// never a tool-call screenshot inside an `images/` subdirectory).
    ///
    /// When `scoped_thread` is `Some(thread_id)`, the file must additionally
    /// belong to that thread's own attachments directory, preventing one thread
    /// from referencing another thread's stored attachments.
    pub(crate) fn stored_file_path(
        &self,
        scoped_thread: Option<&str>,
        raw: &str,
    ) -> Result<PathBuf, ServiceError> {
        let candidate = Path::new(raw);
        let outside = || {
            ServiceError::BadRequest(
                "storedFiles has a path outside this daemon's attachments".to_owned(),
            )
        };
        if !candidate.is_absolute() || !candidate.is_file() {
            return Err(outside());
        }
        let root = match scoped_thread {
            Some(thread_id) => nexo_store::blobs::thread_directory(&self.state_dir, thread_id),
            None => nexo_store::blobs::attachments_root(&self.state_dir),
        };
        let canonical_root = fs::canonicalize(&root).map_err(|_| outside())?;
        let canonical = fs::canonicalize(candidate).map_err(|_| outside())?;
        if !canonical.starts_with(&canonical_root) {
            return Err(outside());
        }
        // Call screenshots live under `<attachments>/<thread>/images/` and are
        // never valid user `storedFiles`.
        let rel = canonical.strip_prefix(&canonical_root).map_err(|_| outside())?;
        let in_images = match scoped_thread {
            Some(_) => rel.components().next().is_some_and(|c| c.as_os_str() == "images"),
            None => rel.components().nth(1).is_some_and(|c| c.as_os_str() == "images"),
        };
        if in_images {
            return Err(outside());
        }
        Ok(canonical)
    }

    pub(crate) fn remove_stored_files(&self, files: &[StoredFile]) {
        for file in files {
            if let Ok(path) = self.stored_file_path(None, &file.path) {
                let _ = fs::remove_file(path);
            }
        }
    }

    /// Validates pre-existing `stored` files and writes any newly uploaded `raw`
    /// files, returning `(all_files, newly_saved_files)` so a failed admission
    /// can roll back only what this request created without deleting pre-existing
    /// attachments.
    pub(crate) fn check_stored_files(
        &self,
        thread_id: &str,
        scope_to_thread: bool,
        mut stored: Vec<StoredFile>,
        raw: Vec<PromptFile>,
    ) -> Result<(Vec<StoredFile>, Vec<StoredFile>), ServiceError> {
        let scope = scope_to_thread.then_some(thread_id);
        for file in &stored {
            self.stored_file_path(scope, &file.path)?;
        }
        let newly_saved = if !raw.is_empty() {
            self.save_prompt_files(thread_id, raw)?
        } else {
            Vec::new()
        };
        stored.extend(newly_saved.iter().cloned());
        Ok((stored, newly_saved))
    }
}

/// The images a prompt carries, and the budget they are held to.
///
/// The daemon checks this itself even though the GUI checks a paste before it
/// accepts one: the numbers [`MAX_PROMPT_IMAGES`] and [`MAX_PROMPT_IMAGE_BYTES`]
/// exist because a frame above them cannot be sent at all, so a client that
/// skipped its own check would have its request refused by the socket after the
/// files had been read.
pub(crate) fn images_of(payload: &Value) -> Result<Vec<PromptImage>, ServiceError> {
    let Some(value) = payload.get("images") else {
        return Ok(Vec::new());
    };
    let items = value.as_array().ok_or_else(|| {
        ServiceError::BadRequest("images has to be a list of { data, mimeType }".to_owned())
    })?;
    if items.len() > MAX_PROMPT_IMAGES {
        return Err(ServiceError::BadRequest(format!(
            "a prompt carries at most {MAX_PROMPT_IMAGES} images"
        )));
    }
    let mut images = Vec::with_capacity(items.len());
    let mut bytes = 0;
    for item in items {
        let data = item
            .get("data")
            .and_then(Value::as_str)
            .filter(|data| !data.is_empty())
            .ok_or_else(|| {
                ServiceError::BadRequest("an image carries no base64 data".to_owned())
            })?;
        let mime_type = item
            .get("mimeType")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if !PROMPT_IMAGE_TYPES.contains(&mime_type) {
            return Err(ServiceError::BadRequest(format!(
                "{mime_type:?} is not an image a prompt can carry; use {}",
                PROMPT_IMAGE_TYPES.join(", ")
            )));
        }
        bytes += base64_bytes(data);
        images.push(PromptImage {
            data: data.to_owned(),
            mime_type: mime_type.to_owned(),
        });
    }
    if bytes > MAX_PROMPT_IMAGE_BYTES {
        return Err(ServiceError::BadRequest(format!(
            "a prompt's images total at most {} MiB",
            MAX_PROMPT_IMAGE_BYTES / (1024 * 1024)
        )));
    }
    Ok(images)
}

/// The bytes a base64 string decodes to, without decoding it: four characters
/// carry three bytes. Padding rounds the other way, which for a budget check is
/// the safe direction.
fn base64_bytes(encoded: &str) -> usize {
    encoded.len() * 3 / 4
}

/// The files a prompt carries, held to their own count and byte budget. The
/// combined image + file budget is checked separately because the frame they
/// share is one socket frame.
pub(crate) fn files_of(payload: &Value) -> Result<Vec<PromptFile>, ServiceError> {
    let Some(value) = payload.get("files") else {
        return Ok(Vec::new());
    };
    let items = value.as_array().ok_or_else(|| {
        ServiceError::BadRequest("files has to be a list of { name, mimeType, data }".to_owned())
    })?;
    if items.len() > MAX_PROMPT_FILES {
        return Err(ServiceError::BadRequest(format!(
            "a prompt carries at most {MAX_PROMPT_FILES} files"
        )));
    }
    let mut files = Vec::with_capacity(items.len());
    let mut bytes = 0;
    for item in items {
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .ok_or_else(|| ServiceError::BadRequest("a file carries no name".to_owned()))?;
        let data = item
            .get("data")
            .and_then(Value::as_str)
            .filter(|data| !data.is_empty())
            .ok_or_else(|| ServiceError::BadRequest("a file carries no base64 data".to_owned()))?;
        bytes += base64_bytes(data);
        files.push(PromptFile {
            name: name.to_owned(),
            mime_type: item
                .get("mimeType")
                .and_then(Value::as_str)
                .filter(|mime| !mime.is_empty())
                .unwrap_or("application/octet-stream")
                .to_owned(),
            data: data.to_owned(),
        });
    }
    if bytes > MAX_PROMPT_FILE_BYTES {
        return Err(ServiceError::BadRequest(format!(
            "a prompt's files total at most {} MiB",
            MAX_PROMPT_FILE_BYTES / (1024 * 1024)
        )));
    }
    Ok(files)
}

/// Files a client already had written, as a queue promotion names them. The
/// service checks that every path belongs to its own attachment directory before
/// using or cleaning one.
pub(crate) fn stored_files_of(payload: &Value) -> Result<Vec<StoredFile>, ServiceError> {
    match payload.get("storedFiles") {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(value) => serde_json::from_value::<Vec<StoredFile>>(value.clone()).map_err(|error| {
            ServiceError::BadRequest(format!("storedFiles are not valid: {error}"))
        }),
    }
}

/// The frame budget images and files share. `images_of` and `files_of` each
/// enforce their own ceiling; this stops a prompt from carrying both at once.
pub(crate) fn check_attachment_budget(
    images: &[PromptImage],
    files: &[PromptFile],
) -> Result<(), ServiceError> {
    let bytes = images
        .iter()
        .map(|image| base64_bytes(&image.data))
        .sum::<usize>()
        + files
            .iter()
            .map(|file| base64_bytes(&file.data))
            .sum::<usize>();
    if bytes > MAX_PROMPT_ATTACHMENT_BYTES {
        return Err(ServiceError::BadRequest(format!(
            "a prompt's images and files total at most {} MiB",
            MAX_PROMPT_ATTACHMENT_BYTES / (1024 * 1024)
        )));
    }
    Ok(())
}

/// The prompt Pi sees when it carries files: the user's words and the workspace
/// paths a tool can open. The row keeps the original text and file cards.
pub(crate) fn prompt_text_with_files(text: &str, files: &[StoredFile]) -> String {
    if files.is_empty() {
        return text.to_owned();
    }
    let mut prompt = text.trim_end().to_owned();
    if !prompt.is_empty() {
        prompt.push_str("\n\n");
    }
    prompt.push_str("Attached files:\n");
    for file in files {
        prompt.push_str("- ");
        prompt.push_str(&file.path);
        prompt.push('\n');
    }
    prompt
}

fn safe_file_name(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("file");
    let cleaned: String = base
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric()
                || character == '.'
                || character == '-'
                || character == '_'
            {
                character
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('.').trim();
    if trimmed.is_empty() {
        "file".to_owned()
    } else {
        trimmed.chars().take(120).collect()
    }
}
