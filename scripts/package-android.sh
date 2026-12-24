#!/usr/bin/env bash
# Builds the Android release of Nexo: a signed APK with the Android runtime,
# bundle and update configuration inside.
#
# The APK is what a running Android app downloads for its own update, so every
# published APK must be signed by the same release key: Android refuses an
# install over an app signed by another key. The key comes from --keystore (or
# ANDROID_KEYSTORE) and its password from NSH_KEYSTORE_PASSWORD; --debug signs
# with Android's debug key for local builds only.
#
# Only a verified APK is published to OUT: apksigner checks its signature, and
# aapt2 checks the package id, version, ABI and the REQUEST_INSTALL_PACKAGES
# permission the in-app APK installer needs.

set -euo pipefail

APP="Nexo"
ENTRY="."
OUT="dist"
ABI="arm64-v8a"
KEYSTORE="${ANDROID_KEYSTORE:-}"
KEY_ALIAS="${ANDROID_KEY_ALIAS:-}"
DEBUG=0

usage() {
  cat <<'TEXT'
Usage: scripts/package-android.sh [-o OUT] [--abi ABI] [--keystore PATH] [--key-alias ALIAS] [--debug]

  -o, --out OUT          Output directory for the .apk and its .sha256 (default: dist)
      --abi ABI          Android ABI to package: arm64-v8a (default), armeabi-v7a or x86_64
      --keystore PATH    Release keystore (default: ANDROID_KEYSTORE)
      --key-alias ALIAS  Key alias in the keystore (default: ANDROID_KEY_ALIAS)
      --debug            Sign with Android's debug key for a local, non-release build
  -h, --help             Print this message

The keystore password is read from NSH_KEYSTORE_PASSWORD. Without a keystore,
--debug is required: a debug-signed APK cannot replace a release-signed one.
TEXT
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -o|--out) OUT="$2"; shift 2 ;;
    --abi) ABI="$2"; shift 2 ;;
    --keystore) KEYSTORE="$2"; shift 2 ;;
    --key-alias) KEY_ALIAS="$2"; shift 2 ;;
    --debug) DEBUG=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 64 ;;
  esac
done

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if ! command -v nsh >/dev/null; then
  echo "nsh is not on PATH" >&2
  exit 1
fi
if ! command -v python3 >/dev/null; then
  echo "python3 is needed to verify the APK" >&2
  exit 1
fi

ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [[ -z "$ANDROID_HOME" || ! -d "$ANDROID_HOME" ]]; then
  echo "Android SDK not found: set ANDROID_HOME (platform 36, build-tools and an NDK)" >&2
  exit 1
fi
if [[ -z "${JAVA_HOME:-}" || ! -x "$JAVA_HOME/bin/java" ]]; then
  echo "JDK not found: set JAVA_HOME to a JDK 17+ installation" >&2
  exit 1
fi
BUILD_TOOLS="$ANDROID_HOME/build-tools/$(ls -1 "$ANDROID_HOME/build-tools" 2>/dev/null | sort -V | tail -1)"
if [[ ! -x "$BUILD_TOOLS/apksigner" || ! -x "$BUILD_TOOLS/aapt2" ]]; then
  echo "Android build-tools with apksigner and aapt2 not found under $ANDROID_HOME/build-tools" >&2
  exit 1
fi
export PATH="$BUILD_TOOLS:$ANDROID_HOME/platform-tools:$JAVA_HOME/bin:$PATH"

if [[ "$DEBUG" == 1 && -n "$KEYSTORE" ]]; then
  echo "--debug and --keystore are mutually exclusive" >&2
  exit 64
fi
if [[ "$DEBUG" == 0 ]]; then
  if [[ -z "$KEYSTORE" ]]; then
    echo "no Android signing key: pass --keystore (or set ANDROID_KEYSTORE), or --debug for a local test build" >&2
    exit 1
  fi
  if [[ ! -f "$KEYSTORE" ]]; then
    echo "Android keystore not found: $KEYSTORE" >&2
    exit 1
  fi
  if [[ -z "$KEY_ALIAS" ]]; then
    echo "no key alias: pass --key-alias (or set ANDROID_KEY_ALIAS)" >&2
    exit 1
  fi
  if [[ -z "${NSH_KEYSTORE_PASSWORD:-}" ]]; then
    echo "NSH_KEYSTORE_PASSWORD is not set" >&2
    exit 1
  fi
fi

step() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }

META=$(python3 - <<'PY'
import json
manifest = json.load(open("nsh.json"))
print("\t".join([manifest["id"], manifest["name"], manifest["version"], str(manifest["build"])]))
PY
)
IFS=$'\t' read -r APP_ID APP_NAME APP_VERSION APP_BUILD <<< "$META"
APK_NAME="${APP}-${APP_VERSION}-android.apk"

# nsh's intermediate output and this release are built in a directory of their
# own, so a failed package leaves the last APK in OUT untouched.
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
STAGING=$(mktemp -d "$OUT/.nexo-android-package.XXXXXX")
cleanup() { rm -rf "$STAGING"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

step "Packaging $APP for Android $ABI"
PACKAGE_ARGS=(package --target android --abi "$ABI" --format apk "$ENTRY" -o "$STAGING/out")
if [[ "$DEBUG" == 1 ]]; then
  echo "  warning: signing with Android's debug key; this APK cannot replace a release-signed install" >&2
else
  PACKAGE_ARGS+=(--keystore "$KEYSTORE" --key-alias "$KEY_ALIAS")
fi
nsh "${PACKAGE_ARGS[@]}"

APK="$STAGING/out/$APP_NAME.apk"
if [[ ! -f "$APK" ]]; then
  echo "nsh package did not produce $APK" >&2
  exit 1
fi

step "Checking the package"
apksigner verify --verbose --print-certs "$APK" | tee "$STAGING/signature.txt"
BADGING="$STAGING/badging.txt"
aapt2 dump badging "$APK" > "$BADGING"
python3 - "$BADGING" "$STAGING/signature.txt" "$APP_ID" "$APP_VERSION" "$APP_BUILD" "$ABI" <<'PY'
import re, sys

badging_path, signature_path, app_id, version, build, abi = sys.argv[1:]
badging = open(badging_path).read()
signature = open(signature_path).read()

def require(condition, message):
    if not condition:
        sys.exit(message)

package = re.search(r"package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'", badging)
require(package is not None, "the APK has no package line in its badging")
name, code, version_name = package.groups()
require(name == app_id, f"the package is {name}, not {app_id}")
require(code == str(build), f"the version code is {code}, not {build}; bump nsh.json build")
require(version_name == version, f"the version is {version_name}, not {version}")

require(f"native-code: '{abi}'" in badging, f"the APK carries no {abi} native code")
require("minSdkVersion:'26'" in badging, "the APK's minimum SDK is not 26 (Android 8.0)")
require(
    "uses-permission: name='android.permission.REQUEST_INSTALL_PACKAGES'" in badging,
    "the APK cannot hand an update to Android's package installer: REQUEST_INSTALL_PACKAGES is missing",
)
digest = re.search(r"Signer #1 certificate SHA-256 digest: ([0-9a-f]+)", signature)
require(digest is not None, "apksigner reported no signing certificate")
print(f"  {name} {version_name} ({code}), {abi}, minSdk 26, installer permission present")
print(f"  signer SHA-256: {digest.group(1)}")
PY

step "Checking the bundle"
python3 - "$APK" <<'PY'
import sys, zipfile

apk = zipfile.ZipFile(sys.argv[1])
names = set(apk.namelist())
for required in ("assets/nsh/bundle.nshc", "assets/nsh/assets/nsh-updater.json", "classes.dex"):
    if required not in names:
        sys.exit(f"the APK has no {required}")
print(f"  bundle and updater configuration present ({len(names)} entries)")
PY

(cd "$STAGING/out" && python3 - "$APK" "${APK_NAME}" <<'PY'
import hashlib, pathlib, sys
apk = pathlib.Path(sys.argv[1])
name = sys.argv[2]
digest = hashlib.sha256(apk.read_bytes()).hexdigest()
pathlib.Path(f"{name}.sha256").write_text(f"{digest}  {name}\n")
PY
)

step "Publishing the apk"
mv -f "$APK" "$OUT/$APK_NAME"
mv -f "$STAGING/out/$APK_NAME.sha256" "$OUT/$APK_NAME.sha256"
printf '  %s\n' "$OUT/$APK_NAME"
