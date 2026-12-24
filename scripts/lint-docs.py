#!/usr/bin/env python3
"""Checks the agent-facing docs against the code they describe.

The docs' job is the part of the design a reader cannot recover from the code:
why one shape was chosen over another. Names, paths and numbers are not that
part — they are facts the code already holds, and a sentence repeating them goes
stale without anyone noticing. This script holds them to the code instead.

    scripts/lint-docs.py            # every doc
    scripts/lint-docs.py --list     # the rule names only
"""

from __future__ import annotations

import glob
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# The docs an agent or a maintainer is expected to read. `docs/archive` is left
# out on purpose: it records decisions as they were made, and its own README says
# the code wins where they disagree.
# `DESIGN.md` is here because it names the modules that own the palette and the motion:
# a rule pointing at a file that moved is a rule nobody follows.
DOCS = ["AGENTS.md", "README.md", "README.zh-CN.md", "docs/agents.md", "DESIGN.md"]

CODE_PATH = re.compile(r"`((?:crates|src|tests|scripts|assets|locales)/[A-Za-z0-9_./@-]+)`")
LOCALE_FILES = ["locales/en.json", "locales/zh.json", "locales/ja.json"]
TRANSLATION_CALL = re.compile(r"""\bt\(\s*["']([^"'`$]+)["']""")
TRANSLATION_PREFIX = re.compile(r"""\bt\(\s*`([^`$]+)\$\{""")
PLACEHOLDER = re.compile(r"%\{([^}]+)\}")
CARGO_TEST = re.compile(r"cargo test -p ([a-z-]+)(?: --test ([a-z_]+))?")
AGENT_WORDS = re.compile(r"\((?:`[a-z-]+`(?:, )?)+\)")


def read(path: str) -> str:
    """A doc a checkout does not carry has no claims to check."""
    with open(os.path.join(ROOT, path), encoding="utf-8") as handle:
        return handle.read()


def maybe_read(path: str) -> str:
    return read(path) if os.path.exists(os.path.join(ROOT, path)) else ""


def fail(problems: list[str], rule: str, detail: str) -> None:
    problems.append(f"{rule}: {detail}")


def doc_paths() -> list[str]:
    """Every cited repository path, with the doc that cited it."""
    cited: list[tuple[str, str]] = []
    for doc in DOCS:
        if not os.path.exists(os.path.join(ROOT, doc)):
            continue
        for match in CODE_PATH.findall(read(doc)):
            if set(match) & set("*<>{}$"):
                continue
            cited.append((doc, match.rstrip(".,;:")))
    return cited


def check_cited_paths(problems: list[str]) -> None:
    for doc, path in doc_paths():
        if not os.path.exists(os.path.join(ROOT, path)):
            fail(problems, "cited-path", f"{doc} cites {path}, which does not exist")


def check_test_targets(problems: list[str]) -> None:
    for doc in DOCS:
        if not os.path.exists(os.path.join(ROOT, doc)):
            continue
        for crate, target in CARGO_TEST.findall(read(doc)):
            if not os.path.isdir(os.path.join(ROOT, "crates", crate)):
                fail(problems, "test-target", f"{doc} runs a test of the missing crate {crate}")
            elif target:
                found = glob.glob(os.path.join(ROOT, f"crates/{crate}/tests/{target}.rs"))
                if not found:
                    fail(problems, "test-target", f"{doc} runs `--test {target}`, which {crate} has no such file")


def agent_kind_words() -> list[str]:
    text = read("crates/nexo-proto/src/entities.rs")
    body = text[text.index("pub enum AgentKind"):]
    body = body[: body.index("\n}")]
    words = re.findall(r"^\s+([A-Z]\w+),", body, re.M)
    spelled = dict(re.findall(r'AgentKind::(\w+) => "([a-z-]+)"', text))
    return [spelled[word] for word in words if word in spelled]


def check_agent_kinds(problems: list[str]) -> None:
    """The words the docs list are the words the wire and the store use."""
    words = agent_kind_words()
    listed = None
    for doc in DOCS:
        candidates = AGENT_WORDS.findall(maybe_read(doc))
        match = next((found for found in candidates if "`pi`" in found), None)
        if match:
            listed = re.findall(r"`([a-z-]+)`", match)
            if listed != words:
                fail(problems, "agent-kinds", f"{doc} lists {listed}; the code spells {words}")
    if listed is None and os.path.exists(os.path.join(ROOT, "docs/agents.md")):
        fail(problems, "agent-kinds", "no doc lists the AgentKind words the wire uses")


def check_quoted_constants(problems: list[str]) -> None:
    """A number a doc quotes is the number the code holds."""
    source = ""
    for path in glob.glob(os.path.join(ROOT, "crates/*/src/**/*.rs"), recursive=True):
        source += read(os.path.relpath(path, ROOT))
    for doc in DOCS:
        if not os.path.exists(os.path.join(ROOT, doc)):
            continue
        text = maybe_read(doc)
        for name in set(re.findall(r"`([A-Z][A-Z0-9_]{3,})`", text)):
            match = re.search(rf"pub const {name}: \w+ = ([0-9_]+)", source)
            if not match:
                continue
            value = int(match.group(1).replace("_", ""))
            quoted = re.search(rf"{name}`?,?\s*(\d+(?:\.\d+)?k?)", text)
            if not quoted:
                continue
            written = quoted.group(1)
            stated = int(float(written[:-1]) * 1000) if written.endswith("k") else int(written)
            if stated != value:
                fail(problems, "quoted-constant", f"{doc} says {name} is {written}; the code says {value}")


def flatten_catalog(catalog: dict, prefix: str = "") -> dict[str, str]:
    flat: dict[str, str] = {}
    for key, value in catalog.items():
        name = f"{prefix}.{key}" if prefix else key
        if isinstance(value, dict):
            flat.update(flatten_catalog(value, name))
        else:
            flat[name] = value if isinstance(value, str) else json.dumps(value)
    return flat


def check_locale_catalogs(problems: list[str]) -> None:
    """Every language carries the same keys and the same interpolation slots, and
    every literal translation key a presenter asks for exists in English."""
    catalogs: dict[str, dict[str, str]] = {}
    for path in LOCALE_FILES:
        if not os.path.exists(os.path.join(ROOT, path)):
            fail(problems, "locale-catalog", f"{path} is missing")
            continue
        try:
            with open(os.path.join(ROOT, path), encoding="utf-8") as handle:
                catalogs[path] = flatten_catalog(json.load(handle))
        except json.JSONDecodeError as error:
            fail(problems, "locale-catalog", f"{path} is not valid JSON: {error}")
    english = catalogs.get("locales/en.json")
    if not english:
        return
    for path, catalog in catalogs.items():
        if path == "locales/en.json":
            continue
        for key in sorted(set(english) - set(catalog)):
            fail(problems, "locale-catalog", f"{path} is missing the key {key!r}")
        for key in sorted(set(catalog) - set(english)):
            fail(problems, "locale-catalog", f"{path} has a key English does not: {key!r}")
        for key in sorted(set(english) & set(catalog)):
            wanted = set(PLACEHOLDER.findall(english[key]))
            found = set(PLACEHOLDER.findall(catalog[key]))
            if wanted != found:
                fail(
                    problems,
                    "locale-catalog",
                    f"{path} key {key!r} fills {sorted(found)}, English fills {sorted(wanted)}",
                )
    sources = list(glob.glob(os.path.join(ROOT, "src/**/*.ts"), recursive=True))
    sources += list(glob.glob(os.path.join(ROOT, "src/**/*.tsx"), recursive=True))
    sources.append(os.path.join(ROOT, "App.tsx"))
    for path in sources:
        relative = os.path.relpath(path, ROOT)
        if "locales/" in relative or "/tests/" in relative:
            continue
        text = read(relative)
        for match in TRANSLATION_CALL.finditer(text):
            key = match.group(1)
            if key not in english:
                fail(
                    problems,
                    "locale-catalog",
                    f"{relative} asks for {key!r}, which locales/en.json does not hold",
                )
        for match in TRANSLATION_PREFIX.finditer(text):
            prefix = match.group(1)
            if not any(key.startswith(prefix) for key in english):
                fail(
                    problems,
                    "locale-catalog",
                    f"{relative} builds a key under {prefix!r}, which has no entries in locales/en.json",
                )


RULES = {
    "cited-path": check_cited_paths,
    "test-target": check_test_targets,
    "agent-kinds": check_agent_kinds,
    "quoted-constant": check_quoted_constants,
    "locale-catalog": check_locale_catalogs,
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
        print(f"\n{len(problems)} doc claims the code contradicts", file=sys.stderr)
        return 1
    print(f"docs: {len(RULES)} kinds of claim match the code")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
