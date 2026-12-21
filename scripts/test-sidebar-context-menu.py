#!/usr/bin/env python3
"""Exercise sidebar context menus with an isolated daemon and real macOS windows."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent.parent


def main():
    shots = ROOT / "shots"
    shots.mkdir(exist_ok=True)
    subprocess.run(["cargo", "build", "-p", "nexo-daemon"], cwd=ROOT, check=True)
    helper = ROOT / "target/debug/nexo-daemon"
    entry = ROOT / ".nsh/sidebar-context-menu.test.tsx"
    try:
        for native in (False, True):
            mode = "macos" if native else "headless"
            (shots / f"thread-context-{mode}-state.json").unlink(missing_ok=True)
            if native:
                for name in ("01-background-target", "02-rename", "03-pinned", "04-archived", "05-delete"):
                    (shots / f"thread-context-{name}.png").unlink(missing_ok=True)
            with tempfile.TemporaryDirectory(prefix="nexo-r3-qa-context-") as temporary:
                state = Path(temporary).resolve()
                subprocess.run(["cargo", "run", "--quiet", "-p", "nexo-daemon", "--example",
                                "recovery-fixture", "--", str(state), "--sidebar-context-menu"],
                               cwd=ROOT, check=True)
                workspace = state / "workspace"
                (workspace / ".dialog").unlink()
                entry.write_text(
                    'import { test } from "nsh/test";\n'
                    'import { verifySidebarContextMenu } from "../scripts/sidebar-context-menu";\n'
                    'test("sidebar thread context menu acceptance", () => verifySidebarContextMenu('
                    f'{json.dumps(str(ROOT / "App.tsx"))}, {json.dumps(str(workspace))}, '
                    f'{json.dumps(str(state / "Thread checkout"))}, {str(native).lower()}), 240000);\n'
                )
                env = dict(os.environ, NEXO_STATE_DIR=str(state), NEXO_HELPER_PATH=str(helper), NEXO_PORT="0")
                try:
                    with (shots / f"thread-context-{mode}.log").open("w") as log:
                        subprocess.run(["nsh", "test", str(entry), *(["--target", "macos"] if native else [])],
                                       cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT,
                                       check=True, timeout=270)
                    with sqlite3.connect(f"file:{state / 'store.db'}?mode=ro", uri=True) as db:
                        row = db.execute("SELECT title, pinned_at_ms, settled_at_ms FROM threads WHERE id = 'qa-001'").fetchone()
                        assert row[0] == "Sidebar synchronized title", row
                        assert row[1] is None and row[2] is not None, row
                        assert db.execute("SELECT count(*) FROM threads").fetchone()[0] == 206
                        assert db.execute("SELECT count(*) FROM runs").fetchone()[0] == 0, "a rename shortcut sent the composer draft"
                        (shots / f"thread-context-{mode}-state.json").write_text(json.dumps({
                            "title": row[0], "pinnedAtMs": row[1], "settledAtMs": row[2],
                            "threadCount": 206, "runCount": 0,
                        }, indent=2))
                    print(f"Sidebar context-menu acceptance passed ({mode}).")
                finally:
                    subprocess.run([str(helper), "stop", "--state-dir", str(state)], cwd=ROOT, capture_output=True)
    finally:
        entry.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
