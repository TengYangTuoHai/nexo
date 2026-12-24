#!/usr/bin/env python3
"""Checks the structural rules the repository states in prose.

Each rule below used to be a sentence in `AGENTS.md` or `docs/agents.md`. A
sentence is advice; a failing check is a rule. Everything here runs on the
checked-in text, needs no build and no network, and names the file to fix.

    scripts/lint-architecture.py            # every rule
    scripts/lint-architecture.py --list     # the rule names only
"""

from __future__ import annotations

import glob
import os
import re
import sys
import tomllib

from daemon_version import (
    daemon_changed_since,
    manifest_version,
    published_daemon,
    version_key,
)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# The crates' dependencies, top-down. A crate may name the crates below it and
# nothing beside or above it: `proto` is the vocabulary, `store` persists it,
# `core` speaks to agents with it, `service` answers methods, `daemon` serves.
CRATE_DEPENDENCIES = {
    "nexo-proto": (),
    "nexo-store": ("nexo-proto",),
    "nexo-core": ("nexo-proto",),
    "nexo-service": ("nexo-core", "nexo-proto", "nexo-store"),
    "nexo-daemon": ("nexo-core", "nexo-proto", "nexo-service", "nexo-store"),
}

# The TypeScript modules that own state, and the modules they may read.
# Presentation may read them; they may not read presentation.
TS_LAYERS = {
    # The wire vocabulary: a leaf, so both sides of the protocol can read it.
    "src/protocol.ts": (),
    "src/protocolCheck.ts": ("src/protocol.ts",),
    # The state owners. Pure: no component, no dialog, no App.
    "src/threads.ts": ("src/protocol.ts",),
    "src/workspace.ts": ("src/protocol.ts",),
    "src/composer.ts": ("src/protocol.ts",),
    "src/composerQueue.ts": ("src/protocol.ts",),
    # The one client of the daemon's transport.
    "src/daemonClient.ts": ("src/protocol.ts", "src/protocolCheck.ts"),
}

# The files whose contents are the daemon's protocol identity. The same set
# release.py compares against a published daemon tag.
DAEMON_SOURCES = ("crates", "Cargo.lock", ".cargo")

# An import may be written over several lines (`import {\n  a,\n} from "./m"`).
# Statements end at a semicolon, so the specifier list may cross newlines without
# swallowing the next statement; a side-effect import has no `from` and is matched
# by IMPORT_BARE.
IMPORT_FROM = re.compile(
    r"""^\s*(?:import|export)\b[^;]*?\bfrom\s*['"](\.[^'"]*)['"]""", re.M | re.S
)
IMPORT_BARE = re.compile(r"""^\s*import\s*['"](\.[^'"]*)['"]""", re.M)
PATH_EXTENSIONS = ("", ".ts", ".tsx", "/index.ts", "/index.tsx")

# `transparent` is deliberately not here: naming no fill is not choosing a color, and
# the app writes it where a control has a background in one state and none in another.
# Runtime channel serializers (`rgba(${r}, ...)`) are excluded because their channels
# are computed from theme tokens or hashed identities rather than painted literally.
COMMENT_LINE = re.compile(r"^\s*(?://|/\*|\*)")
COLOR_LITERAL = re.compile(
    r"""["'`](?:#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?)\(\s*(?!\$\{)|color-mix\()"""
)
DECLARATION = re.compile(r"^(?:const|let|var|export const|export let|type|export type)\b")

# Where a transition's tempo or curve is set. The value is examined separately: a
# duration is only right wrapped in `duration()`, which is what returns 0 under
# reduced motion, and a curve is only right read from `EASE`.
MOTION_DURATION = re.compile(r"\btransitionDuration\s*:\s*(.*)")
MOTION_EASING = re.compile(r"\btransitionTimingFunction\s*:\s*(.*)")
# A control's press answer. Written by hand it drifts control by control, and a
# control that presses by a different amount reads as a different kind of control.
PRESS_SCALE = re.compile(r'["\']scale\((0\.\d+|1\.0+\d*)\)["\']')


def presentation_files() -> list[str]:
    """The TypeScript that decides how something looks."""
    found = glob.glob(os.path.join(ROOT, "src/**/*.ts"), recursive=True)
    found += glob.glob(os.path.join(ROOT, "src/**/*.tsx"), recursive=True)
    found.append(os.path.join(ROOT, "App.tsx"))
    return sorted(os.path.relpath(path, ROOT) for path in found)


def enclosing_style(lines: list[str], number: int) -> str:
    """Which style the line at `number` (1-based) belongs to.

    A control's styles are written over several lines, so the property that decides
    whether a scale is a press or a hover shape sits above the line carrying it.
    """
    for index in range(number, max(0, number - 14), -1):
        for name in ("activeStyle", "hoverStyle", "style"):
            if re.search(rf"\b{name}\b\s*[:=]", lines[index - 1]):
                return name
    return ""


def check_theme_tokens(problems: list[str]) -> None:
    """Presentation code reads colors from the theme, and names one where it must.

    The rule the check cannot state is which literals stay: a color that says
    *which thing* (a settings section's hue, an agent's brand, a project's hashed
    color) is data and belongs in the module that owns it, where it is named once.
    A color that says *what state* something is in is a role and belongs in
    `nsh.json`. So a file may declare one literal, at its top level, and a component
    may only read a role.
    """
    for path in presentation_files():
        lines = read(path).splitlines()
        seen: dict[str, int] = {}
        statement = ""
        for number, line in enumerate(lines, start=1):
            # The statement the line sits in is the last one that started at the
            # file's own left margin; the repository indents every block by two.
            if line[:1] not in ("", " ", "\t", "\n") and line.strip():
                statement = line
            if COMMENT_LINE.match(line):
                continue
            match = COLOR_LITERAL.search(line)
            if not match:
                continue
            if not DECLARATION.match(statement):
                fail(
                    problems,
                    "theme-token",
                    f"{path}:{number} paints a color inside a component; read a role "
                    "from `src/theme.ts`'s `palette`, or name it in a module constant",
                )
            value = match.group(0)
            if value in seen:
                fail(
                    problems,
                    "theme-token",
                    f"{path}:{number} names {value} again, first at line {seen[value]}; "
                    "one value is one name",
                )
            seen.setdefault(value, number)


def check_motion_tokens(problems: list[str]) -> None:
    """A tempo, a curve and a press come from `src/motion.ts`, including under reduced motion.

    The part a component must not decide is what happens when the user asked for
    less motion: a literal number stays as long in that mode as in the other, and
    the exception reads as a bug. A loop's own period is the one duration that does
    not go through the helper — it changes the character of the loop, not the app's
    tempo. A scale that only appears on hover is the exception on the other side: it
    is the control's own shape, not the app's press, so it stays where it is drawn.
    """
    for path in presentation_files():
        lines = read(path).splitlines()
        for number, line in enumerate(lines, start=1):
            duration_match = MOTION_DURATION.search(line)
            if duration_match and not duration_match.group(1).startswith("duration("):
                fail(
                    problems,
                    "motion-token",
                    f"{path}:{number} gives a `transitionDuration` that does not pass "
                    "through `duration()`, so it keeps its length under reduced motion",
                )
            easing_match = MOTION_EASING.search(line)
            if easing_match and not easing_match.group(1).startswith("EASE."):
                fail(
                    problems,
                    "motion-token",
                    f"{path}:{number} writes a transition curve; read one from "
                    "`src/motion.ts`'s `EASE`",
                )
            scale_match = PRESS_SCALE.search(line)
            if scale_match and enclosing_style(lines, number) == "activeStyle":
                fail(
                    problems,
                    "motion-token",
                    f"{path}:{number} writes a scale of {scale_match.group(1)}; a press "
                    "reads `SCALE.press` from `src/motion.ts`, and a hover shape belongs "
                    "in the hover's own style",
                )


def fail(problems: list[str], rule: str, detail: str) -> None:
    problems.append(f"{rule}: {detail}")


def read(path: str) -> str:
    with open(os.path.join(ROOT, path), encoding="utf-8") as handle:
        return handle.read()


def workspace_crates() -> dict[str, str]:
    """Each workspace crate and the manifest it declares itself in."""
    return {
        os.path.basename(os.path.dirname(manifest)): manifest
        for manifest in sorted(glob.glob(os.path.join(ROOT, "crates/*/Cargo.toml")))
    }


def local_dependency_paths(manifest: str) -> set[str]:
    """Every workspace crate this manifest depends on, resolved to its path."""
    with open(manifest, "rb") as handle:
        parsed = tomllib.load(handle)
    sections = ["dependencies", "dev-dependencies", "build-dependencies"]
    tables = [parsed] + list(parsed.get("target", {}).values())
    paths: set[str] = set()
    for table in tables:
        if not isinstance(table, dict):
            continue
        for section in sections:
            for spec in (table.get(section) or {}).values():
                if isinstance(spec, dict) and "path" in spec:
                    paths.add(os.path.normpath(os.path.join(os.path.dirname(manifest), spec["path"])))
    return paths


def check_crate_dependencies(problems: list[str]) -> None:
    known = workspace_crates()
    for crate, manifest in known.items():
        allowed = set(CRATE_DEPENDENCIES.get(crate, ()))
        for path in local_dependency_paths(manifest):
            dependency = os.path.basename(path)
            if dependency not in known:
                fail(problems, "crate-dependency", f"{crate} depends on {dependency}, which is not a workspace crate")
            elif dependency not in allowed:
                fail(
                    problems,
                    "crate-dependency",
                    f"{crate} depends on {dependency}; it may depend on {sorted(allowed) or 'nothing'}",
                )
    for path in local_dependency_paths(os.path.join(ROOT, "Cargo.toml")):
        dependency = os.path.basename(path)
        if dependency not in {"nexo-core"}:
            fail(problems, "crate-dependency", f"the app depends on {dependency}; it may depend on nexo-core")


def ts_modules() -> list[str]:
    modules = glob.glob(os.path.join(ROOT, "src/**/*.ts"), recursive=True)
    modules += glob.glob(os.path.join(ROOT, "src/**/*.tsx"), recursive=True)
    modules += [os.path.join(ROOT, "App.tsx")]
    return sorted(os.path.relpath(module, ROOT) for module in modules)


def local_imports(module: str) -> list[str]:
    text = read(module)
    names = IMPORT_FROM.findall(text) + IMPORT_BARE.findall(text)
    resolved = []
    for name in names:
        base = os.path.normpath(os.path.join(os.path.dirname(module), name))
        for extension in PATH_EXTENSIONS:
            candidate = base + extension
            if os.path.isfile(os.path.join(ROOT, candidate)):
                resolved.append(candidate)
                break
    return resolved


def check_ts_cycles(problems: list[str]) -> None:
    graph = {module: local_imports(module) for module in ts_modules()}
    state: dict[str, int] = {}

    def visit(module: str, path: list[str]) -> None:
        state[module] = 1
        path.append(module)
        for dependency in graph.get(module, ()):
            if state.get(dependency) == 1:
                cycle = path[path.index(dependency):] + [dependency]
                fail(problems, "ts-cycle", " -> ".join(cycle))
            elif dependency not in state:
                visit(dependency, path)
        path.pop()
        state[module] = 2

    for module in graph:
        if module not in state:
            visit(module, [])


def check_ts_layers(problems: list[str]) -> None:
    for module, allowed in TS_LAYERS.items():
        for dependency in local_imports(module):
            if dependency not in allowed:
                fail(
                    problems,
                    "ts-layer",
                    f"{module} imports {dependency}; it may import {sorted(allowed) or 'no local module'}",
                )


def check_native_boundary(problems: list[str]) -> None:
    """`src/lib.rs` marshals; processes and files stay in `crates/nexo-core`."""
    for path in sorted(glob.glob(os.path.join(ROOT, "src/**/*.rs"), recursive=True)):
        name = os.path.relpath(path, ROOT)
        text = read(name)
        for pattern, what in (
            (r"Command::new", "a subprocess"),
            (r"std::process::", "a subprocess"),
            (r"std::fs::", "the file system"),
            (r"OpenOptions", "the file system"),
        ):
            if re.search(pattern, text):
                fail(problems, "native-boundary", f"{name} uses {what}; that belongs in crates/nexo-core")


BINARY_EXPORT = re.compile(r"""export\s+(\w+_BINARY)="\$PWD/([^"]+)\"""")
PS1_FIXTURE = re.compile(r'^\s*(\w+_BINARY)\s*=\s*"([^"]+)"', re.M)
BINARY_READ = re.compile(r"""["'](\w+_BINARY)["']""")


def check_test_isolation(problems: list[str]) -> None:
    """Every agent binary a test may start is replaced by a scripted one."""
    wrapper = read("scripts/test.sh")
    replaced = {}
    for name, path in BINARY_EXPORT.findall(wrapper):
        replaced[name] = path
        if not os.path.isfile(os.path.join(ROOT, path)):
            fail(problems, "test-isolation", f"scripts/test.sh names {name}={path}, which does not exist")
        elif not os.access(os.path.join(ROOT, path), os.X_OK):
            fail(problems, "test-isolation", f"scripts/test.sh names {name}={path}, which is not executable")
    ps1_wrapper = read("scripts/test.ps1")
    ps1_replaced = {}
    for name, raw_path in PS1_FIXTURE.findall(ps1_wrapper):
        path = raw_path.replace("\\", "/")
        ps1_replaced[name] = path
        if not os.path.isfile(os.path.join(ROOT, path)):
            fail(problems, "test-isolation", f"scripts/test.ps1 names {name}={raw_path}, which does not exist")
    for name in sorted(set(replaced) - set(ps1_replaced)):
        fail(
            problems,
            "test-isolation",
            f"scripts/test.sh replaces {name} but scripts/test.ps1 does not",
        )
    read_names = set()
    for path in glob.glob(os.path.join(ROOT, "crates/*/src/**/*.rs"), recursive=True):
        read_names |= set(BINARY_READ.findall(read(os.path.relpath(path, ROOT))))
    for path in glob.glob(os.path.join(ROOT, "src/**/*.ts*"), recursive=True):
        read_names |= set(BINARY_READ.findall(read(os.path.relpath(path, ROOT))))
    for name in sorted(read_names - set(replaced)):
        fail(
            problems,
            "test-isolation",
            f"{name} picks a program but scripts/test.sh replaces no such variable; a test would reach the installed one",
        )
    for name in sorted(read_names - set(ps1_replaced)):
        fail(
            problems,
            "test-isolation",
            f"{name} picks a program but scripts/test.ps1 replaces no such variable; a Windows test would reach the installed one",
        )
    for path in glob.glob(os.path.join(ROOT, "tests/*.test.ts*")):
        name = os.path.relpath(path, ROOT)
        if "nsh/test" not in read(name):
            fail(problems, "test-isolation", f"{name} does not import nsh/test, so nsh test would not run it")


def check_daemon_version(problems: list[str]) -> None:
    """A daemon whose sources changed must carry a newer version than the last
    published one.

    The version is the daemon's protocol identity, not a release label: a window
    reuses a live daemon whose version equals its own without inspecting the
    binary, so new behavior under an old version never reaches an open window.
    Adding ``ei`` without a bump left ``nsh run`` talking to a daemon that did
    not know the agent. The tag rule lives in `scripts/daemon_version.py`,
    shared with `scripts/publish-preview.py`, which bumps the version before a
    push so a preview fails here rather than after every platform builds.
    release.py has the same rule at release time; here it runs on every lint,
    where a missing bump is cheap to fix.
    """
    published = published_daemon(ROOT)
    if published is None:
        return
    version, latest_tag, latest_commit = published
    if not daemon_changed_since(ROOT, latest_commit):
        return
    current = manifest_version(ROOT)
    if version_key(current) <= version_key(version):
        fail(
            problems,
            "daemon-version",
            f"daemon sources changed since the newest published daemon "
            f"({version}, tagged {latest_tag}); bump crates/nexo-daemon/Cargo.toml "
            "above it so windows stop reusing the old daemon",
        )


RULES = {
    "crate-dependency": check_crate_dependencies,
    "daemon-version": check_daemon_version,
    "ts-cycle": check_ts_cycles,
    "ts-layer": check_ts_layers,
    "native-boundary": check_native_boundary,
    "test-isolation": check_test_isolation,
    "theme-token": check_theme_tokens,
    "motion-token": check_motion_tokens,
}


def main(argv: list[str]) -> int:
    if "--list" in argv:
        for name in RULES:
            print(name)
        return 0
    problems: list[str] = []
    for check in RULES.values():
        check(problems)
    for problem in problems:
        print(problem, file=sys.stderr)
    if problems:
        print(f"\n{len(problems)} architecture violations", file=sys.stderr)
        return 1
    print(f"architecture: {len(RULES)} rules hold")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
