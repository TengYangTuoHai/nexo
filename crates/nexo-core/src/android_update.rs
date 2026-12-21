//! The Android update's APK: staging the downloaded file and handing it to
//! Android's package installer.
//!
//! `nsh/updater` checks the signed manifest on every platform, but only the
//! desktops may replace their own bundle (`canInstall` is false on Android), so
//! the phone keeps the APK itself. The manifest's `android` entry names the APK
//! URL; the script side streams the bytes here, where they land in the app's
//! private data directory, one chunk at a time. Finishing checks that the file
//! is a ZIP (an APK's first bytes) before it earns the `.apk` name.
//!
//! Installing is an Android intent, not a file copy: the app must hold
//! `REQUEST_INSTALL_PACKAGES` (declared in `nsh.json`), Android's own installer
//! confirms the install, and Android checks the APK's signer against the
//! installed app's signer. The file reaches the installer through NSH's
//! `FilesProvider` (`content://<package>.files/...`), the content provider the
//! packaged app already declares, with a read grant on the intent.

use serde_json::{Value, json};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};

/// Directory under the app state where an update APK waits.
const UPDATES_DIR: &str = "updates";
/// A cap on one staged APK, well over any real APK and small enough that a
/// runaway response cannot fill the phone.
const MAX_APK_BYTES: u64 = 256 * 1024 * 1024;
/// Android's MIME type for a package archive; the system installer's filter
/// answers it.
#[cfg(target_os = "android")]
const APK_MIME: &str = "application/vnd.android.package-archive";

struct Active {
    part: PathBuf,
    final_path: PathBuf,
    file: File,
    received: u64,
}

fn active() -> &'static Mutex<Option<Active>> {
    static ACTIVE: OnceLock<Mutex<Option<Active>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(None))
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn error(code: &str, message: &str) -> Value {
    json!({ "ok": false, "code": code, "message": message })
}

fn updates_dir() -> Result<PathBuf, String> {
    let state = crate::bootstrap::state_dir()?;
    let dir = state.join(UPDATES_DIR);
    crate::platform::create_private_dir_all(&dir)
        .map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    Ok(dir)
}

/// The version becomes a file name, so only the characters release versions
/// use are accepted; a path separator or `..` cannot name anything outside the
/// updates directory.
fn apk_file_name(version: &str) -> Result<String, String> {
    if version.is_empty()
        || version.len() > 128
        || !version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        || version.contains("..")
    {
        return Err(format!("invalid update version: {version:?}"));
    }
    Ok(format!("Nexo-{version}.apk"))
}

fn remove_staged_files(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && path.extension().is_some_and(|ext| ext == "apk" || ext == "part") {
            let _ = fs::remove_file(path);
        }
    }
}

/// Starts staging `version`'s APK. Any earlier staged or partial APK is
/// discarded, so at most one update waits in the app's directory.
pub fn begin_download(version: &str) -> Value {
    let name = match apk_file_name(version) {
        Ok(name) => name,
        Err(message) => return error("INVALID_VERSION", &message),
    };
    let dir = match updates_dir() {
        Ok(dir) => dir,
        Err(message) => return error("STATE_UNAVAILABLE", &message),
    };
    // Close the previous partial first, then clean the directory.
    *lock(active()) = None;
    remove_staged_files(&dir);
    let final_path = dir.join(name);
    let part = dir.join(format!(
        "{}.part",
        final_path.file_name().and_then(|n| n.to_str()).unwrap_or("Nexo.apk")
    ));
    let mut options = fs::OpenOptions::new();
    options.create(true).truncate(true).write(true);
    crate::platform::private_mode(&mut options, 0o600);
    let file = match options.open(&part) {
        Ok(file) => file,
        Err(e) => return error("STATE_UNAVAILABLE", &format!("could not create {}: {e}", part.display())),
    };
    *lock(active()) = Some(Active {
        part,
        final_path: final_path.clone(),
        file,
        received: 0,
    });
    json!({ "ok": true, "path": final_path.to_string_lossy() })
}

/// Appends one downloaded chunk and reports the bytes written so far.
pub fn append_download(chunk: &[u8]) -> Value {
    let mut guard = lock(active());
    let Some(state) = guard.as_mut() else {
        return error("NO_DOWNLOAD", "no update download is in progress");
    };
    let remaining = MAX_APK_BYTES.saturating_sub(state.received);
    if chunk.len() as u64 > remaining {
        let _ = fs::remove_file(&state.part);
        *guard = None;
        return error("APK_TOO_LARGE", "the update APK is larger than this app will stage");
    }
    if let Err(e) = state.file.write_all(chunk) {
        let _ = fs::remove_file(&state.part);
        *guard = None;
        return error("WRITE_FAILED", &format!("could not write the update APK: {e}"));
    }
    state.received += chunk.len() as u64;
    json!({ "ok": true, "received": state.received })
}

/// Closes the download and checks that its bytes begin like a ZIP/APK archive;
/// only then does the `.apk` name appear.
pub fn finish_download() -> Value {
    let state = lock(active()).take();
    let Some(mut state) = state else {
        return error("NO_DOWNLOAD", "no update download is in progress");
    };
    if let Err(e) = state.file.flush().and_then(|_| state.file.sync_all()) {
        let _ = fs::remove_file(&state.part);
        return error("WRITE_FAILED", &format!("could not finish the update APK: {e}"));
    }
    drop(state.file);
    let mut header = [0u8; 4];
    let zip = File::open(&state.part)
        .and_then(|mut file| file.read_exact(&mut header).map(|_| header))
        .map(|header| header.starts_with(b"PK\x03\x04") || header.starts_with(b"PK\x05\x06"))
        .unwrap_or(false);
    if !zip {
        let _ = fs::remove_file(&state.part);
        return error("NOT_AN_APK", "the downloaded update is not an APK");
    }
    if let Err(e) = fs::rename(&state.part, &state.final_path) {
        let _ = fs::remove_file(&state.part);
        return error("WRITE_FAILED", &format!("could not stage the update APK: {e}"));
    }
    let size = fs::metadata(&state.final_path).map(|m| m.len()).unwrap_or(state.received);
    json!({
        "ok": true,
        "path": state.final_path.to_string_lossy(),
        "size": size,
    })
}

/// Stops the download and deletes the partial file; the next check starts over.
pub fn cancel_download() -> Value {
    let state = lock(active()).take();
    if let Some(state) = state {
        drop(state.file);
        let _ = fs::remove_file(&state.part);
    }
    json!({ "ok": true })
}

/// Whether `path` is one of this app's staged APKs: an absolute path inside the
/// updates directory, named `Nexo-<version>.apk`. A caller cannot point the
/// installer at another file through this boundary.
fn staged_path(path: &str) -> Result<PathBuf, String> {
    let dir = updates_dir()?;
    let canonical_dir = fs::canonicalize(&dir).unwrap_or(dir);
    let candidate = Path::new(path);
    if !candidate.is_absolute() {
        return Err(format!("not an absolute path: {path}"));
    }
    if !candidate.is_file() {
        return Err(format!("the staged APK does not exist: {path}"));
    }
    let canonical = fs::canonicalize(candidate).map_err(|e| format!("{path}: {e}"))?;
    if canonical.parent() != Some(canonical_dir.as_path()) {
        return Err("not an APK staged by Nexo".to_owned());
    }
    let name = canonical.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if !name.starts_with("Nexo-") || !name.ends_with(".apk") {
        return Err("not an APK staged by Nexo".to_owned());
    }
    Ok(canonical)
}

#[cfg(target_os = "android")]
fn run_on_android<T>(
    f: impl FnOnce(&mut jni::JNIEnv<'_>, &jni::objects::JObject<'_>) -> jni::errors::Result<T>,
) -> Result<T, String> {
    use jni::objects::JObject;

    let context = ndk_context::android_context();
    // SAFETY: NSH initialises ndk-context with the process's JavaVM and a
    // global application Context reference that outlive the app.
    let vm = unsafe { jni::JavaVM::from_raw(context.vm().cast()) }
        .map_err(|e| format!("no Java VM: {e}"))?;
    let mut env = vm
        .attach_current_thread_permanently()
        .map_err(|e| format!("could not attach to the Java VM: {e}"))?;
    // SAFETY: the pointer is the global reference NSH stored; this wrapper does
    // not delete it.
    let ctx = unsafe { JObject::from_raw(context.context().cast()) };
    let result = env.with_local_frame(24, |env| f(env, &ctx));
    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_describe();
        let _ = env.exception_clear();
    }
    result.map_err(|e| format!("Android call failed: {e}"))
}

#[cfg(target_os = "android")]
fn can_request_package_installs(env: &mut jni::JNIEnv<'_>, context: &jni::objects::JObject<'_>) -> jni::errors::Result<bool> {
    let pm = env
        .call_method(context, "getPackageManager", "()Landroid/content/pm/PackageManager;", &[])?
        .l()?;
    env.call_method(&pm, "canRequestPackageInstalls", "()Z", &[])?.z()
}

#[cfg(target_os = "android")]
fn start_activity(env: &mut jni::JNIEnv<'_>, context: &jni::objects::JObject<'_>, intent: &jni::objects::JObject<'_>) -> jni::errors::Result<()> {
    // The context is the application's, so an intent needs its own task.
    const FLAG_ACTIVITY_NEW_TASK: i32 = 0x1000_0000;
    const FLAG_GRANT_READ_URI_PERMISSION: i32 = 0x0000_0001;
    let flags = FLAG_ACTIVITY_NEW_TASK | FLAG_GRANT_READ_URI_PERMISSION;
    env.call_method(
        intent,
        "addFlags",
        "(I)Landroid/content/Intent;",
        &[jni::objects::JValue::Int(flags)],
    )?;
    env.call_method(
        context,
        "startActivity",
        "(Landroid/content/Intent;)V",
        &[jni::objects::JValue::Object(intent)],
    )?;
    Ok(())
}

#[cfg(target_os = "android")]
fn content_uri(
    env: &mut jni::JNIEnv<'_>,
    context: &jni::objects::JObject<'_>,
    path: &Path,
) -> jni::errors::Result<jni::objects::GlobalRef> {
    use jni::objects::JValue;

    let package: jni::objects::JString<'_> = env
        .call_method(context, "getPackageName", "()Ljava/lang/String;", &[])?
        .l()?
        .into();
    let package: String = env.get_string(&package)?.into();
    let authority = env.new_string(format!("{package}.files"))?;
    let scheme = env.new_string("content")?;
    let segment = env.new_string(path.to_string_lossy())?;
    let builder = env.new_object("android/net/Uri$Builder", "()V", &[])?;
    env.call_method(
        &builder,
        "scheme",
        "(Ljava/lang/String;)Landroid/net/Uri$Builder;",
        &[JValue::Object(&scheme)],
    )?;
    env.call_method(
        &builder,
        "authority",
        "(Ljava/lang/String;)Landroid/net/Uri$Builder;",
        &[JValue::Object(&authority)],
    )?;
    env.call_method(
        &builder,
        "appendPath",
        "(Ljava/lang/String;)Landroid/net/Uri$Builder;",
        &[JValue::Object(&segment)],
    )?;
    let uri = env
        .call_method(&builder, "build", "()Landroid/net/Uri;", &[])?
        .l()?;
    env.new_global_ref(uri)
}

/// Whether Android will let this app hand an APK to the system installer.
pub fn install_permission() -> Value {
    #[cfg(target_os = "android")]
    {
        match run_on_android(|env, context| can_request_package_installs(env, context)) {
            Ok(granted) => json!({ "ok": true, "granted": granted }),
            Err(message) => error("ANDROID_FAILED", &message),
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        error("UNSUPPORTED", "APK installation is only available on Android")
    }
}

/// Opens the system's "install unknown apps" page for this app, where the
/// person grants the permission the installer needs.
pub fn open_install_settings() -> Value {
    #[cfg(target_os = "android")]
    {
        match run_on_android(|env, context| {
            use jni::objects::JValue;
            let package: jni::objects::JString<'_> = env
                .call_method(context, "getPackageName", "()Ljava/lang/String;", &[])?
                .l()?
                .into();
            let package: String = env.get_string(&package)?.into();
            let uri_text = env.new_string(format!("package:{package}"))?;
            let uri = env
                .call_static_method(
                    "android/net/Uri",
                    "parse",
                    "(Ljava/lang/String;)Landroid/net/Uri;",
                    &[JValue::Object(&uri_text)],
                )?
                .l()?;
            let action = env.new_string("android.settings.MANAGE_UNKNOWN_APP_SOURCES")?;
            let intent = env.new_object(
                "android/content/Intent",
                "(Ljava/lang/String;Landroid/net/Uri;)V",
                &[JValue::Object(&action), JValue::Object(&uri)],
            )?;
            start_activity(env, context, &intent)
        }) {
            Ok(()) => json!({ "ok": true }),
            Err(message) => error("ANDROID_FAILED", &message),
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        error("UNSUPPORTED", "APK installation is only available on Android")
    }
}

/// Hands the staged APK to Android's package installer. The installer shows its
/// own confirmation; this never installs silently.
pub fn install_apk(path: &str) -> Value {
    let staged = match staged_path(path) {
        Ok(path) => path,
        Err(message) => return error("INVALID_APK", &message),
    };
    #[cfg(target_os = "android")]
    {
        let result = run_on_android(|env, context| {
            use jni::objects::JValue;
            if !can_request_package_installs(env, context)? {
                return Ok(false);
            }
            let uri = content_uri(env, context, &staged)?;
            let action = env.new_string("android.intent.action.VIEW")?;
            let intent = env.new_object(
                "android/content/Intent",
                "(Ljava/lang/String;)V",
                &[JValue::Object(&action)],
            )?;
            let mime = env.new_string(APK_MIME)?;
            env.call_method(
                &intent,
                "setDataAndType",
                "(Landroid/net/Uri;Ljava/lang/String;)Landroid/content/Intent;",
                &[JValue::Object(uri.as_obj()), JValue::Object(&mime)],
            )?;
            start_activity(env, context, &intent)?;
            Ok(true)
        });
        match result {
            Ok(true) => json!({ "ok": true }),
            Ok(false) => error(
                "INSTALL_PERMISSION_REQUIRED",
                "Allow Nexo to install unknown apps, then return to install the update.",
            ),
            Err(message) => error("ANDROID_FAILED", &message),
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = staged;
        error("UNSUPPORTED", "APK installation is only available on Android")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_name_only_safe_apk_files() {
        assert_eq!(apk_file_name("1.0.9-preview.362").unwrap(), "Nexo-1.0.9-preview.362.apk");
        assert!(apk_file_name("../evil").is_err());
        assert!(apk_file_name("1.0/2").is_err());
        assert!(apk_file_name("1..0").is_err());
        assert!(apk_file_name("").is_err());
    }

    #[test]
    fn staging_streams_bytes_finishes_zips_and_cancels() {
        let root = std::env::temp_dir().join(format!("nexo-android-update-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let part = root.join("Nexo-1.2.3.apk.part");
        let final_path = root.join("Nexo-1.2.3.apk");
        let mut options = fs::OpenOptions::new();
        options.create(true).truncate(true).write(true);

        // A ZIP header streams through to a staged .apk.
        let file = options.open(&part).unwrap();
        *lock(active()) = Some(Active { part: part.clone(), final_path: final_path.clone(), file, received: 0 });
        assert_eq!(append_download(b"PK\x03\x04hello")["ok"], true);
        let finished = finish_download();
        assert_eq!(finished["ok"], true, "{finished}");
        assert_eq!(fs::read(&final_path).unwrap(), b"PK\x03\x04hello");
        assert!(!part.exists());

        // A response that is not a ZIP is refused and leaves no .apk behind.
        fs::remove_file(&final_path).unwrap();
        let file = options.open(&part).unwrap();
        *lock(active()) = Some(Active { part: part.clone(), final_path: final_path.clone(), file, received: 0 });
        assert_eq!(append_download(b"<html>nope</html>")["ok"], true);
        let finished = finish_download();
        assert_eq!(finished["code"], "NOT_AN_APK");
        assert!(!final_path.exists());
        assert!(!part.exists());

        // Cancelling removes the partial file.
        let file = options.open(&part).unwrap();
        *lock(active()) = Some(Active { part: part.clone(), final_path, file, received: 0 });
        assert_eq!(append_download(b"PK\x03\x04partial")["ok"], true);
        assert_eq!(cancel_download()["ok"], true);
        assert!(!part.exists());

        let _ = fs::remove_dir_all(&root);
    }
}
