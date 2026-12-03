"""Build and publish the desktop app and its required SSH daemon from one commit."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import tomllib


ROOT = Path(__file__).resolve().parents[1]
REPO = "TengYangTuoHai/nexo"
PLATFORMS = ("macos-arm64", "macos-x86_64", "linux-arm64", "linux-x86_64")
# `nsh/updater`'s name for a platform, which reads the OS and CPU the app runs on:
# the updater calls arm64 `aarch64`, and the manifest is keyed by its names.
UPDATER_PLATFORMS = {
    "macos-arm64": "macos-aarch64",
    "macos-x86_64": "macos-x86_64",
    "linux-arm64": "linux-aarch64",
    "linux-x86_64": "linux-x86_64",
}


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


def updater_archive(platform, version):
    """What a running app downloads to replace itself: the app alone, named as
    `nsh update-manifest` reads it (`<name>-<version>-<os>-<arch>.tar.gz`)."""
    return f"Nexo-{version}-{UPDATER_PLATFORMS[platform]}.tar.gz"


def verified_pair(directory, name):
    archive = directory / name
    checksum = directory / (name + ".sha256")
    if checksum.read_text().split() != [digest(archive), name]:
        raise ValueError(f"Invalid checksum for {archive}")
    return [archive, checksum]


def build_platform(platform, directory, head, version):
    destination = directory / platform
    system, arch = platform.split("-")
    if not destination.exists():
        with tempfile.TemporaryDirectory(dir=directory, prefix=platform + ".") as scratch:
            artifacts = Path(scratch) / "out"
            if system == "macos":
                run("scripts/package-macos.sh", "--arch", arch, "-o", artifacts)
                run(sys.executable, "scripts/test-release-macos.py", artifacts / archive_name(platform, False))
            else:
                run("scripts/package-linux-container.sh", arch, artifacts, head)
            for daemon in (True, False):
                verified_pair(artifacts, archive_name(platform, daemon))
            verified_pair(artifacts, updater_archive(platform, version))
            artifacts.rename(destination)
    daemon = verified_pair(destination, archive_name(platform, True))
    app = verified_pair(destination, archive_name(platform, False))
    # The self-update archive ships with the app it updates, so a window's next
    # release is the one it can already install.
    return daemon, app + verified_pair(destination, updater_archive(platform, version))


def update_manifest(directory, version, key):
    """Writes the release's update manifest from the four platforms' archives of
    `version`, then checks it offers every platform that was built."""
    archives = [directory / platform / updater_archive(platform, version) for platform in PLATFORMS]
    out = directory / "update"
    run("nsh", "update-manifest", *(str(archive) for archive in archives),
        # An asset's URL must name this release: `releases/latest/download/` moves
        # to the next one, and would break an update checked before it landed.
        "--base-url", f"https://github.com/{REPO}/releases/download/v{version}",
        "--key", str(key), "--out", str(out))
    manifest = json.loads((out / "latest.json").read_text())
    offered = {UPDATER_PLATFORMS[platform] for platform in PLATFORMS}
    if manifest["version"] != version:
        raise ValueError(f"latest.json offers {manifest['version']}, expected {version}")
    if set(manifest["platforms"]) != offered:
        raise ValueError(
            f"latest.json names {sorted(manifest['platforms'])}, expected {sorted(offered)}")
    signature = out / "latest.json.sig"
    if not signature.read_text().strip():
        raise ValueError("latest.json has no signature")
    return [out / "latest.json", signature]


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


def publish(tag, head, paths, daemon, notes, standalone=frozenset()):
    """Uploads `paths` to `tag` and publishes it. `standalone` names the assets no
    `.sha256` file describes (the update manifest and its signature, which the
    manifest's own signature covers)."""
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
            if path.suffix != ".sha256" and path.name not in standalone:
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
    parser.add_argument("--update-key", default=str(ROOT / "keys/update.secret"),
                        help="The update manifest's signing key (`nsh keygen keys/update`); "
                             "nsh.json's updater.publicKey is its pair")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.@-]*", args.ssh_target):
        parser.error("Use an SSH host name or user@host")
    update_key = Path(args.update_key)
    if not update_key.is_file():
        raise ValueError(
            f"{update_key} is missing: run `nsh keygen {update_key.with_suffix('')}` once and keep the "
            ".secret offline; nsh.json's updater.publicKey is its .pub")
    os.chdir(ROOT)
    head = clean_head()
    if release_commit(head) != head:
        raise ValueError("Push the release commit before building")
    release_version = json.loads(Path("nsh.json").read_text())["version"]
    app = "v" + release_version
    version = tomllib.loads(Path("crates/nexo-daemon/Cargo.toml").read_text())["package"]["version"]
    daemon = "daemon-v" + version
    check_source(app, head, False)
    check_source(daemon, head, True)
    directory = ROOT / "dist/releases" / head
    directory.mkdir(parents=True, exist_ok=True)
    lock = (directory.parent / "release.lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    built = [build_platform(platform, directory, head, release_version) for platform in PLATFORMS]
    if clean_head() != head:
        raise ValueError("Checkout changed during the build")
    update_assets = update_manifest(directory, release_version, update_key)
    daemon_assets = [path for pair, _ in built for path in pair]
    app_assets = [path for _, pair in built for path in pair] + update_assets
    publish(daemon, head, daemon_assets, True, f"SSH daemon required by Nexo {app}. macOS and Linux, arm64 and x86_64.")
    run(sys.executable, "scripts/test-release-ssh.py", args.ssh_target, version)
    if clean_head() != head:
        raise ValueError("Checkout changed during the SSH test")
    publish(app, head, app_assets, False,
            f"Desktop packages for macOS and Linux, and the manifest Nexo updates itself from. "
            f"Required remote daemon: {daemon}.",
            standalone={path.name for path in update_assets})


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
