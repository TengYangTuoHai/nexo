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
first = module.preview_version(["v1.0.8"], 270)
check("the next patch after the last release", first == "1.0.9-preview.270", first)

# The failure that made this derive from tags instead of `nsh.json`: once 1.0.9 is
# published, a preview of 1.0.9 sorts below it and the channel goes quiet.
after = module.preview_version(["v1.0.8", "v1.0.9"], 271)
check("a preview after 1.0.9 moves to 1.0.10", after == "1.0.10-preview.271", after)

# --- the orderings that matter ----------------------------------------------
check("above every published release", less("1.0.8", first) and less("1.0.9", after))
check("below the release it previews", less(first, "1.0.9") and less(after, "1.0.10"))
check("the next commit's preview is newer", less("1.0.9-preview.270", "1.0.9-preview.271"))
check("ordinals compare as numbers", less("1.0.9-preview.9", "1.0.9-preview.10"))
# A checkout with no tags — a shallow clone, or before the first release — falls
# back to `nsh.json`, which is then the only statement of the line there is. The
# expected value is read from the same file, so this case keeps holding as the
# release line moves.
fallback_base = ".".join(str(part) for part in module.base_from_nsh_json())
major, minor, patch = fallback_base.split(".")
expected = f"{major}.{minor}.{int(patch) + 1}-preview.5"
check("no tags falls back to nsh.json", module.preview_version([], 5) == expected,
      f"{module.preview_version([], 5)} != {expected}")

# --- what is not a version --------------------------------------------------
try:
    module.preview_version(["v1.0.9"], 0)
    failures.append("accepted a commit count of 0")
except ValueError:
    pass

if failures:
    sys.exit("\n".join(failures))
print("preview-version: every check holds")
