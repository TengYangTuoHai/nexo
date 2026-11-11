//! Isolated data and fake Pi for scripts/test-recovery-macos.py.
#[path = "../tests/harness/mod.rs"]
mod harness;
use nexo_proto::entities::{LatestMessage, MessageContent, MessageRole};
use nexo_proto::events::EventBody;
use nexo_store::{Append, Store, StoreOptions};
use std::path::PathBuf;
fn main() {
    let state = PathBuf::from(std::env::args().nth(1).expect("state directory"));
    assert!(state.to_string_lossy().contains("nexo-r3-qa"));
    std::fs::create_dir_all(&state).unwrap();
    let workspace = state.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    let scratch = nexo_core::testkit::Scratch::reattach(&state);
    let pi = nexo_core::testkit::fake_pi(&scratch);
    let script = std::fs::read_to_string(&pi).unwrap().replacen(
        "#!/bin/sh",
        "#!/bin/sh\necho $$ > .qa-pi.pid",
        1,
    );
    std::fs::write(&pi, script).unwrap();
    std::mem::forget(scratch);
    std::fs::write(workspace.join(".dialog"), "").unwrap();
    let store = Store::open(&StoreOptions {
        state_dir: &state,
        daemon_version: "qa",
    })
    .unwrap();
    store.set_pi_program(pi.to_str()).unwrap();
    let project = store
        .resolve_project(
            workspace.canonicalize().unwrap().to_str().unwrap(),
            "Recovery workspace",
            None,
        )
        .unwrap();
    let sidebar_context_menu = std::env::args().nth(2).as_deref() == Some("--sidebar-context-menu");
    let checkout = state.join("Thread checkout");
    if sidebar_context_menu {
        std::fs::create_dir_all(&checkout).unwrap();
    }
    let now = harness::wall_ms();
    for index in 0..205 {
        let id = if index == 0 {
            "qa-main".to_owned()
        } else {
            format!("qa-{index:03}")
        };
        let title = if index == 0 {
            "Recovery QA".to_owned()
        } else {
            format!("Older thread {index:03}")
        };
        let mut row = harness::shell(&id, &title);
        row.project_id = project.id.clone();
        row.created_at_ms = now - 1_000_000;
        row.updated_at_ms = now - index as i64 * 1000;
        if sidebar_context_menu && index == 1 {
            row.branch = Some("feature/sidebar-actions".into());
            row.worktree_path = Some(checkout.to_string_lossy().into_owned());
        }
        if index == 0 {
            row.pinned_at_ms = Some(now);
            row.message_count = 450;
            row.latest_message = Some(LatestMessage {
                id: "qa-main-m450".into(),
                role: MessageRole::Assistant,
                text: "Latest message 450".into(),
                at_ms: Some(now),
            });
        }
        store
            .append(Append::new(
                &id,
                now,
                vec![EventBody::ThreadUpsert {
                    thread: Box::new(row),
                }],
            ))
            .unwrap();
    }
    if sidebar_context_menu {
        let other = state.join("Other project");
        std::fs::create_dir_all(&other).unwrap();
        let project = store
            .resolve_project(other.to_str().unwrap(), "Other project", None)
            .unwrap();
        let mut row = harness::shell("qa-other", "Other project session");
        row.project_id = project.id;
        row.updated_at_ms = now - 1500;
        store
            .append(Append::new(
                "qa-other",
                now,
                vec![EventBody::ThreadUpsert {
                    thread: Box::new(row),
                }],
            ))
            .unwrap();
    }
    let mut bodies = Vec::new();
    for index in 1..=450 {
        let mut row = harness::message("qa-main", &format!("qa-main-m{index}"), index);
        row.at_ms = Some(now - (450 - index) as i64 * 1000);
        row.content = MessageContent::Text(if index == 450 {
            "Latest message 450".into()
        } else {
            format!("History message {index:03}")
        });
        bodies.push(EventBody::MessageUpsert { message: row });
    }
    store.append(Append::new("qa-main", now, bodies)).unwrap();
    println!(
        "Seeded {} threads and 450 messages in {}",
        if sidebar_context_menu { 206 } else { 205 },
        state.display()
    );
}
