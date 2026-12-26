# Nexo

[English](README.md) | [简体中文](README.zh-CN.md)

A cross-platform GUI for coding agents, built with NSH TSX, Tailwind classes, and a local Rust daemon.

Nexo runs multiple coding agents side by side across local and remote machines in one unified interface, with light and dark appearances and three languages (English, Simplified Chinese, Japanese).

## Features

- **Multi-agent threads** — Run Pi, DeepSeek Harness, OpenAI Codex, Claude Code, omp, ei, and Google Antigravity in a single transcript view with unified tool calls, permission prompts, plans/todos, and background jobs.
- **Daemon-owned state** — A per-machine `nexo-daemon` owns agent processes, the durable event log, and thread projections. The UI is a thin subscriber, so threads survive window restarts and reconnect cleanly.
- **Local & remote environments** — Connect to the local daemon and saved SSH hosts simultaneously. Each project and thread belongs to the environment whose daemon owns it.
- **LAN & relay mobile pairing** — Opt-in private-network pairing via 6-digit code, `nexo://pair` deep links, or QR code scanning, plus outbound relay tunnels to an `alma-relay` compatible server for remote access without an open port.
- **Cross-platform** — Desktop (macOS, Linux, Windows) and mobile (iOS, Android) targets with signed self-updates (`release` and `preview` channels).

## Supported Agents

| Agent | Wire ID | Transport | Binary Override |
| --- | --- | --- | --- |
| Pi | `pi` | `pi --mode rpc` (per thread) | `PI_BINARY` |
| DeepSeek Harness | `dsh` | `dsh web` (shared host) | `DSH_BINARY` |
| OpenAI Codex | `codex` | `codex app-server` (shared host) | `CODEX_BINARY` |
| Claude Code | `claude` | `claude -p` stream-json (per thread) | `CLAUDE_BINARY` |
| omp | `omp` | `omp --mode rpc` (per thread) | `OMP_BINARY` |
| ei | `ei` | `ei --rpc` (per thread) | `EI_BINARY` |
| Google Antigravity | `agy` | `agy acp --stdio` (per thread) | `AGY_BINARY` |

Each agent uses its own authentication and configuration; Nexo does not store provider credentials. See [docs/agents.md](docs/agents.md) for how transports, permissions, queues, and catalogs map onto the shared daemon vocabulary.

## Requirements

- NSH CLI `>=0.11`
- Rust toolchain (edition 2024)
- At least one supported agent CLI installed and authenticated (for example, Pi requires Node.js `>=22.19`)

## Quick Start

Install Pi and authenticate once (or install any other supported agent):

```sh
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
pi
# run /login inside Pi
```

Start Nexo from this workspace:

```sh
nsh run
```

If an agent binary is not on `PATH`, set its corresponding environment variable (for example `PI_BINARY=/path/to/pi`) before launching `nsh run`.

### Daemon Configuration

By default, `nexo-daemon` listens on loopback at `DEFAULT_PORT` `47821` and stores state in `~/.nexo` (override with `NEXO_STATE_DIR` or `--state-dir`).

Port precedence:

1. `nexo-daemon run --port PORT`
2. `NEXO_PORT` environment variable
3. `port` field in `<state-dir>/config.json`

Use port `0` to request an ephemeral OS port.

## Remote Environments & LAN Pairing

### SSH Environments

Add remote macOS or Linux hosts in **Settings → Environments**. Nexo connects over SSH port forwarding (`ssh -N -T -L`), deploys or upgrades the matching `nexo-daemon` binary on the remote host, and keeps remote tokens inside the native process.

Remote machines require:

- macOS or Linux (`arm64` or `x86_64`; Linux binaries require glibc `2.39` or newer)
- `sha256sum` or `shasum`, `mktemp`, `ln`, and a POSIX shell

### Headless LAN Pairing

On a machine running only `nexo-daemon` (SSH host, WSL, or server):

```sh
nexo-daemon lan enable     # opt in; persists in lan.json
nexo-daemon lan status     # addresses, port, paired devices, active code
nexo-daemon pair           # generate a 6-digit code, link, and QR code
```

The LAN listener accepts only private addresses (loopback, LAN, or tailnet). Scanning the printed QR code or opening the `nexo://pair?host=…&port=…&code=…` link prefills the pairing form.

### Relay Remote Access

The daemon can also dial out to an `alma-relay` compatible server over WebSocket, so paired phones reach it at `<relay>/c/<connectCode>/…` without a LAN address or inbound port. The host side speaks relay protocol 2 (binary frames, streamed request bodies); the phone side uses the same relay HTTPS/WSS endpoint.

Alternatively, if Alma on the same computer already uses a self-hosted relay, **Settings → Environments → Relay access → Use Alma's relay** (or `nexo-daemon relay import-alma`) reads its relay server URL and registration key and enables the tunnel here.

In **Settings → Environments → Relay access**, enter the relay base URL (`http://` or `https://`) and turn the tunnel on. The registration key is optional: fill it only if the relay asks for one when a host registers, it is saved together with the address, and a saved key can be removed again. The connect code, the `nexo://pair?relay=…&code=…` pairing link and a QR code of that link are shown there; on the phone, scan the QR code with **Scan QR code**, or use **Connect with address** and fill the relay server and connect code. Rotating the connect code disconnects every phone paired with the old link.

The same controls are available without a GUI:

```sh
nexo-daemon relay enable --url https://relay.example.com --key "$RELAY_KEY"
nexo-daemon relay import-alma   # reuse the relay configured in Alma on this computer
nexo-daemon relay status
nexo-daemon pair           # relay link + QR code while relay access is enabled
nexo-daemon relay rotate   # new connect code; old links stop working
nexo-daemon relay disable
```

Relay traffic is encrypted in transit by HTTPS/WSS to the relay server, and the relay can see tunneled requests and WebSocket payloads; the connect code in the link is the host's credential and is stored in `relay.json` (0600).

## Architecture

The UI never talks to agent CLIs directly. It communicates with `nexo-daemon` over a typed local WebSocket protocol, while the native Rust layer (`src/lib.rs`) bootstraps the local daemon, manages SSH tunnels, and exposes platform services.

```text
App.tsx, src/          NSH TSX UI and theme/motion/state modules
crates/
  nexo-daemon/         Daemon executable and CLI
  nexo-service/        Use cases, thread fold, and runtime management
  nexo-core/           Agent transports, git workspace, and SSH bootstrap
  nexo-store/          Durable event log and projection storage
  nexo-proto/          Shared wire protocol types and entities
locales/               en.json, zh.json, ja.json
assets/                App icons and agent marks
tests/                 UI/integration tests and tests/support/ fixtures
scripts/               Test wrapper, linters, packaging, and release scripts
docs/                  Design records (historical notes in docs/archive/)
```

## Development

Always run tests through `scripts/test.sh` (or `make test`) so they use an isolated temporary state directory and local fake-agent fixtures instead of your real `~/.nexo` sessions:

```sh
scripts/test.sh                                              # all test files
scripts/test.sh tests/topbar-ui.test.tsx --target macos      # single file
make lint                                                    # architecture & doc checks
```

On Windows, use `scripts/test.ps1`.

> **Note:** Running bare `nsh test` connects to `~/.nexo` and writes test threads alongside real sessions.

### Local Installation

Build and install the app locally:

```sh
make install          # macOS: /Applications/Nexo.app, Linux: ~/.local/opt/nexo
make install-android  # build and install APK on a connected Android device
```

## Packaging & Releases

Plain `nsh package` produces an intermediate GUI bundle without `nexo-daemon`. Use the packaging scripts so the daemon binary is built, bundled, verified, and checksummed:

| Platform | Command |
| --- | --- |
| macOS (`arm64` / `x86_64`) | `scripts/package-macos.sh --arch <arm64\|x86_64>` |
| Linux (`arm64` / `x86_64`) | `scripts/package-linux-container.sh <arm64\|x86_64>` |
| Windows (`x86_64`) | `scripts/package-windows.ps1 -Out dist` |
| iOS | `scripts/package-ios.sh` |
| Android | `scripts/package-android.sh` (or `make package-android`) |

Releases are published via `.github/workflows/release.yml` (manual dispatch) and preview builds via `.github/workflows/preview.yml` (on push to `main`). Update manifests (`latest.json`) are signed with Ed25519; `nsh.json` holds the public key.

When daemon code or dependencies change, bump the daemon version in `crates/nexo-daemon/Cargo.toml` (checked by `make lint`) because clients match daemon protocol identity by version. For preview pushes, `make preview-push` bumps the daemon version automatically if needed.

## Documentation

- [DESIGN.md](DESIGN.md) — Visual design decisions and per-screen motion inventories
- [docs/agents.md](docs/agents.md) — Agent transport contract, work modes, queues, and background jobs
- [AGENTS.md](AGENTS.md) — Repository conventions and contributor rules
- [docs/archive/](docs/archive/) — Historical design records
