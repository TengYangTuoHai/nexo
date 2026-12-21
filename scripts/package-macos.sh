#!/usr/bin/env bash
# Builds the macOS release of Nexo: the app bundle, plus the daemon that has to
# live inside it.
#
# nsh's packer only copies resources it recognises, so the helper cannot ride
# along in `assets/` (docs/archive/daemon-bootstrap.md F3). It is placed into the bundle
# afterwards, and the bundle is re-sealed in one order only: helper first, then
# the bundle. Reversing that fails with "a sealed resource is missing or
# invalid".
#
# The stale-build-cache failure in F7 is handled here rather than left to cargo:
# the app's host and describe binaries are removed before packaging, so a
# release never runs on a native module from an earlier commit.

set -euo pipefail

APP="Nexo"
ENTRY="."
OUT="dist"
HELPER=""
ARCH="$(uname -m)"
SIGN=""
SIGN_LABEL=""

usage() {
  cat <<'TEXT'
Usage: scripts/package-macos.sh [-o OUT] [--arch arm64|x86_64] [--helper PATH] [--sign IDENTITY]

  -o, --out OUT       Output directory for the .app and release archives (default: dist)
      --arch ARCH     Target architecture (default: this Mac's architecture)
      --helper PATH   Package this daemon binary instead of building one
      --sign IDENTITY Code signing identity (default: keychain's Developer ID
                      Application or Apple Development, else ad-hoc)
  -h, --help          Print this message

The daemon is built from this checkout in release mode, so the helper in the
bundle always matches the sources that produced the bundle.
Only a complete, signed and smoke-tested bundle is published to OUT.
Plain `nsh package` is an intermediate build and does not include the daemon.
TEXT
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -o|--out) OUT="$2"; shift 2 ;;
    --arch) ARCH="$2"; shift 2 ;;
    --helper) HELPER="$2"; shift 2 ;;
    --sign) SIGN="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 64 ;;
  esac
done

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "this script packages a macOS .app; run it on macOS" >&2
  exit 1
fi

case "$ARCH" in
  arm64) RUST_TARGET="aarch64-apple-darwin" ;;
  x86_64) RUST_TARGET="x86_64-apple-darwin" ;;
  *) echo "unsupported macOS architecture: $ARCH" >&2; exit 64 ;;
esac

if [[ -n "$HELPER" && ! -x "$HELPER" ]]; then
  echo "--helper points at a file that is not executable: $HELPER" >&2
  exit 1
fi

step() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }

# Keep the publish directory separate from nsh's disposable .nsh/out. The raw
# bundle stays private until helper injection, signing and readiness all pass;
# a failed package must not replace the last complete release with a GUI alone.
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
STAGING=$(mktemp -d "$OUT/.nexo-package.XXXXXX")
daemon_pid=""
cleanup() {
  if [[ -n "$daemon_pid" ]]; then
    kill "$daemon_pid" 2>/dev/null || true
    wait "$daemon_pid" 2>/dev/null || true
  fi
  rm -rf "$STAGING"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# F7: nsh can keep using a host or describe binary from before the last Rust
# change, which shows up as a missing export at runtime and a stale
# .nsh/types/nexo/native.d.ts. A release build does not get to inherit that.
step "Forcing a fresh native build"
for target in target .nsh/rust/target .nsh/rust-describe/target; do
  [[ -d "$target" ]] || continue
  find "$target" \
    \( -name 'nsh-app-nexo-nsh-*' -o -name 'nsh-app-nexo-nsh-*.d' \) \
    -type f -print -delete | sed 's/^/  removed /'
done

if [[ -z "$HELPER" ]]; then
  step "Building nexo-daemon (release)"
  cargo build --release --locked -q -p nexo-daemon --target "$RUST_TARGET"
  HELPER="target/$RUST_TARGET/release/nexo-daemon"
fi

step "Packaging $APP"
# nsh 0.10 leaves a macOS package unsigned and writes no update archive without
# `--sign`; the bundle is re-signed with the helper inside it a few steps below.
nsh package --target macos --sign - --arch "$ARCH" "$ENTRY" -o "$STAGING/out"

BUNDLE="$STAGING/out/$APP.app"
if [[ ! -d "$BUNDLE" ]]; then
  echo "nsh package did not produce $BUNDLE" >&2
  exit 1
fi

step "Injecting the daemon"
cp "$HELPER" "$BUNDLE/Contents/Resources/nexo-daemon"
chmod 755 "$BUNDLE/Contents/Resources/nexo-daemon"

# The helper is found relative to the running executable
# (Contents/MacOS/../Resources/nexo-daemon), so the name and place are the
# contract; an architecture mismatch would fail at exec time, later and less
# clearly than saying it here.
host_arch=$(lipo -archs "$BUNDLE/Contents/MacOS/$APP")
helper_arch=$(lipo -archs "$BUNDLE/Contents/Resources/nexo-daemon")
if [[ "$host_arch" != "$ARCH" || "$helper_arch" != "$ARCH" ]]; then
  echo "requested $ARCH, but app is $host_arch and helper is $helper_arch" >&2
  exit 1
fi
echo "  $helper_arch helper at Contents/Resources/nexo-daemon"

# The macOS Application Firewall prompts for incoming connections from an
# ad-hoc-signed binary and blocks them until the person answers; software with a
# valid Apple-issued signature is allowed by the firewall's signed-software
# setting. A daemon also runs from a version-specific path, so an Allow given to
# an older daemon would not cover the next one. Sign with a real identity from
# this keychain when there is one, and keep ad-hoc only as the fallback.
resolve_signing_identity() {
  if [[ -n "$SIGN" ]]; then
    SIGN_LABEL="$SIGN"
    return
  fi
  if [[ -n "${CODESIGN_IDENTITY:-}" ]]; then
    SIGN="$CODESIGN_IDENTITY"
    SIGN_LABEL="$SIGN"
    return
  fi
  local picked
  picked=$(security find-identity -v -p codesigning 2>/dev/null | python3 -c '
import re, sys

preferred = ("Developer ID Application: ", "Apple Development: ")
best = {}
for line in sys.stdin:
    if "CSSMERR" in line:
        continue
    match = re.search(r"([0-9A-F]{40})\s+\"(.+)\"$", line.strip())
    if not match:
        continue
    sha, name = match.groups()
    for rank, prefix in enumerate(preferred):
        if name.startswith(prefix):
            best.setdefault(rank, (sha, name))
            break
if best:
    sha, name = best[min(best)]
    print(f"{sha}\t{name}")
' || true)
  if [[ -n "$picked" ]]; then
    IFS=$'\t' read -r SIGN SIGN_LABEL <<< "$picked"
  else
    SIGN="-"
    SIGN_LABEL="ad-hoc"
  fi
}

resolve_signing_identity

# F3: the order is not cosmetic. Seal the helper, then the bundle that lists it.
step "Signing"
echo "  $SIGN_LABEL"
if [[ "$SIGN" == "-" ]]; then
  echo "  warning: no valid signing identity in this keychain; ad-hoc binaries prompt the firewall for LAN connections (pass --sign or set CODESIGN_IDENTITY to avoid it)" >&2
fi
codesign --force --sign "$SIGN" "$BUNDLE/Contents/Resources/nexo-daemon"
codesign --force --sign "$SIGN" "$BUNDLE"
codesign --verify --strict --verbose=2 "$BUNDLE"

# The failure F7 describes is "the code has it, the package does not". The
# bootstrap is what starts the daemon, so its presence in the runner is checked
# rather than assumed.
step "Checking the bundle carries the bootstrap"
# The name is not NUL-terminated in the binary — the linker packs the class's
# method names into one blob — so the match is a substring, not a whole line.
# `grep -q` through a pipe would end the pipeline with SIGPIPE, which
# `pipefail` reports as a failure, so grep reads the file itself.
if ! grep -aq 'nexo_nsh::Bootstrap' "$BUNDLE/Contents/MacOS/$APP"; then
  echo "$BUNDLE/Contents/MacOS/$APP carries no nexo_nsh::Bootstrap" >&2
  exit 1
fi
echo "  Bootstrap is in the runner"

# The injected helper has to actually run from inside the bundle: that is the
# path the app will take, with the bundle's permissions and signature.
step "Smoke-testing the packaged daemon"
state="$STAGING/state"
mkdir -p "$state"
helper="$BUNDLE/Contents/Resources/nexo-daemon"
# An OS-assigned port keeps the smoke test clear of a daemon already running.
"$helper" run --state-dir "$state" --port 0 >/dev/null &
daemon_pid=$!
for ((attempt = 0; attempt < 25; attempt++)); do
  if probe=$("$helper" probe --state-dir "$state" 2>/dev/null); then break; fi
  sleep 0.2
done
if [[ -z "${probe:-}" ]]; then
  echo "the packaged helper never became ready" >&2
  kill "$daemon_pid" 2>/dev/null || true
  exit 1
fi
echo "  $probe"
# The endpoint the daemon reports is in its descriptor, not in the readiness
# answer: the descriptor is what the GUI reads to find the port.
endpoint=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['endpoint'])" "$state/daemon.json")
python3 scripts/check-package-versions.py "$BUNDLE/Contents/Resources/nsh/app.json" "$helper" "$state"
"$helper" stop --state-dir "$state"
wait "$daemon_pid" 2>/dev/null || true
daemon_pid=""

# The GUI reaches the daemon through nsh's WebSocket client, which is gated by
# `capabilities.network.hosts`; the bootstrap's readiness call is native and is
# not gated at all. So a bundle whose nsh.json does not grant the address the
# daemon binds passes every check above: the daemon starts and the GUI never
# connects. The host is taken from the descriptor the daemon wrote for the GUI
# rather than repeated here as a second bind address, so the two cannot drift.
step "Checking the bundle grants the daemon's address"
grant=$(python3 - "$endpoint" "$BUNDLE/Contents/Resources/nsh/capabilities.json" <<'PY'
import json, sys

endpoint = sys.argv[1]
host, _, port = endpoint.rpartition(":")
patterns = json.load(open(sys.argv[2])).get("network", {}).get("hosts", [])
host = host.lower()


# nsh-core's `HostPattern::matches`: `*` grants everything, `*.suffix` needs the
# host to end in `.suffix` with something in front of the dot, anything else is
# an exact host. Patterns are stored lower-cased.
def grants(pattern, host):
    pattern = pattern.lower()
    if pattern == "*":
        return True
    if pattern.startswith("*."):
        suffix = pattern[2:]
        return (
            len(host) > len(suffix) + 1
            and host.endswith(suffix)
            and host[len(host) - len(suffix) - 1] == "."
        )
    return pattern == host


if not any(grants(pattern, host) for pattern in patterns):
    sys.exit(
        f"the daemon listens on {host} (port {port}) but capabilities.network"
        f".hosts grants {patterns}: the GUI's WebSocket would be refused"
    )
print(f"{host} is granted by capabilities.network.hosts")
PY
) || exit 1
echo "  $grant"

step "Archiving the complete app"
ARCHIVE_NAME="Nexo-macos-${host_arch// /-}.zip"
ARCHIVE="$STAGING/$ARCHIVE_NAME"
ditto -c -k --sequesterRsrc --keepParent "$BUNDLE" "$ARCHIVE"
python3 - "$ARCHIVE" <<'PY'
import sys, zipfile

with zipfile.ZipFile(sys.argv[1]) as archive:
    helper = archive.getinfo("Nexo.app/Contents/Resources/nexo-daemon")
    if helper.file_size == 0 or not (helper.external_attr >> 16) & 0o111:
        sys.exit("release archive has no executable daemon")
    damaged = archive.testzip()
    if damaged:
        sys.exit(f"release archive has a damaged entry: {damaged}")
PY

step "Archiving for self-update"
# A running app replaces itself with this archive, so it holds the bundle and
# nothing else: the updater expects one app to install. `tar` keeps the bundle's
# links and modes, which its signature covers, and `COPYFILE_DISABLE` keeps out
# the AppleDouble `._` members it would add for extended attributes. The name is
# the one `nsh update-manifest` reads.
VERSION=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$BUNDLE/Contents/Resources/nsh/app.json")
case "$ARCH" in
  arm64) UPDATE_ARCH=aarch64 ;;
  x86_64) UPDATE_ARCH=x86_64 ;;
esac
UPDATE_ARCHIVE_NAME="Nexo-$VERSION-macos-$UPDATE_ARCH.tar.gz"
UPDATE_ARCHIVE="$STAGING/$UPDATE_ARCHIVE_NAME"
COPYFILE_DISABLE=1 tar -czf "$UPDATE_ARCHIVE" -C "$(dirname "$BUNDLE")" "$APP.app"
python3 - "$UPDATE_ARCHIVE" "$APP.app" <<'PY'
import sys, tarfile

with tarfile.open(sys.argv[1]) as archive:
    members = archive.getmembers()
    tops = {member.name.split("/")[0] for member in members}
    if tops != {sys.argv[2]}:
        sys.exit(f"self-update archive must hold {sys.argv[2]} alone, found {sorted(tops)}")
    helper = f"{sys.argv[2]}/Contents/Resources/nexo-daemon"
    daemon = next((member for member in members if member.name == helper), None)
    if daemon is None or not daemon.isfile() or daemon.size == 0 or not daemon.mode & 0o111:
        sys.exit("self-update archive has no executable daemon")
PY
# Unpacking is what the updater does before installing, and the only way to know
# the archive still carries the seal the bundle was given.
mkdir "$STAGING/unpacked"
tar -xzf "$UPDATE_ARCHIVE" -C "$STAGING/unpacked"
codesign --verify --strict --verbose=2 "$STAGING/unpacked/$APP.app"

step "Archiving the standalone daemon"
DAEMON_ARCHIVE_NAME="nexo-daemon-macos-$ARCH.tar.gz"
mkdir "$STAGING/daemon"
cp "$BUNDLE/Contents/Resources/nexo-daemon" "$STAGING/daemon/nexo-daemon"
# The signed helper carries xattrs, and bsdtar turns them into an AppleDouble
# `._nexo-daemon` member. The app installs from an archive that holds exactly
# the executable, so the metadata member must never be written.
COPYFILE_DISABLE=1 tar -czf "$STAGING/$DAEMON_ARCHIVE_NAME" -C "$STAGING/daemon" nexo-daemon
python3 - "$STAGING/$DAEMON_ARCHIVE_NAME" <<'PY'
import sys, tarfile

with tarfile.open(sys.argv[1]) as archive:
    members = archive.getmembers()
    if len(members) != 1 or members[0].name != "nexo-daemon":
        listed = ", ".join(repr(member.name) for member in members) or "nothing"
        sys.exit(f"daemon archive must contain only nexo-daemon, found {listed}")
    daemon = members[0]
    if not daemon.isfile() or daemon.size == 0:
        sys.exit("daemon archive has no daemon executable")
    if not daemon.mode & 0o111:
        sys.exit("daemon archive entry is not executable")
PY

FINAL_BUNDLE="$OUT/$APP.app"
if [[ -e "$FINAL_BUNDLE" ]]; then
  mv "$FINAL_BUNDLE" "$STAGING/previous.app"
fi
if ! mv "$BUNDLE" "$FINAL_BUNDLE"; then
  if [[ -e "$STAGING/previous.app" ]]; then
    mv "$STAGING/previous.app" "$FINAL_BUNDLE"
  fi
  exit 1
fi
mv "$ARCHIVE" "$OUT/$ARCHIVE_NAME"
mv "$STAGING/$DAEMON_ARCHIVE_NAME" "$OUT/$DAEMON_ARCHIVE_NAME"
mv "$UPDATE_ARCHIVE" "$OUT/$UPDATE_ARCHIVE_NAME"
(
  cd "$OUT"
  shasum -a 256 "$ARCHIVE_NAME" > "$ARCHIVE_NAME.sha256"
  shasum -a 256 "$DAEMON_ARCHIVE_NAME" > "$DAEMON_ARCHIVE_NAME.sha256"
  shasum -a 256 "$UPDATE_ARCHIVE_NAME" > "$UPDATE_ARCHIVE_NAME.sha256"
)
BUNDLE="$FINAL_BUNDLE"
step "Packaged $BUNDLE"
codesign -dvv "$BUNDLE" 2>&1 | grep -E '^(Identifier|Format|Signature|Authority|TeamIdentifier|Sealed Resources version)' | sed 's/^/  /'
printf '  Transfer %s and %s (and their .sha256 files).\n' "$OUT/$ARCHIVE_NAME" "$OUT/$DAEMON_ARCHIVE_NAME"
printf '  Self-update archive: %s\n' "$OUT/$UPDATE_ARCHIVE_NAME"
