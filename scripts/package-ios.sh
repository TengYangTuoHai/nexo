#!/usr/bin/env bash
# Builds the iOS release of Nexo: a signed .ipa for the devices a provisioning
# profile lists.
#
# The profile and the identity are two things a person cannot guess, so the
# script reads one from the other: the profile names the App ID and the
# certificates, and codesign is given the SHA-1 of the certificate this
# keychain holds. A name is not enough — codesign refuses a name that matches
# more than one certificate, which an old one revoked and never deleted does.
#
# Only the .ipa is published. `nsh package` writes an intermediate Nexo.app
# beside it, and in dist/ that would replace the macOS bundle.

set -euo pipefail

APP="Nexo"
ENTRY="."
OUT="dist"
PROFILE=""
SIGN=""

usage() {
  cat <<'TEXT'
Usage: scripts/package-ios.sh [-o OUT] [--profile PATH] [--sign IDENTITY]

  -o, --out OUT        Output directory for the .ipa and its .sha256 (default: dist)
      --profile PATH   Provisioning profile (.mobileprovision) that covers the
                       app's id. Default: the newest one Xcode wrote for it under
                       ~/Library/Developer/Xcode/UserData/Provisioning Profiles
      --sign IDENTITY  Code signing identity: a certificate name, or the SHA-1
                       that names one certificate exactly. Default: the
                       certificate the profile names, as this keychain holds it
  -h, --help           Print this message

The ipa installs on the devices the profile lists and on no others, and a
development profile stops working when it expires. Only a verified ipa is
published to OUT.
TEXT
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -o|--out) OUT="$2"; shift 2 ;;
    --profile) PROFILE="$2"; shift 2 ;;
    --sign) SIGN="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 64 ;;
  esac
done

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "this script packages an iOS .ipa; run it on macOS" >&2
  exit 1
fi

if ! command -v nsh >/dev/null; then
  echo "nsh is not on PATH" >&2
  exit 1
fi

step() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }

APP_ID=$(python3 -c 'import json; print(json.load(open("nsh.json"))["id"])')

# nsh's intermediate app and this release are built in a directory of their
# own, so a failed package leaves the last ipa in OUT untouched.
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
STAGING=$(mktemp -d "$OUT/.nexo-ios-package.XXXXXX")
cleanup() { rm -rf "$STAGING"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -z "$PROFILE" ]]; then
  step "Finding the profile Xcode wrote for $APP_ID"
  PROFILE=$(python3 - "$APP_ID" <<'PY'
import glob, os, plistlib, subprocess, sys

app_id = sys.argv[1]
directory = os.path.expanduser("~/Library/Developer/Xcode/UserData/Provisioning Profiles")


def covers(pattern, app):
    if pattern == "*":
        return True
    if pattern.endswith(".*"):
        return app.startswith(pattern[:-1])
    return pattern == app


newest = None
for path in glob.glob(os.path.join(directory, "*.mobileprovision")):
    decoded = subprocess.run(["security", "cms", "-D", "-i", path], capture_output=True)
    if decoded.returncode != 0:
        continue
    try:
        profile = plistlib.loads(decoded.stdout)
    except Exception:
        continue
    team = (profile.get("TeamIdentifier") or [""])[0]
    identifier = profile.get("Entitlements", {}).get("application-identifier", "")
    if team and identifier.startswith(team + "."):
        identifier = identifier[len(team) + 1:]
    expiry = profile.get("ExpirationDate")
    if not covers(identifier, app_id) or expiry is None:
        continue
    if newest is None or expiry > newest[0]:
        newest = (expiry, path)

if newest is None:
    sys.exit(f"no profile under {directory} covers {app_id}: pass --profile")
print(newest[1])
PY
  ) || exit 1
  echo "  $PROFILE"
fi

step "Reading the profile"
if ! security cms -D -i "$PROFILE" > "$STAGING/profile.plist" 2>/dev/null; then
  echo "not a provisioning profile: $PROFILE" >&2
  exit 1
fi

# One certificate, its expiry and how many devices may install: the three
# things the package is then checked against.
profile_info=$(python3 - "$STAGING/profile.plist" "$APP_ID" "$SIGN" <<'PY'
import datetime, hashlib, plistlib, re, subprocess, sys

profile = plistlib.load(open(sys.argv[1], "rb"))
app_id = sys.argv[2]
identity = sys.argv[3]

entitlements = profile.get("Entitlements", {})
granted = entitlements.get("application-identifier", "")
team = (profile.get("TeamIdentifier") or [""])[0]


def covers(pattern, app):
    if pattern == "*":
        return True
    if pattern.endswith(".*"):
        return app.startswith(pattern[:-1])
    return pattern == app


# The profile grants the identifier with the team in front of it.
identifier = granted[len(team) + 1:] if team and granted.startswith(team + ".") else granted

if not covers(identifier, app_id):
    sys.exit(f"the profile grants {granted}, not {app_id}")

expiry = profile.get("ExpirationDate")
if expiry is None:
    sys.exit("the profile has no expiry date")
now = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
if expiry < now:
    sys.exit(f"the profile expired on {expiry:%Y-%m-%d}")

certificates = {hashlib.sha1(c).hexdigest().upper() for c in profile.get("DeveloperCertificates", [])}

# `find-identity -v` lists revoked certificates too, annotated, and a name can
# match several: only the SHA-1 names the one certificate that can sign.
held = {}
for line in subprocess.run(
    ["security", "find-identity", "-v", "-p", "codesigning"],
    capture_output=True,
    text=True,
).stdout.splitlines():
    if "CSSMERR" in line:
        continue
    match = re.search(r'([0-9A-F]{40})\s+"(.+)"', line)
    if match:
        held[match.group(1)] = match.group(2)

usable = [(sha, name) for sha, name in held.items() if sha in certificates]
if not usable:
    sys.exit("no certificate the profile names has its private key in this keychain")

if not identity:
    sha, name = usable[0]
elif re.fullmatch(r"[0-9A-Fa-f]{40}", identity):
    sha = identity.upper()
    if sha not in certificates:
        sys.exit(f"{sha} is not a certificate the profile names")
    name = held.get(sha, sha)
elif identity in held.values():
    matches = [sha for sha, known in held.items() if known == identity]
    if len(matches) > 1:
        sys.exit(f"{identity} names {len(matches)} certificates: pass the SHA-1 instead")
    sha = matches[0]
    if sha not in certificates:
        sys.exit(f"{identity} is not the certificate the profile names")
    name = identity
else:
    sys.exit(f"this keychain holds no valid certificate called {identity}")

devices = profile.get("ProvisionedDevices") or []
print("\t".join([sha, name, f"{expiry:%Y-%m-%d}", str(len(devices))]))
PY
) || exit 1
IFS=$'\t' read -r IDENTITY IDENTITY_NAME EXPIRES DEVICES <<< "$profile_info"

echo "  $IDENTITY_NAME"
echo "  expires $EXPIRES, covering $DEVICES device(s)"

step "Packaging $APP for iOS"
nsh package --target ios "$ENTRY" -o "$STAGING/out" --sign "$IDENTITY" --profile "$PROFILE"

IPA="$STAGING/out/$APP.ipa"
if [[ ! -f "$IPA" ]]; then
  echo "nsh package did not produce $IPA" >&2
  exit 1
fi

step "Checking the package"
mkdir "$STAGING/check"
unzip -q "$IPA" -d "$STAGING/check"
BUNDLE="$STAGING/check/Payload/$APP.app"
codesign --verify --strict --verbose=2 "$BUNDLE"

# The profile in the bundle is what the device reads; the one checked above is
# only what this script read. They are the same file or the checks meant
# nothing.
if ! cmp -s "$BUNDLE/embedded.mobileprovision" "$PROFILE"; then
  echo "the package does not carry the profile it was signed with" >&2
  exit 1
fi

python3 - "$BUNDLE/Info.plist" "$APP_ID" <<'PY'
import plistlib, sys

info = plistlib.load(open(sys.argv[1], "rb"))
if info.get("CFBundleIdentifier") != sys.argv[2]:
    sys.exit(f"the package is {info.get('CFBundleIdentifier')}, not {sys.argv[2]}")
print(
    f"  {info['CFBundleIdentifier']} "
    f"{info.get('CFBundleShortVersionString')} ({info.get('CFBundleVersion')}), "
    f"iOS {info.get('MinimumOSVersion')}+"
)
PY

(cd "$STAGING/out" && shasum -a 256 "$APP.ipa" > "$APP.ipa.sha256")

step "Publishing the ipa"
mv -f "$IPA" "$OUT/$APP.ipa"
mv -f "$STAGING/out/$APP.ipa.sha256" "$OUT/$APP.ipa.sha256"
printf '  %s\n' "$OUT/$APP.ipa"
codesign -dvv "$BUNDLE" 2>&1 | grep -E '^(Identifier|TeamIdentifier)' | sed 's/^/  /'
if [[ "$DEVICES" == "0" ]]; then
  echo "  a distribution profile lists no devices: upload it rather than installing it" >&2
fi
