"""Build and publish the desktop app and its required SSH daemon from one commit."""
import argparse
import concurrent.futures
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import tomllib


ROOT = Path(__file__).resolve().parents[1]
REPO = "TengYangTuoHai/nexo-nsh"
PLATFORMS = ("macos-arm64", "macos-x86_64", "linux-arm64", "linux-x86_64")


def run(*args):
    subprocess.run(args, check=True)


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def archive_name(platform, daemon):
    if daemon:
        return f"nexo-daemon-{platform}.tar.gz"
    return f"Nexo-{platform}." + ("zip" if platform.startswith("macos") else "tar.gz")


def verified_pair(directory, name):
    archive = directory / name
    checksum = directory / (name + ".sha256")
    if checksum.read_text().split() != [digest(archive), name]:
        raise ValueError(f"Invalid checksum for {archive}")
    return [archive, checksum]


def build_macos(platform, directory):
    destination = directory / platform
    _, arch = platform.split("-")
    if not destination.exists():
        with tempfile.TemporaryDirectory(dir=directory, prefix=platform + ".") as scratch:
            artifacts = Path(scratch) / "out"
            run("scripts/package-macos.sh", "--arch", arch, "-o", artifacts)
            run(sys.executable, "scripts/test-release-macos.py", artifacts / archive_name(platform, False))
            for daemon in (True, False):
                verified_pair(artifacts, archive_name(platform, daemon))
            artifacts.rename(destination)
    return [verified_pair(destination, archive_name(platform, daemon)) for daemon in (True, False)]


def build_linux(head, directory):
    workflow = "release-linux.yml"
    query = ["gh", "run", "list", "-R", REPO, "--workflow", workflow, "--commit", head,
             "--event", "workflow_dispatch", "--json", "databaseId,status,conclusion", "--limit", "1"]
    jobs = json.loads(output(*query))
    if not jobs or (jobs[0]["status"] == "completed" and jobs[0]["conclusion"] != "success"):
        branch = output("git", "branch", "--show-current")
        refs = output("git", "ls-remote", "origin", f"refs/heads/{branch}").split()
        if not refs or refs[0] != head:
            raise ValueError("Push this branch at the release commit before dispatching the build")
        old_id = jobs[0]["databaseId"] if jobs else None
        run("gh", "workflow", "run", workflow, "-R", REPO, "--ref", branch)
        for _ in range(30):
            jobs = json.loads(output(*query))
            if jobs and jobs[0]["databaseId"] != old_id:
                break
            time.sleep(2)
        else:
            raise ValueError(f"GitHub did not report a Linux build for {head}")
    job = str(jobs[0]["databaseId"])
    if jobs[0]["conclusion"] != "success":
        run("gh", "run", "watch", job, "-R", REPO, "--exit-status", "--interval", "15")
    result = []
    for platform in PLATFORMS[2:]:
        destination = directory / platform
        if not destination.exists():
            with tempfile.TemporaryDirectory(dir=directory) as scratch:
                artifacts = Path(scratch) / "out"
                run("gh", "run", "download", job, "-R", REPO, "--name", platform, "--dir", artifacts)
                for daemon in (True, False):
                    verified_pair(artifacts, archive_name(platform, daemon))
                artifacts.rename(destination)
        result.append([verified_pair(destination, archive_name(platform, daemon)) for daemon in (True, False)])
    return result


def release_info(tag):
    result = subprocess.run(["gh", "release", "view", tag, "-R", REPO, "--json",
                             "isDraft,targetCommitish,assets"], capture_output=True, text=True)
    if result.returncode and result.stderr.strip() == "release not found":
        return None
    if result.returncode:
        raise ValueError(result.stderr.strip())
    return json.loads(result.stdout)


def release_commit(tag):
    return output("gh", "api", f"repos/{REPO}/commits/{tag}", "--jq", ".sha")


def check_source(tag, head, daemon):
    info = release_info(tag)
    refs = output("git", "ls-remote", "--tags", "origin", f"refs/tags/{tag}", f"refs/tags/{tag}^{{}}")
    if refs:
        source = release_commit(tag)
        if source != head:
            if not (daemon and info and not info["isDraft"]):
                raise ValueError(f"{tag} already points at {source}. Use a new version.")
            if subprocess.run(["git", "diff", "--quiet", source, head, "--",
                               "crates", "Cargo.lock", ".cargo"]).returncode:
                raise ValueError(f"Bump the daemon version. Its sources changed since {tag}.")
    if info and info["isDraft"] and info["targetCommitish"] != head:
        raise ValueError(f"Draft {tag} belongs to {info['targetCommitish']}, expected {head}")
    return info


def publish(tag, head, paths, daemon, notes):
    info = check_source(tag, head, daemon)
    if info is None or info["isDraft"]:
        if info is None:
            run("gh", "release", "create", tag, "-R", REPO, "--target", head, "--draft",
                "--title", f"Nexo {'daemon ' if daemon else ''}{tag.removeprefix('daemon-')}", "--notes", notes)
            info = release_info(tag)
        existing = {asset["name"]: asset["digest"] for asset in info["assets"]}
        for path in paths:
            if path.name not in existing:
                run("gh", "release", "upload", tag, "-R", REPO, path)
            elif existing[path.name] != "sha256:" + digest(path):
                raise ValueError(f"Draft asset {tag}/{path.name} differs from this build")
    info = release_info(tag)
    assets = {asset["name"]: asset["digest"] for asset in info["assets"]}
    if set(assets) != {path.name for path in paths}:
        raise ValueError(f"{tag} has an incomplete or unexpected asset list")
    with tempfile.TemporaryDirectory(dir=paths[0].parent) as scratch:
        run("gh", "release", "download", tag, "-R", REPO, "--dir", scratch)
        for path in paths:
            fetched = Path(scratch) / path.name
            if assets[path.name] != "sha256:" + digest(fetched):
                raise ValueError(f"Download differs from GitHub digest for {path.name}")
            if path.suffix != ".sha256":
                verified_pair(Path(scratch), path.name)
    if info["isDraft"]:
        run("gh", "release", "edit", tag, "-R", REPO, "--draft=false", "--latest=" + str(not daemon).lower())
        if release_commit(tag) != head:
            raise ValueError(f"Published {tag} points at another commit")


def clean_head():
    if output("git", "status", "--porcelain"):
        raise ValueError("Commit the release sources before building")
    return output("git", "rev-parse", "HEAD")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ssh-target", required=True, help="Linux SSH host for the isolated cold-install test")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.@-]*", args.ssh_target):
        parser.error("Use an SSH host name or user@host")
    os.chdir(ROOT)
    head = clean_head()
    if release_commit(head) != head:
        raise ValueError("Push the release commit before building")
    app = "v" + json.loads(Path("nsh.json").read_text())["version"]
    version = tomllib.loads(Path("crates/nexo-daemon/Cargo.toml").read_text())["package"]["version"]
    daemon = "daemon-v" + version
    check_source(app, head, False)
    check_source(daemon, head, True)
    directory = ROOT / "dist/releases" / head
    directory.mkdir(parents=True, exist_ok=True)
    lock = (directory.parent / "release.lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        linux = pool.submit(build_linux, head, directory)
        built = [build_macos(platform, directory) for platform in PLATFORMS[:2]]
        built.extend(linux.result())
    if clean_head() != head:
        raise ValueError("Checkout changed during the build")
    daemon_assets = [path for pair, _ in built for path in pair]
    app_assets = [path for _, pair in built for path in pair]
    publish(daemon, head, daemon_assets, True, f"SSH daemon required by Nexo {app}. macOS and Linux, arm64 and x86_64.")
    run(sys.executable, "scripts/test-release-ssh.py", args.ssh_target, version)
    if clean_head() != head:
        raise ValueError("Checkout changed during the SSH test")
    publish(app, head, app_assets, False, f"Desktop packages for macOS and Linux. Required remote daemon: {daemon}.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
