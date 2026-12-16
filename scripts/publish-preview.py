#!/usr/bin/env python3
"""Bumps the daemon version when a preview needs it, then pushes `main`.

Every push to `main` runs `.github/workflows/preview.yml`. A published daemon
release is tagged `daemon-v<version>` and is never replaced, so when daemon
sources changed since the newest published daemon, a preview cannot reuse that
version: the workflow would build all four platforms and fail in its publish
job. This script checks that rule before pushing (`scripts/daemon_version.py`)
and writes the bump into `crates/nexo-daemon/Cargo.toml` and `Cargo.lock` as a
commit of its own, the same shape a hand-made bump takes.
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import daemon_version as daemon  # noqa: E402

ROOT = daemon.ROOT


def output(*args: str) -> str:
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def run(*args: str) -> None:
    subprocess.run(["git", *args], cwd=ROOT, check=True)


def main() -> int:
    if output("status", "--porcelain"):
        sys.exit("Commit or stash your changes before publishing a preview.")
    branch = output("rev-parse", "--abbrev-ref", "HEAD")
    if branch != "main":
        sys.exit(f"Previews publish from main, not {branch}; switch to main first.")
    # Published daemons are known from tags the workflow created on origin; a
    # checkout that never fetched them cannot see which version is already out.
    # Only the daemon tags are fetched: the `preview` channel tag moves on every
    # run, and `--tags` refuses to move a local tag it already has.
    run("fetch", "origin", "main", "+refs/tags/daemon-v*:refs/tags/daemon-v*")
    if subprocess.run(
        ["git", "merge-base", "--is-ancestor", "origin/main", "HEAD"], cwd=ROOT
    ).returncode != 0:
        sys.exit("main and origin/main have diverged; integrate origin/main first.")

    published = daemon.published_daemon(ROOT)
    if published is not None:
        version, tag, commit = published
        current = daemon.manifest_version(ROOT)
        if daemon.daemon_changed_since(ROOT, commit) and daemon.version_key(current) <= daemon.version_key(version):
            new = daemon.bump_daemon_version(ROOT)
            run("add", "crates/nexo-daemon/Cargo.toml", "Cargo.lock")
            run(
                "commit",
                "-m", f"chore(daemon): 版本号升到 {new}",
                "-m",
                f"daemon 源码较最新已发布版本（{tag}，{version}）有变动，"
                "按协议身份规则 bump 版本，避免窗口复用旧 daemon。",
            )
            print(f"bumped daemon {version} -> {new}")

    run("push", "origin", "main")
    head = output("rev-parse", "HEAD")
    print(f"pushed {head} to main")
    try:
        url = subprocess.check_output(
            ["gh", "run", "list", "--workflow", "preview.yml", "--branch", "main",
             "--commit", head, "--limit", "1", "--json", "url", "--jq", ".[0].url"],
            cwd=ROOT,
            text=True,
            stderr=subprocess.DEVNULL,
        ).strip()
    except (OSError, subprocess.CalledProcessError):
        url = ""
    if url:
        print(f"preview workflow: {url}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
