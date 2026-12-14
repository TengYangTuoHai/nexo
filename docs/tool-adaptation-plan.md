# ei tool-adaptation gaps — implementation plan

Recovered from session `edc4812b` which audited but wrote no code. Scope (user-approved): **all 8 gaps, across both nexo-nsh and the ei repo**.

## Audit findings (verified against current source)

1. `ls` missing from search branch — `src/timeline.ts:80` `toolVariant`.
2. `fetch` falls to `others` + IoCard; structured `FetchDetails` dropped.
3. `codemode` falls to `others`; `CodeDetails`/`code_tool_update` dropped.
4. subagent tools fall to `others`; `subagent_status_changed` not wired.
5. peers tools fall to `others`; `PeersDetails` dropped.
6. `job_input` (stdin write) has no UI method/write path; ei lacks a `job_input` RPC command.
7. multi-question `ask` (method `"ask"` + `questions[]`) silently dropped by `dialog_kind()` (`projection/mod.rs:60`); `pi.answerDialog` only sends a single `value`.
8. structured tool `details` dropped end-to-end: `apply_tool_end` keeps only `result_text`.

## Key facts established

- ei emits `extension_ui_request` with `method:"ask"` and `questions: Vec<AskQuestion>` for >1 question (`ei/crates/ei-agent/src/agent/ask.rs:180-264`). Single question uses select/input/editor.
- ei answers via `extension_ui_response { id, value }`; `decode_answers` parses `value` as JSON `{"answers":[{"id","answer"},...]}` (`ei/.../agent/ask.rs:98-133`). So multi-question answers ride the existing `value` string — **no ei change needed for #7**.
- ei `Command` enum has `ListJobs`, `JobStop`, `ExtensionUiResponse` but **no `job_output` and no stdin-write command** (`ei/.../command.rs`). `jobs.rs` has `output()` and `write(id,input,close)` but no command routes to them.
- nexo `ei.rs` forwards `job_output` as passthrough (`{"type":"job_output"}`) which real ei cannot parse → needs a `JobOutput` command in ei.
- `Call` entity (`nexo-proto/entities.rs:989`) has no `details` field; store `calls` table has no details column; UI `CallRow` derives everything from `args`/`output`.

## Implementation order

### Layer 1 — proto + store (for #8, the root of #2/3/4/5) ✅ DONE
- [x] `Call` add `details: Option<Value>` with `#[serde(default)]`.
- [x] store `calls` table: `details_json TEXT` column, schema v18 migration, `CALL_COLUMNS`, `write_call`, `read_call`.
- [x] regenerate TS (`cargo run -p nexo-proto --bin nexo-protocol-types`).
- [x] projection `apply_tool_end` reads `result.details`, `update_call` carries it.
- [x] `cargo build -p nexo-proto -p nexo-store -p nexo-core` passes.

### Layer 2 — projection + ei.rs (#2/3/4/5/7/8) ✅ DONE
- [x] `apply_tool_end` reads `result.details`, `update_call` carries it.
- [x] `dialog_kind`: accept `"ask"` → `DialogKind::Ask`; `apply_ui_request` parses `questions`.
- [x] proto `AskQuestion`/`AskQuestionKind` types, `Dialog.questions`, regenerated TS.
- [x] ei.rs forwards details in passthrough record (no change needed).
- [x] projection tests for multi-question ask + details capture pass.

### Layer 3 — service + UI (#7) ✅ DONE
- [x] `pi_answer_dialog` for `DialogKind::Ask` builds `extension_ui_response.value` = `{"answers":[...]}`, supports cancel.
- [x] `daemonCommands.answerDialog` + `appModel.answerDialog` accept `answers: {id,answer}[]`.
- [x] `composerView.tsx` renders multi-question ask (per-question select/input), `dialogAskAnswers` signal, submit collects answers.
- [x] protocolCheck DIALOG_KINDS + checkAskQuestion; test fixtures updated.
- [x] `nsh check` passes.

### Layer 4 — job_input (#6) — both repos ✅ DONE
- [x] ei: added `Command::JobOutput { id, since }` and `Command::JobInput { id, input, close }`; routed to `jobs.output()` (snapshot) / `jobs.write()`. Wire-decode test added.
- [x] nexo `ei.rs`: `job_input` translates jobId→id; `job_output` passthrough now valid against real ei.
- [x] nexo proto `Method::PiJobInput` + ACTION_METHODS + regenerated TS; `protocolCheck` METHODS; `daemonCommands.jobInput`; `appModel.sendJobInput` + `jobInputs` signal; UI stdin affordance on running background job card; locale keys in en/ja/zh.

### Layer 5 — UI details visualization (#2/3/4/5/8) ✅ DONE
- [x] `ToolCallRow`/`CallRow` carry `details`; `callRow()` derives a tool-specific `detail` line (fetch url/status, codemode calls, subagent statuses, peers); `IoCard` draws it.
- [x] `ls` → search in `toolVariant` (#1).
- [x] focused tests: projection multi-question ask + details capture; store details roundtrip; ei command decode. All pass.

## Validation
- [x] `make lint` — 6 architecture + 4 docs rules hold.
- [x] `cargo run -p nexo-proto --bin nexo-protocol-types -- --check` — generated files current.
- [x] `nsh check` — TS + Rust type check passes.
- [x] focused Rust tests (projection ×2, store ×1, ei ×1) all pass.
- [x] `scripts/test.sh tests/jobs-strip-ui.test.tsx` — 1 passed (job card I modified).
- [ ] `runtime-dialog-ui.test.tsx` fails at setup (no "Codex One" model in this fake-dsh fixture) — pre-existing environment mismatch, before any dialog; does not exercise the ei ask path I changed.
- [ ] NOT POSSIBLE with current fakes: screenshots of the ei ask dialog / job-stdin states — fake-pi and fake-codex emit no `extension_ui_request`/`ask`/`job_input`, so those UI states cannot be driven by the available test harness. The confirm/select dialog rendering path was left untouched.
- [ ] NOT RUN: whole test suite (needs explicit permission per AGENTS.md).
