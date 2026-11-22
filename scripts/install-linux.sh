#!/usr/bin/env bash
# Installs this machine's own Linux release: `scripts/package-linux.sh` builds
# and validates `dist/Nexo-linux-<arch>.tar.gz`, and this script installs it for
# the current user.
#
# The order is quit, stop, swap, and each step is load-bearing:
#
# - The installed window is asked to go first. Replacing a directory under a
#   running process leaves it executing a binary that is no longer on disk.
# - The daemon outlives every window, and the native bootstrap reuses one that is
#   already live. Stopping it is what makes the next launch run the daemon from
#   the install that was just written.
# - The new files are extracted beside the destination and swapped in by rename,
#   so a failed extraction cannot leave the install directory without an app.

set -euo pipefail

invocation_dir="$PWD"
cd "$(dirname "${BASH_SOURCE[0]}")/.."

usage() {
  cat <<'TEXT'
Usage: scripts/install-linux.sh

Packages a release and installs it for the current user: the app goes to
~/.local/opt/nexo, nexo is linked into ~/.local/bin, and a desktop entry is
written under ~/.local/share/applications. Quits the installed window and stops
the daemon first, so the next launch starts the daemon from the new install.

NEXO_INSTALL_DIR, NEXO_BIN_DIR, XDG_DATA_HOME and NEXO_STATE_DIR override the
destinations and the daemon state directory. NEXO_ARCHIVE names an already
packaged Nexo-linux-<arch>.tar.gz to install instead of packaging the checkout.
TEXT
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  "") ;;
  *) echo "unknown argument: $1" >&2; usage >&2; exit 64 ;;
esac

fail() { echo "$1" >&2; exit 1; }
step() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }

[[ "$(uname -s)" == Linux ]] || fail "this script installs a Linux build; run it on Linux"

case "$(uname -m)" in
  aarch64|arm64) arch=arm64 ;;
  x86_64|amd64) arch=x86_64 ;;
  *) fail "unsupported Linux architecture: $(uname -m)" ;;
esac

ARCHIVE="${NEXO_ARCHIVE:-}"
if [[ -n "$ARCHIVE" ]]; then
  case "$ARCHIVE" in
    /*) ;;
    *) ARCHIVE="$invocation_dir/$ARCHIVE" ;;
  esac
  [[ -f "$ARCHIVE" ]] || fail "no archive at $ARCHIVE"
  step "Installing $ARCHIVE"
else
  step "Packaging the release"
  ./scripts/package-linux.sh
  ARCHIVE="dist/Nexo-linux-$arch.tar.gz"
  [[ -f "$ARCHIVE" ]] || fail "packaging left no $ARCHIVE"
fi

INSTALL_DIR="${NEXO_INSTALL_DIR:-$HOME/.local/opt/nexo}"
BIN_DIR="${NEXO_BIN_DIR:-$HOME/.local/bin}"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
STATE="${NEXO_STATE_DIR:-$HOME/.nexo}"
EXECUTABLE="$INSTALL_DIR/Nexo"
DAEMON="$INSTALL_DIR/nexo-daemon"

# Only the process whose executable is the installed runner. A development
# instance started from a checkout is somebody's open window, not this install.
installed_pids() {
  local link pid
  for link in /proc/[0-9]*/exe; do
    pid="${link#/proc/}"
    pid="${pid%/exe}"
    [[ "$(readlink -f "$link" 2>/dev/null)" == "$EXECUTABLE" ]] && printf '%s\n' "$pid"
  done
  return 0
}

pids=$(installed_pids)
if [[ -n "$pids" ]]; then
  step "Quitting Nexo"
  kill -TERM $pids
  for ((attempt = 0; attempt < 50; attempt++)); do
    [[ -z "$(installed_pids)" ]] && break
    sleep 0.1
  done
  [[ -z "$(installed_pids)" ]] || fail "Nexo did not exit; close it and run make install again"
  echo "  exited"
fi

live() {
  "$DAEMON" probe --state-dir "$STATE" 2>/dev/null | grep -Eq '"live"[[:space:]]*:[[:space:]]*true'
}

if [[ -x "$DAEMON" ]] && live; then
  step "Stopping the daemon"
  "$DAEMON" stop --state-dir "$STATE" >/dev/null || fail "the daemon refused to stop"
  # `stop` only signals; waiting on readiness is what proves the old binary is
  # gone rather than merely signalled.
  for ((attempt = 0; attempt < 50; attempt++)); do
    live || break
    sleep 0.2
  done
  if live; then
    fail "the daemon still answers on $STATE; run $DAEMON stop --state-dir $STATE and retry"
  fi
  echo "  stopped"
fi

step "Installing into $INSTALL_DIR"
parent="$(dirname "$INSTALL_DIR")"
mkdir -p "$parent" "$BIN_DIR" "$DATA_DIR/applications" "$DATA_DIR/icons/hicolor/512x512/apps"

stage=''
previous=''
cleanup() {
  status=$?
  trap - EXIT INT TERM
  [[ -z "$stage" ]] || rm -rf "$stage"
  if [[ -n "$previous" && -e "$previous" ]]; then
    if [[ -e "$INSTALL_DIR" ]]; then
      rm -rf "$previous"
    else
      mv "$previous" "$INSTALL_DIR"
    fi
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

stage="$(mktemp -d "$parent/.nexo-installing.XXXXXX")"
previous="$parent/.nexo-previous.$$"
[[ ! -e "$previous" ]] || fail "$previous already exists"

tar -xzf "$ARCHIVE" -C "$stage" --strip-components=1
[[ -x "$stage/Nexo" ]] || fail "the archive holds no executable Nexo runner"
[[ -x "$stage/nexo-daemon" ]] || fail "the archive holds no executable nexo-daemon"

if [[ -e "$INSTALL_DIR" ]]; then
  mv "$INSTALL_DIR" "$previous"
fi
if ! mv "$stage" "$INSTALL_DIR"; then
  if [[ -e "$previous" ]]; then
    mv "$previous" "$INSTALL_DIR"
    previous=''
  fi
  fail "could not move the new install into $INSTALL_DIR; the previous one is back"
fi
stage=''
rm -rf "$previous"
previous=''

ln -sfn "$INSTALL_DIR/Nexo" "$BIN_DIR/nexo"
install -m 644 "$INSTALL_DIR/dev.nexo.nsh.png" "$DATA_DIR/icons/hicolor/512x512/apps/dev.nexo.nsh.png"
DESKTOP="$DATA_DIR/applications/dev.nexo.nsh.desktop"
printf '%s\n' \
  '[Desktop Entry]' \
  'Type=Application' \
  'Name=Nexo' \
  "Exec=\"$EXECUTABLE\"" \
  'Icon=dev.nexo.nsh' \
  'StartupWMClass=dev.nexo.nsh' \
  'Terminal=false' \
  'Categories=Utility;' > "$DESKTOP"
chmod 644 "$DESKTOP"
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$DATA_DIR/applications" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "$DATA_DIR/icons/hicolor" >/dev/null 2>&1 || true
fi

version="$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' nsh.json | head -n 1)"
step "Installed $INSTALL_DIR"
echo "  version ${version:-unknown}, $arch"
echo "  launch from the app menu or $BIN_DIR/nexo"
echo "  the next launch starts the daemon from this install"
