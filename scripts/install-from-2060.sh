#!/usr/bin/env bash
# Builds the release on the remote Linux host with `make install`, fetches the
# archive it produced, verifies it, and installs that same archive here.
#
# The remote install quits the app and stops the daemon running there. The local
# install does the same here, so relaunch Nexo when the script finishes.

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

usage() {
  cat <<'TEXT'
Usage: scripts/install-from-2060.sh

Runs `make install` on the build host, fetches dist/Nexo-linux-<arch>.tar.gz,
verifies its SHA-256, and installs it with scripts/install-linux.sh.

NEXO_BUILD_TARGET  SSH host to build on (default: 2060)
NEXO_BUILD_REPO    checkout on that host (default: Projects/nexo-nsh under $HOME)
NEXO_FETCH_ONLY=1  fetch and verify the archive without installing it here
NEXO_CHECK_ONLY=1  check both checkouts and architectures, then stop
TEXT
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  "") ;;
  *) echo "unknown argument: $1" >&2; usage >&2; exit 64 ;;
esac

fail() { echo "$1" >&2; exit 1; }
step() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }

target="${NEXO_BUILD_TARGET:-2060}"
remote_repo="${NEXO_BUILD_REPO:-Projects/nexo-nsh}"
fetch_only="${NEXO_FETCH_ONLY:-0}"

[[ "$(uname -s)" == Linux ]] || fail "this script installs a Linux release; run it on Linux"
case "$(uname -m)" in
  aarch64|arm64) arch=arm64 ;;
  x86_64|amd64) arch=x86_64 ;;
  *) fail "unsupported local architecture: $(uname -m)" ;;
esac

if [[ "$remote_repo" == /* ]]; then
  repo_cd=$(printf 'cd %q' "$remote_repo")
else
  repo_cd=$(printf 'cd "$HOME"/%q' "$remote_repo")
fi
remote() { ssh "$target" "$repo_cd && $1"; }
remote_login() { ssh "$target" "$repo_cd && bash -lc $(printf '%q' "$1")"; }
remote_bash() { ssh "$target" "$repo_cd && bash -s"; }

step "Checking the local checkout"
[[ -z "$(git status --porcelain)" ]] || fail "the local checkout has uncommitted changes; commit or stash them first"
git fetch origin
branch=$(git rev-parse --abbrev-ref HEAD)
[[ "$branch" != "HEAD" ]] || fail "the local checkout is on a detached HEAD"
local_head=$(git rev-parse HEAD)
origin_head=$(git rev-parse "origin/$branch") || fail "origin/$branch does not exist; push the branch first"
[[ "$local_head" == "$origin_head" ]] || fail "local $branch is not pushed; push it before building on $target"
echo "  $branch at ${local_head:0:12}"

step "Checking $target"
[[ -z "$(remote 'git status --porcelain')" ]] || fail "$target has uncommitted changes; commit or stash them first"
remote 'git pull --ff-only' >/dev/null || fail "$target could not fast-forward from origin"
remote_branch=$(remote 'git rev-parse --abbrev-ref HEAD')
[[ "$remote_branch" == "$branch" ]] || fail "$target is on $remote_branch, this checkout is on $branch"
remote_head=$(remote 'git rev-parse HEAD')
[[ "$remote_head" == "$local_head" ]] || fail "$target is at ${remote_head:0:12}, not ${local_head:0:12}; sync the repositories first"
remote_arch=$(remote 'uname -m')
case "$remote_arch" in
  aarch64|arm64) remote_arch=arm64 ;;
  x86_64|amd64) remote_arch=x86_64 ;;
  *) fail "$target has an unsupported architecture: $remote_arch" ;;
esac
[[ "$remote_arch" == "$arch" ]] || fail "$target builds $remote_arch but this machine is $arch"
echo "  $branch at ${remote_head:0:12}"

if [[ "${NEXO_CHECK_ONLY:-0}" == "1" ]]; then
  step "Checks passed"
  exit 0
fi

step "Running make install on $target"
echo "  this quits the app and stops the daemon running there"
remote_login 'make install'

step "Aligning the remote environment daemon"
remote_bash <<'REMOTE'
set -e
installed="$HOME/.local/opt/nexo/nexo-daemon"
version=$("$installed" probe --state-dir "$HOME/.nexo/probe" 2>/dev/null \
  | sed -n 's/.*"daemonVersion":"\([^"]*\)".*/\1/p')
versioned="$HOME/.nexo/runtime/versions/$version/nexo-daemon"
if [ -n "$version" ] && [ -d "$(dirname "$versioned")" ]; then
  install -m 700 "$installed" "$versioned"
  # A process that restarted during the build still has the old inode; stopping
  # it makes the next ensure launch the daemon just installed.
  "$installed" stop --state-dir "$HOME/.nexo" >/dev/null 2>&1 || true
  echo "  $versioned"
fi
REMOTE

step "Fetching the release archive"
archive="Nexo-linux-$arch.tar.gz"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/nexo-from-2060.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
remote "cat dist/$archive" > "$tmp/$archive"
remote "cat dist/$archive.sha256" > "$tmp/$archive.sha256"
[[ -s "$tmp/$archive" ]] || fail "$target produced an empty $archive"
(cd "$tmp" && sha256sum -c "$archive.sha256")
mkdir -p dist
mv "$tmp/$archive" "$tmp/$archive.sha256" dist/
echo "  dist/$archive"

if [[ "$fetch_only" == "1" ]]; then
  step "Fetched dist/$archive"
  exit 0
fi

step "Installing locally"
echo "  this quits the local Nexo window and stops its daemon"
NEXO_ARCHIVE="$PWD/dist/$archive" ./scripts/install-linux.sh

step "Updated"
echo "  $branch at ${local_head:0:12}"
echo "  launch from the app menu or $HOME/.local/bin/nexo"
