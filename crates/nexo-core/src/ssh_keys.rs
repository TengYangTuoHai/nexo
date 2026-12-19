//! The named SSH keys this device keeps.
//!
//! A machine used to carry its own copy of a private key. A key that opens
//! several machines was therefore pasted several times, and rotating it meant
//! editing every machine. This module owns the keys themselves — named once,
//! parsed once — and machines point at one by id.
//!
//! Only the public half is ever described to the script side (its type, its
//! `SHA256:` fingerprint and the `authorized_keys` line). The private text and
//! its passphrase stay in this process, in a 0600 file inside the app's own
//! state directory, beside the machine list that names them.

use crate::{now_ms, private_file};
use russh::keys::{Algorithm, EcdsaCurve, HashAlg, PrivateKey, decode_secret_key};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// The keys file, in the same state directory as `environments.json`.
pub const KEYS_FILE: &str = "keys.json";

/// One saved key: its private text, and what can be shown of it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SshKey {
    /// `SHA256:` of the public line, hexadecimal. Content-addressed, so saving
    /// the same key twice updates one entry rather than making two.
    pub id: String,
    pub name: String,
    /// `ED25519`, `ECDSA P-256`, `RSA`, as the key parsed.
    pub key_type: String,
    /// `SHA256:…` of the public half, the fingerprint ssh shows.
    pub fingerprint: String,
    /// The OpenSSH public key line, ready for `authorized_keys`.
    pub public_key: String,
    pub private_key: String,
    pub passphrase: String,
    pub added_at_ms: u64,
}

impl SshKey {
    /// The name a row shows: the given one, or the key's type, never empty.
    pub fn display_name(&self) -> &str {
        if self.name.is_empty() { &self.key_type } else { &self.name }
    }
}

/* ------------------------------------------------------------------ store ---- */

/// Where the keys live: the app's own state directory.
pub fn keys_path() -> Result<PathBuf, String> {
    Ok(crate::bootstrap::state_dir()?.join(KEYS_FILE))
}

/// The saved keys. A missing file is an empty list; one that cannot be read is
/// an error the UI shows, because silently forgetting a key strands every
/// machine that signs in with it.
pub fn read_keys(path: &Path) -> Result<Vec<SshKey>, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("could not read {}: {error}", path.display())),
    };
    let parsed: Value = serde_json::from_str(&text)
        .map_err(|error| format!("{} is not key JSON: {error}", path.display()))?;
    let mut keys = Vec::new();
    for entry in parsed.get("keys").and_then(Value::as_array).into_iter().flatten() {
        if let Some(key) = key_of(entry) {
            keys.push(key);
        }
    }
    Ok(keys)
}

/// One stored row. A row written by an older build may lack the derived fields;
/// they are read back from the private text rather than lost, because the id is
/// what a machine points at.
fn key_of(entry: &Value) -> Option<SshKey> {
    let private_key = entry.get("privateKey")?.as_str()?.to_owned();
    if private_key.trim().is_empty() {
        return None;
    }
    let mut key = SshKey {
        id: entry.get("id").and_then(Value::as_str).unwrap_or_default().to_owned(),
        name: entry.get("name").and_then(Value::as_str).unwrap_or_default().to_owned(),
        key_type: entry.get("type").and_then(Value::as_str).unwrap_or_default().to_owned(),
        fingerprint: entry.get("fingerprint").and_then(Value::as_str).unwrap_or_default().to_owned(),
        public_key: entry.get("publicKey").and_then(Value::as_str).unwrap_or_default().to_owned(),
        passphrase: entry.get("passphrase").and_then(Value::as_str).unwrap_or_default().to_owned(),
        private_key,
        added_at_ms: entry.get("addedAtMs").and_then(Value::as_u64).unwrap_or_default(),
    };
    if key.id.is_empty() || key.public_key.is_empty() || key.key_type.is_empty() {
        let Ok(parsed) = decode(&key) else {
            return None;
        };
        let public = parsed.public_key();
        key.public_key = public.to_openssh().ok()?;
        key.id = id_of(&key.public_key);
        key.key_type = type_name(&public.algorithm());
        key.fingerprint = public.fingerprint(HashAlg::Sha256).to_string();
    }
    Some(key)
}

/// Writes the keys, owner-only.
pub fn write_keys(path: &Path, keys: &[SshKey]) -> Result<(), String> {
    let rows: Vec<Value> = keys
        .iter()
        .map(|key| {
            json!({
                "id": key.id,
                "name": key.name,
                "type": key.key_type,
                "fingerprint": key.fingerprint,
                "publicKey": key.public_key,
                "privateKey": key.private_key,
                "passphrase": key.passphrase,
                "addedAtMs": key.added_at_ms,
            })
        })
        .collect();
    private_file::write_json(path, &json!({ "version": 1, "keys": rows }))
}

/// Saves one key, replacing the entry with the same id so re-importing a key
/// renames or re-passphrases it rather than making a second copy.
pub fn add_key(path: &Path, key: SshKey) -> Result<Vec<SshKey>, String> {
    let mut keys = read_keys(path)?;
    match keys.iter_mut().find(|saved| saved.id == key.id) {
        Some(saved) => {
            let added_at_ms = saved.added_at_ms;
            *saved = SshKey {
                added_at_ms: if added_at_ms == 0 { key.added_at_ms } else { added_at_ms },
                ..key
            };
        }
        None => keys.push(key),
    }
    write_keys(path, &keys)?;
    Ok(keys)
}

/// Renames one key, keeping the name the row already had when the field is left
/// empty.
pub fn rename_key(path: &Path, id: &str, name: &str) -> Result<Vec<SshKey>, String> {
    let mut keys = read_keys(path)?;
    let key = keys
        .iter_mut()
        .find(|key| key.id == id)
        .ok_or_else(|| format!("no saved key has the id {id}"))?;
    let name = name.trim();
    if !name.is_empty() {
        key.name = name.to_owned();
    }
    write_keys(path, &keys)?;
    Ok(keys)
}

/// Forgets one key. Machines pointing at it are the caller's problem: an
/// account that names a vanished key could never connect, so removal is refused
/// while any does (see `remote_ssh::remove_key_and_list`).
pub fn remove_key(path: &Path, id: &str) -> Result<Vec<SshKey>, String> {
    let mut keys = read_keys(path)?;
    keys.retain(|key| key.id != id);
    write_keys(path, &keys)?;
    Ok(keys)
}

/// One key by id.
pub fn find<'a>(keys: &'a [SshKey], id: &str) -> Option<&'a SshKey> {
    keys.iter().find(|key| key.id == id)
}

/// The key's private half, unlocked with its passphrase.
pub fn decode(key: &SshKey) -> Result<PrivateKey, String> {
    decode_secret_key(
        &key.private_key,
        Some(key.passphrase.as_str()).filter(|passphrase| !passphrase.is_empty()),
    )
    .map_err(|error| decode_error(&error))
}

/* ----------------------------------------------------------------- input ---- */

/// A key from the add form: `{ name, privateKey, passphrase }`.
///
/// The public half, its fingerprint and the id are derived here, once: the list
/// the UI draws never has to parse a private key.
pub fn parse_key(input: &str) -> Result<SshKey, String> {
    let parsed: Value = serde_json::from_str(input)
        .map_err(|error| format!("the key is not JSON: {error}"))?;
    let text = |field: &str| {
        parsed
            .get(field)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    // A pasted key brings its own newlines and trailing blank line.
    let private_key = text("privateKey").trim().to_owned();
    if private_key.is_empty() {
        return Err("paste a private key, or pick the file it sits in".to_owned());
    }
    let passphrase = text("passphrase");
    let decoded = decode_secret_key(
        &private_key,
        Some(passphrase.as_str()).filter(|passphrase| !passphrase.is_empty()),
    )
    .map_err(|error| decode_error(&error))?;
    let public = decoded.public_key();
    let public_key = public
        .to_openssh()
        .map_err(|error| format!("the key's public half could not be written: {error}"))?;
    let name = text("name").trim().to_owned();
    let key_type = type_name(&public.algorithm());
    Ok(SshKey {
        id: id_of(&public_key),
        name: if name.is_empty() { key_type.clone() } else { name },
        key_type,
        fingerprint: public.fingerprint(HashAlg::Sha256).to_string(),
        public_key,
        private_key,
        passphrase,
        added_at_ms: now_ms() as u64,
    })
}

/// One message for the two failures a person can act on; the library's own
/// words for the rest.
///
/// RSA is the one key type this build cannot read: russh's RSA support needs a
/// version of its `rsa` dependency that the app's JavaScript engine pins to a
/// different release. Saying so is better than "not a key".
fn decode_error(error: &russh::keys::Error) -> String {
    match error {
        russh::keys::Error::KeyIsEncrypted => "that key has a passphrase: type it below".to_owned(),
        _ if error.to_string().to_lowercase().contains("rsa") => {
            "RSA keys are not supported on this device yet; ED25519 and ECDSA keys work".to_owned()
        }
        _ => format!("that is not a private key this device can read: {error}"),
    }
}

/// The id of a key: the hash of its public line, hexadecimal.
fn id_of(public_key: &str) -> String {
    Sha256::digest(public_key.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// What kind of key it is, in the words the key screen uses.
fn type_name(algorithm: &Algorithm) -> String {
    match algorithm {
        Algorithm::Ed25519 => "ED25519".to_owned(),
        Algorithm::Ecdsa { curve } => match curve {
            EcdsaCurve::NistP256 => "ECDSA P-256".to_owned(),
            EcdsaCurve::NistP384 => "ECDSA P-384".to_owned(),
            EcdsaCurve::NistP521 => "ECDSA P-521".to_owned(),
        },
        Algorithm::Rsa { .. } => "RSA".to_owned(),
        other => other.as_str().to_owned(),
    }
}

/* ------------------------------------------------------------------- list ---- */

/// The saved keys as the key list draws them: everything but the private text.
pub fn list_keys() -> Value {
    let path = match keys_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    match read_keys(&path) {
        Ok(keys) => list_value(&keys),
        Err(message) => json!({ "ok": false, "code": "KEYS_UNREADABLE", "message": message }),
    }
}

fn list_value(keys: &[SshKey]) -> Value {
    let rows: Vec<Value> = keys
        .iter()
        .map(|key| {
            json!({
                "id": key.id,
                "name": key.display_name(),
                "type": key.key_type,
                "fingerprint": key.fingerprint,
                "publicKey": key.public_key,
                "addedAtMs": key.added_at_ms,
            })
        })
        .collect();
    json!({ "ok": true, "keys": rows })
}

/// Adds one key from the sheet's words and returns the refreshed list, with the
/// key's id so the screen that asked can select it.
pub fn add_and_list(input: &str) -> Value {
    let key = match parse_key(input) {
        Ok(key) => key,
        Err(message) => return json!({ "ok": false, "code": "KEY_REFUSED", "message": message }),
    };
    let path = match keys_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    match add_key(&path, key.clone()) {
        Ok(keys) => {
            let mut answer = list_value(&keys);
            answer["id"] = json!(key.id);
            answer
        }
        Err(message) => json!({ "ok": false, "code": "KEY_REFUSED", "message": message }),
    }
}

/// Renames one key and returns the refreshed list.
pub fn rename_and_list(id: &str, name: &str) -> Value {
    let path = match keys_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    match rename_key(&path, id, name) {
        Ok(keys) => list_value(&keys),
        Err(message) => json!({ "ok": false, "code": "KEY_REFUSED", "message": message }),
    }
}

/// Forgets one key and returns the refreshed list.
pub fn remove_and_list(id: &str) -> Value {
    let path = match keys_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    match remove_key(&path, id) {
        Ok(keys) => list_value(&keys),
        Err(message) => json!({ "ok": false, "code": "KEY_REFUSED", "message": message }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use russh::keys::ssh_key::LineEnding;
    use russh::keys::{Algorithm, PrivateKey};

    fn temp_dir(name: &str) -> PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "nexo-keys-{name}-{}-{}",
            std::process::id(),
            now_ms() as u64
        ));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    fn key_text(passphrase: Option<&str>) -> String {
        let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let key = match passphrase {
            Some(passphrase) => key.encrypt(&mut rand::rng(), passphrase).unwrap(),
            None => key,
        };
        key.to_openssh(LineEnding::LF).unwrap().to_string()
    }

    fn form(name: &str, text: &str, passphrase: &str) -> String {
        json!({ "name": name, "privateKey": text, "passphrase": passphrase }).to_string()
    }

    #[test]
    fn a_pasted_key_is_described_by_its_public_half() {
        let text = key_text(None);
        let key = parse_key(&form("studio", &text, "")).unwrap();
        assert_eq!(key.key_type, "ED25519");
        assert_eq!(key.name, "studio");
        assert!(key.fingerprint.starts_with("SHA256:"), "{}", key.fingerprint);
        assert!(key.public_key.starts_with("ssh-ed25519 "), "{}", key.public_key);
        assert_eq!(key.id.len(), 64);
        // The same key parses to the same id, so it cannot be saved twice.
        let again = parse_key(&form("laptop", &text, "")).unwrap();
        assert_eq!(again.id, key.id);
    }

    #[test]
    fn an_unnamed_key_takes_its_type_as_the_name() {
        let key = parse_key(&form("", &key_text(None), "")).unwrap();
        assert_eq!(key.display_name(), "ED25519");
    }

    #[test]
    fn a_key_with_a_passphrase_says_so_until_one_is_given() {
        let text = key_text(Some("correct horse"));
        let refused = parse_key(&form("studio", &text, "")).unwrap_err();
        assert!(refused.contains("passphrase"), "{refused}");
        let key = parse_key(&form("studio", &text, "correct horse")).unwrap();
        assert!(key.fingerprint.starts_with("SHA256:"));
        assert_eq!(key.passphrase, "correct horse");
    }

    #[test]
    fn text_that_is_not_a_key_is_refused() {
        for text in ["hello", "-----BEGIN PRIVATE KEY-----\nnot base64\n"] {
            let refused = parse_key(&form("studio", text, "")).unwrap_err();
            assert!(!refused.is_empty());
        }
        assert!(parse_key(&form("studio", "", "")).is_err());
    }

    #[test]
    fn keys_round_trip_and_re_importing_updates_one_entry() {
        let path = temp_dir("round-trip").join(KEYS_FILE);
        assert!(read_keys(&path).unwrap().is_empty());

        let key = parse_key(&form("studio", &key_text(None), "")).unwrap();
        add_key(&path, key.clone()).unwrap();
        let mut renamed = key.clone();
        renamed.name = "home".to_owned();
        add_key(&path, renamed).unwrap();

        let saved = read_keys(&path).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].name, "home");
        assert_eq!(saved[0].added_at_ms, key.added_at_ms);
        // The file is not readable by anyone else.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o077, 0, "the keys file is 0600");
        }

        remove_key(&path, &key.id).unwrap();
        assert!(read_keys(&path).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn the_list_never_carries_the_private_text() {
        let keys = vec![parse_key(&form("studio", &key_text(None), "")).unwrap()];
        let listed = list_value(&keys).to_string();
        assert!(!listed.contains("PRIVATE KEY"), "the list leaks the key");
        assert!(listed.contains("publicKey"));
        assert!(listed.contains("fingerprint"));
    }
}
