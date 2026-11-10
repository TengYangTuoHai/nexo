//! Writes the generated files: the TypeScript types, the TypeScript fixtures, and
//! the JSON fixtures the Rust tests parse.
//!
//! ```text
//! cargo run -p nexo-protocol-types              # write them
//! cargo run -p nexo-protocol-types -- --check   # fail if they are out of date
//! ```

use std::path::PathBuf;

fn main() {
    let crate_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = crate_dir
        .parent()
        .and_then(|crates| crates.parent())
        .expect("crates/nexo-proto sits two levels under the repo root");

    let generated = [
        (repo_root.join("src/protocol.ts"), nexo_proto::export::typescript_types()),
        (
            repo_root.join("src/protocolFixtures.ts"),
            nexo_proto::export::typescript_fixtures(),
        ),
    ];

    let check = std::env::args().any(|arg| arg == "--check");
    let mut stale = Vec::new();

    for (path, text) in &generated {
        if check {
            let on_disk = std::fs::read_to_string(path).unwrap_or_default();
            if &on_disk != text {
                stale.push(path.display().to_string());
            }
            continue;
        }
        std::fs::write(path, text)
            .unwrap_or_else(|error| panic!("could not write {}: {error}", path.display()));
        println!("wrote {}", path.display());
    }

    let fixture_dir = crate_dir.join("fixtures");
    if !check {
        std::fs::create_dir_all(&fixture_dir)
            .unwrap_or_else(|error| panic!("could not create {}: {error}", fixture_dir.display()));
    }
    for (name, value) in nexo_proto::fixtures::valid() {
        let path = fixture_dir.join(format!("{name}.json"));
        let text = format!("{}\n", serde_json::to_string_pretty(&value).unwrap());
        if check {
            if std::fs::read_to_string(&path).unwrap_or_default() != text {
                stale.push(path.display().to_string());
            }
            continue;
        }
        std::fs::write(&path, text)
            .unwrap_or_else(|error| panic!("could not write {}: {error}", path.display()));
    }
    let invalid_dir = fixture_dir.join("invalid");
    if !check {
        std::fs::create_dir_all(&invalid_dir)
            .unwrap_or_else(|error| panic!("could not create {}: {error}", invalid_dir.display()));
    }
    for (name, _reason, value) in nexo_proto::fixtures::invalid() {
        let path = invalid_dir.join(format!("{name}.json"));
        let text = format!("{}\n", serde_json::to_string_pretty(&value).unwrap());
        if check {
            if std::fs::read_to_string(&path).unwrap_or_default() != text {
                stale.push(path.display().to_string());
            }
            continue;
        }
        std::fs::write(&path, text)
            .unwrap_or_else(|error| panic!("could not write {}: {error}", path.display()));
    }
    if !check {
        println!(
            "wrote {} valid and {} invalid fixture files under {}",
            nexo_proto::fixtures::valid().len(),
            nexo_proto::fixtures::invalid().len(),
            fixture_dir.display()
        );
    }

    if !stale.is_empty() {
        eprintln!(
            "generated protocol files are out of date:\n  {}\nrun `cargo run -p nexo-protocol-types`",
            stale.join("\n  ")
        );
        std::process::exit(1);
    }
}
