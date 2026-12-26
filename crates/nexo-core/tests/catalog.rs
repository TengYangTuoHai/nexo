//! The catalog an agent offers without a thread.
//!
//! Pi's half runs against the fake Pi: the rows it answers are the picker's rows,
//! and the process it starts is gone by the time the call returns. The harness's
//! half needs an installed `dsh`, so it is `#[ignore]`d like the rest of the host's
//! tests.

use nexo_core::testkit::{Scratch, fake_pi};
use serde_json::json;
use std::path::PathBuf;

fn program(scratch: &Scratch) -> PathBuf {
    fake_pi(scratch)
}

#[test]
fn pi_answers_with_the_rows_a_picker_draws_and_leaves_no_process_behind() {
    let scratch = Scratch::new("catalog-pi");
    let rows = nexo_core::catalog::rpc_models(
        &program(&scratch),
        "/bin:/usr/bin",
        scratch.path(),
        &[],
    )
    .expect("a catalog");
    assert_eq!(
        rows,
        vec![json!({ "provider": "fake", "id": "fake", "name": "Fake" })]
    );
}

#[test]
fn a_program_that_is_not_there_is_a_problem_string_and_not_a_panic() {
    let scratch = Scratch::new("catalog-missing");
    let problem = nexo_core::catalog::rpc_models(
        &scratch.path().join("no-such-pi"),
        "/bin:/usr/bin",
        scratch.path(),
        &[],
    )
    .expect_err("no Pi, no catalog");
    assert!(!problem.is_empty(), "{problem}");
}

#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn the_harness_answers_with_its_routes_and_compositions_without_a_thread() {
    let config = nexo_core::dshweb::host::HostConfig {
        program: std::env::var("DSH_BINARY").unwrap_or_else(|_| "dsh".to_owned()).into(),
        path: std::env::var("PATH").unwrap_or_default(),
        args: Vec::new(),
    };
    // One read of the host answers both halves a draft draws: the routes it can run
    // and the compositions it can be built from.
    let offer = nexo_core::dshweb::offer(&config).expect("an offer");
    assert!(!offer.models.is_empty(), "{:?}", offer.models);
    for row in &offer.models {
        assert!(row["provider"].as_str().is_some_and(|value| !value.is_empty()), "{row}");
        assert!(row["id"].as_str().is_some_and(|value| !value.is_empty()), "{row}");
    }
    let presets = offer.presets["presets"].as_array().expect("preset rows");
    assert!(!presets.is_empty(), "{}", offer.presets);
    assert!(
        presets.iter().any(|row| row["isDefault"] == json!(true)),
        "{}",
        offer.presets
    );
    assert_eq!(offer.presets["selected"], serde_json::Value::Null);
}
/// The compositions a host offers, before any session exists.
///
/// A composer with no thread asks the same roster a session asks for, so the
/// threadless read has to work on a bare host — that is what lets a draft offer
/// `ptc` before the thread it would compose exists.
#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn the_harness_roster_answers_without_a_session() {
    let config = nexo_core::dshweb::host::HostConfig {
        program: std::env::var("DSH_BINARY").unwrap_or_else(|_| "dsh".to_owned()).into(),
        path: std::env::var("PATH").unwrap_or_default(),
        args: Vec::new(),
    };
    let answer = nexo_core::dshweb::presets(&config).expect("a roster");
    let presets = answer["presets"].as_array().expect("preset rows");
    assert!(!presets.is_empty(), "{answer}");
    assert!(
        presets.iter().any(|row| row["isDefault"] == json!(true)),
        "{answer}"
    );
    assert_eq!(answer["selected"], serde_json::Value::Null);
}
