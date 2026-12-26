"""Cold-install the published daemon over SSH and complete a scripted Pi turn."""
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]


def main(target, version):
    ssh = shutil.which("ssh")
    connection = [ssh, "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "--", target]
    if subprocess.check_output([*connection, "uname -s"], text=True).strip() != "Linux":
        raise ValueError("The release smoke test requires a Linux SSH host")
    home = subprocess.check_output([*connection, "mktemp -d /tmp/nexo-release.XXXXXXXX"], text=True).strip()
    if not re.fullmatch(r"/tmp/nexo-release\.[A-Za-z0-9]{8}", home):
        raise ValueError("Unexpected temporary directory on the SSH host")
    helper = shlex.quote(f"{home}/.nexo/runtime/versions/{version}/nexo-daemon")
    state = shlex.quote(f"{home}/.nexo")
    try:
        with (ROOT / "tests/support/fake-pi").open("rb") as fixture:
            subprocess.run([*connection, f"mkdir {home}/project && cat > {home}/pi && chmod 700 {home}/pi"],
                           stdin=fixture, check=True)
        with tempfile.TemporaryDirectory() as scratch:
            wrapper = Path(scratch) / "ssh"
            command = (f"cd {home} && export HOME={home} PATH=/usr/bin:/bin PI_BINARY={home}/pi && ")
            wrapper.write_text(
                f"#!{sys.executable}\nimport os, sys\n"
                "args = sys.argv[1:]\n"
                f"if os.environ.get('NEXO_SSH_TARGET') == {target!r}:\n"
                f"    args[-1] = {command!r} + args[-1]\n"
                f"os.execv({ssh!r}, [{ssh!r}, *args])\n"
            )
            wrapper.chmod(0o700)
            env = dict(os.environ, PATH=scratch + os.pathsep + os.environ["PATH"])
            env.pop("NEXO_STATE_DIR", None)
            # This smoke test runs the development-profile helper as if it were the
            # daemon bundled with a packaged app. Full debug info on a Linux build
            # pushes that binary past the 128 MiB bundled-daemon bound, so build
            # the helper (and the headless runner around it) without debug symbols;
            # the release artifacts themselves are unchanged stripped builds.
            env["CARGO_PROFILE_DEV_DEBUG"] = "0"
            (ROOT / ".nsh").mkdir(exist_ok=True)
            with tempfile.NamedTemporaryFile(mode="w", suffix=".test.tsx", dir=ROOT / ".nsh") as test:
                test.write('import { test } from "nsh/test";\n'
                           'import { coldSession } from "../scripts/release-session";\n'
                           f'test("published SSH daemon completes a turn", () => coldSession('
                           f'{json.dumps(target)}, {json.dumps(home + "/project")}), 300000);\n')
                test.flush()
                subprocess.run(["scripts/test.sh", test.name], cwd=ROOT, env=env, check=True)
            subprocess.run([*connection, f"test -x {helper} && {helper} probe --state-dir {state} >/dev/null"],
                           check=True)
    finally:
        subprocess.run([*connection, f"if test -f {state}/daemon.json; then {helper} stop --state-dir {state} || exit 1; fi; rm -rf {home}"],
                       check=True)


if __name__ == "__main__":
    main(*sys.argv[1:])
