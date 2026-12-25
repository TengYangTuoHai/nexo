//! The wire itself, tested from the JSON files rather than from Rust values.
//!
//! The fixtures under `crates/nexo-proto/fixtures/` are generated from the same
//! Rust types the daemon will use, and the TypeScript side is handed the identical
//! batch. This test reads them back as if they had arrived off a socket: every
//! valid one has to parse and reproduce the same JSON, and every invalid one has to
//! be refused. A fixture that neither side can consume fails here.

use nexo_proto::envelope::{ClientFrame, ServerFrame};
use nexo_proto::error::Error;
use nexo_proto::events::ThreadEvent;
use nexo_proto::pages::{ThreadPage, TranscriptPage};
use nexo_proto::receipt::CommandReceipt;
use nexo_proto::seq::Seq;
use nexo_proto::{entities, fixtures};
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::path::{Path, PathBuf};

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures")
}

fn read(dir: &Path, name: &str) -> Value {
    let path = dir.join(format!("{name}.json"));
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

/// Parse a fixture by name into the type that name promises, then check that
/// writing it back out produces the same JSON. A field renamed on one side only,
/// or a value that cannot survive the round trip, fails here.
fn parse(dir: &Path, name: &str) {
    fn check<T: DeserializeOwned + serde::Serialize>(value: Value) {
        let parsed: T = match serde_json::from_value(value.clone()) {
            Ok(parsed) => parsed,
            Err(error) => panic!("{}: {error}", std::any::type_name::<T>()),
        };
        let back = serde_json::to_value(&parsed).expect("a parsed value serializes");
        assert_eq!(back, value, "{} did not round trip", std::any::type_name::<T>());
    }

    let value = read(dir, name);
    match name {
        "hello" => check::<nexo_proto::envelope::Hello>(value),
        "welcome" => check::<nexo_proto::envelope::Welcome>(value),
        "request-send" => check::<nexo_proto::envelope::Request>(value),
        "response-ok" | "response-error-runtime-gone" | "response-error-unknown-method" => {
            check::<nexo_proto::envelope::Response>(value)
        }
        "frame-hello" | "frame-subscribe-thread" | "frame-subscribe-shell" | "frame-request" => {
            check::<ClientFrame>(value)
        }
        "frame-welcome"
        | "frame-accepted"
        | "frame-response-ok"
        | "frame-response-error"
        | "frame-snapshot-thread"
        | "frame-snapshot-shell"
        | "frame-replay"
        | "frame-synchronized"
        | "frame-resync-required"
        | "frame-event-message-upsert"
        | "frame-event-interrupted"
        | "frame-event-bridge-error"
        | "frame-event-queue-empty"
        | "frame-event-worktree-setup"
        | "frame-event-runtime-dialog" => check::<ServerFrame>(value),
        "frame-version-unsupported" => check::<ServerFrame>(value),
        "message-string-content" | "message-array-content" | "message-tool-result" | "message-with-image"
        | "message-compaction" => {
            check::<entities::Message>(value)
        }
        "call-running" | "call-result" | "call-failed" => check::<entities::Call>(value),
        "queue-two-rows" | "queue-empty" => check::<entities::Queue>(value),
        "runtime-running" | "runtime-gone" | "runtime-waiting-dialog" => {
            check::<entities::Runtime>(value)
        }
        "worktree-setup-running" => check::<entities::WorktreeSetup>(value),
        "todo-list" => check::<entities::TodoList>(value),
        "thread-shell" | "thread-shell-worktree" => check::<entities::ThreadShell>(value),
        "project" => check::<entities::Project>(value),
        "pi-program-named" | "pi-program-searched" => check::<entities::PiProgram>(value),
        "agent-settings" => check::<entities::AgentSettings>(value),
        "transcript-page" | "transcript-page-empty" | "transcript-page-truncated" => {
            check::<TranscriptPage>(value)
        }
        "thread-page" => check::<ThreadPage>(value),
        "receipt-completed" | "receipt-unknown" => check::<CommandReceipt>(value),
        "event-interrupted" => check::<ThreadEvent>(value),
        "event-worktree-setup" => check::<ThreadEvent>(value),
        "event-todo-replace" => check::<ThreadEvent>(value),
        other => panic!("no type is mapped for the fixture {other}"),
    }
}

#[test]
fn every_fixture_file_is_known_and_parses() {
    let dir = fixture_dir();
    let mut names = Vec::new();
    for entry in std::fs::read_dir(&dir).expect("the fixture directory exists") {
        let path = entry.expect("a readable entry").path();
        if path.extension().and_then(|ext| ext.to_str()) == Some("json") {
            names.push(
                path.file_stem()
                    .expect("a fixture file has a name")
                    .to_string_lossy()
                    .into_owned(),
            );
        }
    }
    assert!(!names.is_empty(), "no fixtures were generated");

    for name in &names {
        parse(&dir, name);
    }

    // The generated set and the files on disk have to agree; a stale or orphaned
    // fixture would otherwise be tested by nobody.
    let generated: Vec<String> = fixtures::valid()
        .into_iter()
        .map(|(name, _)| name.to_owned())
        .collect();
    names.sort();
    let mut generated_sorted = generated.clone();
    generated_sorted.sort();
    assert_eq!(names, generated_sorted, "fixture files drifted");
}

#[test]
fn the_generated_files_match_the_types() {
    // Regenerating must produce exactly what is committed.
    let crate_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = crate_dir
        .parent()
        .and_then(|crates| crates.parent())
        .expect("crates/nexo-proto sits two levels under the repo root");

    for (path, generated) in [
        (
            repo_root.join("src/protocol.ts"),
            nexo_proto::export::typescript_types(),
        ),
        (
            repo_root.join("src/protocolFixtures.ts"),
            nexo_proto::export::typescript_fixtures(),
        ),
    ] {
        let on_disk = std::fs::read_to_string(&path)
            .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
        assert_eq!(
            on_disk, generated,
            "{} is out of date; run `cargo run -p nexo-proto --bin nexo-protocol-types`",
            path.display()
        );
    }
}

#[test]
fn a_value_outside_the_safe_range_is_refused_wherever_it_appears() {
    // As a bare sequence, inside an event, and inside a snapshot's page.
    assert!(serde_json::from_str::<Seq>("9007199254740992").is_err());

    let mut event = fixtures::event_message_upsert();
    event.seq = Seq::new(9_007_199_254_740_991).unwrap();
    let text = serde_json::to_string(&event).unwrap();
    let tampered = text.replace("9007199254740991", "9007199254740992");
    assert!(serde_json::from_str::<ThreadEvent>(&tampered).is_err());

    let tampered = read(&fixture_dir(), "frame-snapshot-thread")
        .to_string()
        .replace("\"throughSeq\":12", "\"throughSeq\":-1");
    assert!(serde_json::from_str::<ServerFrame>(&tampered).is_err());
}

#[test]
fn every_invalid_fixture_is_refused() {
    let dir = fixture_dir().join("invalid");
    for (name, reason, value) in fixtures::invalid() {
        let expected = value.clone();
        let refused = match name {
            "seq-past-safe" | "seq-negative" | "seq-fractional" => {
                serde_json::from_value::<Seq>(value).is_err()
            }
            "unknown-frame-kind" => serde_json::from_value::<ServerFrame>(value).is_err(),
            "unknown-event-kind" => serde_json::from_value::<ThreadEvent>(value).is_err(),
            "unknown-method-name" => serde_json::from_value::<nexo_proto::envelope::Request>(value)
                .is_err(),
            "missing-required-field" => {
                serde_json::from_value::<nexo_proto::envelope::Response>(value).is_err()
            }
            "unknown-error-code" => serde_json::from_value::<Error>(value).is_err(),
            "message-without-content" => {
                serde_json::from_value::<entities::Message>(value).is_err()
            }
            "runtime-dialog-unknown-kind" => {
                serde_json::from_value::<entities::Runtime>(value).is_err()
            }
            "pi-program-unknown-path-source" => {
                serde_json::from_value::<entities::PiProgram>(value).is_err()
            }
            "agent-settings-unknown-agent" => {
                serde_json::from_value::<entities::AgentSettings>(value).is_err()
            }
            other => panic!("no type is mapped for the invalid fixture {other}"),
        };
        assert!(refused, "accepted {name}: {reason}");

        // And the file on disk matches the value the Rust side refuses, so the TS
        // side is handed the same broken input.
        let on_disk = read(&dir, name);
        assert_eq!(on_disk, expected, "{name} drifted from the Rust fixture");
    }
}

#[test]
fn a_sequence_at_the_top_of_the_safe_range_survives_both_ways() {
    let top = Seq::new(nexo_proto::MAX_SAFE_SEQ).unwrap();
    let text = serde_json::to_string(&top).unwrap();
    assert_eq!(text, "9007199254740991");
    assert_eq!(serde_json::from_str::<Seq>(&text).unwrap(), top);
}
