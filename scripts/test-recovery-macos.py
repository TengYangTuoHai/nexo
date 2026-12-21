#!/usr/bin/env python3
"""Run native GUI recovery acceptance against isolated SQLite and fake Pi state."""
import json
import os
from pathlib import Path
import signal
import shlex
import sqlite3
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / "shots"


def run(*args, **kwargs):
    return subprocess.run(args, cwd=ROOT, check=True, **kwargs)


def main():
    SHOTS.mkdir(exist_ok=True)
    run("cargo", "build", "-p", "nexo-daemon")
    helper = str((ROOT / "target/debug/nexo-daemon").resolve())
    with tempfile.TemporaryDirectory(prefix="nexo-r3-qa-") as scratch:
        state = Path(scratch)
        run("cargo", "run", "--quiet", "-p", "nexo-daemon", "--example", "recovery-fixture", "--", str(state))
        delayed_helper = state / "delayed-daemon"
        delayed_helper.write_text(f'#!/bin/sh\nif [ "$1" = run ]; then sleep 2; fi\nexec {shlex.quote(helper)} "$@"\n')
        delayed_helper.chmod(0o755)
        env = dict(os.environ, NEXO_STATE_DIR=str(state), NEXO_HELPER_PATH=str(delayed_helper), NEXO_PORT="0")
        test_file = ROOT / ".nsh/recovery-native.test.tsx"
        test_file.write_text('import { test } from "nsh/test";\n'
                             'import { verifyRecovery } from "../scripts/recovery-macos";\n'
                             f'test("native recovery", () => verifyRecovery({json.dumps(str(ROOT / "App.tsx"))}), 120000);\n')
        started = time.time()
        with (SHOTS / "daemon-r3-native.log").open("w") as log:
            process = subprocess.Popen(["nsh", "test", str(test_file), "--target", "macos"],
                                       cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
            triggered = set()
            try:
                while process.poll() is None:
                    if time.time() - started > 240:
                        raise TimeoutError("native acceptance exceeded 240 seconds")
                    for stage, filename in [("daemon", "daemon-r3-04-crash-daemon.png"), ("pi", "daemon-r3-06-crash-pi.png")]:
                        shot = SHOTS / filename
                        if stage in triggered or not shot.exists() or shot.stat().st_mtime < started:
                            continue
                        if stage == "daemon":
                            pid = json.loads((state / "daemon.json").read_text())["pid"]
                        else:
                            pid = int((state / "workspace/.qa-pi.pid").read_text())
                            (state / "workspace/.dialog").unlink()
                        command = run("ps", "-p", str(pid), "-o", "command=", capture_output=True, text=True).stdout
                        if str(state) not in command:
                            raise RuntimeError(f"refusing to signal PID {pid} outside this test fixture")
                        os.kill(pid, signal.SIGKILL)
                        triggered.add(stage)
                        print(f"Killed isolated {stage} PID {pid}", flush=True)
                    time.sleep(0.1)
                if process.returncode:
                    raise RuntimeError(f"native acceptance failed; see {SHOTS / 'daemon-r3-native.log'}")
                if triggered != {"daemon", "pi"}:
                    raise RuntimeError("the native test did not reach both fault checkpoints")
                with sqlite3.connect(f"file:{state / 'store.db'}?mode=ro", uri=True) as db:
                    created = db.execute("SELECT project_id FROM threads WHERE id NOT LIKE 'qa-%'").fetchall()
                    selected_project = db.execute("SELECT project_id FROM threads WHERE id = 'qa-main'").fetchone()
                    if created != [selected_project]:
                        raise RuntimeError("the GUI-created thread did not retain the selected project")
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()
                test_file.unlink(missing_ok=True)
                with sqlite3.connect(f"file:{state / 'store.db'}?mode=ro", uri=True) as db:
                    evidence = {
                        "thread": db.execute("SELECT id, title, status FROM threads WHERE id = 'qa-main'").fetchall(),
                        "receipts": db.execute("SELECT method, state FROM command_receipts ORDER BY updated_at_ms DESC LIMIT 10").fetchall(),
                    }
                (SHOTS / "daemon-r3-state.json").write_text(json.dumps(evidence, indent=2))
                subprocess.run([helper, "stop", "--state-dir", str(state)], cwd=ROOT, capture_output=True)
        print(f"Native recovery passed; screenshots and log: {SHOTS}")


if __name__ == "__main__":
    main()
