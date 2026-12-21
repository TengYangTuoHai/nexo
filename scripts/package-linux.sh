#!/usr/bin/env bash
# Package on Linux, so both NSH's runner and the daemon target the same OS/CPU.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
[[ "$(uname -s)" == Linux ]] || { echo 'Run this script on Linux.' >&2; exit 1; }
case "$(uname -m)" in
  aarch64|arm64) arch=arm64; elf_arch='ARM aarch64' ;;
  x86_64|amd64) arch=x86_64; elf_arch='x86-64' ;;
  *) echo "Unsupported Linux architecture: $(uname -m)" >&2; exit 1 ;;
esac
out="${1:-dist}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
staging="$(mktemp -d "$out/.nexo-linux.XXXXXX")"
daemon_pid=''
cleanup() {
  if [[ -n "$daemon_pid" ]]; then
    kill "$daemon_pid" 2>/dev/null || true
    wait "$daemon_pid" 2>/dev/null || true
  fi
  rm -rf "$staging"
}
trap cleanup EXIT

cargo build --release --locked -p nexo-daemon
nsh package --target linux . -o "$staging/out"
app="$staging/out/Nexo"
runner="$app/Nexo"
helper="$app/nexo-daemon"
cp target/release/nexo-daemon "$helper"
chmod 755 "$helper"
for executable in "$runner" "$helper"; do
  description="$(file -b "$executable")"
  [[ "$description" == *ELF* && "$description" == *"$elf_arch"* ]] || {
    echo "Wrong executable format or architecture for $executable: $description" >&2
    exit 1
  }
done
if ! grep -aq 'nexo_nsh::Bootstrap' "$runner"; then
  echo 'Linux runner does not contain the native bootstrap.' >&2
  exit 1
fi
state="$staging/state"
mkdir "$state"
# An OS-assigned port keeps the smoke test clear of a daemon already running.
"$helper" run --state-dir "$state" --port 0 >"$staging/daemon.log" 2>&1 &
daemon_pid=$!
for ((attempt=0; attempt<100; attempt++)); do
  if "$helper" probe --state-dir "$state" > /dev/null 2>&1; then break; fi
  if ! kill -0 "$daemon_pid" 2>/dev/null; then
    echo 'Packaged daemon exited before readiness.' >&2
    exit 1
  fi
  sleep 0.1
done
python3 scripts/check-package-versions.py "$app/nsh/app.json" "$helper" "$state"
"$helper" stop --state-dir "$state"
wait "$daemon_pid"
daemon_pid=''

app_archive="Nexo-linux-$arch.tar.gz"
daemon_archive="nexo-daemon-linux-$arch.tar.gz"
# The self-update archive of this release: the same `Nexo/` directory under the
# name `nsh update-manifest` reads (`<name>-<version>-<os>-<arch>`), which is what
# a running app downloads to replace itself.
version=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$app/nsh/app.json")
case "$arch" in
  arm64) update_arch=aarch64 ;;
  x86_64) update_arch=x86_64 ;;
esac
update_archive="Nexo-$version-linux-$update_arch.tar.gz"
tar -czf "$staging/$app_archive" -C "$staging/out" Nexo
tar -czf "$staging/$daemon_archive" -C "$app" nexo-daemon
cp "$staging/$app_archive" "$staging/$update_archive"
tar -tzf "$staging/$app_archive" > /dev/null
tar -tzf "$staging/$daemon_archive" > /dev/null
tar -tzf "$staging/$update_archive" > /dev/null
mv "$staging/$app_archive" "$staging/$daemon_archive" "$staging/$update_archive" "$out/"
(cd "$out" && sha256sum "$app_archive" > "$app_archive.sha256" && sha256sum "$daemon_archive" > "$daemon_archive.sha256" && sha256sum "$update_archive" > "$update_archive.sha256")
printf 'Packaged %s and %s\n' "$out/$app_archive" "$out/$daemon_archive"
printf 'Self-update archive: %s\n' "$out/$update_archive"
