#!/usr/bin/env python3
"""Exercise sidebar actions in real macOS windows, isolated from personal state."""
import json
import os
import plistlib
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parent.parent


def screen_is_locked():
    root = plistlib.loads(subprocess.check_output(["ioreg", "-a", "-n", "Root", "-d", "1"]))
    nodes = [root] if isinstance(root, dict) else root
    return any(session.get("CGSSessionScreenIsLocked", False)
               for node in nodes for session in node.get("IOConsoleUsers", []))


def host_descendant(parent_pid):
    rows = [line.split(None, 2) for line in subprocess.check_output(
        ["ps", "-axo", "pid,ppid,args"], text=True).splitlines()[1:]]
    descendants = {parent_pid}
    for _ in range(6):
        descendants.update(int(row[0]) for row in rows if int(row[1]) in descendants)
    return next((int(row[0]) for row in rows if int(row[0]) in descendants
                 and len(row) == 3 and row[2].split()[0].endswith("/nsh-app-nexo-nsh-macos-host")), None)


def drive_folder_dialogs(process, folder, shots, done, evidence, errors):
    actions = ["cancel", "select", "select"]
    deadline = time.monotonic() + 180
    try:
        while not done.is_set() and actions and time.monotonic() < deadline:
            pid = host_descendant(process.pid)
            if pid is not None:
                query = (f'tell application "System Events" to tell (first process whose unix id is {pid})\n'
                         'set frontmost to true\n'
                         'repeat with candidateWindow in windows\n'
                         'if exists sheet 1 of candidateWindow then return true\n'
                         'end repeat\nreturn false\nend tell')
                panel = subprocess.run(["osascript", "-e", query], capture_output=True, text=True, timeout=5)
                with (shots / "sidebar-dialog-driver.log").open("a") as log:
                    log.write(f"pid={pid}: {panel.stdout.strip()} {panel.stderr.strip()}\n")
                if panel.returncode == 0 and panel.stdout.strip() == "true":
                    action = actions.pop(0)
                    answer = subprocess.run(["osascript", str(ROOT / "scripts/sidebar-folder-dialog.applescript"),
                                             str(pid), action, str(folder)], capture_output=True, text=True, timeout=10)
                    if answer.returncode != 0:
                        raise RuntimeError(answer.stderr)
                    evidence.append({"action": action, "pid": pid, "result": answer.stdout.strip()})
                    done.wait(0.4)
            done.wait(0.2)
        if actions and not done.is_set():
            raise RuntimeError(f"Native chooser actions did not finish: {actions}")
    except Exception as error:
        errors.append(str(error))


def main():
    shots = ROOT / "shots"
    shots.mkdir(exist_ok=True)
    subprocess.run(["cargo", "build", "-p", "nexo-daemon"], cwd=ROOT, check=True)
    helper = ROOT / "target/debug/nexo-daemon"
    with tempfile.TemporaryDirectory(prefix="nexo-r3-qa-sidebar-") as temporary:
        state = Path(temporary).resolve()
        subprocess.run(["cargo", "run", "--quiet", "-p", "nexo-daemon", "--example",
                        "recovery-fixture", "--", str(state)], cwd=ROOT, check=True)
        (state / "workspace/.dialog").unlink()
        folder = state / "Sidebar project"
        folder.mkdir()
        test_file = ROOT / ".nsh/sidebar-native.test.tsx"
        test_file.write_text(
            'import { test } from "nsh/test";\n'
            'import { verifySidebar } from "../scripts/sidebar-macos";\n'
            f'test("sidebar acceptance", () => verifySidebar({json.dumps(str(ROOT / "App.tsx"))},'
            f' {json.dumps(str(folder))}), 180000);\n'
        )
        error_test_file = ROOT / ".nsh/sidebar-chooser-error.test.tsx"
        error_test_file.write_text(
            'import { test } from "nsh/test";\n'
            'import { verifyFolderChooserUnavailable } from "../scripts/sidebar-macos";\n'
            f'test("folder chooser refusal preserves the draft and allows retry", () => verifyFolderChooserUnavailable({json.dumps(str(ROOT / "App.tsx"))}), 45000);\n'
        )
        menu_test_file = ROOT / ".nsh/sidebar-source-menu.test.tsx"
        menu_test_file.write_text(
            'import { test } from "nsh/test";\n'
            'import { verifyProjectSourceMenu } from "../scripts/sidebar-macos";\n'
            f'test("project Sources menu", () => verifyProjectSourceMenu({json.dumps(str(ROOT / "App.tsx"))}), 60000);\n'
        )
        env = dict(os.environ, NEXO_STATE_DIR=str(state), NEXO_HELPER_PATH=str(helper), NEXO_PORT="0")
        done = threading.Event()
        chooser_evidence = []
        chooser_errors = []
        try:
            with (shots / "sidebar-chooser-error.log").open("w") as log:
                subprocess.run(["nsh", "test", str(error_test_file)], cwd=ROOT, env=env,
                               stdout=log, stderr=subprocess.STDOUT, check=True, timeout=60)
            with (shots / "sidebar-source-menu.log").open("w") as log:
                subprocess.run(["nsh", "test", str(menu_test_file), "--target", "macos"],
                               cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=90)
            if screen_is_locked():
                (shots / "sidebar-native-chooser.json").write_text(json.dumps({
                    "actions": [], "skipped": "macOS screen is locked; native chooser input is unavailable",
                }, indent=2))
                print("Sources menu and chooser-refusal checks passed. SKIPPED native folder selection: macOS screen is locked.")
                (shots / "sidebar-native.log").write_text("SKIPPED native folder selection: macOS screen is locked.\n")
                return
            (shots / "sidebar-dialog-driver.log").write_text("")
            with (shots / "sidebar-native.log").open("w") as log:
                process = subprocess.Popen(["nsh", "test", str(test_file), "--target", "macos",
                                            "--filter", "sidebar acceptance"],
                                           cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
                driver = threading.Thread(target=drive_folder_dialogs,
                                          args=(process, folder, shots, done, chooser_evidence, chooser_errors))
                driver.start()
                try:
                    returncode = process.wait(timeout=210)
                finally:
                    done.set()
                    driver.join(timeout=12)
                    if process.poll() is None:
                        process.terminate()
                        process.wait(timeout=10)
                (shots / "sidebar-native-chooser.json").write_text(json.dumps({
                    "actions": chooser_evidence, "errors": chooser_errors,
                }, indent=2))
                assert not chooser_errors, chooser_errors
                assert returncode == 0, f"Native acceptance failed; see {shots / 'sidebar-native.log'}"
                assert [item["action"] for item in chooser_evidence] == ["cancel", "select", "select"]
            with sqlite3.connect(f"file:{state / 'store.db'}?mode=ro", uri=True) as db:
                projects = db.execute("SELECT id, label, path FROM projects").fetchall()
                evidence = {
                    "projects": projects,
                    "threads": db.execute(
                        "SELECT id, project_id, title, status FROM threads WHERE id NOT LIKE 'qa-%'"
                    ).fetchall(),
                }
                (shots / "sidebar-state.json").write_text(json.dumps(evidence, indent=2))
                assert sum(row[2] == str(folder) for row in projects) == 1
                added = next(row for row in projects if row[2] == str(folder))
                threads = [row for row in evidence["threads"] if row[1] == added[0]]
                assert {row[2].split(" / ")[-1] for row in threads} == {
                    "Added project session", "Sidebar created session", "Scoped session"
                }, threads
                assert len(threads) == 3, threads
                assert (folder / ".qa-pi.pid").exists(), "Pi did not start in the added project"
            print(f"Sidebar native acceptance passed; screenshots in {shots}")
        finally:
            test_file.unlink(missing_ok=True)
            error_test_file.unlink(missing_ok=True)
            menu_test_file.unlink(missing_ok=True)
            subprocess.run([str(helper), "stop", "--state-dir", str(state)],
                           cwd=ROOT, capture_output=True)


if __name__ == "__main__":
    main()
