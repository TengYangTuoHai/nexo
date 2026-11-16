//! Test scaffolding shared by the crates that start processes.
//!
//! The fake Pi lives in the library rather than in one crate's test directory
//! because it is a shell script that imitates a protocol: a copy per crate would
//! drift out of step with the real thing. Only tests use it.
//! A fake Pi executable, shared by the bridge, runtime and command tests.
//!
//! Every process-level test in T4 runs against this rather than a real Pi: the
//! behaviours under test (late answers, a dying process, a corrupt record, a
//! flooded stderr) are things a real model cannot be asked to produce on cue, and
//! no test here should need a paid model or the network.
//!
//! It speaks the real RPC line protocol — one JSON record per line in, one per
//! line out, answers carrying the request's `id` — and takes an extra `mode`
//! field that selects a behaviour a real Pi would not produce on demand. When
//! Every request type is appended to `.requests.log` in its working directory, so
//! a test can check the *order* Pi was asked in, not only the answers. A `.refuse`
//! file in that directory makes every answer come back as a failure.



use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

/// A scratch directory, removed when the test ends.
pub struct Scratch(PathBuf);

impl Scratch {
    pub fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "nexo-fakepi-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock")
                .as_nanos()
        ));
        std::fs::create_dir_all(&path).expect("scratch directory");
        Scratch(path)
    }

    /// Points at a directory an earlier harness made, so a restarted-daemon test
    /// can look at the same files without deleting them twice.
    pub fn reattach(path: &Path) -> Scratch {
        Scratch(path.to_path_buf())
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    /// Writes an executable file.
    pub fn write(&self, name: &str, body: &str) -> PathBuf {
        let file = self.0.join(name);
        std::fs::write(&file, body).expect("write");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        file
    }

    /// Makes the fake Pi refuse every request with `success: false`.
    pub fn refuse(&self) {
        std::fs::write(self.0.join(".refuse"), "").expect("marker");
    }


}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// What the fake Pi was asked to do, in order. The log is written into the
/// process's working directory, which is the checkout the runtime was started in,
/// so parallel tests never read each other's.
pub fn asked_in(workspace: &Path) -> Vec<String> {
    std::fs::read_to_string(workspace.join(".requests.log"))
        .unwrap_or_default()
        .lines()
        .map(str::to_owned)
        .collect()
}

/// The `extension_ui_response` records that reached the fake Pi, by id, in order.
/// Separate from [`asked_in`] because an answer is not something Pi was asked to
/// do — and because the case that matters is a refusal that wrote **nothing**.
pub fn answers_in(workspace: &Path) -> Vec<String> {
    std::fs::read_to_string(workspace.join(".answers.log"))
        .unwrap_or_default()
        .lines()
        .map(str::to_owned)
        .collect()
}

/// The prompt, steer and follow-up records the fake Pi was sent, whole.
///
/// A prompt's body is the one thing [`asked_in`] cannot show: it logs the record's
/// type, and what a prompt carries beside its text — its images — is a field.
pub fn prompts_in(workspace: &Path) -> Vec<serde_json::Value> {
    std::fs::read_to_string(workspace.join(".prompts.log"))
        .unwrap_or_default()
        .lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect()
}

/// The session file the fake Pi reports for a checkout.
pub fn session_file_in(workspace: &Path) -> String {
    workspace.join("session.jsonl").to_string_lossy().into_owned()
}

/// The pid of a child the fake Pi started inside a checkout.
pub fn child_pid_in(workspace: &Path) -> Option<u32> {
    std::fs::read_to_string(workspace.join(".child.pid"))
        .ok()?
        .trim()
        .parse()
        .ok()
}

/// A Pi stand-in that speaks the RPC line protocol.
///
/// Normal request types get the answers a real Pi gives. A `mode` field on the
/// request asks for something else:
///
/// | mode | what it does |
/// |---|---|
/// | `slow` | answers after a second |
/// | `badjson` | writes a line that is not JSON, then answers |
/// | `huge` | writes a record past the reader's limit, then answers |
/// | `flood` | writes far more to stderr than the tail keeps |
/// | `exit` | dies without answering |
/// | `spawn` | starts a child of its own, for process-tree cleanup |
/// | `saturate` | writes thousands of unsolicited records |
/// | `fail` | answers with `success: false` |
/// | `dialog` | asks a question and holds the turn until one is answered |
///
/// A file in the working directory changes what the normal commands do: `.refuse`
/// makes every answer a failure, `.slow_prompt` makes a prompt take two seconds,
/// `.fail_steer` makes steering be refused, `.queue` holds the queue Pi reports
/// back after a queue-changing command, and `.stream` — holding `<deltas>
/// <width>` — replaces the one-line answer with a streamed one of that size, so a
/// benchmark can ask for ten thousand deltas without a second fake to keep in step.
pub fn fake_pi(scratch: &Scratch) -> PathBuf {
    scratch.write(
        "pi",
        r#"#!/bin/sh
# One JSON record per line in, one per line out.
field() { printf '%s' "$1" | sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p"; }

while IFS= read -r line; do
    id=$(field "$line" id)
    type=$(field "$line" type)
    mode=$(field "$line" mode)
    message=$(field "$line" message)
    [ -f .requests.log ] || : > .requests.log
    printf '%s\n' "$type" >> .requests.log
    case "$type" in
        prompt|steer|follow_up) printf '%s\n' "$line" >> .prompts.log ;;
    esac

    emit_queue() {
        steering=""
        follow=""
        if [ -f .queue ]; then
            steering=$(grep '^s' .queue | sed 's/^s\t//' | sed 's/.*/"&"/' | paste -sd, -)
            follow=$(grep '^f' .queue | sed 's/^f\t//' | sed 's/.*/"&"/' | paste -sd, -)
        fi
        printf '{"type":"queue_update","steering":[%s],"followUp":[%s]}\n' "$steering" "$follow"
    }

    answer() {
        if [ -f .refuse ]; then
            printf '{"id":"%s","type":"response","command":"%s","success":false,"error":"the model refused"}\n' "$id" "$1"
        else
            printf '{"id":"%s","type":"response","command":"%s","success":true%s}\n' "$id" "$1" "$2"
        fi
    }

    case "$mode" in
        slow)
            sleep 1
            answer "$type" ""
            continue
            ;;
        exit)
            # Die without answering.
            exit 7
            ;;
        commands)
            # Pi pushes its slash-command list rather than answering for it.
            printf '{"type":"available_commands_update","commands":[{"name":"compact","description":"Compact history"},{"name":"model","description":""}]}\n'
            answer "$type" ""
            continue
            ;;
        badjson)
            printf 'this is not a record\n'
            answer "$type" ""
            continue
            ;;
        huge)
            # One line past the reader's limit, produced without a slow loop.
            dd if=/dev/zero bs=1048576 count=9 2>/dev/null | tr '\0' 'x'
            printf '\n'
            answer "$type" ""
            continue
            ;;
        huge_tails)
            # Two oversized records, each ending in text that would be valid JSON
            # if the reader incorrectly treated the tail as a separate record.
            i=0
            while [ "$i" -lt 2 ]; do
                dd if=/dev/zero bs=1048576 count=9 2>/dev/null | tr '\0' 'x'
                printf '{"type":"forged_tail"}\n'
                i=$((i + 1))
            done
            answer "$type" ""
            continue
            ;;
        flood)
            i=0
            while [ "$i" -lt 2000 ]; do
                echo "stderr line $i, long enough to matter: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" >&2
                i=$((i + 1))
            done
            answer "$type" ""
            continue
            ;;
        spawn)
            sleep 30 &
            printf '%s\n' "$!" > .child.pid
            answer "$type" ',"data":{"child":"'"$!"'"}'
            continue
            ;;
        saturate)
            i=0
            while [ "$i" -lt 20000 ]; do
                printf '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"x"}}\n'
                i=$((i + 1))
            done
            continue
            ;;
        fail)
            printf '{"id":"%s","type":"response","command":"%s","success":false,"error":"the model refused"}\n' "$id" "$type"
            continue
            ;;
    esac

    case "$type" in
        get_state)
            answer get_state ',"data":{"sessionId":"session-1","sessionFile":"'"$PWD"'/session.jsonl","sessionName":"Fake","model":{"id":"fake","provider":"fake","name":"Fake"},"thinkingLevel":"low"}'
            ;;
        switch_session)
            answer switch_session ',"data":{"sessionId":"session-1","sessionFile":"'"$PWD"'/session.jsonl"}'
            ;;
        new_session)
            answer new_session ',"data":{"sessionId":"session-2","sessionFile":"'"$PWD"'/session-2.jsonl"}'
            ;;
        prompt)
            if [ -f .handled_prompt ]; then
                answer prompt ',"data":{"disposition":"handled"}'
                continue
            fi
            [ -f .slow_prompt ] && sleep 2
            hold_attempt=0
            while [ -f .hold_prompt ] && [ "$hold_attempt" -lt 1000 ]; do
                sleep 0.01
                hold_attempt=$((hold_attempt + 1))
            done
            answer prompt ',"data":{"disposition":"running"}'
            # A whole turn, so a test can watch a transcript arrive: the queue
            # empties, the agent starts, text streams, the message ends, the
            # agent settles.
            printf '{"type":"queue_update","steering":[],"followUp":[]}\n'
            printf '{"type":"agent_start"}\n'
            # Pi echoes the prompt back as its own user message before the assistant
            # speaks, which is what makes the daemon's dedup of its own prompts a
            # path a test can actually reach.
            printf '{"type":"message_end","message":{"role":"user","content":"%s"}}\n' "$message"
            if [ -f .dialog ]; then
                # A question a person has to answer. Pi blocks here: the turn does
                # not continue until an `extension_ui_response` carrying this id
                # comes back on stdin, which is exactly the shape the daemon has
                # to get right — a write, not a request, and matched by id.
                printf '{"type":"extension_ui_request","id":"dlg-1","method":"select","title":"Allow dangerous command?","options":["Allow","Block"]}\n'
                while IFS= read -r reply; do
                    case "$reply" in
                        *extension_ui_response*)
                            printf '%s\n' "$reply" >> .answers.log
                            break
                            ;;
                        *'"steer"'*)
                            # A running turn still takes commands: a steer is
                            # queued behind the turn rather than waiting for the
                            # question to be answered.
                            printf 'steer\n' >> .requests.log
                            printf '%s\n' "$reply" >> .prompts.log
                            printf 's\t%s\n' "$(field "$reply" message)" >> .queue
                            printf '{"id":"%s","type":"response","command":"steer","success":true,"data":{"disposition":"queued"}}\n' "$(field "$reply" id)"
                            emit_queue
                            ;;
                    esac
                done
            fi
            printf '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"hello"}}\n'
            printf '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"hello"}]}}\n'
            if [ -f .stream ]; then
                # A streamed answer of the size the caller asked for. A real model
                # does produce this many deltas; the count is a fixture parameter,
                # so a benchmark measures the pipeline rather than a made-up sample.
                read -r count width < .stream
                delta=$(printf "%${width}s" '' | tr ' ' 'x')
                i=0
                while [ "$i" -lt "$count" ]; do
                    printf '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"%s"}}\n' "$delta"
                    i=$((i + 1))
                done
                printf '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"streamed"}]}}\n'
            fi
            # What the queue was holding is delivered during the run, and Pi echoes
            # each one as it enters — that echo is the only place their text reaches
            # the transcript.
            if [ -s .queue ]; then
                while IFS='	' read -r queued_kind queued_text; do
                    printf '{"type":"message_end","message":{"role":"user","content":"%s"}}\n' "$queued_text"
                done < .queue
                : > .queue
                printf '{"type":"queue_update","steering":[],"followUp":[]}\n'
            fi
            printf '{"type":"agent_settled"}\n'
            ;;
        steer)
            if [ -f .fail_steer ]; then
                printf '{"id":"%s","type":"response","command":"steer","success":false,"error":"the run is not steering right now"}\n' "$id"
                continue
            fi
            printf 's\t%s\n' "$message" >> .queue
            answer steer ""
            emit_queue
            ;;
        follow_up)
            printf 'f\t%s\n' "$message" >> .queue
            answer follow_up ""
            emit_queue
            ;;
        clear_queue)
            : > .queue
            answer clear_queue ""
            emit_queue
            ;;
        abort)
            answer abort ',"aborted":true'
            ;;
        set_model)
            answer set_model ',"data":{"model":{"id":"other","provider":"fake","name":"Other"}}'
            ;;
        set_thinking_level)
            answer set_thinking_level ""
            ;;
        get_messages)
            answer get_messages ',"data":{"messages":[{"role":"user","content":[{"type":"text","text":"earlier question"}]},{"role":"assistant","content":[{"type":"text","text":"earlier answer"}]}]}'
            ;;
        get_available_models)
            answer get_available_models ',"data":{"models":[{"id":"fake","provider":"fake","name":"Fake"}]}'
            ;;
        get_available_thinking_levels)
            answer get_available_thinking_levels ',"data":{"levels":["off","low","high"]}'
            ;;
        *)
            answer "$type" ""
            ;;
    esac
done
"#,
    )
}

/// A `pi` that is a script needing an interpreter which is not on the PATH.
pub fn fake_pi_needing_node(scratch: &Scratch) -> PathBuf {
    scratch.write("pi", "#!/usr/bin/env node\nconsole.log('unreachable')\n")
}

/// Waits until a condition holds, or gives up. Used instead of a fixed sleep so a
/// test is neither flaky nor slow on a fast machine.
pub fn wait_until(mut check: impl FnMut() -> bool, timeout: std::time::Duration) -> bool {
    let deadline = std::time::Instant::now() + timeout;
    while std::time::Instant::now() < deadline {
        if check() {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    false
}

/// Whether a process is still there.
pub fn process_alive(pid: u32) -> bool {
    // Signal 0 asks whether the process exists without touching it.
    unsafe { libc::kill(pid as i32, 0) == 0 }
}
