#!/usr/bin/env python3
"""Missing-helper, offline settings and in-place recovery on the native host."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / "shots"


def main():
    SHOTS.mkdir(exist_ok=True)
    subprocess.run(["cargo", "build", "-p", "nexo-daemon"], cwd=ROOT, check=True)
    helper = ROOT / "target/debug/nexo-daemon"
    with tempfile.TemporaryDirectory(prefix="nexo-r3-qa-startup-") as scratch:
        state = Path(scratch)
        subprocess.run(["cargo", "run", "--quiet", "-p", "nexo-daemon", "--example",
                        "recovery-fixture", "--", str(state)], cwd=ROOT, check=True)
        missing = state / "nexo-daemon"
        env = dict(os.environ, NEXO_STATE_DIR=str(state), NEXO_HELPER_PATH=str(missing), NEXO_PORT="0")
        test_file = ROOT / f".nsh/startup-native-{os.getpid()}.test.tsx"
        test_file.write_text(
            'import { test } from "nsh/test";\n'
            'import { verifyStartup } from "../scripts/startup-macos";\n'
            f'test("startup recovery", () => verifyStartup({json.dumps(str(ROOT / "App.tsx"))}, '
            f'{json.dumps(str(state / "pi"))}), 90000);\n'
        )
        checkpoint = SHOTS / "startup-03-ready-to-repair.png"
        started = time.time()
        installed = False
        with (SHOTS / "startup-native.log").open("w") as log:
            process = subprocess.Popen(
                ["nsh", "test", str(test_file), "--target", "macos"],
                cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT,
            )
            try:
                while process.poll() is None:
                    if time.time() - started > 180:
                        raise TimeoutError("startup native acceptance exceeded 180 seconds")
                    if not installed and checkpoint.exists() and checkpoint.stat().st_mtime >= started:
                        # Atomic publication: retry cannot observe a partially copied binary.
                        staged = state / "helper.tmp"
                        shutil.copy2(helper, staged)
                        # A readable helper can lose execute bits in transit.
                        # Discovery must still reach the staging recovery path.
                        staged.chmod(0o644)
                        staged.rename(missing)
                        installed = True
                    time.sleep(0.05)
                if process.returncode or not installed:
                    raise RuntimeError(f"startup native acceptance failed: {SHOTS / 'startup-native.log'}")
                diagnostics = (state / "bootstrap.log").read_text()
                assert f"no helper binary; tried {missing}" in diagnostics
                assert f"NEXO_HELPER_PATH override: {missing}" in diagnostics
                assert f'helperPath="{state / "bin/nexo-daemon"}"' in diagnostics
                assert missing.stat().st_mode & 0o777 == 0o644
                assert (state / "bin/nexo-daemon").stat().st_mode & 0o777 == 0o700
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()
                test_file.unlink(missing_ok=True)
                if (state / "bootstrap.log").exists():
                    shutil.copyfile(state / "bootstrap.log", SHOTS / "startup-bootstrap.log")
                subprocess.run([str(helper), "stop", "--state-dir", str(state)],
                               cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
        print(f"PASS missing helper, offline settings, copy diagnostics and same-window recovery from a 0644 helper; {SHOTS}")

    # Existing read/save/refusal/clear behavior must still work after adding the
    # offline panel. A harmless executable resolves Pi; no thread is started.
    with tempfile.TemporaryDirectory(prefix="nexo-settings-qa-") as scratch:
        env = dict(os.environ, NEXO_STATE_DIR=scratch, NEXO_HELPER_PATH=str(helper),
                   NEXO_PORT="0", PI_BINARY="/usr/bin/true")
        with (SHOTS / "startup-settings.log").open("w") as log:
            try:
                subprocess.run(["nsh", "test", "settings-ui.test.tsx", "--target", "macos"],
                               cwd=ROOT, env=env, check=True, timeout=180,
                               stdout=log, stderr=subprocess.STDOUT)
            finally:
                subprocess.run([str(helper), "stop", "--state-dir", scratch],
                               cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
        print("PASS existing settings read, refusal, save and clear", flush=True)


if __name__ == "__main__":
    main()
