"""What a preview release is called: the next patch after the last release, plus
the commit's number.

A preview has to sort above every release published so far and below the release it
is on the way to: above, or a person who switched to previews is never offered one;
below, or a person who switches back is pinned ahead of the release line, and
`nsh-updater` silently stops offering them releases (`version <= current` is "up to
date"). `<next patch>-preview.<commit count>` is both, because semver orders a
pre-release under its own release.

The base comes from the highest published `v<MAJOR>.<MINOR>.<PATCH>` tag, not from
`nsh.json`. `nsh.json` declares the release the branch is on, which lags whatever is
already published — a preview derived from it would eventually sort *below* the
newest release and the channel would go quiet with nothing reporting an error. Tags
are also self-correcting in the other direction: once `1.0.9` is published the next
preview is `1.0.10-preview.<n>`, so the line keeps moving without anyone bumping a
number by hand.

The version lives in `nsh.json` and nowhere else (`nsh update-manifest` reads it
from there, and refuses an archive whose name does not repeat it), so this script
writes it into the checkout it is run in. The write is never committed and never
reaches `main`: the workflow runs it on the runner's own checkout after settling
which commit is being built, so `main` keeps declaring the release it is on.
"""

import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import tomllib


ROOT = Path(__file__).resolve().parents[1]
# A release tag: `v1.0.8`, and nothing else. A preview's own tags (`v1.0.9-preview.3`)
# and the daemon's (`daemon-v0.1.7`) are not release tags and must not move the base,
# or a preview would be derived from another preview.
RELEASE_TAG = re.compile(r"^v(\d+)\.(\d+)\.(\d+)$")


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def release_tags(tags):
    """Every published release, highest last, as (major, minor, patch)."""
    parsed = []
    for tag in tags:
        match = RELEASE_TAG.match(tag.strip())
        if match:
            parsed.append(tuple(int(part) for part in match.groups()))
    return sorted(parsed)


def releases_from_git():
    return output("git", "tag", "--list", "v[0-9]*").splitlines()


def next_release(base):
    """`(1, 0, 8)` -> `1.0.9`: the release a preview is on the way to."""
    major, minor, patch = base
    return f"{major}.{minor}.{patch + 1}"


def base_from_nsh_json():
    # `nsh.json` carries localized strings (iOS permission descriptions are Chinese
    # and Japanese), so it is UTF-8 on every runner. A Windows runner's default
    # encoding is the ANSI code page (GBK on the `nexo-windows` machine), which
    # cannot decode it; the read must say UTF-8 rather than inherit the locale.
    version = json.loads((ROOT / "nsh.json").read_text(encoding="utf-8"))["version"]
    parsed = version.split(".")
    if len(parsed) != 3 or not all(part.isdigit() for part in parsed):
        raise ValueError(f"nsh.json version {version!r} is not a MAJOR.MINOR.PATCH release")
    return tuple(int(part) for part in parsed)


def preview_version(tags, commit_count):
    """The version a preview of this commit is published under.

    `tags` is every tag the checkout knows; the highest release among them decides
    the base. A checkout with no release tag at all — a shallow clone, or the very
    first release — falls back to `nsh.json`, which is then the only statement of
    the line there is.
    """
    if commit_count <= 0:
        raise ValueError(f"commit count {commit_count} does not name a commit")
    released = release_tags(tags)
    base = released[-1] if released else base_from_nsh_json()
    return f"{next_release(base)}-preview.{commit_count}"


def daemon_version():
    manifest = tomllib.loads((ROOT / "crates/nexo-daemon/Cargo.toml").read_text(encoding="utf-8"))
    return manifest["package"]["version"]


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check",
        action="store_true",
        help="Print what the version would be and change nothing",
    )
    parser.add_argument(
        "--tags",
        nargs="*",
        default=None,
        help="The tags to derive the base from (default: this checkout's)",
    )
    args = parser.parse_args(argv)
    tags = args.tags if args.tags is not None else releases_from_git()
    count = int(output("git", "rev-list", "--count", "HEAD"))
    version = preview_version(tags, count)
    if args.check:
        print(version)
        return 0
    manifest_path = ROOT / "nsh.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["version"] = version
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    # The base is what makes the number right, so it is reported: a checkout that
    # found no release tag fell back to `nsh.json`, and a preview derived from a
    # lagging file is the bug this script exists to avoid. The workflow fails on
    # that rather than publishing a number that will not sort.
    released = release_tags(tags)
    print(f"base:             {'tag v' + '.'.join(map(str, released[-1])) if released else 'nsh.json (no release tag)'}")
    print(f"nsh.json version: {version}")
    print(f"daemon version:   {daemon_version()}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (OSError, ValueError, KeyError) as error:
        sys.exit(str(error))
