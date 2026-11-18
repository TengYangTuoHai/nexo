use std::{env, fs, path::PathBuf};

fn main() {
    // The daemon's manifest, at the checkout's root. `nsh` builds the app
    // crate either in place (CARGO_MANIFEST_DIR is the checkout) or from a
    // stripped copy it writes under `.nsh/rust/app-crates` for a crate that is
    // also a workspace root; the copy leaves a `nsh-source-dir` file naming the
    // checkout, so the version is found in either layout.
    let mut manifest = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("manifest directory"))
        .join("crates/nexo-daemon/Cargo.toml");
    if !manifest.exists() {
        let copy = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("manifest directory"));
        let source = fs::read_to_string(copy.join("nsh-source-dir"))
            .ok()
            .map(|path| PathBuf::from(path.trim_end()))
            .expect("locate the checkout from nsh's app-crates copy");
        manifest = source.join("crates/nexo-daemon/Cargo.toml");
    }
    println!("cargo:rerun-if-changed={}", manifest.display());
    let text = fs::read_to_string(&manifest).expect("read daemon manifest");
    let manifest: toml::Value = toml::from_str(&text).expect("parse daemon manifest");
    let version = manifest["package"]["version"]
        .as_str()
        .expect("daemon package version");
    println!("cargo:rustc-env=NEXO_DAEMON_RELEASE_VERSION={version}");
}
