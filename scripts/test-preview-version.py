"""`scripts/preview-version.py`: the number a preview is published under.

The two properties checked here are the whole design: a preview has to sort above
every published release (or a preview install is never offered one), and below the
next one (or an install that switches back is stuck ahead of the release line and
`nsh-updater` silently stops offering it anything). Both are semver orderings, so
the comparison below is semver's, spelled out — no crate, no network.
"""
import importlib.util
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("preview_version", ROOT / "scripts/preview-version.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

failures = []


def check(name, condition, detail=""):
    if not condition:
        failures.append(f"{name}: {detail}")


def _parts(text):
    base, _, pre = text.partition("-")
    return tuple(int(n) for n in base.split(".")), (pre or None)


def _pre_less(left, right):
    """A pre-release sorts under its own release, and its parts numeric when they
    are digits — which is why the ordinal must not be compared as text."""
    if left is None:
        return False
    if right is None:
        return True
    for a, b in zip(left.split("."), right.split(".")):
        if a == b:
            continue
        if a.isdigit() and b.isdigit():
            return int(a) < int(b)
        return a < b
    return len(left.split(".")) < len(right.split("."))


def less(left, right):
    (lbase, lpre), (rbase, rpre) = _parts(left), _parts(right)
    if lbase != rbase:
        return lbase < rbase
    return _pre_less(lpre, rpre)


# --- the base ---------------------------------------------------------------
check("a release tag names the base", module.release_tags(["v1.0.8"]) == [(1, 0, 8)],
      module.release_tags(["v1.0.8"]))
check("tags sort as numbers, not text",
      module.release_tags(["v1.0.9", "v1.0.10"]) == [(1, 0, 9), (1, 0, 10)],
      module.release_tags(["v1.0.9", "v1.0.10"]))
check("the highest release wins",
      module.next_release(module.release_tags(["v1.0.8", "v1.0.10", "v1.0.9"])[-1]) == "1.0.11")
# A preview's own tag must not become the base, or a preview would be derived from
# another preview and the line would run away from the releases.
check("preview tags are not releases",
      module.release_tags(["v1.0.8", "v1.0.9-preview.30"]) == [(1, 0, 8)])
check("daemon tags are not releases",
      module.release_tags(["v1.0.8", "daemon-v0.1.7"]) == [(1, 0, 8)])
check("an unparseable tag is not a release",
      module.release_tags(["v1.0", "vnext", "1.0.8"]) == [])

# --- the version ------------------------------------------------------------
first = module.preview_version(["v1.0.8"], "1.0.8", 270)
check("the next patch after the last release", first == "1.0.9-preview.270", first)

# The level above patch is declared in `nsh.json` and names the previews on the
# way to that release too, not only the final tag.
minor = module.preview_version(["v1.0.8"], "1.1.0", 271)
check("a declared minor release names the preview", minor == "1.1.0-preview.271", minor)
major = module.preview_version(["v1.0.8"], "2.0.0", 272)
check("a declared major release names the preview", major == "2.0.0-preview.272", major)
check("a declared next patch matches the automatic target",
      module.preview_version(["v1.0.8"], "1.0.9", 273) == "1.0.9-preview.273")
check("only one level moves",
      module.next_release((1, 0, 8), "minor") == "1.1.0"
      and module.next_release((1, 0, 8), "major") == "2.0.0")

# The failure that made this derive from tags instead of `nsh.json`: once 1.0.9 is
# published, a preview of 1.0.9 sorts below it and the channel goes quiet.
after = module.preview_version(["v1.0.8", "v1.0.9"], "1.0.9", 271)
check("a preview after 1.0.9 moves to 1.0.10", after == "1.0.10-preview.271", after)
check("the line returns to patches after a minor release",
      module.preview_version(["v1.0.8", "v1.1.0"], "1.1.0", 274)
      == "1.1.1-preview.274")
check("the next minor can be declared after a minor release",
      module.preview_version(["v1.0.8", "v1.1.0"], "1.2.0", 275)
      == "1.2.0-preview.275")
# A runner rewrites `nsh.json` with the preview number, then the packaging
# steps ask for the version again; the written suffix must still read back as
# that release's target.
check("a written preview version reads back as its target",
      module.version_base("1.1.0-preview.419") == "1.1.0")

# --- the orderings that matter ----------------------------------------------
check("above every published release", less("1.0.8", first) and less("1.0.9", after))
check("below the release it previews", less(first, "1.0.9") and less(after, "1.0.10"))
check("a minor preview sits above the patch line",
      less("1.0.9-preview.418", minor) and less(minor, "1.1.0"))
check("a major preview sits above the minor line",
      less("1.1.0-preview.9", major) and less(major, "2.0.0"))
check("the next commit's preview is newer", less("1.0.9-preview.270", "1.0.9-preview.271"))
check("ordinals compare as numbers", less("1.0.9-preview.9", "1.0.9-preview.10"))
# A checkout with no tags — a shallow clone, or before the first release — falls
# back to `nsh.json`, which is then the only statement of the line there is.
check("no tags falls back to nsh.json",
      module.preview_version([], "1.0.8", 5) == "1.0.9-preview.5")

# --- what is not a version --------------------------------------------------
for name, tags, declared in [
    ("a declaration behind the newest tag", ["v1.0.8", "v1.1.0"], "1.0.9"),
    ("a minor bump that skips a level", ["v1.0.8"], "1.2.0"),
    ("a patch bump that skips a patch", ["v1.0.8"], "1.0.10"),
    ("a version missing its patch", ["v1.0.8"], "1.1"),
]:
    try:
        module.preview_version(tags, declared, 3)
        failures.append(f"accepted {name}: {declared}")
    except ValueError:
        pass
for malformed in ["1.1.0-preview", "1.1.0-rc.1"]:
    try:
        module.version_base(malformed)
        failures.append(f"accepted a malformed version: {malformed}")
    except ValueError:
        pass
try:
    module.preview_version(["v1.0.9"], "1.0.9", 0)
    failures.append("accepted a commit count of 0")
except ValueError:
    pass

if failures:
    sys.exit("\n".join(failures))
print("preview-version: every check holds")
