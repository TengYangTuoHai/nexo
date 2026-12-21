#!/usr/bin/env python3
"""Launch an extracted Linux release in Xvfb with isolated daemon state."""
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time


def main():
    archive = Path(sys.argv[1]).resolve()
    with tempfile.TemporaryDirectory(prefix="nexo-linux-release-") as scratch:
        root = Path(scratch)
        with tarfile.open(archive, "r:gz") as tar:
            tar.extractall(root, filter="data")
        app = root / "Nexo"
        helper = app / "nexo-daemon"
        state = root / "state"
        state.mkdir()
        env = dict(os.environ, NEXO_STATE_DIR=str(state), NEXO_HELPER_PATH="", NEXO_PORT="0", PI_BINARY="/usr/bin/true")
        log = root / "app.log"
        with log.open("wb") as output:
            process = subprocess.Popen(["xvfb-run", "-a", str(app / "Nexo")], cwd=root,
                                       env=env, stdout=output, stderr=subprocess.STDOUT,
                                       start_new_session=True)
            try:
                deadline = time.monotonic() + 45
                while time.monotonic() < deadline:
                    if process.poll() is not None:
                        raise RuntimeError(f"GUI exited before daemon readiness: {log.read_text(errors='replace')}")
                    probe = subprocess.run([str(helper), "probe", "--state-dir", str(state)],
                                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
                    if probe.returncode == 0:
                        break
                    time.sleep(0.2)
                else:
                    raise RuntimeError(f"GUI did not start its bundled daemon: {log.read_text(errors='replace')}")
                # A live helper alone is insufficient: the GUI must connect and
                # complete a command through the packaged runtime's network grant.
                deadline = time.monotonic() + 45
                while time.monotonic() < deadline:
                    if process.poll() is not None:
                        raise RuntimeError(f"GUI exited before connecting: {log.read_text(errors='replace')}")
                    try:
                        with sqlite3.connect(f"file:{state / 'store.db'}?mode=ro", uri=True) as db:
                            connected = db.execute(
                                "SELECT COUNT(*) FROM command_receipts "
                                "WHERE method = 'projects.register' AND state = 'completed'"
                            ).fetchone()[0] > 0
                    except sqlite3.Error:
                        connected = False
                    if connected:
                        break
                    time.sleep(0.2)
                else:
                    raise RuntimeError(f"GUI did not connect to its daemon: {log.read_text(errors='replace')}")
                print("PASS extracted Linux GUI started and connected to its bundled daemon under Xvfb", flush=True)
            finally:
                subprocess.run([str(helper), "stop", "--state-dir", str(state)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                try:
                    os.killpg(process.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait()


if __name__ == "__main__":
    main()
