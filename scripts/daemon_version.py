"""The daemon's protocol identity, read from git and its Cargo manifest.

The version is not a release label: a window reuses a live daemon whose version
equals its own without inspecting the binary, so daemon source changes shipped
under an old version never reach an open window. The baseline is the highest
published daemon version among `daemon-v*` tags, read from each tag's own
`Cargo.toml` rather than from the tag name — older preview tags carried the
app's version (`daemon-v1.0.9-preview.271` ran a daemon of `0.1.7`), so name
order compares two lines and says nothing about the daemon.
"""
from __future__ import annotations

import re
import subprocess
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# The files whose contents are the daemon's protocol identity. release.py compares
# the same set against a published daemon tag.
DAEMON_SOURCES = ("crates", "Cargo.lock", ".cargo")


def git_output(root, *args: str) -> str | None:
    """A local git answer, or None where git has none (no tags, no repository)."""
    result = subprocess.run(["git", *args], cwd=root, capture_output=True, text=True)
    return result.stdout.strip() if result.returncode == 0 else None


def version_key(version: str) -> tuple[int, ...]:
    """Numbers of a daemon version, so 0.1.7 sorts below 0.1.8."""
    key = []
    for part in version.split("-", 1)[0].split("."):
        try:
            key.append(int(part))
        except ValueError:
            break
    return tuple(key)


def manifest_version(root=ROOT) -> str:
    manifest = tomllib.loads((Path(root) / "crates/nexo-daemon/Cargo.toml").read_text())
    return manifest["package"]["version"]


def published_daemon(root=ROOT):
    """The newest published daemon as `(version, tag, commit)`, or None.

    Among tags naming the same daemon version, the baseline for "changed since"
    is the newest commit, not the highest tag name: a mislabelled old preview
    must not hide a later daemon release of the same version.
    """
    tags = git_output(root, "tag", "--list", "daemon-v*")
    if not tags:
        return None
    published = ""
    latest_tag = ""
    latest_commit = ""
    latest_time = -1
    latest_count = -1
    for tag in tags.splitlines():
        commit = git_output(root, "rev-list", "-n", "1", tag)
        manifest = git_output(root, "show", f"{commit}:crates/nexo-daemon/Cargo.toml") if commit else None
        if manifest is None:
            continue
        version = tomllib.loads(manifest)["package"]["version"]
        stamp = int(git_output(root, "show", "-s", "--format=%ct", commit) or "0")
        count = int(git_output(root, "rev-list", "--count", commit) or "0")
        key = (version_key(version), stamp, count)
        published_key = (version_key(published), latest_time, latest_count)
        if key > published_key:
            published, latest_tag, latest_commit = version, tag, commit
            latest_time, latest_count = stamp, count
    if published == "":
        return None
    return published, latest_tag, latest_commit


def daemon_changed_since(root, commit: str) -> bool:
    """Whether daemon sources or their lockfile changed between `commit` and HEAD."""
    result = subprocess.run(
        ["git", "diff", "--quiet", commit, "HEAD", "--", *DAEMON_SOURCES],
        cwd=root,
    )
    return result.returncode != 0


def next_patch(version: str) -> str:
    """The next daemon version: `0.1.11` -> `0.1.12`."""
    match = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", version)
    if match is None:
        raise ValueError(f"daemon version {version!r} is not a MAJOR.MINOR.PATCH")
    major, minor, patch = (int(part) for part in match.groups())
    return f"{major}.{minor}.{patch + 1}"


def bump_daemon_version(root=ROOT) -> str:
    """Writes the next daemon version into `crates/nexo-daemon/Cargo.toml` and
    `Cargo.lock`; returns the new version. Nothing is committed here."""
    root = Path(root)
    old = manifest_version(root)
    new = next_patch(old)
    manifest = root / "crates/nexo-daemon/Cargo.toml"
    text = manifest.read_text()
    updated, count = re.subn(
        rf'(?m)^version = "{re.escape(old)}"$', f'version = "{new}"', text, count=1
    )
    if count != 1:
        raise ValueError(f"cannot find the package version {old} in {manifest}")
    manifest.write_text(updated)

    lock = root / "Cargo.lock"
    text = lock.read_text()
    block = f'[[package]]\nname = "nexo-daemon"\nversion = "{old}"\n'
    if block not in text:
        raise ValueError(f'Cargo.lock has no nexo-daemon package at version {old}')
    lock.write_text(
        text.replace(
            block,
            f'[[package]]\nname = "nexo-daemon"\nversion = "{new}"\n',
            1,
        )
    )
    return new
