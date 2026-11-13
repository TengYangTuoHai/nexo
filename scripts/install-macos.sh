#!/usr/bin/env bash
# Installs this Mac's own release: `scripts/package-macos.sh` builds and
# validates `dist/Nexo.app`, and this script puts that bundle in /Applications.
#
# The order is quit, stop, swap, and each step is load-bearing:
#
# - The installed window is asked to go first. Replacing a bundle under a running
#   process leaves it executing a binary that is no longer on disk.
# - The daemon outlives every window, and `Bootstrap::ensure` reuses one that is
#   already live. Stopping it is what makes the next launch run the daemon from
#   the bundle that was just installed instead of the previous release.
# - The new bundle is copied beside the destination and swapped in by rename, so
#   a failed copy cannot leave /Applications without an app. Signing is verified
#   on that copy — the one that actually lands — before anything is moved.

set -euo pipefail

APP="Nexo"
DESTINATION="/Applications"

cd "$(dirname "${BASH_SOURCE[0]}")/.."

usage() {
  cat <<'TEXT'
Usage: scripts/install-macos.sh

Packages a release and replaces /Applications/Nexo.app with it. Quits the
installed app and stops the daemon first: a running turn ends, and the next
launch starts the daemon from the new bundle.
TEXT
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  "") ;;
  *) echo "unknown argument: $1" >&2; usage >&2; exit 64 ;;
esac

fail() { echo "$1" >&2; exit 1; }
step() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }

[[ "$(uname -s)" == "Darwin" ]] || fail "this script installs a macOS .app; run it on macOS"

step "Packaging the release"
./scripts/package-macos.sh

BUNDLE="dist/$APP.app"
[[ -d "$BUNDLE" ]] || fail "packaging left no $BUNDLE"

INSTALLED="$DESTINATION/$APP.app"
EXECUTABLE="$INSTALLED/Contents/MacOS/$APP"
STATE="${NEXO_STATE_DIR:-$HOME/.nexo}"
HELPER="$BUNDLE/Contents/Resources/nexo-daemon"

# Only the process whose executable is the bundle being replaced. A development
# instance started from a checkout is somebody's open window, not this install.
installed_pids() {
  ps -Ao pid=,comm= | awk -v exe="$EXECUTABLE" '$2 == exe { print $1 }'
}

pids=$(installed_pids)
if [[ -n "$pids" ]]; then
  step "Quitting $APP"
  # SIGTERM is what this project's own release test uses to close the app. It
  # needs no Automation permission, and no state lives in the window: threads,
  # queues and the event log belong to the daemon.
  kill -TERM $pids
  for ((attempt = 0; attempt < 50; attempt++)); do
    [[ -z "$(installed_pids)" ]] && break
    sleep 0.1
  done
  [[ -z "$(installed_pids)" ]] || fail "$APP did not exit; close it and run make install again"
  echo "  exited"
fi

live() { "$HELPER" probe --state-dir "$STATE" 2>/dev/null | grep -Eq '"live"[[:space:]]*:[[:space:]]*true'; }

if live; then
  step "Stopping the daemon"
  "$HELPER" stop --state-dir "$STATE" >/dev/null || fail "the daemon refused to stop"
  # `stop` only signals; the descriptor is removed and the Pi processes are
  # reaped by the daemon's own shutdown, so waiting on readiness is what proves
  # the old binary is gone rather than merely signalled.
  for ((attempt = 0; attempt < 50; attempt++)); do
    live || break
    sleep 0.2
  done
  if live; then
    fail "the daemon still answers on $STATE; run $HELPER stop --state-dir $STATE and retry"
  fi
  echo "  stopped"
fi

step "Installing into $DESTINATION"
[[ -d "$DESTINATION" ]] || fail "$DESTINATION does not exist"
[[ -w "$DESTINATION" ]] || fail "$DESTINATION is not writable by ${USER:-this user}; the release is in $BUNDLE"

STAGED="$DESTINATION/.$APP.app.installing.$$"
PREVIOUS="$DESTINATION/.$APP.app.previous.$$"
rm -rf "$STAGED" "$PREVIOUS"
# Only the staged copy is disposable. The previous bundle is removed after the
# swap, or put back by the failure branch below: a trap that deleted it could
# leave /Applications with no app if the run is interrupted mid-swap.
cleanup() { rm -rf "$STAGED"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

ditto "$BUNDLE" "$STAGED"
# The copy is what will run, and a transfer can lose bits or permissions; check
# the copy rather than trusting the bundle that was verified in dist.
codesign --verify --strict --verbose=2 "$STAGED"
[[ -x "$STAGED/Contents/Resources/nexo-daemon" ]] || fail "the copied bundle has no executable daemon"

if [[ -e "$INSTALLED" ]]; then
  mv "$INSTALLED" "$PREVIOUS"
fi
if ! mv "$STAGED" "$INSTALLED"; then
  if [[ -e "$PREVIOUS" ]]; then mv "$PREVIOUS" "$INSTALLED"; fi
  fail "could not move the new bundle into $DESTINATION; the previous one is back"
fi
rm -rf "$PREVIOUS"

# Finder and the Dock cache a bundle's icon by identity; re-registering the
# bundle is what makes the installed icon show without a logout.
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
[[ -x "$LSREGISTER" ]] && "$LSREGISTER" -f "$INSTALLED" >/dev/null 2>&1 || true
touch "$INSTALLED"

VERSION=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$INSTALLED/Contents/Info.plist")
step "Installed $INSTALLED"
echo "  version $VERSION, $(lipo -archs "$INSTALLED/Contents/MacOS/$APP")"
echo "  the next launch starts the daemon from this bundle"
