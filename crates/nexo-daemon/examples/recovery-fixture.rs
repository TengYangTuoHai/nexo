//! Isolated data and fake Pi for `scripts/test-recovery-macos.py` and for the sidebar
//! row's hover acceptance (`sidebar-row-ui.test.tsx`).
#[path = "../tests/harness/mod.rs"]
mod harness;
use nexo_proto::entities::{
    ContentBlock, Dialog, DialogKind, LatestMessage, MessageContent, MessageRole, Run, RunStatus, Runtime, RuntimeState,
};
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
    ).replacen("        prompt)\n", "        prompt)\n            echo $$ > .qa-turn-pi.pid\n", 1);
    // A run that lasts long enough to read: the fake Pi's turn ends the moment it
    // starts, which is no way to look at a working row. Its last line is where the
    // turn settles, so a slow stream goes in front of it.
    let script = if std::env::args().nth(2).as_deref() == Some("--sidebar-row") {
        script.replacen(
            r#"printf '{"type":"agent_settled"}\n'"#,
            r#"i=0
            while [ "$i" -lt 40 ]; do
                sleep 0.5
                printf '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"."}}\n'
                i=$((i + 1))
            done
            printf '{"type":"agent_settled"}\n'"#,
            1,
        )
    } else {
        script
    };
    std::fs::write(&pi, script).unwrap();
    std::mem::forget(scratch);
    // A question for Pi to block on, except where the run has to stay in flight.
    if std::env::args().nth(2).as_deref() != Some("--sidebar-row") {
        std::fs::write(workspace.join(".dialog"), "").unwrap();
    }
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
    let mode = std::env::args().nth(2).unwrap_or_default();
    let sidebar_context_menu = mode == "--sidebar-context-menu";
    let mobile_states = mode == "--mobile-states";
    let transcript = mode == "--transcript";
    let now = harness::wall_ms();
    if mode == "--sidebar-row" {
        seed_sidebar_rows(&store, &project, now);
        println!("Seeded the sidebar row's four threads in {}", state.display());
        return;
    }
    if mobile_states {
        seed_mobile_states(&store, &project, now);
        println!("Seeded the phone's four session states in {}", state.display());
        return;
    }
    let checkout = state.join("Thread checkout");
    if sidebar_context_menu {
        std::fs::create_dir_all(&checkout).unwrap();
    }
    let thread_count = if transcript { 1 } else { 205 };
    for index in 0..thread_count {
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
        if transcript && index == 449 {
            row.role = MessageRole::User;
            let text = [
                "**Transcript review**",
                "",
                "Check the order of the attachments above this message.",
                "Review history before the latest answer.",
                "Verify that the result stays in view when older messages load.",
                "Expand this message to read the rest of the prompt.",
                "",
                "- Check the first file.",
                "- Check the image.",
                "- Check the second file.",
                "",
                "End of the long prompt.",
            ]
            .join("\n");
            let file = |name: &str| ContentBlock::File {
                name: name.into(), mime_type: "text/plain".into(), size: 256,
                path: workspace.join(name).to_string_lossy().into_owned(),
            };
            row.content = MessageContent::Blocks(vec![
                ContentBlock::Text { text },
                file("notes.txt"),
                ContentBlock::Image {
                    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jT1kAAAAASUVORK5CYII=".into(),
                    mime_type: "image/png".into(),
                },
                file("checks.txt"),
            ]);
        }
        bodies.push(EventBody::MessageUpsert { message: row });
    }
    store.append(Append::new("qa-main", now, bodies)).unwrap();
    println!(
        "Seeded {} threads and 450 messages in {}",
        thread_count + usize::from(sidebar_context_menu),
        state.display()
    );
}

/// The sidebar row's hover acceptance: a handful of threads with names of their own —
/// one pinned, one that settles — so a row's actions can be read without a run, plus a
/// fake Pi whose turns stream slowly, so a row can be read while it is working.
fn seed_sidebar_rows(store: &Store, project: &nexo_proto::entities::Project, now: i64) {
    let rows = [
        ("qa-row-1", "Plan the sidebar hover", now - 90_000, None, false),
        (
            "qa-row-2",
            "Check the settle swap",
            now - 20_000,
            Some("feature/row-hover"),
            false,
        ),
        ("qa-row-3", "Settled when it is done", now - 200_000, None, false),
        ("qa-row-4", "Pinned row", now - 60_000, None, true),
    ];
    for (id, title, at, branch, pinned) in rows {
        let mut row = harness::shell(id, title);
        row.project_id = project.id.clone();
        row.created_at_ms = now - 1_000_000;
        row.updated_at_ms = at;
        row.branch = branch.map(ToOwned::to_owned);
        // What the row's hover card reads: a model and the level it answers at.
        row.model = Some(nexo_proto::entities::Model {
            provider: "fake".into(),
            id: "fake".into(),
            name: "Fake Model".into(),
        });
        row.thinking_level = Some("high".into());
        if id == "qa-row-3" {
            // A run that ended as completed: the row reads as finished, and the
            // "done" mark sits in its corner until the person clicks the session.
            row.run = Some(Run {
                id: format!("run-{id}"),
                thread_id: id.to_owned(),
                status: RunStatus::Completed,
                requested_at_ms: Some(now - 210_000),
                started_at_ms: Some(now - 209_000),
                completed_at_ms: Some(now - 200_000),
                outcome_unknown: false,
            });
        }
        if pinned {
            row.pinned_at_ms = Some(at);
        }
        store
            .append(Append::new(
                id,
                now,
                vec![EventBody::ThreadUpsert {
                    thread: Box::new(row),
                }],
            ))
            .unwrap();
    }
}

/// The four states a session can be in, one thread each, as the phone draws them:
/// a run going, a run waiting on the machine, a run blocked on the person, and an
/// idle thread. The phone reads the same rule the desktop does, so this is the
/// state to photograph, not a second way to decide it.
fn seed_mobile_states(store: &Store, project: &nexo_proto::entities::Project, now: i64) {
    let rows: [(&str, &str, i64); 4] = [
        ("qa-state-working", "Plan the sidebar hover", now - 42_000),
        ("qa-state-waiting", "Check the settle swap", now - 6_000),
        ("qa-state-input", "Answer the release question", now - 90_000),
        ("qa-state-idle", "Settled when it is done", now - 200_000),
    ];
    for (id, title, at) in rows {
        let mut row = harness::shell(id, title);
        row.project_id = project.id.clone();
        row.created_at_ms = now - 1_000_000;
        row.updated_at_ms = at;
        row.model = Some(nexo_proto::entities::Model {
            provider: "fake".into(),
            id: "fake".into(),
            name: "Fake Model".into(),
        });
        row.thinking_level = Some("high".into());
        let run = |status: RunStatus, requested: Option<i64>, started: Option<i64>| Run {
            id: format!("run-{id}"),
            thread_id: id.to_owned(),
            status,
            requested_at_ms: requested,
            started_at_ms: started,
            completed_at_ms: None,
            outcome_unknown: false,
        };
        // The row carries the run it is about: that is what the badges read.
        match id {
            "qa-state-working" => row.run = Some(run(RunStatus::Running, Some(now - 42_000), Some(now - 41_000))),
            "qa-state-waiting" => row.run = Some(run(RunStatus::Waiting, Some(now - 6_000), Some(now - 5_000))),
            "qa-state-input" => row.run = Some(run(RunStatus::Waiting, Some(now - 90_000), Some(now - 89_000))),
            _ => {}
        }
        let mut bodies = vec![EventBody::ThreadUpsert { thread: Box::new(row) }];
        if id == "qa-state-input" {
            bodies.push(EventBody::RuntimeUpsert {
                runtime: Box::new(Runtime {
                    id: format!("runtime-{id}"),
                    thread_id: id.to_owned(),
                    state: RuntimeState::Running,
                    epoch: Some("1".into()),
                    started_at_ms: Some(now - 89_000),
                    last_error: None,
                    dialog: Some(Dialog {
                        id: "dialog-1".into(),
                        kind: DialogKind::Confirm,
                        title: Some("Release the build?".into()),
                        message: Some("The turn is blocked until this is answered.".into()),
                        placeholder: None,
                        prefill: None,
                        options: Vec::new(),
                        questions: Vec::new(),
                        timeout_ms: None,
                        asked_at_ms: now - 30_000,
                    }),
                    through_seq: nexo_proto::seq::Seq::ZERO,
                }),
            });
        }
        store.append(Append::new(id, now, bodies)).unwrap();
    }
}
