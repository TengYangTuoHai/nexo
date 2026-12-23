# Nexo

A T3 Code-inspired coding-agent UI in light and dark appearances and three languages, built with NSH TSX and Tailwind classes. Each thread runs an agent — Pi as a per-thread subprocess in RPC mode (`pi --mode rpc`), DeepSeek Harness as a session on its resident web host (`dsh web`), OpenAI Codex as a thread on its resident app server (`codex app-server`), Claude Code as a per-thread stream-json process (`claude -p`), omp as another per-thread RPC process (`omp --mode rpc`), or ei as a per-thread JSONL RPC process (`ei --rpc`) — but the window never talks to any of them: a per-machine **daemon** owns the agent processes, the event log, and the projection of every thread, and the window is one of its subscribers. The window connects to its local daemon and to any saved SSH environments at the same time; a project or thread belongs to the environment whose daemon owns it. `src/lib.rs` bootstraps the local daemon, opens SSH forwards to remote ones, and exposes the window's native folder chooser.

## Requirements

- NSH CLI 0.10 or newer
- Node.js 22.19 or newer for the Pi CLI
- Pi coding agent installed and authenticated on this machine
- Optionally, DeepSeek Harness (`dsh`), Codex (`codex`), Claude Code (`claude`), omp (`omp`) and ei (`ei`) — each is needed only for threads that run it

Install Pi and sign in once:

```sh
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
pi
```

Then run `/login` in Pi. Start the app from this workspace so Pi uses it as its working directory:

```sh
nsh run
```

If `pi` is not on the app's `PATH`, set `PI_BINARY` to the full executable path before launching `nsh run`.

The daemon listens on loopback at a fixed port: `DEFAULT_PORT` is 47821. A
terminal or script that knows the state directory can therefore reach the same
port across restarts without reading the descriptor first. When two state
directories share a machine, or the default port is taken, configuration is read
in this order: `nexo-daemon run --port PORT`, the `NEXO_PORT` environment
variable, then `port` in `config.json` inside the state directory (for example
`~/.nexo/config.json` holding `{"port": 47821}`). A port of `0` asks the
operating system for a free one; the test wrapper uses it so its daemon cannot
collide with one that is already running. A configured port that cannot be bound
makes the daemon refuse to start rather than silently choosing another, so a
client never reaches an unrelated service on the port it expects.

A machine with only the daemon — an SSH host, WSL, a server with no window — uses
`nexo-daemon` itself for the pairing controls the desktop's
Settings → Environments would otherwise offer:

```sh
nexo-daemon lan enable     # opt in; the choice persists in lan.json
nexo-daemon lan status     # addresses, port, paired devices, active code
nexo-daemon pair           # mint a fresh 6-digit code and print the address
```

`--state-dir` defaults to `NEXO_STATE_DIR`, then `~/.nexo`; `--json` prints the
daemon's status answer for scripts. When the app publishes a remote daemon it
also links `~/.local/bin/nexo-daemon` to that version, so a shell with
`~/.local/bin` on `PATH` can call it by name over SSH. `~/.local/bin/nexo`
remains the desktop app on Linux.

The LAN listener only accepts a connection whose local and client addresses are
both private (loopback, LAN, or tailnet), so a connection that arrives from a
public address is refused before it reaches the API. `lan status` lists only
those addresses and skips container/VM interfaces such as `docker0`.

`nexo-daemon pair` also prints a `nexo://pair?host=…&port=…&code=…` link and its
QR code. Scanning it with the phone's camera opens Nexo on the pairing form with
the host, port and code filled in; the pairing form's **Scan QR code** action
reads the same link with a live camera. The person still presses Pair. The app
claims the `nexo` scheme (`nsh.json`), and a link or code is untrusted input that
only fills the form. With more than one address, the link uses the first one (LAN
before tailnet); the other addresses are printed for manual entry.

### DeepSeek Harness

A thread can also run DeepSeek Harness, chosen when the thread is created. The
daemon starts `dsh web` once and every harness thread is a session on it, so the
process is shared rather than per thread: its own model and reasoning-effort
catalog, permission prompts as the daemon's dialogs, and cancel through the turn's
own cancellation. It needs the `dsh` CLI on the daemon's
`PATH` (or `DSH_BINARY` pointing at it) with a working web profile: the host has to
come up and advertise a model catalog. The profile reads its provider credentials from
its own store or from the launching environment. A route with no key still fails its
first turn with the harness's own message.

A harness thread runs under a permission mode that *is* the host's own preset — it
starts on `workspace-write`. The picker lists what the host's catalog offers: the
stock table is `workspace-write` and `danger-full-access`, a profile may configure
its own presets (including `read-only`), and `auto` joins a live catalog while its
experimental review integration is registered. Before a live host answers, the thread
offers the stock two. Switching runs the harness's `/permission` command, so the
sandbox mode and the approval policy change together, and picking an unconfined
preset asks for a second look first. That is not the same thing as the **work mode** the
same picker's footer offers (`standard`, `ptc`, `minimal`, …): a work mode is the
composition the session is built from, chosen when the thread is created — `ptc` runs
tools through `run_code` programs — and fixed once its first turn has run. Steering
into a running turn and the prompt queue both work through the host's own
inbox (`pi.steer` is `session/prompt` with `mode: "steer"`), and the thread details
card shows the host's own usage meter (context and tokens), the composer's `/` list
offers the host's own commands, a background job the agent started appears as a
badged control at the header's right end and opens a panel with its last line of
output, a Stop button and its log, and a harness thread can be forked into another
one — see [docs/agents.md](docs/agents.md).

In a `ptc` session the transcript follows the program instead of flattening it. A
`run_code` call opens as its own source, with what the program returned, and every
tool the program dispatched is nested under it as the same call row a direct tool
gets — including a nested program, whose children hang under it in turn. Harness
logs those sub-calls beside the program as `tool/ptc-dispatch-start` /
`tool/ptc-dispatch`; the daemon folds them into the program's details, so the tree
survives a reload and a resumed thread draws the same rows.

The rest of Harness's durable events have handlers too. A failed model attempt
drops its streamed draft before the retry, and a retry, a plan-mode switch or a
goal change leaves a quiet daemon-owned notice row in the flow. `todo/write`
replaces the thread's todo list instead of adding transcript rows: the composer
draws Harness's collapsible todo dock above its input, collapsed by default and
hidden while the list is empty, with the same completed / in-progress / pending
summary and status dots. The list persists with the thread and reaches a
reconnecting window in its snapshot. The same dock is fed by the other agents:
Claude Code's `TodoWrite`, omp's `TodoWrite` and `update_plan` (and the same
tool shapes from Pi extensions), Codex's `turn/plan/updated` notification, and
Antigravity's ACP `plan` update all replace the same thread list; a tool that
carries a complete list is read at call start or from its assistant block, and
a later identical snapshot is dropped instead of bouncing a second event.
Turn endings keep cancellation, provider
error and process interruption apart; model-selection, request-header,
permission-preset and agent-preset records keep the thread's route and
composition current. Events that already reach the window through another path
(the job roster, command responses, approval dialogs, the compaction summary)
and events for Harness features this app does not draw are named handlers that
add no row rather than silently falling into the unknown-event branch, which now
logs the event type.

What the route does not offer is refused rather than faked, and the refusal is what
a client shows:

- clearing or rewriting the pending queue (the host exposes it one item at a time),
- replaying a session's transcript (the daemon's own store is the transcript).

The host is started on demand and shared: every harness thread is a session on the
same `dsh web`, and the process goes when the last thread that needed it does. A
daemon that has to start it pays the boot once, not once per thread.

All agents submit through `threads.submit`. The daemon first commits the thread,
user message and a `preparing` run, then sends an `accepted` progress frame. The
window clears the submitted input and shows that durable message while the same
request worker prepares the checkout, starts or resumes the agent, applies the
initial model, thinking level and work mode, and sends the prompt. DSH applies the
model and thinking level in one selection request; Pi applies its required commands
and confirms state once.
The final response and command receipt still describe the send outcome: acceptance
alone does not mean the prompt has reached the provider. New clients require the
`submissionProgress` capability and report an older daemon without disconnecting it.

Preparing and starting runs temporarily disable sending, Stop and operations that
replace their session or checkout. A known preparation failure settles the run and
restores unchanged input. A lost prompt acknowledgement remains unknown and is
never automatically resent; late output stays attached to the original run. While
that agent process is alive, another submission waits for it to settle. Once the
process is gone — it exited, was retired, or the daemon restarted — the run is an
interruption rather than a pending unknown, and the thread accepts a new prompt.

Model and thinking-level reads use the agent's independent catalog, including when
a thread is named. A composer whose thread does not exist yet asks the same method
without a thread, which is the `agentCatalog` capability; a daemon that predates it
is reported as needing an update rather than answering as if no thread were named.
The reads neither start that thread's runtime nor take its command
lock. The selected provider/model determines its levels; an older Pi without level
metadata retains only its known current level. Catalog errors belong to the picker
and can be retried. Opening or resuming DSH sessions does not fetch every provider's
catalog, so unrelated remote model discovery cannot delay session preparation.

### OpenAI Codex

A thread can also run OpenAI Codex, chosen the same way: its models appear in the
picker's rail, and the row a person picks decides the thread's agent. The daemon
starts `codex app-server` once and every Codex thread is a thread inside it, so the
process — and the first turn's MCP and hook setup — is shared rather than repeated.
It needs the `codex` CLI on the daemon's `PATH` (or `CODEX_BINARY` pointing at it)
signed in with `codex login`; Nexo has no login page of its own.

Codex's work modes are sandbox/approval pairs: `read-only` (never asks),
`workspace-write` (the default; anything outside the checkout asks) and
`danger-full-access`. An approval request is the same Allow once / Deny dialog the
harness uses. The model, reasoning effort and work mode a thread runs with are
applied to its next turn; a prompt sent while a turn is running waits in the
thread's queue and starts when the turn ends. The composer's `/` list is empty for
Codex because app-server 0.169 advertises no command catalog. Continuing an existing
Codex thread from the new-thread picker and forking one are not part of this build
yet; see [docs/agents.md](docs/agents.md).

### Claude Code

A thread can also run Claude Code, chosen the same way — by picking one of its
models in the composer. The daemon starts `claude -p` in the thread's checkout and
speaks its stream-json control channel: assistant steps and tool calls become the
same transcript rows Pi produces, and the session id it reports is what a
restarted thread resumes. It needs the `claude` CLI on the daemon's `PATH` (or
`CLAUDE_BINARY` pointing at it), authenticated the way you already use it; sign-in
stays in Claude Code's own store, not in this app.

The model list and the slash-command list come from the CLI's `initialize`
handshake, so the picker offers what that installation actually has. A thread
starts on the `default` permission mode, which asks before tools that would change
something: an ask becomes the composer's permission dialog with the tool input
previewed, and Allow once (or Always allow when Claude suggested permission
updates) or Deny goes back to the CLI; `AskUserQuestion` becomes the question
card, and its answers go back under `updatedInput.answers`, keyed by question
text. A subagent's steps and a tool result's images travel on the spawning call's
details. The picker also offers `acceptEdits`, `plan`,
`dontAsk`, `auto` and `bypassPermissions`, and switching one runs the CLI's own
`set_permission_mode`. Thinking effort is the model's own (`low` … `max`), changed
through Claude Code's flag-settings layer.

The CLI keeps its transcript. This daemon therefore refuses to replay a session
and does not offer forks or a stored-conversation list — the same rule as the
harness: what the route does not expose is refused rather than faked. Claude
Code's background tasks appear in the header's background-tasks control while
running, their logs come from the CLI's `get_task_output` (with its output file as a
fallback), and Stop sends the CLI's own `stop_task`. Prompts sent while a turn runs are held by the daemon and written to
the CLI when the current turn's `result` arrives, so the composer's queue shows
them and can remove, edit or promote them. Claude Code's stream-json input has no
mid-turn injection, so a steer or promoted prompt still runs after the current
turn ends rather than inside it.

### omp

A thread can also run omp, chosen the same way — by picking one of its models in
the composer. omp is a Pi fork, so the daemon starts `omp --mode rpc` in the
thread's checkout and reads Pi's line protocol: the same transcript rows, the same
per-thread session file (a restart resumes it), and the same model,
thinking-level and prompt records. The one word omp says differently is the end of
a turn, `session_settled`; the transport translates it, so the thread settles
exactly as a Pi one does. It needs the `omp` CLI on the daemon's `PATH` (or
`OMP_BINARY` pointing at it) with a working profile.

The model catalog, the slash commands and the approval prompts are omp's own. Its
work modes are omp's `tools.approvalMode` values — `always-ask`,
`always-ask-cached`, `write` (the default; reads and writes run, commands ask) and
`yolo` — and a tool that needs approval becomes the composer's Allow / Deny
dialog. omp reads the mode when its process starts and has no call that changes it
afterwards, so changing the mode on an idle thread restarts its process and resumes
the session; a thread in the middle of a turn is refused until it settles. Queue
editing works the same way as for a Pi thread: the daemon clears omp's queue one
queued prompt at a time (`remove_queued_message`), because omp has no wholesale
clear, then re-sends what the edit kept.

What omp's route does not expose here: continuing or forking one of its stored
conversations from the new-thread picker, and background jobs. Its own
`new_session` RPC does not answer in 18.22.0, so the daemon's `pi.newSession`
command — which the window does not use — reaches that limit rather than a reply.

### ei

A thread can also run ei, chosen by its model in the composer. Nexo starts
`ei --rpc` in the thread's checkout and translates its Pi-shaped JSONL records
into the same transcript as every other agent. Model and thinking-level catalogs
come from ei's own configuration; Nexo passes a temporary `EI_SETTINGS_FILE`, so a
thread's choices do not rewrite the interactive ei client's settings. Use
`EI_BINARY` when `ei` is not on the daemon's PATH; an older standalone
`ei-agent` is still found.

ei keeps its own tool rules. Like Pi, an ei thread runs with full access and Nexo
does not install approval rules on the user's behalf. The transport owns session
resume, queue updates, commands, background jobs and usage. Catalog probes use
ei's `--no-session`, which must keep the probe entirely in memory.

## Layout

`App.tsx` and `src/` are the app; `crates/` the Rust workspace — `nexo-daemon` the helper
the window starts, `nexo-service` the daemon's use cases over `nexo-core` (the Pi RPC
bridge, the git workspace service and the bootstrap), `nexo-store` the persistence and
`nexo-proto` the wire shapes; `tests/` holds
the test files and `tests/support/` the fixtures and fakes they use (`fake-pi`, `fake-dsh`,
`fake-codex`, `fake-claude`, `fake-omp`, `fake-ei`, `fake-agy`, the phone seeds and probes); `scripts/` the
build and release entry points; `docs/` the current design records (`docs/archive/` the historical ones); `assets/` and `locales/` the
images and translations. `spike/nexo-daemon/` is the T0 helper spike, kept out of the build
on purpose. `.nsh/`, `target/`, `dist/` and `shots/` are generated and
gitignored.

## Tests

Run the tests through `scripts/test.sh` (or `make test`). It gives the run a state directory of its own — a temporary folder with its own daemon, stopped and removed when the run ends — and builds the daemon that the isolated app has to start:

```sh
scripts/test.sh                                   # every test file
scripts/test.sh tests/topbar-ui.test.tsx --target macos --display 2
```

Arguments reach `nsh test` unchanged. Screenshot tests need a real platform (`--target macos --display 2`). The wrapper defaults all seven agents to local protocol fixtures, so remembered model choices stay local. Explicit `PI_BINARY`, `DSH_BINARY`, `CODEX_BINARY`, `CLAUDE_BINARY`, `OMP_BINARY`, `EI_BINARY` and `AGY_BINARY` values override their respective fixtures. On Windows, `scripts/test.ps1` is the same wrapper and points at the `tests/support/fake-*.cmd` launchers (Git for Windows provides `sh`, and Python 3 comes from `py -3`).

To iterate against a window that is already open, start it with `nsh run` and pass `--attach` to `nsh test`; the test drives that development session's host instead of opening another. It uses the session's own daemon and state, so point it at a checkout whose sessions you can discard.

`nsh test` on its own connects to the daemon at `~/.nexo`, where the person's real sessions live. A UI test that presses **New thread** or sends a prompt then writes rows beside them, and those rows outlive the test window: the daemon owns them, so only its `threads.delete` takes them away. `tests/daemon-cleanup.test.tsx` is the manual cleanup for a run that started before this wrapper.

The native pagination tests use `cargo run -p nexo-daemon --example recovery-fixture -- "$state" --transcript` to seed 450 messages in an isolated `nexo-r3-qa-*` directory. Pass that directory as `NEXO_STATE_DIR` for the macOS test. For iOS, seed the loopback server's `$home/.nexo` and run `tests/support/ssh-server.py` on port 2226 with the checkout's daemon on its `--path-prefix`.

## Build desktop releases

On macOS, build and verify each architecture separately:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
scripts/package-macos.sh --arch arm64
python3 scripts/test-release-macos.py dist/Nexo-macos-arm64.zip
scripts/package-macos.sh --arch x86_64
python3 scripts/test-release-macos.py dist/Nexo-macos-x86_64.zip
```

The target's daemon must be executable on the build machine for the smoke test:
Apple Silicon Macs need Rosetta for x86_64. `make package` still builds the host
architecture, and `make verify-release` verifies that host's ZIP.

On a machine with Docker and Linux arm64/amd64 execution support (on macOS, a
Linux VM such as Colima supplies it), build each Linux release with:

```sh
scripts/package-linux-container.sh arm64
scripts/package-linux-container.sh x86_64
```

The container builds with Ubuntu 24.04, Rust, NSH 0.10.1, GTK 4, GStreamer and
WebKitGTK, checks the ELF architecture, exercises the daemon, and launches the
extracted app under Xvfb using isolated state. On Apple Silicon, start Colima with
`colima start --cpu 4 --memory 6 --disk 20 --vm-type vz --vz-rosetta` for the x86_64 build. Emulated builds can
take considerably longer. Linux packages built by this container need glibc 2.39
or newer, GTK 4.14 or newer, GStreamer and WebKitGTK 6 on the destination machine.
If Colima is not the active Docker context, run
`git config --local nexo.dockerContext colima` once in this checkout, using
the name shown by `docker context ls`. An explicit `DOCKER_CONTEXT` or
`DOCKER_HOST` takes precedence. A Linux machine
with the same build dependencies can run `scripts/package-linux.sh` directly.

On Windows, with Rust, MSVC build tools and NSH installed on `PATH`:

```powershell
scripts\package-windows.ps1 -Out dist
scripts\test-release-windows.ps1 dist\Nexo-windows-x86_64.zip
```

The Windows packer checks the x64 PE format of both executables, verifies the
runner carries the native bootstrap, checks the bundle grants loopback, starts
the packaged daemon with isolated state and checks the app and daemon versions,
then writes the archives and their checksums.

Each build produces a complete application archive, a separate daemon archive
(`nexo-daemon-<platform>-<architecture>.tar.gz`, or `.zip` on Windows), and
SHA-256 files in `dist/`. The daemon archive holds the daemon executable alone,
because the app refuses any archive with another entry. It is also included in
every application archive. `dist/Nexo.app` is the last macOS bundle built; use
the architecture-named archives for distribution. The app and standalone daemon
packages come from the same build; keep matching versions together.

For a desktop release, set `version` to the target release and raise `build` in
`nsh.json` (see [Version numbers](#version-numbers)), and bump the daemon version
in `crates/nexo-daemon/Cargo.toml` when its code or dependencies change, and
update `Cargo.lock`. A UI-only release can reuse the published daemon.

The daemon version is its protocol identity, not a release label. A window reuses
a live daemon whose version equals its own without inspecting the binary, so new
behavior shipped under an old version never reaches an open window — adding `ei`
without a bump left `nsh run` talking to a daemon that did not know the agent.
Bump it even for a change that only teaches the daemon a new word; `make lint`
refuses daemon source changes that leave the version at or below the last
`daemon-v*` tag.
Commit and push the exact sources, then run on a Mac with Python 3.11+, the
two macOS Rust targets, Rosetta, a running local Docker engine that supports
both Linux architectures (see the Colima setup above), the Android SDK and JDK
for `scripts/package-android.sh`, and `gh` authenticated to this repository:

```sh
make release SSH_TARGET=wsl
```

The command builds and tests the macOS, Linux and Android packages on this Mac,
one at a time. It packages both macOS architectures directly, builds both Linux
packages from the release commit in local Ubuntu containers, and builds the
Android APK with the keystore from `ANDROID_KEYSTORE`/`ANDROID_KEY_ALIAS` and
`NSH_KEYSTORE_PASSWORD`. Windows is packaged on Windows with
`scripts/package-windows.ps1`; place its `windows-x86_64` directory under
`dist/releases/<commit>/` before `make release` (the release workflow uploads it
as an artifact and the publish job finds it there). It
collects the results in `dist/releases/<commit>/`, checks the embedded app and
running daemon versions, then uploads every platform's daemon archive and
checksum to `daemon-v<daemon version>`. It downloads the
draft assets and verifies them before publication. The SSH test uses an empty
local cache, a temporary Linux home on `SSH_TARGET` and a scripted Pi. It installs
through the native client, sends a prompt, reads the answer and deletes the test
thread. Only then can the app archives be published under `v<app version>`.
Retry the same command after a failure. Successful platform builds are reused,
draft uploads resume, and published assets keep their original contents.

`.github/workflows/release.yml` is the same release without that machine: a job
per platform runs the packaging script above (Linux in its container on the WSL
machine, macOS on this repository's own Mac, Windows on the Windows machine — see
below), and a publish job downloads every platform's artifacts into
`dist/releases/<commit>/<platform>/` and runs `scripts/release.py`, which reuses a
platform directory that already exists and does everything else. It signs
`latest.json` with the `UPDATE_SIGNING_KEY` secret, which is the only place the
private half lives — no checkout carries it, and the workflows fail rather than
publish an unsigned manifest. Store it once from a machine that has it:

```sh
gh secret set UPDATE_SIGNING_KEY < ~/.nexo-keys/update.secret
```

The SSH test needs a Linux host to reach; the publish job starts one on itself
(`scripts/release-ssh-host.sh`), so the workflow involves no second machine. Start
it from the Actions tab on the commit to release: it refuses a version that is
already published, exactly as `make release` does, and it keeps each platform's
archives attached to the run, so a failed publish is retried with `make release`
after unpacking them into `dist/releases/<commit>/`.

### The build machines

Both workflows build macOS and Linux x86_64 on self-hosted runners, build Linux
arm64 on GitHub's native arm runner, build the Android APK on the Mac runner, and
publish on a GitHub-hosted `ubuntu-24.04` runner.

macOS packages are built on this repository's own Mac, not on GitHub's runners. The
Intel runner GitHub provides spent 69 minutes on the build and acceptance test this
machine finishes in 9 — and the x86_64 bundle is a cross-build here, which
`test-release-macos.py` runs under Rosetta the way Finder would start it. Both
workflows ask for the `nexo-mac` label, which only that machine carries: register a
runner from `actions/runner` with `./config.sh --labels nexo-mac`, install its
launchd service, and leave it online. A push while the Mac is asleep queues the two
macOS jobs, and the publish job waits for them.

A self-hosted runner is a machine, not an image, so the workflow checks what it has
instead of installing it: Xcode's command line tools, both macOS Rust targets,
Rosetta, and `nsh` at the version the workflows pin. It deliberately does not
reinstall `nsh` per job — the installer links into `~/.local/bin`, which belongs to
the person at the keyboard, and a build must not repoint it at a temporary tree.

Linux x86_64 packages are built in WSL on the runner labelled `nexo-linux`, still
through `scripts/package-linux-container.sh` so the release keeps the Ubuntu 24.04
glibc floor. Register a runner from `actions/runner` in the WSL distribution with
`./config.sh --labels nexo-linux` and leave it running. The workflow checks the
host instead of configuring it: `git`, `rsync`, `shasum`, and a `docker` command
reaching Docker Desktop's Linux engine — either Docker Desktop's WSL integration or
a shim in `~/.local/bin/docker` that execs `docker.exe`. That engine must be
running; the workflow does not install `nsh` on the host because the container
image carries it.

Linux arm64 runs the same `scripts/package-linux-container.sh` on GitHub's native
`ubuntu-24.04-arm` runner: emulating it under QEMU on the x86_64 WSL host took far
longer than the native build.

Windows packages are built on the runner labelled `nexo-windows`: register one
from `actions/runner` on Windows with `./config.sh --labels nexo-windows` and
leave it online. It needs Rust with edition-2024 support (`1.85` or newer) and
`nsh` at the version the workflows pin, both on the runner user's `PATH`, plus
Python 3.11+ behind the `py` launcher for `scripts/preview-version.py`. The
workflow checks these rather than installing them, like the macOS machine.

The Android APK is built on that same Mac runner (`nexo-mac`), whose job checks
for `ANDROID_HOME` (SDK platform 35, build-tools and an NDK) and `JAVA_HOME` (JDK
17+) before packaging. The runner service reads those two variables from its own
`.env`; it signs with the keystore from the `ANDROID_KEYSTORE_BASE64`,
`ANDROID_KEYSTORE_PASSWORD` and `ANDROID_KEY_ALIAS` secrets, so every published APK
has the same signer as the one a person installs by hand.

One runner process runs one job at a time, so the macOS jobs and the Android job on
the Mac take turns. A runner runs repository code as that user, so no workflow a
pull request can reach asks for its label: only a push to `main` (preview) and a
manual dispatch (release) do.

### Version numbers

The app's version follows semantic versioning, `MAJOR.MINOR.PATCH`. Choose the
level from what changes for a person who already has the previous release, not
from how many commits or files the work touches:

- **MAJOR** for an incompatible change: data, state or a configuration an older
  version cannot read; an update-key change; a supported platform or architecture
  dropped; a capability people rely on removed. A redesign that keeps all of that
  compatible is minor, not major.
- **MINOR** for a backward-compatible capability: a new screen or setting, a newly
  supported client, service or platform, or a new workflow inside an existing one.
- **PATCH** for fixes, performance, copy, tests, refactors and dependency updates
  that add no capability and break none.

Each release bumps one level and zeroes the numbers to its right: `1.0.8` goes to
`1.0.9`, `1.1.0` or `2.0.0`. It never skips a level and never has a fourth numeric
part; the level is the first thing the version tells a reader, and the build number
or preview suffix does not replace it.

`nsh.json`'s `version` makes the choice. It names the target release, and when that
target is the next minor or major rather than the next patch, change it when that
work begins (and raise `build`, the Android version code, with it) so the work's
first preview already reads `1.1.0-preview.N`, not another `1.0.9-preview.N`. When
`version` equals the newest published `vMAJOR.MINOR.PATCH` tag, previews take the
next patch automatically, so a patch line needs no declaration until the release
itself. A declared version must be exactly the next patch, minor or major after
that tag; a skipped or lagging one fails the preview instead of sorting in the
wrong place. Before dispatching the release workflow, set `version` to that
release's number: the workflow reads it from the commit's `nsh.json`.

The `v<version>` tag, the archives and the update manifest all carry that version.
The `-preview.<commit count>` suffix is only the ordering of previews of the target
before it is released; semver places it below the release, so moving from a
preview to the release is an upgrade.

The daemon's version is not a release level. It is the protocol identity windows
compare, so any change to daemon sources bumps it one patch
(`scripts/daemon_version.py`); the app's MAJOR/MINOR/PATCH choice does not drive
it.

### Updates

An installed app updates itself. `nsh.json`'s `"updater"` names this repository
as the source and holds the manifest's public key; `make release` writes
`latest.json` and `latest.json.sig` from every platform's self-update archives
with `nsh update-manifest`, so a running Nexo finds them at
`releases/latest/download/latest.json` of the newest release.

The manifest is signed with a key that is not in the repository. `nsh.json`'s
`updater.publicKey` names its pair, and the workflows read the private half from the
`UPDATE_SIGNING_KEY` secret; a checkout has no `keys/update.secret`. Signing from a
machine therefore means fetching that secret into a file outside the tree, which is
the only way to sign a manifest installed apps accept:

```sh
gh secret set UPDATE_SIGNING_KEY < keys/update.secret   # once, from the machine that holds the key
make release SSH_TARGET=wsl UPDATE_KEY="$HOME/.nexo-keys/update.secret"
```

`make release` without `--update-key` fails rather than sign with whatever key
happens to be on the machine. That matters more than it looks: an Ed25519 signature
over the wrong pair verifies against nothing, and nothing complains until an
installed app refuses the manifest. Losing the secret means publishing a new
`updater.publicKey` in a release — apps on the old key install that one by hand and
update normally afterwards, which is what `dd1f09a` did.

Each release therefore carries two kinds of desktop app archive: the ZIP a person
downloads, and `Nexo-<version>-<os>-<arch>.tar.gz` (`.zip` on Windows), which is
what a running app downloads to replace itself — the same bundle, named as `nsh
update-manifest` reads it. The About page reports the state: a check at startup, a release
downloaded in the background, and its install when the app quits. The daemon
moves to the new version on the next launch, as it does after `make install`.

Android updates through `platforms.android.url` in the same signed manifest, written
by `nsh update-manifest --link android=<apk url>`: `nsh/updater` does not replace a
mobile app's own bundle (`canInstall` is false), so the app downloads the APK at that
URL itself, stages it in its private data directory, and hands it to Android's package
installer through the system's unknown-sources permission (`REQUEST_INSTALL_PACKAGES`).
The manifest signature covers the URL and Android checks the APK's signer against the
installed app, so the release key has to stay the same across builds. Android
Settings shows the same check, channel switch and progress as Desktop About; the first
APK is installed by hand, and every later one replaces it.

A download can be stopped while it runs. Two of its parts are not guessable from
the code: the abort handle is made before the state says a download is running, so
a stop asked the moment the page changes has something to stop; and the page tells
a stop from a failure by that handle rather than by the error, because a rejected
update comes back as a message with no kind attached to it. A stop is its own state,
not a failure: the half-file is gone, so the next check starts the transfer over and
the row offers the check again.

The first release that can update itself is the first one installed by hand: an
app built before `"updater"` existed has no manifest to read.

### Preview releases

Every push to `main` publishes a preview, and `.github/workflows/preview.yml` is the
whole of it: the same per-platform packaging and the same `scripts/release.py`, with
`--preview` deciding the two things a preview does differently. A preview cannot
reuse a daemon version whose `daemon-v*` release already exists, so commit on `main`
and run `scripts/publish-preview.py` (or `make preview-push`): it fetches the
published tags, bumps `crates/nexo-daemon/Cargo.toml` and `Cargo.lock` in their own
commit when daemon sources changed since the newest published daemon, and pushes
`main`. The workflow's check job fails fast if that bump is missing.

A preview needs a version that sorts above every published release and below the one
it is on the way to. Above, or a preview install is never offered another; below, or
a person who switches back is stuck ahead of the release line, where `nsh-updater`
silently stops offering them releases (`version <= current` reads as "up to date").
The target release plus `-preview.<commit count>` is both, because semver orders a
pre-release under its own release.

The target is the next patch after the newest published
`v<MAJOR>.<MINOR>.<PATCH>` tag, unless `nsh.json` declares the next minor or major
above it (see "Version numbers"). The tag is the floor, not `nsh.json`'s version: a
file left behind the newest release would sort the preview below it and the channel
would go quiet with nothing reporting a failure, so the script refuses that. Tags
also keep a patch line moving: once `1.0.9` is published, and with `nsh.json` still
at `1.0.9`, the next preview is `1.0.10-preview.<n>` without anyone editing a
number. The workflow fails rather than publish a preview whose target did not come
from a tag and an allowed declaration above it.

`scripts/preview-version.py` writes that version into `nsh.json`, which is what the
version has to come from: `nsh update-manifest` reads it there and refuses an archive
named for another version. The write is uncommitted on purpose — it names a build, not
a commit — and `main` never carries the preview suffix: each runner runs the script
on its own checkout after settling which commit is being built, and the publishing
job checks that every runner wrote the same number.

Three tags can come out of a run. The app archives go under the preview version's
own tag (`v1.0.9-preview.270`), which never changes again. The daemon archives go
under the daemon's own version tag (`daemon-v0.1.10`) — the tag a connecting app
asks GitHub for when it upgrades a remote host — and are published only when that
daemon version is new; later previews reuse the same release until the daemon
version changes. The channel's manifest and its signature go under `preview`, which
every run replaces. The split keeps the window a client can read a half-replaced
channel down to the two small files, while the archives a manifest names stay
exactly the bytes it describes. Preview releases are published as prereleases, so
`releases/latest/download/latest.json` — what an install on the release channel
reads — never points at one.

The channel is `nsh.json`'s `"updater": { "channels": { "preview": … } }` and the
About page's switch writes `update_channel` beside the session preference. A build
chooses the channel, the package says only where each one is, so an unknown name
reaches `checkForUpdate` as a refusal rather than as a URL. `nsh package --version`
is deliberately not used for any of this: it writes the number into the app only,
which would leave the manifest and the bundle declaring two different versions.

`make package` builds the matching daemon, packages the GUI, installs the daemon at
`Nexo.app/Contents/Resources/nexo-daemon`, checks CPU architectures, signs both, and
checks that the bundled daemon starts. Only after those checks does it publish
`dist/Nexo.app` and `dist/Nexo-macos-<architecture>.zip`, with a SHA-256 file.
`make verify-release` extracts that ZIP into another directory and exercises the
actual app with isolated state and a fake Pi.
It launches the extracted app through macOS LaunchServices and also checks recovery
when a readable helper has lost its execute permission during transfer.

`make install` is the same release for this machine: it packages, quits the
installed app, stops the daemon, and replaces `/Applications/Nexo.app` with the new
bundle. Stopping the daemon is what makes the next launch run the daemon from the
new bundle, so a turn that is running ends with the install. A launch reaches that
state by itself too: a local daemon of another version is stopped and the bundle's
daemon starts in its place, because the version is the protocol a window speaks and
a newer daemon's capabilities already say what it may rely on. A development
instance started elsewhere is left alone.

On Linux, `make install` packages the host-architecture release and installs it
for the current user: the app goes to `~/.local/opt/nexo`, `nexo` is linked into
`~/.local/bin`, and a desktop entry is written under
`~/.local/share/applications`. It quits the installed window and stops the daemon
before replacing the files, so the next launch starts the daemon from the new
install. `NEXO_INSTALL_DIR`, `NEXO_BIN_DIR` and `XDG_DATA_HOME` override the
destinations.

`make install-2060` builds that same Linux release on the `2060` host with
`make install`, fetches `dist/Nexo-linux-<arch>.tar.gz` back here, verifies its
SHA-256, and installs it with `scripts/install-linux.sh`. It builds the checkout
on `2060` as it stands, including uncommitted changes, so a test there does not
need to be committed first. The remote install quits the app and stops the daemon
there; the local install does the same here. `NEXO_BUILD_TARGET` and
`NEXO_BUILD_REPO` name a different host or checkout, and `NEXO_FETCH_ONLY=1`
fetches the archive without installing it.

Transfer the ZIP for the destination Mac's architecture, extract it, and copy the
**whole `Nexo.app`** into Applications. Install and authenticate Pi on that Mac as
described above; its path can be configured in Nexo's settings once the Nexo
service is connected. The archive includes the Nexo daemon; it does not include Pi,
Node.js, or your provider credentials.

**Plain `nsh package --target macos` only produces an intermediate GUI bundle.**
It does not include `nexo-daemon`. Do not distribute `.nsh/out/Nexo.app`; NSH builds
and tests can regenerate it without the helper. If the complete release still says
“Nexo installation is incomplete”, click **Copy details**: the attempted paths and
any `NEXO_HELPER_PATH` override identify what the app actually tried. Changing the
Pi path cannot repair a missing Nexo service. A readable helper without execute
permission is copied into the private state directory for execution; the signed
app bundle is left untouched.

Advanced output selection is available through
`scripts/package-macos.sh -o /path/to/output`. It signs the daemon and app with a
valid keychain identity when one exists (`--sign` or `CODESIGN_IDENTITY` names one;
otherwise Developer ID Application, then Apple Development is preferred), because
macOS's Application Firewall prompts for LAN connections from ad-hoc binaries and
only auto-allows validly signed software. Without an identity it falls back to
ad-hoc. Builds are not notarized.

## Remote environments

Settings → Environments lists this computer and any saved machines reached over
SSH. Connecting is `ssh -N -T -L 127.0.0.1:<local>:127.0.0.1:<port>` to the
remote daemon's loopback endpoint (`crates/nexo-core/src/remote.rs`); the remote
daemon is started or reused with its own state directory, and the WebSocket ticket
is bought through the forward. The remote token stays in the native process and
never reaches the window. A saved environment lives in
`~/.nexo/environments.json`; removal closes its forward.

There is no "current environment" switch. The local daemon and every saved
environment are connected side by side, and a project and its threads belong to
the daemon that lists them. Adding a project asks which environment to create it
on, and a new thread follows the project's environment; the row carries that
environment id for every later command and subscription. The daemon keeps one
stable `environmentId` across restarts, so the identity survives an endpoint
change; the window tags the rows it receives with the connection they arrived on.

**Settings → Projects** lists every project the window knows — the local one and
each environment's — with the device each belongs to. Removing one asks first and
deletes the project entry and every thread that runs in it; the checkout and any
files on disk are not touched, and the window's own checkout is not removable. The
removal is one command per environment, `projects.delete`, which retires the
project's threads through the same event log thread deletion uses, so the sidebar
and the threads page hear about the cascade the same way.

Every connection compares the daemon the machine answers with the release this app
bundles. A machine whose daemon is older — or that has none — is brought to that
release: the native connection manager detects the remote OS and CPU, then streams
the matching helper this app carries. When the remote platform differs from this
computer's, it checks the local release directory, then downloads a missing archive
via local `gh`. These paths verify
the bytes and stream the executable over SSH. The remote host verifies the
transferred bytes and that they run before atomically publishing
`~/.nexo/runtime/versions/<version>/nexo-daemon`.
On reconnect the client probes the running instance first. A newer daemon keeps
its sessions even when the connecting client has an older helper installed.
For an upgrade, the client identifies the older instance and the remote script
checks its identity and the replacement helper's version before stopping it. A machine
that cannot be brought to this version — no `gh`, no matching release, an
unsupported platform — is refused with both versions named, on its environment row.
Concurrent connections to different environments proceed independently.

For an offline or unpublished build, place the target platform's `nexo-daemon-<os>-<arch>.tar.gz`
and matching `.tar.gz.sha256` in `~/.nexo/runtime/releases/daemon-v<version>/` on the
connecting computer. The remote installer also checks the binary's reported version.
For downloading a cross-platform daemon, this computer needs the
GitHub CLI (`gh`) installed and authenticated with access to the private Nexo
repository (`gh auth login`). The GitHub credential stays on this computer. The
matching `daemon-v<version>` Release must contain the remote platform's archive and
`.sha256` file.

A remote machine needs:

- macOS or Linux on arm64 or x86_64; Linux release binaries need glibc 2.39 or newer;
- `sha256sum` or `shasum`, `mktemp`, `ln`, and a POSIX shell for automatic installation;
- an SSH key the connection can use without a password prompt (`BatchMode=yes`;
  the window cannot answer one);
- Pi on the non-interactive login shell's `PATH`, and the provider sign-in that Pi
  needs on that machine.

The daemon this app installed for its own version is used first. Without it, Nexo
falls back to `nexo-daemon` on the remote `PATH` and `~/.nexo/bin/nexo-daemon`, so a
machine that has no release access still works when a matching build was installed
there by hand. The installer never replaces a binary the person installed; it
publishes its own under `~/.nexo/runtime/versions/<version>/`. Missing release
access, checksum failures, and incompatible executables are reported on the
environment row for retry.

The remote daemon has its own store, projects and Pi sessions; nothing is copied
from this computer. The daemon sends a WebSocket ping every 30 seconds even while
a thread is streaming output. The window answers with a protocol heartbeat of its
own through the normal read and write paths; a socket that stops returning its
pong is replaced and its subscriptions resubscribed, so a silently wedged
connection heals instead of timing out every later request. An unreachable
environment stays in the list with its error, and its Retry button reconnects
only that environment.

## Phone: iPhone, iPad and Android

The phone app is the same window model with a native mobile presenter: `App.tsx` picks
`MobileShell` (`src/mobile/Shell.tsx`) when `platform.desktop` is false, and both
shells read `src/appModel.ts`. On iOS it uses UIKit's navigation stack and native page
sheets; on Android it uses NSH's Android backend with the native toolbar, predictive
back and bottom sheets. The composer (`src/composerView.tsx`) and the queue above it
(`src/queuedRuns.tsx`) are shared, so a queued prompt reads the same on both.

A phone runs **no daemon**. It has no `ssh` binary to start either, so
`crates/nexo-core/src/remote_ssh.rs` is both halves of the desktop transport: an
SSH client (`russh`) inside the app, and a loopback listener whose connections
become `direct-tcpip` channels. Everything above it — the readiness probe, the
ticket, the WebSocket — is what a desktop does through `ssh -L`.

- **A machine is an account**, not an ssh-config name: a name, host, port, user
  and one secret — a password, or a key from the device's own key list. It is
  saved in the app's state directory, 0600, inside the sandbox.
- **Keys are kept once, by name** (`crates/nexo-core/src/ssh_keys.rs`). A key is
  pasted or read from its file, parsed once, and stored beside the machines; the
  screens see its type, its `SHA256:` fingerprint and the `authorized_keys` line,
  never its private text. Machines point at a key by id, and a key a machine signs
  in with cannot be removed until it has another one.
- **A machine may name another saved machine as its jump host** (`ProxyJump`).
  The connection opens a `direct-tcpip` channel on the jump host and speaks SSH
  through it, one hop at a time; every hop authenticates and pins its own host
  key, and a chain that loops, names a machine that is gone, or runs deeper than
  five is refused with words.
- **Host keys are pinned on first contact.** A machine that presents a different
  key later is refused with `HOST_KEY_CHANGED`, because only the person can tell a
  rebuilt machine from an impersonated one; the machine editor shows the pinned
  key and can forget it.
- The remote daemon is started or reused with the same script the desktop sends
  (`remote_ensure_script`), over an exec channel. Its token stays in the app.

The shell is a real navigation stack: `NavStack`/`NavPage` from `nsh/base` give the
system header, the push transition and the platform's back gesture (swipe on iOS,
predictive back on Android). The list groups threads by the desktop's shelves (Pinned,
Working, Active, Settled, Archived) and each row says which of the four session states
its run is in — `Working`, `Queued` or `Waiting`, `Input`, or idle with the time it was
last touched — from the same `sidebarRunStatus` the desktop row uses. Machines, a new
thread and a thread's details open as a native page sheet on iOS and an NSH bottom
sheet on Android.

Build and run it:

```sh
nsh component add ios
nsh run --target ios                      # a booted simulator, or --device name

nsh component add android
nsh run --target android --device <serial>  # a device or emulator from `adb devices`
```

To install a testable APK on a connected Android device:

```sh
nsh package --target android --abi arm64-v8a --run --device <serial>
make install-android DEVICE=<serial>     # same, with arm64-v8a APK packaging as the default
```

Android packaging needs JDK 17 or newer (`JAVA_HOME`), Android SDK platform 35,
build-tools, platform-tools and an NDK under `$ANDROID_HOME/ndk`. `make package-android`
runs `scripts/package-android.sh`, which builds and verifies the APK into `dist/`
(`Nexo-android-arm64-v8a.apk` and its `.sha256`): `apksigner` checks the signature
and `aapt2` checks the id, version, ABI and installer permission. Without a keystore
the target falls back to a debug-signed APK, which cannot replace a release-signed
install; pass `--keystore`/`ANDROID_KEYSTORE` with `--key-alias`/`ANDROID_KEY_ALIAS`
and `NSH_KEYSTORE_PASSWORD`, or let the workflows use the Android signing secrets.
Android has no `HOME` for app processes, so saved machines and SSH keys go in NSH's
private app data directory instead of a `~/.nexo` path; `nsh.json` permits cleartext
local-network traffic for LAN pairing with the desktop daemon. The app also declares
`REQUEST_INSTALL_PACKAGES` for its own APK updates.

An iOS device takes a signed `.ipa`:

```sh
make package-ios                          # dist/Nexo.ipa
scripts/package-ios.sh --profile Dev.mobileprovision
```

The script takes the profile Xcode wrote for `dev.nexo.nsh` (or the one
`--profile` names) and the certificate that profile names, signs with it, and
publishes the `.ipa` only after checking the bundle's signature and identity.
`nsh.json` gives iOS an icon of its own: a square PNG without transparency,
1024×1024. `.cargo/config.toml` builds the runner for the 15.0 the package
declares. Without a profile, `nsh package --target ios` writes an unsigned
`.app`.

There is no machine to reach on a fresh simulator, so the app starts on its
empty state. To exercise the whole loop against this Mac, run a loopback SSH
server and seed the daemon it reaches:

```sh
python3 -m venv /tmp/sshdev-venv && /tmp/sshdev-venv/bin/pip install paramiko
./tests/support/seed-phone.sh                                    # four session states
/tmp/sshdev-venv/bin/python tests/support/ssh-server.py \
  --home /tmp/nexo-r3-qa-phone/home --port 2222 \
  --path-prefix "$PWD/target/debug"
```

Then add a machine in the app: host `127.0.0.1`, port `2222`, any user, password
`nexo`. `tests/ios-shell.test.tsx` and `tests/ios-states.test.tsx` drive that
loop on the simulator and write `shots/m*.png`:

```sh
scripts/test.sh tests/ios-shell.test.tsx --target ios --device "iPhone 18 Pro"
```

Keys and jump hosts have their own walk (`tests/ios-machines.test.tsx`): it adds
a key, signs in to the machine on `2222` with it, and reaches that machine through
a second server on `2223` as its jump host. The key is generated by the test
(WebCrypto, PKCS#8 PEM) and `--accept-any-key` makes the loopback server take it,
so no secret is written into the test; the jump host is proven by the `direct-tcpip`
request the bastion logs.

```sh
./tests/support/seed-phone.sh                                    # the target's daemon
mkdir -p /tmp/nexo-r3-qa-phone-bastion/home              # an empty bastion is enough
/tmp/sshdev-venv/bin/python tests/support/ssh-server.py \
  --home /tmp/nexo-r3-qa-phone/home --port 2222 --accept-any-key \
  --path-prefix "$PWD/target/debug"
/tmp/sshdev-venv/bin/python tests/support/ssh-server.py \
  --home /tmp/nexo-r3-qa-phone-bastion/home --port 2223 \
  --path-prefix "$PWD/target/debug"

scripts/test.sh tests/ios-machines.test.tsx --target ios --device "iPhone 18 Pro"
```

A shell snapshot and a shell replay carry the runtime rows of the threads they
list, and live runtime changes reach shell subscribers: a thread already blocked
on a question reads as Input on the phone's list and the desktop sidebar before it
is opened, and a question asked or answered while the list is open reaches it
without opening the thread. Opening a thread still replaces its runtime row with
the thread snapshot's own.

## Session state

There is one source of truth per environment, and it is not in the window. A
per-machine daemon (`crates/nexo-daemon`) owns the Pi processes, the durable event
log, and the projection of every thread; a window subscribes to one or more of them
and renders what they publish, with every row tagged by the environment it came
from. Three modules on the TS side split that job, so none of them does another's:

- **`src/daemonClient.ts` — the connection.** The handshake and ticket, one
  request/response pair per call, and the subscriptions with the cursor each has
  reached. It knows nothing about threads; that is what lets a UI test hand it a
  fake transport instead of a socket. A connection belongs to the VM that made it,
  so a hot reload drops it and reconnect is a normal path, not an error case.
- **`src/daemonProjection.ts` — what the daemon says is true.** The daemon sends
  whole entities, not diffs: a `ThreadEvent` says "this thread now looks like
  this" and the client replaces its row. So there is no fold, no ordering of
  partial updates, and no replay logic here — and where the protocol has no
  answer, this file says so rather than inventing one.
- **`src/daemonCommands.ts` — the actions.** One method per protocol call, plus
  the two rules every call site would otherwise repeat: a refusal keeps the
  daemon's words and its `retry` (a queue conflict carries the queue that won; an
  unimplemented action reads as unimplemented), and a request that timed out is
  marked `outcomeUnknown` rather than failed, because it may have reached Pi.

`src/threads.ts` is what survived the move: the types a row is written in, and the
rules that turn rows into the Working, Active and Settled shelves. Those rules are
pure over the list they are given, so the projection and a test call the same
function. The one piece of state left in a window is which thread it is looking at —
two windows show two threads. The subscription that carries those rows is the
window's too, and `src/threadSubscription.ts` holds it: the daemon client that opened
`s-thread` is remembered where the subscription opens, not read back from the row of
the thread that is leaving, because a thread created a moment ago has no row yet and
one another window deleted has none any more. `src/environments.ts` owns one
connection per environment and feeds each `DaemonClient`'s snapshots into the shared
projection under that environment's id; `src/lib.rs` keeps the native `Bootstrap` and
`RemoteEnvironments` classes — find or start the local daemon, open or close an SSH
forward, and hand back a ticket.

The durable half lives in SQLite (`crates/nexo-store`, `store.db` in the state
directory, `~/.nexo` or `NEXO_STATE_DIR`). The entity rows hold the durable
transcript and current state. An append updates those rows and the replay log
in one transaction and publishes after it commits. The service batches consecutive
text and thinking deltas for up to 50 ms and commits the current draft. Final,
tool and lifecycle records flush the preceding batch before they are applied.
Source deduplication stores exact ranges of consumed sequence numbers per runtime
generation (`epoch`), preserving gaps and surviving event pruning.

The daemon periodically prunes the replay log to the last 50,000 sequences and
24 hours. The stored prune position sends older subscription cursors to a fresh
snapshot. The transcript remains available through its usual pages. The daemon
incrementally returns free pages on stores that support it.

To reclaim space in a store created before incremental reclamation, stop its
daemon, back up `store.db`, and run `nexo-daemon compact --state-dir <directory>`
with this build. This removes superseded draft events, vacuums the database, and
rebuilds the message search index.

What the sidebar shows is derived, not stored, except for the two fields a person
sets by hand. `working` is computed — a run is active, or ended less than
`WORKING_EXIT_GRACE_MS` ago, and the thread is not blocked on the user — while
`settled` is an override on the row, set through `threads.settle` / `threads.unsettle`
or by the daemon's own sweep after `AUTO_SETTLE_AFTER_DAYS` of inactivity. Threads
that are neither land in `active`. The sweep is the daemon's, not a window's: a
thread settles the same whether or not anyone is looking at it, and two windows
cannot put different rows on the shelf. The threshold is in the protocol so a client
that explains the shelf reads the same number; `Projector::auto_settle` is the only
place that decides.

A thread row carries what a sidebar row needs and nothing more: title, project,
branch, Pi's `sessionId`/`sessionFile`, the model and thinking level that thread's
Pi answers with, run status and timestamps, the dialog it is blocked on, the last
visible message, item count, and the pin/settle fields. Opening a row is a
`subscribe` plus, on the daemon's side, `switch_session` and `get_messages` against
that thread's Pi process. A run that was going when the daemon stopped is marked
`interrupted` at recovery — a run cannot outlive the process that ran it.

## Theme

The window follows the system's appearance until someone picks one. Settings →
Appearance offers System, Light and Dark, and the pick is kept in the app's storage
(`theme_appearance`, T3 Code's `t3code:theme-appearance-mode` in its own storage), so
the next window opens in it. `App.tsx` reads that value once at startup, beside the
sidebar's width, and applies it with nsh's `setColorScheme`, which repaints the
classes, the palette and the platform's own controls at once.

The same page carries the app's text size (`src/textScale.ts`): System, Small,
Default and Large, kept under `text_scale` and applied with nsh's `setFontScale`, so
text reflows while lengths stay as they are. The steps are fixed rather than a slider
because each one lays the transcript out again.

The palettes are T3 Code's `apps/web/src/index.css` roles, written into `nsh.json`
`"theme"`'s `cssVars`, light and dark: canvas, card, border, the muted and secondary
labels, the sidebar's rows and control surface, the message bubble and code surfaces,
the error/warning/info/success/update roles, and the diff tints. A role that T3 Code
derives is derived here the same way — `color-mix(in srgb, var(--card) 90%, ...)`, a
white 8% border — so the two look alike rather than merely being close. Because they
are nsh's own tokens, its components (dialogs, inputs, panels) and the app's classes
(`bg-background`, `text-muted-foreground`, `hover:bg-accent`) follow the appearance
without any code of ours in between.

`src/theme.ts` owns what `nsh.json` cannot:

- the appearance the user picked, kept across launches;
- `palette`, the palette by role name, read through getters. `token()` resolves the theme of
  the appearance shown, so a module-scope constant would keep the palette it was born
  with; reading `palette.foreground` inside a style expression is what makes a light/dark
  switch reach the UI. Styles built at module scope therefore live in functions
  (`hoverCard()`, `markdownStyles()`), and a value read once in a component's body is
  read where it is drawn (`chosen()` in the appearance picker);
- `withAlpha`, for the roles T3 Code fades: T3 Code's `bg-input/40` behind a segmented
  control is `withAlpha(palette.input, 0.4)` over a token that is already translucent.

Verification:

```sh
scripts/test.sh tests/theme-ui.test.tsx --target macos --display 2
```

It opens the window in the light appearance, reads a muted line's colour, switches to
Dark from the settings page and reads it again, then checks the kept value outranks
the system's appearance on the next launch.

## Language

The window shows its text in the system's language until someone picks one. Settings →
General offers Follow system, English, 简体中文 and 日本語; the pick is kept in the app's
storage (`language`) and applied with nsh's `setLocale`, so every view follows at once
and the next window opens in it. Following the system uses the first of the user's
preferred languages the app has text for; a system language the app has no text for
reads English, which is what `t` falls back to.

The text lives in `locales/` — `en.json`, `zh.json` and `ja.json` — in rust-i18n's format,
which nsh bundles into the app, and `nsh.json` `"locales"` declares to macOS so system
UI (menus, the edit menu) follows it too. Keys are grouped by area
(`sidebar.newThread`, `settings.language.description`), `%{name}` fills an argument, a
key a language lacks comes from English, and a count picks `.one` or `.many` where the
language has two forms. `t` reads the language, so every view that shows a text
follows a pick without a reload. `App.tsx` watches `localeSettings()`, because the
platform reports the system's languages after the window is up and that report is the
surface's again: a kept pick is put back on it.

`src/i18n.ts` owns what the catalogs cannot: the picker's order and each language's
own name, the kept choice, and its storage.

Data stays as it is, rather than being translated: thread titles, prompts and tool
output, and what the daemon and Pi report. The catalogs hold the window's own words.

Verification:

```sh
scripts/test.sh tests/i18n-ui.test.tsx --target macos --display 2
```

It opens the window under a Chinese and a Japanese system and under one the app has no
text for, reads the words the sidebar and settings pages carry, then picks each
language there and checks the pick reaches every view, is kept, and outranks the
system on the next launch.

## Sidebar width

The boundary between the sidebar and the chat lane is a drag handle. It is nsh's
`ResizablePanelGroup` (`App.tsx`): one panel per side, the handle a band centred on
that boundary, and the drag run in the core — the boundary moves every frame with no
round trip to JS, and only the width the drag ended at comes back to the app, to be
kept and written to storage. The band draws nothing until the pointer is on it; then
it paints a 2pt line over the sidebar's hairline, which is T3 Code's `SidebarRail`
(`after:w-[2px] hover:after:bg-sidebar-border`) doing the same thing. Screen readers
get the same control for free: the band is `adjustable`, and its increment and
decrement actions move it 10pt as a drag would.

The widths are T3 Code's `threadSidebarWidth.ts`, in `src/sidebarWidth.ts`:

| | |
|---|---|
| default | 256pt (16rem) |
| floor | 208pt (13rem), raised to the brand row |
| ceiling | window width − 640pt (40rem), the chat lane's own minimum |

The floor is T3 Code's `resolveThreadSidebarMinimumWidth`: 13rem, or whatever the
sidebar's brand row needs to stay whole, whichever is wider. Nexo measures that row
instead of hard-coding a number — the row takes its content's width inside the bar
and reads it back (`SidebarBrand`'s `onLayout`), which at today's header (an 87pt
window-control inset and four 32pt controls) comes to 319pt. Making the sidebar
narrower than that means narrowing the row, not moving the constant.

The width is kept in the app's storage (`sidebar_width`) and read back at startup, so
the next window opens where the last one left off. A window too narrow for it clamps
it and takes it back when there is room again, and hiding the sidebar (⌘B) keeps it:
the panel goes away and returns at the same width, as T3 Code's offcanvas collapse
does.

Verification:

```sh
scripts/test.sh tests/sidebar-width.test.tsx
NEXO_STATE_DIR=$(mktemp -d) scripts/test.sh tests/sidebar-resize-ui.test.tsx --target macos --display 2
```

The second drags the real edge in a real window, so it runs against a state directory
of its own: `NEXO_STATE_DIR` keeps its daemon, its store and its threads out of
`~/.nexo`, which is where a person's real sessions live. The other `*-ui.test.tsx`
files that open the app follow the same rule.

## Sidebar project controls

The three controls beside Search follow T3 Code's `SidebarThreadHeader`,
project-scope combobox, and `handleNewThreadClick` (reference checkout:
`/Volumes/T7-1T/dev/github/t3code`, revision `b8c2cfad6b`):

- **Filter** opens a searchable project picker. Click a project to select it;
  Shift+click or Shift+Return toggles additional projects and keeps the picker
  open. **All projects**, or the × beside the scope label, clears the project
  scope. Project search accepts a name, path or environment; remote rows show
  their environment beside the path. The main search remains independent and
  matches project labels, thread titles, branches and environment names. Its ×
  clears only the search.
- **Add project** follows T3 Code's staged picker: choose a connected environment
  when more than one is available, then choose **Local folder** to open the
  in-app directory browser. Enter a path or filter its folders by prefix,
  and navigate into a folder or up to its parent. Hidden folders appear when the
  prefix starts with a dot. The selected environment's daemon reads its own
  filesystem, validates and canonicalizes the chosen directory, persists its
  identity and opens a thread there. Adding a known folder reuses its latest
  loaded unsettled thread when available. Read and registration failures remain
  visible for retry, and repeat actions are disabled while opening a project.
  Each environment needs a daemon that advertises `projectBrowse`; an older
  daemon is asked to update before this browser sends it the new method.
- **New thread** first asks which connected environment to use, including when
  only one is available. The next step shows that environment's projects, with
  the current project marked **Current**. Search works on device names, project
  names and paths; **Back** returns to device selection. An environment without
  projects explains that a project must be added first. Shift+click creates in the
  project on screen. ⌘/Ctrl+N and ⌘/Ctrl+Shift+N provide the same two actions;
  clicking the chat header's project starts there directly. A new thread always
  uses the project's own checkout. Controls stay disabled until connected and
  while a creation is pending, a refusal stays in the palette for another try and
  preserves the current composer draft.

The sidebar merges threads from all environments into the same shelves, as T3
Code does. A remote row has a server icon; the row's bottom-left names its device,
and its hover card also shows that name. Row actions use that thread's connection, and
scrolling a thread list to its end loads the next page from an environment that has one.
Checkouts with the same network Git remote are
one project group, including across devices; filtering a group includes every
member. Each daemon resolves repository identity in the background, with bounded
serial probes and cached results. An older daemon that lacks `projectRepository`
keeps its projects separate until updated. Folders with no network remote remain
separate. The new-thread picker still asks for a device first and starts in the
chosen device's checkout.

The filter and the two palettes are window-local UI state; project identities,
session creation, directory validation, and subprocess ownership remain in the
daemon. `src/projectGrouping.ts` derives groups and expands their scope;
`src/projectRepositories.ts` schedules and caches the daemon's identity reads.
`src/sidebar.ts` holds the pure scope and search decisions,
`src/sidebarProjectPanel.tsx` renders the project scope picker against the filter
control. `src/newThreadDialog.tsx` uses the centered `src/paletteDialog.tsx`
for project selection. `src/addProjectDialog.tsx` owns directory browsing UI;
`crates/nexo-service/src/project_browser.rs` reads directories on the daemon's
machine, and `App.tsx` wires the selection to `DaemonCommands`. The shelf definitions and ordering
stay in `src/threads.ts`. Scope and title search apply before the Settled shelf's
25-row limit and count. They operate on loaded shell pages; scrolling a thread list
to its end brings older sessions into the list. They never load
transcripts to filter rows.

Verification:

```sh
scripts/test.sh tests/sidebar.test.tsx
scripts/test.sh tests/project-grouping.test.tsx
scripts/test.sh tests/project-repositories.test.tsx
scripts/test.sh tests/sidebar-environments.test.tsx --target macos --display 2
scripts/test.sh tests/new-thread-picker.test.tsx --target macos --display 2
scripts/test.sh tests/threads.test.tsx
cargo test -p nexo-service project_browser
cargo build -p nexo-daemon
task_dir=$(mktemp -d -t nexo-project-picker-test)
export NEXO_STATE_DIR="$task_dir" NEXO_HELPER_PATH="$PWD/target/debug/nexo-daemon" PI_BINARY="$PWD/tests/support/project-picker-fake-pi.py"
trap 'scripts/test.sh tests/project-browser-cleanup.test.tsx; target/debug/nexo-daemon stop --state-dir "$task_dir"; rm -rf "$task_dir"' EXIT
scripts/test.sh tests/add-project-ui.test.tsx --target macos --display 2
```

The macOS browser test uses isolated daemon state and a minimal Pi RPC fixture. It
captures the folder list, navigation, error states and new-thread picker under
`shots/`. To exercise repository grouping with real Git checkouts and the daemon,
run the following in its own shell:

```sh
cargo build -p nexo-daemon
task_dir=$(mktemp -d -t nexo-project-picker-test)
export NEXO_STATE_DIR="$task_dir" NEXO_HELPER_PATH="$PWD/target/debug/nexo-daemon" PI_BINARY="$PWD/tests/support/project-picker-fake-pi.py"
trap 'scripts/test.sh tests/project-browser-cleanup.test.tsx; target/debug/nexo-daemon stop --state-dir "$task_dir"; rm -rf "$task_dir"' EXIT
mkdir -p "$task_dir/repo-a" "$task_dir/repo-b"
git -C "$task_dir/repo-a" init -q
git -C "$task_dir/repo-b" init -q
git -C "$task_dir/repo-a" remote add origin https://github.com/example/grouping-test.git
git -C "$task_dir/repo-b" remote add origin git@github.com:example/grouping-test.git
scripts/test.sh tests/project-grouping-setup.test.tsx
scripts/test.sh tests/project-grouping-ui.test.tsx --target macos --display 2
```

The older
`scripts/test-sidebar-macos.py` exercises the previous native chooser and needs
updating before it can cover this flow.

## Sidebar thread row

The row is T3 Code's `SidebarThreadRow` in its card shape, which its Active, Pinned
and Working shelves use: the project and the row's state on the top line, the title
under it, and the device it runs on last. Its surface is T3 Code's
`sidebar-row-hover` and `sidebar-row-active` (white at 8% and 11% over this window's
black), its title is 14pt medium, and the project, the branch and the time are the
12pt `secondary-label` grey a step below it.

The project's mark is T3 Code's `ProjectMonogram`: the two letters `projectMark`
(`src/projectIdentity.ts`) derives from the project's name — first letter, then the
first digit, else the last word's first letter, else the last letter — on a tile of
the colour the name hashes to, with the letters drawn in that colour and the tile at
14%. Nothing about it is stored: a project added in one window is coloured the same
in every other.

- **The run leads the row.** While a thread has a run in flight its top-right slot
  says so — a turning arc and **Working**, **Setting up** or **Queued** in the app's
  blue, or a muted **Waiting** — with how long it has been at it; a thread blocked
  on the person says **Input**. An idle row shows when it was last touched instead.
  The arc is nsh's `spin` loop bound to the image (`WorkingSpinner`), made where it
  is drawn: it turns only while that row shows a run and stops with it, and a reader
  who asked for less motion gets it still — which is why the state is also a word.
  `sidebarRunStatus` in `src/threads.ts` is that rule, and it reads the same
  `isThreadWorking` the shelves are built from, so a row's state and the shelf it
  sits on cannot disagree.
- **The pointer lifts the row.** `hover:` and `group-hover:` classes do all of it
  natively — the pointer draws again without re-rendering a row: the surface lights
  up, a settled row's title comes back from 75% to full strength, and the trailing
  time (or the run's state) gives its place to the row's own action.
- **The row's action.** Hovering an active row offers **Settle**, hovering a settled
  one **Un-settle**, in the top-right slot with the same blue-ish grey icon and
  tooltip — the same `runSidebarThreadAction` the context menu calls, so settling
  from the row still advances past the thread on screen. An archived row keeps its
  time: unarchive stays in the menu.
- **The pin.** A pinned row shows T3 Code's pin between the project's mark and its
  name, and under the pointer on the pin itself it turns into unpin, which unpins the
  thread (`group` inside the row's `group`, as T3 Code's `group/unpin`).
- **The card beside the row.** Resting the pointer on a row opens T3 Code's
  `SidebarThreadTooltip` on its right (`side="right"`, `align="start"`, 600ms, and
  gone 300ms after the pointer leaves the row and the card): the whole title, the
  project, the branch middle-truncated, and the model with the thinking level the
  thread answers at. It is `nsh/base`'s `HoverCard`, placed in the lane rather than
  over the rows, and it carries what the row's three lines cannot. A row being
  renamed keeps it closed: the card's popup would put its own Escape in front of the
  editor's.

The row takes no state of its own: what it shows is derived from the shell the
daemon sends, and the pointer costs no JavaScript. `nsh` resolves `hoverStyle`,
`focusVisibleStyle` and state classes in the core (`hover:` is a state class the
platform applies), which is why a list of hundreds of rows can be hovered without a
re-render; the one signal a row holds is whether its action took the keyboard focus,
which hides the time the way the pointer does so the two are never drawn over each
other.

Verification:

```sh
scripts/test.sh tests/threads.test.tsx
scripts/test.sh tests/projectIdentity.test.tsx
STATE=$(mktemp -d -t nexo-r3-qa-row-XXXX)
cargo run -q -p nexo-daemon --example recovery-fixture -- "$STATE" --sidebar-row
NEXO_STATE_DIR=$STATE scripts/test.sh tests/sidebar-row-ui.test.tsx --target macos --display 2
```

The UI test seeds four threads in a state directory of its own (one pinned, one the
row settles), opens real windows, and reads the row at rest, under the pointer, with
the pin's pointer on it, during a run in flight, and after settling and un-settling
from the row — then settles and un-settles again to check it goes both ways. Its
screenshots are `shots/sr-*.png`. The fixture writes no test thread outside that
directory, so nothing is left in `~/.nexo`.

## Sidebar thread context menu

Right-clicking a session row opens a native `Menu.popup` at the pointer, following
T3 Code's `Sidebar.handleThreadContextMenu`, `threadActionMenu.logic.ts`, and the
row's inline rename interaction. The clicked row owns the action. Actions on a
background row preserve the current chat and its draft.

- **Pin / Unpin thread** moves the session into or out of the top Pinned section.
  A running pin keeps its working indicator. Settling removes the pin; pinning a
  settled session brings it back. These transitions live in the daemon projector.
  `threads.pin` accepts optional `pinned: boolean` intent, so stale menus in two
  windows cannot undo the same requested state. Omitting it retains the existing
  toggle contract. Both state and timestamps come back through shell events.
- **Settle / Un-settle thread** uses the existing daemon operations and shelves.
  Settling the thread on screen advances to the next visible unsettled session,
  wrapping through the list. If there is none, it starts a new thread in the same
  project. Navigation happens after success and only if that thread is still open.
- **Rename thread** edits the clicked row in place. Return or blur commits once,
  Escape cancels, and blank or unchanged titles produce no request. The editor
  selects its title on focus and keeps IME confirmation inside the input.
- **Filter by project / Show all projects** uses the existing window-local scope
  and preserves the search query.
- **Copy** contains **Path**, **Branch** when present, and **Thread ID**. Path uses
  the row's worktree before the project's root; it never uses the current chat's
  directory. Metadata remains available while disconnected; writes are disabled.

`src/sidebarThreadMenu.ts` owns menu presentation; `src/sidebarThreadRename.tsx`
owns the editor. `App.tsx` resolves each selected action against the latest row,
prevents overlapping state changes on one thread and reports failures. Sidebar
partitioning remains in `src/sidebar.ts`, with deterministic creation-time ordering
for pins that have no user-defined order key, matching T3's fallback.

**Archive thread** moves the row to an Archived shelf, and **Unarchive thread**
puts it back. It is reversible, it says only where the row shows, and it leaves
the thread's last run, its checkout and its log alone. **Delete** ends the thread.
It asks first, because the conversation is not coming back, and it takes the row
out of every list the daemon answers while keeping the log that names it: the
events a thread produced stay readable even though nothing can be asked of the
thread again. Its checkout is left on disk — `workspace.removeWorktree` owns that
decision, including the last thread on a path. Snooze, auto-settle overrides,
regenerate title, unread markers, shareable thread references, project settings
and branch-preserving creation are not exposed without their supporting services.

```sh
python3 scripts/test-sidebar-context-menu.py
```

The acceptance runs against isolated state and a fake Pi, first headlessly and then
in real macOS windows. It exercises background-row actions, the copy submenu,
rename commit/cancel/no-op behavior, pin/settle transitions under a branch filter,
project filtering, live updates in a second window, a fresh window reading saved
state, settling the current session advancing to its neighbor, archiving a row
into its own shelf and back, and delete asked, cancelled, then answered. It also
checks SQLite for the saved title and final settled state, unchanged thread count,
and no accidental
run from a rename shortcut. Logs, screenshots and database evidence go under
`shots/thread-context-*`. Screenshots capture the application's content (inline
editing and pinned rows); the operating system's separate native menu window is
not included. Menu entries and submenu selection are checked through NSH's native
menu test API.

## Header

The chat column's header is T3 Code's `ChatHeader`: the thread's breadcrumb and
nothing else (`App.tsx:TopBar`). It shares one height with the sidebar's own title
bar — `titleBar().height`, the area the system's window controls occupy, which
macOS sets to 66pt for regular chrome and 40pt for compact (T3 Code's web app uses
`--workspace-topbar-height` of 52pt) — so the two bars sit on one line, and both
use T3 Code's 20pt gutter (`--workspace-gutter` at `sm`).

- **Project, then thread.** The project's mark and name (14pt medium, muted) start a
  thread in that project, T3 Code's `onNewThreadInProject`; the thread's title
  follows in the foreground and takes the rest of the row, truncated.
- **Thread actions.** A single click on the title opens the thread's menu, but only
  after T3 Code's 500ms rename delay, so a double click can still cancel it and
  rename in place; a right click anywhere on the breadcrumb opens the same menu at
  the pointer, and the chevron that appears under the pointer opens it at once. The
  menu is the native one (`Menu.popup`) and holds only what Nexo can do: rename,
  settle / un-settle, copy the path or the branch. A draft thread has no menu, so it
  shows no chevron.
- **Rename** commits on Return or on blur, and Esc leaves it. The rule — a blank
  title is rejected, an unchanged one is a no-op — lives in `renameThread`, so the
  commit a blur follows an Enter with cannot double-apply or wipe the title.

### Panel controls and thread details

The header's right end carries T3 Code's `PanelLayoutControls`: ghost toggles, 28pt
square, 16pt lucide icon, 4pt apart, `--accent` (white at 4%) on hover and while
pressed. The controls open thread details and workspace changes. The terminal
keeps its keyboard entry (`⌘J` / `⌘⌥B`) until it moves into the same right
sidebar. The chat header narrows with the chat column, keeping its two controls
beside the sidebar.

### Right-panel terminals

Open an existing conversation, then press `⌘J` or `⌘⌥B` (`Ctrl+J` or
`Ctrl+Alt+B` on Linux and Windows). **New terminal** starts an interactive shell in the
conversation's worktree, or its project directory when it uses the main
checkout. Each tab can hold up to four panes. Split side by side or top and
bottom from the toolbar, and drag the divider to resize the panel or a pane.
Closing a pane or tab asks for confirmation before stopping its processes.
While the terminal has keyboard focus on macOS, `⌘N` opens a tab, `⌘D` splits
side by side, `⌘⇧D` splits top and bottom, and `⌘W` closes the focused pane.
On Windows and Linux, where Ctrl+letter belongs to the shell, those shortcuts
use `Ctrl+Shift+T`, `Ctrl+Shift+D`, `Ctrl+Shift+Alt+D` and `Ctrl+Shift+W`, and
`Ctrl+Alt+B` toggles the panel while the terminal has focus. Select output and
choose **Add to chat** from the
selection menu to attach the excerpt to the current conversation's draft.

Switching threads, hiding the panel, or reconnecting the window leaves the
shells running on the environment's daemon. Reopen the panel to recover the
retained output. Each PTY keeps up to 5,000 lines and 8 MiB. The daemon
records output and PTY dimensions in its private state directory. After a
daemon restart, tabs and panes reopen with the previous output and a stopped
process status. Open a new terminal to run a shell again. Closing a terminal
or deleting its conversation clears that history.
The `terminal` capability is available on macOS, Linux and Windows daemons. A remote
environment must be running a daemon with that capability. On Windows the daemon runs
the shell under ConPTY: an absolute `SHELL` path wins, otherwise `COMSPEC` (`cmd.exe`),
with PowerShell started without its logo banner.

The environment daemon owns PTYs, their workspace, and the tab and pane
roster. The native NSH terminal renders only the visible panes and pulls
output in batches using per-terminal cursors. Terminal input and output
travel outside the conversation log and command receipts.

On macOS, run the native window check with
`SHELL=/bin/dash scripts/test.sh tests/terminal-panel-ui.test.tsx --target macos --display 2`.
The test uses a plain shell so the screenshots contain only fixture output.

### Thread details

The card is T3 Code's `--thread-details-panel-width` (280pt), in the mode T3 Code's
canvas picks when the chat lane is too narrow to sit beside one (`DETAILS_CARD_CLEARANCE`
plus a 640pt `minChatWidth` leave no room at Nexo's widths): it floats over the canvas,
12pt in from its top and right edge (`THREAD_DETAILS_CARD_GAP`), in the composer card's
own glass (`dropdown-glass`: 16pt radius, a 1pt border at white/10, `blur(16px)
saturate(1.08)`). Its height is the content's own, capped by the canvas less the two
gaps — the content and the canvas are both measured, because a scroll view reports no
height of its own — so a short window scrolls the rows instead of growing the card. T3 Code fills it with the sections it owns (environment, editor, project
scripts, branch, git actions and change counts, servers, automations, usage); Nexo
shows the three groups it has data for — workspace (project, checkout, and the
workspace label `src/workspace.ts` already resolves for the composer's strip), version
control (branch), and session (model, status, message count, activity, Pi session
file) — with no headings, as T3 Code's panel hides them, and in its row anatomy: 32pt
tall, a 16pt icon in the muted foreground, a 13pt medium label at 80% of the
foreground, a muted value at the trailing edge. T3 Code's rows are controls that open
pickers; Nexo's report state and take no press, and a row it cannot fill is left out
rather than faked. Its visibility is one app-wide flag, not T3 Code's per-thread map:
the card shows the thread on screen, so there is nothing per-thread to remember.

### Thread details: rows waiting on data

The thread details card opens **Project scripts**. The separate **Workspace
changes** panel holds change counts and Git delivery. The remaining T3 Code
details rows depend on the following data and operations.

| T3 Code's row | The data Nexo lacks | Where it would come from |
| --- | --- | --- |
| Run context: the machine name | the host name | a field on the daemon's `workspace.probe` — the machine is the daemon's, which is also the honest answer for a remote thread |
| Open in editor | which editors exist, and a way to launch one | a daemon command; the editor list belongs in `src/workspace.ts` decisions, not the card |
| Branch picker (chevron) | a checkout / switch operation | `workspace.branches` already lists names; switching needs a new daemon command and the same progress events as worktree setup |
| Usage limits, Context window | token usage per turn | Pi's RPC reports only each response's own usage (`message_end.usage`), which the transcript now uses for the reply's rate; the session file each thread already names (`sessionFile`) carries the same per-message counts, so a lazy read of it would do for the totals |
| Servers, Automations, Lineage, Side chats | no Nexo subsystem at all | out of scope until those features exist |

### Usage statistics

The chart button in the sidebar footer opens **Usage** for every live environment,
with a period of 7 days, 30 days, 90 days or 1 year. The dialog shows the total
tokens with threads, active days, reported updates and the cache-hit rate; a token
mix donut; a 26-week daily activity heatmap; a daily token trend stacked by agent;
and ranked shares for agents, models and projects. Hover and the plot's arrow keys
give each row its tooltip, and all charts follow the appearance. The period is one
scope for every card; the activity calendar keeps its own fixed 26-week window and
says so in its heading. On a phone, Settings → Usage opens the same page
full-screen with touch-sized controls, stacked cards and a sideways-scrolling
calendar.

What the page sums is `usage_records` (schema 20). One row is a positive change to
a thread's cumulative token meter: when `UsageReplace` commits, `nexo-store`
subtracts the previous value in `usage_baselines` channel by channel, records the
delta at the event's time with the thread's model then running, and replaces the
displayed meter. A bucket omitted from one report keeps its baseline for the next;
a lower value after a session reset starts a new baseline and records no negative
spend. The projector sums Pi, omp and ei per-response `message_end.usage` into
the same cumulative meter; Claude Code, Codex and DeepSeek
Harness report cumulative `usage_update`s themselves. Antigravity reports only
context, so it adds no token rows. History starts with this migration: an existing
meter has no timestamps, and a total placed on an invented day would be worse than
saying so. The dialog's footnote says this too. No dollar estimate is shown because
the app has no price source to defend one.

The wire read is `usage.list` (capability `usageHistory`), optionally bounded by
`sinceMs` and `untilMs`. The window asks every live environment for the last 365
days and sums local calendar days in `src/usageStats.ts`, because the timezone of
the person reading it, not the remote daemon's, decides where a day begins. An
older daemon without the capability is named in a notice, not sent a method it
would close the socket on.

## Composer

The composer mirrors T3 Code's (`apps/web/src/components/chat/ChatComposer.tsx`), with
the dispatch rules in `src/composer.ts` so they are testable without a renderer:

- **Dispatch mode** is `resolveDispatchMode`: idle sends a new turn; while Pi is running,
  Return *steers* (`prompt` with `streamingBehavior: "steer"`) and ⌘/Ctrl+Return *queues*
  one (`streamingBehavior: "followUp"`). "Running" means a run is in flight
  (`hasRunInFlight`), not the two seconds `isThreadWorking` keeps a thread looking busy
  after its run ended: Pi holds a steer until the run it was aimed at reaches its next
  step, so a steer into a run that already finished would wait in Pi's queue with nothing
  to deliver it. The daemon applies the same rule to the command itself, because the
  window decides from a row that may already have moved on.
  The primary button shows the mode it will use: an up arrow at rest, a red stop square
  when running with an empty draft, and a corner-up-right arrow (or a list-plus when the
  modifier is held) when running with text.
- **Prompt history**: ArrowUp/ArrowDown walk the thread's own user prompts. The bindings
  are only live while the draft is empty or is itself a recall, so an arrow key still
  moves the caret inside a typed prompt; editing a recalled prompt drops the recall.
- **Completion** (`src/composerCompletion.ts`): a word being typed offers its list above
  the card. `/` is the agent's command catalog (`pi.availableCommands`, asked again when
  the thread's process appears or restarts and each time the list opens, because a thread
  with no live process answers empty and Pi/omp push catalog updates), `$` narrows that
  catalog to the commands the agent calls skills (`source: "skill"`), and `@` is the
  checkout's paths (`workspace.files`: `git ls-files --cached --others
  --exclude-standard`, capped, read once each time the list opens for a checkout). A pick
  replaces just that word — `/name `, `/skill:name `, `@path ` — so a mention is usable
  inside a sentence, and Return takes the top row while the word is still being typed.
- **Esc** unwinds one thing at a time, in the order a person means it: rename, the model
  menu, a queue row being edited, a question Pi asked (Esc is Pi's own "cancelled"), and
  only then the run. Stopping a run follows Pi's RPC docs — `pi.clearQueue` first, and the
  text the daemon hands back goes into the draft (it is the only place it can be had
  from), then `pi.abort`. A thread with no process refuses both, which is the same as
  having nothing to stop.
- **Attachments**: the paperclip, a paste and a file-manager drop onto the composer all
  admit images and files into the draft. Desktops offer dropped local files as `file:`
  URLs, which the drop grants to the app; `admitDroppedAttachments` reads them and hands
  them to the same image and file intakes a paste uses.
- **Size**: the editor grows from two lines to T3 Code's `max-h-52` (208pt) and scrolls
  past that; the content lane is 736pt wide, the same `max-w-[46rem]` the web app uses.

### Queued prompts

T3 Code's `QueuedRunsControl` sits between the transcript and the composer. Pi reports
its queues with a `queue_update` event that carries both lists in full
(`{ "steering": [...], "followUp": [...] }`), so the daemon mirrors that snapshot and the
window renders the mirror rather than tallying adds and removes —
`src/composerQueue.ts` turns the daemon's queue row into rows. Each row carries the
daemon's item `id`, which is what "Send now" addresses it by: pulling one prompt out is a
question about *that* item, not about a position another window may have shifted.

Where a queued prompt shows is decided by which queue it is in, and the rule is
`pendingSteerRows` / `followUpRows`. A **steering** prompt is already the user's words — Pi
accepted it — so it is a row of the transcript from the moment the queue reports it, drawn
below the reply it steers into and marked "Steer"; Pi's own echo of the same prompt then
replaces that row where it stands. Pi holds a steer until the turn reaches its next step,
which is why the row cannot wait for the echo: it was taking seconds. A **follow-up** has
no row until the turn it waits for ends, so it is what the card above the composer is for.
Esc clears the queue before it aborts a run, which is why a steer that never runs leaves no
row behind.

Pi has no RPC for one queued message, so every change is still `clear_queue` followed by
re-sends in the queue each row came from (`steer` for steering, `follow_up` for
follow-ups; `pi.queueSteer` for a promotion, because `prompt` with
`streamingBehavior: "steer"` would *start* a run when Pi is idle). That order is the
daemon's, stated once in `Service::replace_queue`: build the whole list before touching
Pi, clear only then, re-send in order, and on a failed re-send stop at once and report the
queue Pi actually has. A client's whole-queue write is guarded by
`expectedQueueRevision` — the `throughSeq` of the queue it read — so a second window that
changed it in the meantime is refused with the queue that won, rather than applied on top.

- **Send now** (⌘/Ctrl+Shift+Enter, T3 Code's `thread.steerQueuedMessage`) pulls the
  first follow-up out of the queue and delivers it: `steer` into the running turn, or a
  new turn once Pi has settled.
- **Edit** (⌥↑, `thread.editQueuedMessage`) moves the last follow-up into the composer and
  keeps showing it with "Editing in the composer" and Cancel; Esc leaves the edit and
  re-queues the text in the queue it came from.
- **Remove** drops one row and leaves the rest in their own queues.
- A queue longer than two rows collapses behind "Show all N queued".

### Model picker

The composer's model control opens T3 Code's `ProviderModelPicker` (`src/modelPicker.tsx`).
A draft — a composer whose thread does not exist yet — opens the same picker on
the preferred agent's catalog: the agent whose model the first prompt will run.
The catalog is asked for without a thread
(`pi.availableModels` with `{agent, workspace}`, a one-shot Pi or omp probe or the harness
host's catalog). That catalog lives in a process — a harness host that may not be up, a Pi
that takes half a second to open — so the daemon keeps what the agent last answered
(`agent-catalog-<agent>.json` beside the store). The composer starts that read as soon as it
has a daemon and a project: every agent's `cacheOnly` read fills the rail without starting
anything, while the remembered agent's live read is already on its way. Opening the picker
joins the reads in flight and asks for any agent whose live catalog is still missing. The
rail still lists every agent, but their models appear only when the person selects that
rail entry. The picker is T3 Code's in every other respect:
an `Overlay` anchored to the control itself, `placement="top" align="end"`, so it opens
above the control right-aligned to it, moves to the other side when the window has no
room there, and closes on a press outside it, on Esc, and as soon as something is
written in the composer: a native text field takes a press on it itself, so the tap
reaches the app as the input's focus and its text as `onChange`, never as a press the
overlay hears (`writingInComposer` in `src/appModel.ts`). Its three columns are T3 Code's
proportions — a 44pt agent rail with a 3×20pt bar of `--primary` marking one entry, a
324pt column whose 44pt search row carries the accent underline and whose 34pt rows list
the model, its provider and the ⌘1…⌘9 that picks it, and a 192pt thinking column with the
levels of the model on screen — a thread's, from its session, or a draft's, from the route
the catalog says it declares. The sheet is `--popover` (#111) with a 1pt
`#29292b` border and a 12pt radius; the rail and the thinking column sit on
`bg-muted/30`.

A star begins T3 Code's Favorites rail and keeps models across launches in
`model_favorites`. The rail collects starred models from every agent in star order;
selecting one of those rows still picks a model the way selecting any other row does.

Resting the pointer on a model row floats a `HoverCard` beside it with the catalog's
whole row: the untruncated name, the agent, the provider, the model id and the
thinking levels the route declares. The row itself still shows only the name,
provider and shortcut, so the card carries what its one line and the thinking column
of the model on screen cannot.

Closed, the control still names the level the thread runs with — T3 Code's
`describeComposerEffort` suffix, drawn by `ModelEffort` in the same module: the
level's word after the model's name, in `text-muted-foreground`, taking the
label's own colour under the pointer or while the popover is open. It reads the
thread's `thinkingLevel`, which the daemon mirrors from Pi's
`get_state`, so the word is there before the picker has ever been opened and changes
when Pi accepts another level; a session that has not reported one shows no word. A draft
shows the preference instead — the level its first prompt will run — because that is the
one the picker is about to set.

The trigger names the model with the whole display name the catalog carries, including
the route suffix an agent may append after ` · ` (`GPT-6.2-Astra · SuperGPT · Macmini`
stays whole), and is not held to a fixed width. The footer lets the name take the room
it needs and only ellipsizes it when the window leaves the control too little space.

The catalog is the agent's, not the app's: the composer asks for
`get_available_models` (or the harness's `models/catalog`, through the same answer)
as soon as its thread or draft is on screen, and asks the thread's session for
`get_available_thinking_levels` at the same time. The answers arrive on the same event
stream as every other Pi message, so the popover never waits on the subprocess.
`src/modelCatalog.ts`
mirrors those answers and owns the rules the picker applies — the search (every token has
to match somewhere in the model's name, id or provider), the rail's agents, and Pi's
level ids in T3 Code's words (`xhigh` is "Extra High"). A catalog row names the levels
its route declares — the harness as `reasoning.efforts`, Pi as a reasoning model's
`thinkingLevelMap`, omp as `thinking.efforts` — and the daemon flattens either into the
row's `levels`. That is how a
draft offers them with no session to ask: the row is the route's own answer, and the pick
is what the first prompt puts on the session it creates. The column's note is for a route
its agent said nothing about, not for a draft as such.
Which model a thread runs with is the other half and lives on that thread's shell (`model`,
`thinkingLevel` in
`src/threads.ts`), mirrored by the daemon from Pi's own `get_state` and `set_model`
answers, so switching threads cannot show another thread's model and a restart cannot
invent one. A pick sends `pi.setModel` for the thread's session; thinking levels belong
to the model, so they are re-read after it, and a level Pi accepted comes back through
`get_state` rather than being assumed. The two catalog questions (`pi.availableModels`,
`pi.availableThinkingLevels`) are the one read that is allowed to bring an idle thread's
Pi up, because nothing the daemon stores can answer them; a read of "what is it now" never
does, or the sidebar would fork a Pi per idle thread. The rail lists the agents and
filters the list to one: T3 Code's rail switches between provider instances, and an agent
is the only instance Nexo has. A provider is a row's label instead, so a harness host's
provider groups stay visible on the models they serve rather than filling the rail with
the same mark once per group.

While it is open the picker owns the keys: the arrows move the highlight, Return picks the
row under it, and ⌘1…⌘9 pick by position. Those bindings are made while it renders and
go away with it, so ⌘2 is a jump key in the popover and nothing outside it. The highlight
starts on the thread's own model, scrolled into the list's eight-row window, so opening the
picker shows the choice the thread already made; the arrows keep the row they move to in
view, and the column's check and the rail's bar follow what Pi answers while the popover is
open — a level that was just picked shows as picked. The footer under the columns is T3
Code's `ComposerPickerFooter`, and it carries the two things that are not models. On the
right, the thread's permission mode, opening `src/permissions.tsx`'s selector. The
composer's standing control for the same selector is in the context strip under its
card, at the right edge, as T3 Code does; `mod+shift+a` opens either one. A picked
mode is kept per agent in the same `session_preference`, and a new thread submits it
as `initialWorkMode`, so its first turn already runs under the choice instead of
reverting to the agent's default.
On the left, for a harness thread — or a draft that a harness model has made a
harness one — the **work mode** (`src/agentPresets.tsx`): the
composition the session is built from, `standard` / `ptc` / `minimal` / `cordis`, from the
host's own `agentPresets/list` roster. It is not a permission: `ptc` runs tools through
`run_code` programs rather than calling them one by one, so the same prompt can produce a
different transcript. A draft's pick is what `threads.create` composes the session with;
a session that has started its first turn keeps its composition, so the control then only
reports it. While either selector is open it owns the keys, so a Return there picks that row
rather than the model row behind it.

A pick — the model, the thinking level or the permission mode — is also kept as the
app's preference (`session_preference` in its storage), because each belongs to a
new session: a new thread would otherwise start on the agent's defaults. The model and
its level are kept per machine, because a model is one agent's route in one machine's
configuration: switching to a machine the person has not chosen on starts from that
machine's own agent defaults rather than from a route remembered somewhere else, and
the catalog rows are that machine's too — a scope that moves to another machine drops
the rows it was showing rather than offering models the new one may not have. The agent
a new session runs is the agent of that machine's model, so the two cannot name
different agents; a machine with no model of its own falls back to the agent last picked
anywhere. Each agent's work mode stays one choice for the window.
A new thread's session is put on the model and level preference as the thread opens, and
its first submission carries the agent's remembered work mode, so the control names
what the first prompt will run instead of Pi's default; before the first prompt
the row is compared with the preference (`sessionNeedsPreference`) and only a session
that disagrees is written to, which covers a thread that predates the preference and
keeps a thread the sidebar just made from paying three round trips for nothing. A model
the Pi in use no longer offers, or a level the chosen model lacks, is dropped and the
prompt goes ahead without it. A model stored alone by an earlier build is read as the
model half of the same preference.

## Workspaces

A thread carries where it runs — `worktreePath` and `branch` on its shell — and the
composer's choice is derived from that (`src/workspace.ts`, modelled on T3 Code's
`BranchToolbar.logic.ts`): a thread already in a checkout is locked to it, so its
row is quiet text; only a thread without one can aim at a new worktree. The strip
under the composer card is the control: `Current checkout` / `New worktree` /
`Worktree`, with `Previous worktree (<branch>)` for reusing a checkout another
thread made, and `Start from the remote tip` for the base.

**Pi's RPC has no way to move a running process to another working directory**, so
the process follows the thread: the daemon's runtime manager (`crates/nexo-core/src/runtime.rs`)
starts `pi --mode rpc` in the thread's checkout and resumes its session file on the new
stream, reusing a live process before restarting one. The store already stamps every event
with a per-process `epoch`, and `source_records` dedupes by that pair, so a new generation
lands in the log cleanly.

Creating one uses `fetch`, `checkout`, an optional setup script, and `agent`.
A repository with no remote skips the fetch:

- The branch is named from the first prompt (`nexo/<slug>`, suffixed when taken);
  T3 Code asks a model for this, which nexo does not do yet.
- The checkout is nexo's, not the caller's: `<worktreesDir>/<repo>/<branch-slug>-<hash16>`,
  under `~/.nexo/worktrees` or `NEXO_WORKTREES_DIR`, so a path is never guessed at.
- `workspace.createWorktree` runs on its own thread and republishes the whole
  snapshot per stage change (T3 Code's tracker publishes snapshots, not deltas), so
  a long checkout never blocks the UI and a client never polls for the stages. It
  returns once the worktree's process is up; the prompt is sent after it, through
  the same path as any other prompt, so a session with no turn behind it is first
  put on the remembered model and level.
- Removing a checkout follows T3 Code's orphan rule, and the daemon is the only place it
  is applied: `workspace.removeWorktree` refuses — deleting nothing — when another thread
  is still on the path.

### Workspace changes

Open **Workspace changes** from a desktop thread's rightmost header button or
from **Thread details** on iPhone and iPad. The panel reads the thread's
current checkout, including changes made by hand or by another thread sharing
it. Staged changes compare the index to `HEAD`, unstaged changes compare the
working tree to the index, and untracked files are listed after applying Git's
ignore rules. A file with both staged and unstaged edits appears in both
sections. Counts cover tracked text changes. Renames appear as a deletion and
an addition.

The thread's own daemon runs both read-only queries, without starting an agent.
`workspace.changes` fetches the summary when the panel opens, when a turn
settles while it is open, and on manual refresh. `workspace.changePatch`
loads the selected file's patch on demand. The daemon bounds concurrent reads,
query time, summary size and patch size. The panel labels truncated results.
Remote daemons advertise `workspaceChanges` in their greeting.

### Project scripts

Open **Project scripts** from an existing thread's details. **Edit scripts**
saves named shell commands in that project's daemon settings. **Run** executes
the saved command in the thread's checkout and reports its output and exit code.
The daemon allows one script per checkout, with a 90-second time limit and a
32 KiB output preview.

One named script can run automatically for each newly created worktree. It runs
after checkout and before the agent starts. A failed initialization keeps the
new worktree attached to the thread and shows the error in its setup card.
Run the script again from the thread after addressing the error, then send the
prompt from that checkout.

### Search conversation messages

Use the search icon beside the sidebar filter or press `Cmd+Shift+F` on desktop.
On iPhone and iPad, tap the search icon beside the thread filter. Enter a phrase
of at least three characters. Each connected daemon searches its own stored
message text and sends back matching excerpts. Open a result to read the matched
message and switch to its thread.

The index holds the first 65,536 characters of each finished message. Tool
payloads, reasoning blocks and images are outside the index. Disconnected
machines are indicated alongside the results from connected machines.

### Commit, push and check a pull request

Open **Git delivery** in a thread's **Workspace changes** panel. Select files
and enter a commit message. Git includes just those paths, preserving other
staged and unstaged changes. Resolve a selected file's staging in Git first
when it contains both staged and unstaged edits. If a Git hook rejects the
commit, review any selected new files that remain in the index.

**Push branch** asks for confirmation and pushes the reviewed commit to the
same branch name on the indicated remote. Git rejects non-fast-forward pushes.
Nexo sets the upstream when it publishes an untracked branch. **Check PR status**
uses the daemon machine's authenticated `gh` to find open or recent GitHub
pull requests for that source branch in the same repository. The result
indicates its lifecycle and GitHub merge state.

## Message flow

Desktop and phone share the virtualized transcript in `src/transcript.tsx`.
`src/daemonProjection.ts` maps the daemon's messages, calls, and run outcomes.
`src/timeline.ts` arranges that data into user bubbles, assistant Markdown,
process groups, and turn disclosures.

- `src/appModel.ts` associates a send preview with the originating thread or draft
  view. Acceptance binds the preview to the daemon's thread, run, and message IDs.
  A persisted message can also take over by command ID if its event arrives first.
  Acceptance and navigation remove the submitted input from its original editor.
- A thread snapshot supplies the newest page. Scrolling toward the beginning
  requests the next page as the list nears its start. The cursor and subscription
  generation guard each prepend. The list preserves the visible row when reading
  history and follows the newest content when near the bottom.
- A user bubble renders Markdown with hard line breaks. Over 600 visible
  characters or eight lines, **Show full message** expands the body. Copy uses the
  original text. Images and files share a wrapping row in content-block order,
  with compact images when there is more than one attachment. Separate legacy
  lists render images first, then files.
- Steers join their run in transcript order. Queued steers appear below the running
  status, and an admitted steer joins the transcript as a user message. Thinking and tools group
  across assistant steps into one collapsed group until a visible reply, a user
  message, or the end of the turn. Expanding it shows the individual steps in
  order. The streaming caret and fade follow
  the text currently being written. A finalized message keeps its row identity.
- A context compaction leaves a marker where the agent reported it, not a turn:
  **Context compacted** with what the agent said it replaced, and the summary
  behind a disclosure when it shared one. The daemon adds the row, so it survives
  a reload in its place; the transcript never invents a compaction. DeepSeek
  Harness reports the summary, the replaced rows and the prompt's size, Pi and
  omp the summary and size, and Claude Code and Codex only the event, so a marker
  without a summary says exactly that.
- **The transcript minimap** (`src/transcriptMinimap.ts`, `src/transcriptMinimapView.tsx`)
  runs down the left gutter once a thread has two or more user turns: one strip per
  turn, grouped when the rail is too short, with the turn in view lit and the
  pointer's strip and its neighbours scaled like T3 Code's fisheye. Resting the
  pointer on the rail previews that turn's prompt and final reply as plain text in
  a card beside it; pressing a position on the rail scrolls the list to that turn's
  row. The minimap reads the transcript rows the list already draws, so folding,
  pagination, and new turns update it without a second projection.
- A completed turn shows its final reply and folds earlier assistant prose,
  thinking, and tool calls. Expanding restores their transcript order. The copy
  action copies the displayed reply. If the turn ends with a tool and no final
  reply, its prose and copy action stay inside the fold. A user message admitted
  after assistant output keeps that turn's process visible.
  Running and waiting turns keep their process visible.
  Failed and stopped turns show their outcome and retain access to their process.
  Historical pages carry run outcomes when available, with message stop reasons
  and prompt boundaries as fallbacks for older data.
- Tool cards use each agent's arguments. Claude file tools use `file_path`,
  Codex changes show each file and its diff, and other tools expose their input
  and output. JSON and diff preparation is lazy and tied to the projected call
  object, which is replaced when the daemon updates the call.

## Message markdown

A turn's text is read as Markdown, T3 Code's `ChatMarkdown` being the model: its
`.chat-markdown` rules in `index.css` say how each part looks, and remark parses
the text. nsh's `TextView` is that design already built — it parses CommonMark and
GitHub's Markdown in Rust, keeps blocks by position so a streamed reply rebuilds
only the block it is writing, and gives a code block its own copy button. What
`src/markdownView.tsx` adds is T3 Code's typography for those parts (14pt prose on
22.75pt lines at 90% of the foreground, 20/18/16pt headings at 600 weight, a list
indented 20pt, a quotation behind a 2pt rule, code on white at 3.5%, inline code
at 0.85em on white at 10%, links at `--info-foreground` `#60a5fa`, table cells at
12×7.2pt) and the one prompt rule its parser has no switch for.

- **A reply keeps its text view while it streams and settles.** `AssistantTurn`
  switches between Markdown and the empty-response fallback with `<If>`. In nsh,
  a ternary child rebuilds its branch whenever a dependency changes, even if it
  chooses the same branch. Reading `row()` in that ternary recreated the whole
  text view on every token, including completed tables, code blocks and disclosure
  state. `<If>` switches only when the condition's truth changes, so the text
  view can retain its completed blocks. The cell's existing keyed `<Each>` still
  starts a fresh subtree when it receives a different message id. This follows
  nsh's [control-flow semantics](https://nsh.dev/docs/jsx-and-components.md#control-flow)
  and [streaming TextView example](https://nsh.dev/elements/text-view.md#streaming-ai-replies).
- **A prompt keeps its newlines** (T3 Code's `lineBreaks`). CommonMark joins a lone
  newline to the next line, so what decides this is the parser's own
  `preserveLineBreaks`. An older NSH had no switch and needed the prompt rewritten
  line by line, which meant a second copy of every prompt derived on each render and
  its own rules about where prose ends: fenced blocks were skipped, indented code
  blocks were not.
- **A prompt with a list takes the stack's width outright.** A text view measures
  its own width, and measures a list by its markers alone — the items' text is
  left out — so a bubble hugging that width draws the items outside itself. Prose,
  headings, quotations, code and tables measure honestly and keep the hug
  (`promptHasList`).
- **The user bubble's stack has a definite width.** A percentage `maxWidth` on a
  shrink-to-fit stack leaves the text view to measure its lines at their natural
  width; a long unbreakable token (a URL, a hex string) that wraps at the bubble's
  edge then leaves the row's ancestors sized by the unwrapped height, so the
  bubble draws over the row below. The stack therefore takes the lane's width and
  the bubble keeps its hug inside it. A folded prompt clips at T3 Code's
  `max-h-44`, fades its last line, and puts `Show full message` under it.
- **Links go outside the app** only for `http`, `https`, `mailto` and `tel`; a
  relative path in a reply is not a URL. `nsh.json` carries the `openUrl`
  capability for them. T3 Code's file links and context chips wait on a cwd and a
  workspace to resolve them against, which nexo does not collect.

Verification:

```sh
scripts/test.sh tests/markdown.test.ts
scripts/test.sh tests/markdown-probe.test.tsx --target macos --display 2
```

The streaming regression, transcript Markdown screenshots and fold checks were
removed with the message list; they return with the rewrite. The probe renders
every Markdown shape once without a daemon, for restyling.

## Message content

Pi's `message.content` is either a plain string or an array of blocks. The daemon reads
both without assuming (`crates/nexo-core/src/projection/raw.rs:content_text`), and every
reader there returns the empty value rather than failing, because one unreadable field
must not drop the record it came in — the client learned that the hard way when a
plain-string body threw and lost a whole batch, leaving the run state out of sync.

## Current scope

The chat composer streams Pi text responses and supports new sessions, resume, naming
(`set_session_name`), and abort. Each thread's model and thinking level are mirrored from
Pi's answers and changed from the model picker (`set_model`, `set_thinking_level`).
Pi's extension dialogs (`confirm` / `select` / `input` / `editor`) are answered: the
daemon keeps the question on the thread's runtime row, the window draws it as a card in
the composer's place, and the answer goes back through `pi.answerDialog` — Esc is Pi's own
"cancelled". A long question body scrolls inside T3 Code's 160pt `max-h-40` detail
ceiling, so its answers stay visible. Not wired yet: project actions. For
workspaces: recreating a checkout that vanished from disk (T3 Code's
`recreateMissingWorktree`), submodules, and a model-chosen branch
name — nexo slugs the prompt instead. The thread details card renders daemon data.
Its remaining rows are listed under
*Thread details: rows waiting on data*. In the transcript, our own turn, the assistant's,
the working row, the tool calls' work rows (opened to what a call printed), the thinking
rows and the shimmer over a live row are aligned. What is left is blocked on data, not on
layout: media beyond images and files, attribution, the per-message status badge, and T3 Code's
rows for work it deferred to another run.
