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
PLATFORMS = ("macos-arm64", "macos-x86_64", "linux-arm64", "linux-x86_64", "windows-x86_64")
# The Android APK is published beside the desktop archives. It is not one of
# `PLATFORMS`: `nsh update-manifest` only accepts the desktop self-update
# archives, and Android's entry is the APK URL passed with `--link android=`.
ANDROID_PLATFORM = "android-arm64-v8a"


def android_apk_name(version):
    # `nsh update-manifest` maps `<name>-<version>-android.apk` to the `"android"`
    # platform key with a verified `sha256` and `size`, which both NSH 0.11+
    # direct-APK self-updates and older 0.10.x Android installs read.
    return f"Nexo-{version}-android.apk"
# The tag a preview rebuilds on every push. It holds the channel's manifest and
# nothing else, so replacing it replaces two small files rather than four
# platforms' archives. `nsh.json`'s `updater.channels.preview` names it.
CHANNEL_TAG = "preview"
# `nsh/updater`'s name for a platform, which reads the OS and CPU the app runs on:
# the updater calls arm64 `aarch64`, and the manifest is keyed by its names.
UPDATER_PLATFORMS = {
    "macos-arm64": "macos-aarch64",
    "macos-x86_64": "macos-x86_64",
    "linux-arm64": "linux-aarch64",
    "linux-x86_64": "linux-x86_64",
    "windows-x86_64": "windows-x86_64",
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
        extension = "zip" if platform.startswith("windows") else "tar.gz"
        return f"nexo-daemon-{platform}.{extension}"
    extension = "tar.gz" if platform.startswith("linux") else "zip"
    return f"Nexo-{platform}.{extension}"


def updater_archive(platform, version):
    """What a running app downloads to replace itself: the app alone, named as
    `nsh update-manifest` reads it (`<name>-<version>-<os>-<arch>.<ext>`)."""
    extension = "zip" if platform.startswith("windows") else "tar.gz"
    return f"Nexo-{version}-{UPDATER_PLATFORMS[platform]}.{extension}"


def verified_pair(directory, name):
    archive = directory / name
    checksum = directory / (name + ".sha256")
    if checksum.read_text().split() != [digest(archive), name]:
        raise ValueError(f"Invalid checksum for {archive}")
    return [archive, checksum]


def build_platform(platform, directory, head, version, from_worktree=False):
    """One platform's archives, built on this machine unless its directory is
    already there.

    `from_worktree` packages the files as they are, not as `head` has them. A
    release leaves the two identical — `release.py` refuses a dirty tree — but a
    preview has to: its version is written into `nsh.json` and never committed, and
    a Linux build taken from the commit would carry the previous version while the
    macOS build carried the preview's, so the manifest could not name one version
    for both.
    """
    destination = directory / platform
    system, arch = platform.split("-")
    if not destination.exists():
        with tempfile.TemporaryDirectory(dir=directory, prefix=platform + ".") as scratch:
            artifacts = Path(scratch) / "out"
            if system == "macos":
                run("scripts/package-macos.sh", "--arch", arch, "-o", artifacts)
                run(sys.executable, "scripts/test-release-macos.py", artifacts / archive_name(platform, False))
            elif system == "windows":
                raise ValueError(
                    "windows-x86_64 is packaged on Windows: run scripts/package-windows.ps1 "
                    f"and place its archives in {destination}")
            elif from_worktree:
                # `package-linux-container.sh` takes a commit as its third argument
                # and packages that instead: without one it copies the working
                # tree, which is what a preview needs.
                run("scripts/package-linux-container.sh", arch, artifacts)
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


def build_android(directory, version):
    """One Android APK and its checksum, built on a machine with the Android SDK
    unless its directory is already there (the publish job receives it as an
    artifact)."""
    apk_name = android_apk_name(version)
    destination = directory / ANDROID_PLATFORM
    if not destination.exists():
        with tempfile.TemporaryDirectory(dir=directory, prefix="android.") as scratch:
            artifacts = Path(scratch) / "out"
            run("scripts/package-android.sh", "-o", str(artifacts))
            verified_pair(artifacts, apk_name)
            artifacts.rename(destination)
    return verified_pair(destination, apk_name)


def update_manifest(directory, version, key, archive_tag=None, android_apk=None):
    """Writes the release's update manifest from every platform's archives of
    `version` and the verified Android APK, then checks it offers every platform
    that was built.

    `archive_tag` is where the archives really live, when it is not `v<version>`'s
    own release: a preview publishes a channel manifest that points at the
    version-tagged release it came from, so a client downloading later gets the
    archive of the version the manifest names rather than whatever the channel
    holds by then.
    """
    archives = [directory / platform / updater_archive(platform, version) for platform in PLATFORMS]
    out = directory / "update"
    for archive in archives:
        if not archive.is_file():
            raise ValueError(f"no self-update archive at {archive}: every platform's archive is needed for latest.json")
    if android_apk is not None:
        if not android_apk.is_file():
            raise ValueError(f"no Android APK at {android_apk}: the verified APK is needed for latest.json")
        archives.append(android_apk)
    base_url = f"https://github.com/{REPO}/releases/download/{archive_tag or 'v' + version}"
    args = ["nsh", "update-manifest", *(str(archive) for archive in archives),
        # An asset's URL must name this release: `releases/latest/download/` moves
        # to the next one, and would break an update checked before it landed.
        "--base-url", base_url,
        "--key", str(key), "--out", str(out)]
    run(*args)
    manifest = json.loads((out / "latest.json").read_text())
    offered = {UPDATER_PLATFORMS[platform] for platform in PLATFORMS}
    expected = set(offered)
    if android_apk is not None:
        expected.add("android")
    if manifest["version"] != version:
        raise ValueError(f"latest.json offers {manifest['version']}, expected {version}")
    if set(manifest["platforms"]) != expected:
        raise ValueError(
            f"latest.json names {sorted(manifest['platforms'])}, expected {sorted(expected)}")
    if android_apk is not None:
        entry = manifest["platforms"]["android"]
        expected_url = f"{base_url}/{android_apk.name}"
        if entry.get("url") != expected_url:
            raise ValueError(f"latest.json's Android URL is {entry.get('url')!r}, expected {expected_url!r}")
        if not entry.get("sha256"):
            raise ValueError("latest.json's Android entry has no sha256")
        if not entry.get("size"):
            raise ValueError("latest.json's Android entry has no size")
    signature = out / "latest.json.sig"
    if not signature.read_text().strip():
        raise ValueError("latest.json has no signature")
    return [out / "latest.json", signature]


def daemon_release_tag(daemon_version):
    """The release an app fetches for a daemon version.

    A client downloads `daemon-v<version>` where the version is the daemon's own
    protocol identity embedded in the app, never the app's release version. Both
    release paths tag by this version; previews share the release until the
    daemon version changes.
    """
    return "daemon-v" + daemon_version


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


def publish(tag, head, paths, daemon, notes, looks=None):
    """Uploads `paths` to `tag` and publishes it.

    Every archive is published with a `.sha256` beside it, so each one is
    downloaded again and verified as a pair. The channel release carries the
    manifest and its signature and no checksum of either — the manifest's own
    signature covers them — and which assets those are is read off `paths`
    rather than passed in: a caller that forgot to name them published a channel
    nobody could read, and failed afterwards, at the end of the release.

    `looks` says how a channel's release is published instead of how a version's is:
    `{"prerelease": True}` for a preview, whose tag only carries the last one. A
    normal release is "latest" on GitHub Releases and a preview must never be, or
    the app's own feed would point at it for everybody.
    """
    looks = looks or {}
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
    described = {path.name.removesuffix(".sha256") for path in paths
                 if path.suffix == ".sha256"}
    with tempfile.TemporaryDirectory(dir=paths[0].parent) as scratch:
        run("gh", "release", "download", tag, "-R", REPO, "--dir", scratch)
        for path in paths:
            fetched = Path(scratch) / path.name
            if assets[path.name] != "sha256:" + digest(fetched):
                raise ValueError(f"Download differs from GitHub digest for {path.name}")
            if path.suffix != ".sha256" and path.name in described:
                verified_pair(Path(scratch), path.name)
    if info["isDraft"]:
        flags = ["--draft=false"]
        if looks.get("prerelease"):
            flags.append("--prerelease")
        # A channel's release must never become GitHub's "latest": the app's own
        # `releases/latest/download/` feed would then serve a preview to everybody.
        flags.append("--latest=" + str(looks.get("latest", not daemon)).lower())
        run("gh", "release", "edit", tag, "-R", REPO, *flags)
        if release_commit(tag) != head:
            raise ValueError(f"Published {tag} points at another commit")


def republish(tag, head, paths, notes):
    """Replaces a channel's release with this build's: its tag moves, so the assets
    cannot be attached to the release that already has them.

    The order leaves no window a client can see as a wrong answer: the old release
    is deleted with its tag, then the new one is published under the same tag. A
    client checking in between finds no release at that address, which its check
    reports as a failure and retries on the next launch — worse than a stale
    preview, better than a manifest from one commit pointing at another's archives.
    """
    info = release_info(tag)
    if info is not None:
        # A draft of this very build is a leftover from a run that stopped part
        # way through, and `publish` resumes its uploads. A draft naming another
        # commit is a leftover of a run that failed before it could replace the
        # channel: it holds a manifest pointing at archives this build did not
        # make, which `publish` refuses to mix, so leaving it would fail every
        # later run the same way. It is deleted instead — without `--cleanup-tag`,
        # which a draft has none of: its tag appears when it is published.
        if info["isDraft"] and info["targetCommitish"] == head:
            return publish(tag, head, paths, False, notes,
                           looks={"prerelease": True, "latest": False})
        cleanup = () if info["isDraft"] else ("--cleanup-tag",)
        run("gh", "release", "delete", tag, "-R", REPO, "--yes", *cleanup)
    run("gh", "release", "create", tag, "-R", REPO, "--target", head, "--draft",
        "--title", f"Nexo {tag}", "--notes", notes)
    publish(tag, head, paths, False, notes, looks={"prerelease": True, "latest": False})


def clean_head():
    if output("git", "status", "--porcelain"):
        raise ValueError("Commit the release sources before building")
    return output("git", "rev-parse", "HEAD")


def unchanged_since(head):
    """Whether nothing but the preview version changed while a build ran.

    A release checks `clean_head`, which a preview cannot: the version has to be in
    `nsh.json` for `nsh update-manifest` to read it, and that write is what makes the
    tree dirty. Everything else being clean is still worth checking — a build that
    compiled a different file than the one the tag names is the failure the release
    path's check exists for.
    """
    changed = output("git", "status", "--porcelain")
    unexpected = [line for line in changed.splitlines() if not line.endswith("nsh.json")]
    if unexpected or output("git", "rev-parse", "HEAD") != head:
        raise ValueError(f"Checkout changed during the build: {unexpected or 'HEAD moved'}")


def publish_preview(head, app_version, daemon_version, update_key, ssh_target):
    """Publishes this commit as the preview channel: an app release under its own
    version, a daemon release under the daemon's version, and a `preview` release
    whose manifest points at them.

    The app release `v<app_version>` is immutable — the manifest names archives
    that stay exactly the bytes they were — and `preview` is replaced on every
    push, holding only the manifest and its signature, so the window in which a
    client can read a half-replaced channel is the time it takes to upload two
    small files. The daemon release is `daemon-v<daemon_version>`, the tag a
    connecting app downloads from GitHub for a remote host on another platform:
    it is shared by every preview of the same daemon version and reused unchanged
    when the daemon sources and version did not move, so a preview never locks a
    remote machine out of the release it asks for.

    `app_version` arrives here already rewritten to `<release>-preview.<n>` by
    `scripts/preview-version.py`, which the workflow runs before this one: it writes
    the number into `nsh.json` in this checkout, because that is where
    `nsh update-manifest` reads it, and leaves it uncommitted — the number names a
    build, not the commit, and every runner has to agree on it before this job
    produces the manifest.
    """
    app = "v" + app_version
    daemon = daemon_release_tag(daemon_version)
    directory = ROOT / "dist/releases" / head
    directory.mkdir(parents=True, exist_ok=True)
    lock = (directory.parent / "release.lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    built = [build_platform(platform, directory, head, app_version, from_worktree=True)
             for platform in PLATFORMS]
    android_assets = build_android(directory, app_version)
    unchanged_since(head)
    update_assets = update_manifest(
        directory, app_version, update_key, archive_tag=app, android_apk=android_assets[0])
    daemon_assets = [path for pair, _ in built for path in pair]
    app_assets = [path for _, pair in built for path in pair] + android_assets + update_assets
    notes = (f"Preview of {app_version}, built from {head}. macOS, Linux and Windows, arm64 and x86_64; "
             f"Android APK. Required remote daemon: {daemon}.")
    # A failed earlier preview can leave a draft under this shared daemon tag; a
    # draft has no git tag, so replace it at another commit instead of blocking
    # every later preview of the same daemon version. A draft at this commit is
    # resumed by `publish`.
    existing = release_info(daemon)
    if existing is not None and existing["isDraft"] and existing["targetCommitish"] != head:
        run("gh", "release", "delete", daemon, "-R", REPO, "--yes")
    publish(daemon, head, daemon_assets, True, notes,
            looks={"prerelease": True})
    run(sys.executable, "scripts/test-release-ssh.py", ssh_target, daemon_version)
    unchanged_since(head)
    publish(app, head, app_assets, False, notes,
            looks={"prerelease": True, "latest": False})
    # The channel release last: it is what clients read, so it must point at
    # archives that are already published and verified.
    republish(CHANNEL_TAG, head, update_assets,
              f"The {CHANNEL_TAG} channel: what `checkForUpdate` with that channel reads. "
              f"Points at {app}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ssh-target", required=True, help="Linux SSH host for the isolated cold-install test")
    parser.add_argument("--preview", action="store_true",
                        help="Publish this commit as the preview channel: the app archives "
                             "under v<version>, the daemon archives under "
                             "daemon-v<daemon version>, and the manifest under the channel's tag")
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
    head = output("git", "rev-parse", "HEAD")
    if release_commit(head) != head:
        raise ValueError("Push the release commit before building")
    release_version = json.loads(Path("nsh.json").read_text())["version"]
    version = tomllib.loads(Path("crates/nexo-daemon/Cargo.toml").read_text())["package"]["version"]
    if args.preview:
        # A preview publishes the app archives under this preview version's own tag
        # and the channel's manifest under one that always names the newest; the
        # daemon archives go under the daemon's own version tag, shared with other
        # previews and with releases. The checkout carries the version in `nsh.json`,
        # written by `scripts/preview-version.py` on the branch this runs on, so it
        # is deliberately not clean here.
        return publish_preview(head, release_version, version, update_key, args.ssh_target)
    if output("git", "status", "--porcelain"):
        raise ValueError("Commit the release sources before building")
    app = "v" + release_version
    daemon = daemon_release_tag(version)
    check_source(app, head, False)
    check_source(daemon, head, True)
    directory = ROOT / "dist/releases" / head
    directory.mkdir(parents=True, exist_ok=True)
    lock = (directory.parent / "release.lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    built = [build_platform(platform, directory, head, release_version) for platform in PLATFORMS]
    android_assets = build_android(directory, release_version)
    if clean_head() != head:
        raise ValueError("Checkout changed during the build")
    update_assets = update_manifest(
        directory, release_version, update_key, android_apk=android_assets[0])
    daemon_assets = [path for pair, _ in built for path in pair]
    app_assets = [path for _, pair in built for path in pair] + android_assets + update_assets
    publish(daemon, head, daemon_assets, True, f"SSH daemon required by Nexo {app}. macOS, Linux and Windows, arm64 and x86_64.")
    run(sys.executable, "scripts/test-release-ssh.py", args.ssh_target, version)
    if clean_head() != head:
        raise ValueError("Checkout changed during the SSH test")
    publish(app, head, app_assets, False,
            f"Desktop packages for macOS, Linux and Windows, the Android APK, and the manifest Nexo updates itself from. "
            f"Required remote daemon: {daemon}.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
