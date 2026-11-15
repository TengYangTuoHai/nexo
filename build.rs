use std::{env, fs, path::PathBuf};

fn main() {
    let manifest = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("manifest directory"))
        .join("crates/nexo-daemon/Cargo.toml");
    println!("cargo:rerun-if-changed={}", manifest.display());
    let text = fs::read_to_string(&manifest).expect("read daemon manifest");
    let manifest: toml::Value = toml::from_str(&text).expect("parse daemon manifest");
    let version = manifest["package"]["version"]
        .as_str()
        .expect("daemon package version");
    println!("cargo:rustc-env=NEXO_DAEMON_RELEASE_VERSION={version}");
}
