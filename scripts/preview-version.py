"""What a preview release is called: the release version it is on the way to, plus
the commit's number.

Versions follow semantic versioning, `MAJOR.MINOR.PATCH`; `README.md` states which
level a change takes (MAJOR breaks compatibility, MINOR adds a capability, PATCH
otherwise). A preview is a pre-release of the next release, so it has to sort above
every release published so far and below the release it is on the way to: above, or
a person who switched to previews is never offered one; below, or a person who
switches back is pinned ahead of the release line, and `nsh-updater` silently stops
offering them releases (`version <= current` is "up to date"). Semver orders a
pre-release under its own release, so `<target>-preview.<commit count>` is both.

The target comes from two places. The highest published `v<MAJOR>.<MINOR>.<PATCH>`
tag is the floor: without a higher declaration, the next patch after it is the
target. `nsh.json` may declare one of the next patch, minor or major versions above
that tag. Bumping it is how a maintainer chooses a larger level, so previews of a
minor change already read `1.1.0-preview.<n>` instead of another `1.0.9-preview.<n>`.
A declaration behind the newest tag would sort the preview below a published release
and is refused. Tags, not `nsh.json`, are the released truth: the branch cannot
declare that a larger level is already out.

The version lives in `nsh.json` and nowhere else (`nsh update-manifest` reads it
from there, and refuses an archive whose name does not repeat it), so this script
writes it into the checkout it is run in. The write is never committed and never
reaches `main`: the workflow runs it on the runner's own checkout after settling
which commit is being built, so `main` keeps declaring the target release.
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
VERSION_NUMBER = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")
VERSION_WITH_PREVIEW = re.compile(r"^(\d+\.\d+\.\d+)(?:-preview\.\d+)?$")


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


def next_release(base, level="patch"):
    """The next release at `level`: `(1, 0, 8)` -> `1.0.9`, `1.1.0` or `2.0.0`."""
    major, minor, patch = base
    if level == "patch":
        return f"{major}.{minor}.{patch + 1}"
    if level == "minor":
        return f"{major}.{minor + 1}.0"
    if level == "major":
        return f"{major + 1}.0.0"
    raise ValueError(f"unknown release level {level!r}")


def version_base(version):
    """The `MAJOR.MINOR.PATCH` a version or a preview of it names.

    A runner's own copy of `nsh.json` holds the preview version after this
    script has written it, and the packaging steps call the script again; the
    written suffix must read back as the same target, not as a malformed
    declaration.
    """
    match = VERSION_WITH_PREVIEW.match(version)
    if match is None:
        raise ValueError(f"nsh.json version {version!r} is not a MAJOR.MINOR.PATCH release")
    return match.group(1)


def declared_version():
    """The target release `nsh.json` declares, as `MAJOR.MINOR.PATCH` text."""
    # `nsh.json` carries localized strings (iOS permission descriptions are Chinese
    # and Japanese), so it is UTF-8 on every runner. A Windows runner's default
    # encoding is the ANSI code page (GBK on the `nexo-windows` machine), which
    # cannot decode it; the read must say UTF-8 rather than inherit the locale.
    version = json.loads((ROOT / "nsh.json").read_text(encoding="utf-8"))["version"]
    return version_base(version)


def release_target(tags, declared):
    """The release a preview is on the way to, as `(version, provenance)`.

    `declared` is `nsh.json`'s version, which must be the next patch, minor or
    major release after the newest published tag. It is allowed to be equal to
    that tag (the next patch then becomes the target) or one step ahead of it;
    ahead by more than one step would skip a level, and behind would sort the
    preview below a published release.
    """
    match = VERSION_NUMBER.match(declared)
    if match is None:
        raise ValueError(f"nsh.json version {declared!r} is not a MAJOR.MINOR.PATCH release")
    declared_numbers = tuple(int(part) for part in match.groups())
    released = release_tags(tags)
    if not released:
        # No published release is known (a shallow checkout, or the first
        # release). The file is the only statement of the line there is.
        return next_release(declared_numbers), "nsh.json (no release tag)"
    latest = released[-1]
    latest_text = ".".join(str(part) for part in latest)
    if declared_numbers < latest:
        raise ValueError(
            f"nsh.json version {declared} is behind the newest release v{latest_text}; "
            "a preview of it would sort below that release"
        )
    if declared_numbers == latest:
        return next_release(latest), f"tag v{latest_text} -> next patch"
    allowed = {next_release(latest, level) for level in ("patch", "minor", "major")}
    if declared not in allowed:
        raise ValueError(
            f"nsh.json version {declared} is not the next patch, minor or major "
            f"after v{latest_text}"
        )
    return declared, f"tag v{latest_text} -> {declared} (nsh.json)"


def preview_version(tags, declared, commit_count):
    """The version a preview of this commit is published under.

    `tags` is every tag the checkout knows; the highest release among them sets
    the floor. `declared` is `nsh.json`'s target, which may name the next minor
    or major instead of the automatic next patch.
    """
    if commit_count <= 0:
        raise ValueError(f"commit count {commit_count} does not name a commit")
    target, _ = release_target(tags, declared)
    return f"{target}-preview.{commit_count}"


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
    declared = declared_version()
    version = preview_version(tags, declared, count)
    if args.check:
        print(version)
        return 0
    manifest_path = ROOT / "nsh.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["version"] = version
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    # Where the target came from is what makes the number right, so it is reported:
    # a checkout that found no release tag fell back to `nsh.json`, and the
    # workflow fails on that rather than publishing a number that will not sort.
    _, provenance = release_target(tags, declared)
    print(f"base:             {provenance}")
    print(f"nsh.json version: {version}")
    print(f"daemon version:   {daemon_version()}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (OSError, ValueError, KeyError) as error:
        sys.exit(str(error))
