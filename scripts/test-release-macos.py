#!/usr/bin/env python3
"""Exercise a relocated release bundle, with isolated state and a fake Pi."""
import json
import os
from pathlib import Path
import platform
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parent.parent


def wait_for(predicate):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        try:
            value = predicate()
        except sqlite3.OperationalError as error:
            if error.sqlite_errorcode not in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED) and not (
                error.sqlite_errorcode & 0xff == sqlite3.SQLITE_IOERR
            ):
                raise
            value = None
        if value:
            return value
        time.sleep(0.1)
    raise TimeoutError("release acceptance checkpoint did not arrive")


def main():
    source = Path(sys.argv[1] if len(sys.argv) > 1 else f"dist/Nexo-macos-{platform.machine()}.zip").resolve()
    assert source.exists(), "build with make package first"
    if source.is_dir():
        assert (source / "Contents/Resources/nexo-daemon").is_file(), "incomplete bundle: build with make package"
    with tempfile.TemporaryDirectory(prefix="nexo-r3-qa-release-") as scratch:
        state = Path(scratch)
        bundle = state / "Moved App/Nexo.app"
        if source.suffix == ".zip":
            subprocess.run(["ditto", "-x", "-k", str(source), str(bundle.parent)], check=True)
        else:
            shutil.copytree(source, bundle)
        helper = bundle / "Contents/Resources/nexo-daemon"
        assert helper.is_file() and os.access(helper, os.X_OK), "release has no executable helper"
        subprocess.run(["codesign", "--verify", "--strict", str(bundle)], check=True)
        subprocess.run(["codesign", "--verify", "--strict", str(helper)], check=True)
        subprocess.run(["cargo", "run", "--quiet", "-p", "nexo-daemon", "--example",
                        "recovery-fixture", "--", str(state)], cwd=ROOT, check=True)
        executable = bundle / "Contents/MacOS/Nexo"
        env = {key: os.environ[key] for key in ("HOME", "USER", "TMPDIR") if key in os.environ}
        env.update(NEXO_STATE_DIR=str(state), NEXO_PORT="0", PATH="/usr/bin:/bin:/usr/sbin:/sbin")
        app = None
        test_file = ROOT / ".nsh/release-turn.test.tsx"
        log_path = ROOT / "shots/daemon-r3-release.log"
        log_path.parent.mkdir(exist_ok=True)
        launch_log = state / "launchservices.log"

        def receipts():
            with sqlite3.connect(f"file:{state / 'store.db'}?mode=ro", uri=True) as db:
                return db.execute("SELECT COUNT(*) FROM command_receipts WHERE method = 'projects.register' AND state = 'completed'").fetchone()[0]

        def descriptor():
            path = state / "daemon.json"
            return json.loads(path.read_text()) if path.exists() else None

        def root_project():
            with sqlite3.connect(f"file:{state / 'store.db'}?mode=ro", uri=True) as db:
                return db.execute("SELECT COUNT(*) FROM projects WHERE path = '/'").fetchone()[0]

        def launch_count():
            # A window that starts the daemon logs `launch`, one that finds it
            # already live logs `reuse`, and each window makes at least one of the
            # two. A window opened by LaunchServices carries no checkout, so it
            # registers no project and leaves no receipt — these lines are what
            # prove it started.
            path = state / "bootstrap.log"
            if not path.exists():
                return 0
            return sum(1 for line in path.read_text().splitlines()
                       if " launch daemon=" in line or " reuse daemon=" in line)

        def bundle_pids():
            listing = subprocess.check_output(["ps", "-axo", "pid=,comm="], text=True)
            return [int(parts[0]) for line in listing.splitlines()
                    if len(parts := line.strip().split(None, 1)) == 2
                    and parts[1].endswith("/Moved App/Nexo.app/Contents/MacOS/Nexo")
                    and Path(parts[1]).resolve() == executable.resolve()]

        def launch_app(log):
            # Exercise LaunchServices, as Finder does, instead of only exec'ing
            # Contents/MacOS/Nexo. --env applies to this instance, never launchd.
            return subprocess.Popen(
                ["open", "-n", "-W", "--env", f"NEXO_STATE_DIR={state}",
                 "--env", "NEXO_PORT=0",
                 "--env", "NEXO_HELPER_PATH=", "--env", f"PATH={env['PATH']}",
                 "--stdout", str(launch_log), "--stderr", str(launch_log), str(bundle)],
                cwd=state / "workspace", env=env, stdout=log, stderr=subprocess.STDOUT)

        def close_app():
            # `open -W` is a waiter, not the application. Only signal the app
            # whose executable lives in this test's unique extracted bundle.
            for pid in bundle_pids():
                try:
                    os.kill(pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
            if app is not None and app.poll() is None:
                try:
                    app.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    for pid in bundle_pids():
                        try:
                            os.kill(pid, signal.SIGKILL)
                        except ProcessLookupError:
                            pass
                    app.kill()
                    app.wait()

        with log_path.open("w") as log:
            try:
                before_launch = launch_count()
                app = launch_app(log)
                wait_for(lambda: launch_count() > before_launch)
                assert len(bundle_pids()) == 1, "LaunchServices must launch the extracted test app"
                original = descriptor()
                assert original is not None
                test_file.write_text(
                    'import { test, expect } from "nsh/test";\n'
                    'import { Bootstrap } from "nexo/native";\n'
                    'import { DaemonClient, ticketFromBootstrap } from "../src/daemonClient";\n'
                    'import { DaemonCommands } from "../src/daemonCommands";\n'
                    'test("release runtime", async () => {\n'
                    '  const bootstrap = new Bootstrap();\n'
                    '  expect(JSON.parse(bootstrap.paths()).stateDir.includes("nexo-r3-qa-release-")).toBe(true);\n'
                    '  const client = new DaemonClient({ ticket: () => ticketFromBootstrap(bootstrap) });\n'
                    '  try { await client.start(); await new DaemonCommands(client).send("qa-main", "Bundle lifecycle"); }\n'
                    '  finally { await client.stop(); }\n'
                    '});\n'
                )
                subprocess.run(["scripts/test.sh", str(test_file)], cwd=ROOT, check=True,
                               env=dict(os.environ, NEXO_STATE_DIR=str(state), NEXO_HELPER_PATH=str(helper)),
                               stdout=log, stderr=subprocess.STDOUT)
                # The window was opened at the filesystem root, which is no checkout.
                # It must not turn "/" into a project the person never chose.
                assert root_project() == 0, "a window opened at / must not register a project"
                pi_file = state / "workspace/.qa-turn-pi.pid"
                wait_for(pi_file.exists)
                pi_pid = int(pi_file.read_text())
                close_app()
                os.kill(original["pid"], 0)
                os.kill(pi_pid, 0)
                assert descriptor()["daemonInstanceId"] == original["daemonInstanceId"]
                print("PASS extracted ZIP via LaunchServices, minimal PATH, GUI starts bundled helper, daemon/Pi survive GUI exit", flush=True)

                before_reopen = launch_count()
                app = launch_app(log)
                wait_for(lambda: launch_count() > before_reopen)
                assert descriptor()["daemonInstanceId"] == original["daemonInstanceId"]
                assert int(pi_file.read_text()) == pi_pid
                os.kill(pi_pid, 0)
                (state / "daemon.json").unlink()
                wait_for(descriptor)
                assert descriptor()["daemonInstanceId"] == original["daemonInstanceId"]
                print("PASS reopen preserves runtime; lost descriptor is republished", flush=True)

                request = urllib.request.Request(
                    f"http://{original['endpoint']}/api/auth/websocket-ticket", data=b"",
                    headers={"Authorization": "Bearer invalid-test-token"}, method="POST")
                try:
                    urllib.request.urlopen(request, timeout=3)
                    raise AssertionError("invalid token accepted")
                except urllib.error.HTTPError as error:
                    assert error.code in (401, 403)
                print("PASS stale credential refused", flush=True)
                close_app()
                subprocess.run([str(helper), "stop", "--state-dir", str(state)], check=True,
                               stdout=log, stderr=subprocess.STDOUT)
                wait_for(lambda: not (state / "daemon.json").exists())
                (state / "daemon.json").write_text(json.dumps(original))
                elsewhere = state / "Different working directory"
                elsewhere.mkdir()
                before = receipts()
                app = subprocess.Popen([str(executable)], cwd=elsewhere, env=env,
                                       stdout=log, stderr=subprocess.STDOUT)
                wait_for(lambda: receipts() > before)
                assert descriptor()["daemonInstanceId"] != original["daemonInstanceId"]
                assert descriptor()["storeId"] == original["storeId"]
                print("PASS stale descriptor, cold restart and different working directory preserve store", flush=True)

                close_app()
                subprocess.run([str(helper), "stop", "--state-dir", str(state)], check=True,
                               stdout=log, stderr=subprocess.STDOUT)
                wait_for(lambda: not (state / "daemon.json").exists())
                helper.chmod(0o644)
                before_staged = launch_count()
                app = launch_app(log)
                wait_for(lambda: launch_count() > before_staged)
                staged_helper = state / "bin/nexo-daemon"
                assert staged_helper.is_file() and staged_helper.stat().st_mode & 0o777 == 0o700
                assert staged_helper.read_bytes() == helper.read_bytes()
                assert helper.stat().st_mode & 0o777 == 0o644, "bootstrap must not chmod the signed bundle"
                subprocess.run(["codesign", "--verify", "--strict", str(bundle)], check=True)
                subprocess.run(["codesign", "--verify", "--strict", str(staged_helper)], check=True)
                assert f'helperPath="{staged_helper}"' in (state / "bootstrap.log").read_text()
                print("PASS LaunchServices cold start with 0644 helper, staged executable and source bundle signatures intact", flush=True)
            finally:
                close_app()
                test_file.unlink(missing_ok=True)
                for filename in ("bootstrap.log", "daemon.log"):
                    evidence = state / filename if filename == "bootstrap.log" else state / "logs" / filename
                    if evidence.exists():
                        shutil.copyfile(evidence, ROOT / "shots" / f"daemon-r3-release-{filename}")
                if launch_log.exists():
                    shutil.copyfile(launch_log, ROOT / "shots/daemon-r3-release-launchservices.log")
                # Restore only the disposable fixture before invoking its CLI.
                helper.chmod(0o755)
                subprocess.run([str(helper), "stop", "--state-dir", str(state)],
                               stdout=log, stderr=subprocess.STDOUT)
        print(f"Release lifecycle passed; log: {log_path}")


if __name__ == "__main__":
    main()
