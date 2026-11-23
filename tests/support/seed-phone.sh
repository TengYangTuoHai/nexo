#!/usr/bin/env bash
# Seeds the state a phone shows, for `tests/support/ssh-server.py --home <this folder>`.
#
# The four session states are real rows in the daemon's store (a run going, one
# waiting on the machine, one blocked on the person, one idle), written by the
# same recovery fixture the desktop tests use.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

HOME_DIR=${1:-/tmp/nexo-r3-qa-phone/home}
HELPER=target/debug/nexo-daemon

cargo build -q -p nexo-daemon --example recovery-fixture
if [[ -f "$HOME_DIR/.nexo/daemon.json" ]]; then
  "$HELPER" stop --state-dir "$HOME_DIR/.nexo" >/dev/null 2>&1 || true
  sleep 1
fi
rm -rf "$HOME_DIR/.nexo"
mkdir -p "$HOME_DIR/.nexo"
cargo run -q -p nexo-daemon --example recovery-fixture -- "$HOME_DIR/.nexo" --mobile-states
