"""Check the running packaged daemon and the app manifest embedded by nsh."""
import json
from pathlib import Path
import subprocess
import sys
import tomllib


root = Path(__file__).resolve().parents[1]
app = json.loads((root / "nsh.json").read_text())["version"]
daemon = tomllib.loads((root / "crates/nexo-daemon/Cargo.toml").read_text())["package"]["version"]
manifest, helper, state = sys.argv[1:]
packaged = json.loads(Path(manifest).read_text())["version"]
running = json.loads(subprocess.check_output([helper, "probe", "--state-dir", state]))["readiness"]["daemonVersion"]
if (packaged, running) != (app, daemon):
    sys.exit(f"Expected app {app} with daemon {daemon}, packaged app {packaged} with daemon {running}")
print(f"Verified app {app} and daemon {daemon}")
