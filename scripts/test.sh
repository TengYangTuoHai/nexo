#!/usr/bin/env bash
# Runs the app's tests against a state directory of this run's own.
#
# `nsh test` on its own starts (or reuses) the daemon at `~/.nexo`, the one the
# app's window uses: a UI test that presses "New thread" or sends a prompt writes
# rows beside the person's real sessions, and those rows outlive the test window.
# The daemon owns them, so only its `threads.delete` can take them away again —
# see `tests/daemon-cleanup.test.tsx` for a run that already did that.
#
# This wrapper gives the run a temporary state directory with its own daemon and
# stops and removes both when the run ends. It builds the daemon the isolated app
# has to start (the test host looks for a helper beside itself, not on `PATH`),
# so the tests exercise the checkout they are running from.
#
# Arguments go to `nsh test` unchanged, e.g.
#   scripts/test.sh                                   every test file
#   scripts/test.sh tests/topbar-ui.test.tsx --target macos --display 2
#
# `NEXO_STATE_DIR` from the caller is used as-is and left alone: its daemon keeps
# running and the directory stays, which is what a caller inspecting a run wants.
# `NEXO_HELPER_PATH` from the caller is used instead of the debug build.
# The run's daemon takes an OS-assigned port (`NEXO_PORT=0`) so it cannot collide
# with the fixed port of a daemon the person already has running.

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [[ -n "${NEXO_HELPER_PATH:-}" ]]; then
  HELPER="$NEXO_HELPER_PATH"
else
  cargo build -q -p nexo-daemon
  HELPER="$PWD/target/debug/nexo-daemon"
fi
if [[ ! -x "$HELPER" ]]; then
  echo "the daemon for the tests is not executable: $HELPER" >&2
  exit 1
fi

if [[ -n "${NEXO_STATE_DIR:-}" ]]; then
  STATE="$NEXO_STATE_DIR"
  owned=0
else
  STATE=$(mktemp -d "${TMPDIR:-/tmp}/nexo-test-XXXXXX")
  owned=1
fi

cleanup() {
  if [[ "$owned" == 1 ]]; then
    "$HELPER" stop --state-dir "$STATE" >/dev/null 2>&1 || true
    rm -rf "$STATE"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The screenshot tests write here, and `.gitignore` keeps the folder out of a
# checkout; a fresh clone would fail them on a missing directory.
mkdir -p shots

printf 'test state: %s\n' "$STATE" >&2

# The UI tests send prompts through a real daemon to a real agent process. Handing
# the daemon the scripted Pi keeps that free and deterministic: a test never waits
# on a provider, and never spends one. A caller with a Pi of its own sets
# `PI_BINARY` and keeps it.
if [[ -z "${PI_BINARY:-}" ]]; then
  export PI_BINARY="$PWD/tests/support/fake-pi"
fi
# Drafts can remember every agent. Keep their DSH route local too, so a saved
# model choice cannot turn an otherwise isolated test into a provider call.
if [[ -z "${DSH_BINARY:-}" ]]; then
  export DSH_BINARY="$PWD/tests/support/fake-dsh"
fi

# The same for Codex: a scripted app-server keeps a UI test off the person's Codex
# account, configuration and rollout store.
if [[ -z "${CODEX_BINARY:-}" ]]; then
  export CODEX_BINARY="$PWD/tests/support/fake-codex"
fi

# Claude Code is the same: a draft's model picker asks every agent, and a test must
# not depend on the installed CLI or start one it did not ask for.
if [[ -z "${CLAUDE_BINARY:-}" ]]; then
  export CLAUDE_BINARY="$PWD/tests/support/fake-claude"
fi

# And omp: the draft picker offers every agent, and an omp thread's turn must not
# reach the person's own profile.
if [[ -z "${OMP_BINARY:-}" ]]; then
  export OMP_BINARY="$PWD/tests/support/fake-omp"
fi

if [[ -z "${EI_BINARY:-}" ]]; then
  export EI_BINARY="$PWD/tests/support/fake-ei"
fi

# And Antigravity: keep draft catalog probes and ACP sessions off the person's
# installed `agy` binary and Google account.
if [[ -z "${AGY_BINARY:-}" ]]; then
  export AGY_BINARY="$PWD/tests/support/fake-agy"
fi

# Isolate historical transcript scanning (`usage.list`) from the developer's
# real `~/.pi`, `~/.claude`, `~/.codex`, `~/.dsh`, `~/.omp`, `~/.ei` histories
# unless the caller explicitly provided a scan root.
if [[ -z "${NEXO_USAGE_SCAN_HOME:-}" ]]; then
  export NEXO_USAGE_SCAN_HOME="$STATE"
fi

NEXO_PORT=0 NEXO_STATE_DIR="$STATE" NEXO_HELPER_PATH="$HELPER" nsh test "$@"
