# AGENTS.md

Structure is checked by `scripts/lint-architecture.py` (crate dependencies, TypeScript
layers, the native boundary, test isolation), and the agent docs against the code by
`scripts/lint-docs.py`. Run both with `make lint`. What follows is what a check cannot
decide.

## Before implementing

If a requirement cannot be built cleanly inside the current structure, stop. Explain the
structural limitation, the problems a direct patch would cause, and the refactor that
would make room for the feature; wait for agreement before either.

## State

One source of truth per value. Derive what can be derived; cache only with an explicit
invalidation rule.

## Look

`DESIGN.md` carries the app's design decisions and each screen's motion inventory. A
screen's motion inventory is written before its code and checked in the running app
after, with its reduced-motion line.

- **Color comes from the theme.** A presenter reads a role from `src/theme.ts`'s
  `palette`; nothing else writes a hex, an `rgba()` or a `color-mix()`. The exceptions
  are stated in `DESIGN.md` and held by `scripts/lint-architecture.py`: a value that
  says *which thing* (a section's hue, an agent's brand, a project's hashed color) is
  data, and is named once in the module that owns it; a `mask-image` gradient's
  channels are coverage, not paint. A value that says *what state* something is in is
  a role, and goes in `nsh.json` `"theme"` and `src/theme.ts`.
- **Motion comes from `src/motion.ts`.** A `transitionDuration` is wrapped in
  `duration()` — that is what returns 0 under `reduceMotion()` — and a curve is read
  from `EASE`. A continuous loop is started only when `loops()` allows it, and its
  state must still be understandable at rest.
- A token added to `nsh.json` is read through `token()` only after nsh has generated
  its declaration (`.nsh/types/nsh/tokens.d.ts`): run `nsh check`, which writes it.
  Until then the code does not type-check, and hand-writing the declaration hides that.

## Validation

- `scripts/test.sh` — never a bare `nsh test`, which connects to the daemon at `~/.nexo`
  and writes rows beside the person's real sessions. The smallest set that proves the
  change: one test filtered with `--filter`; a whole file only when several of its cases
  exercise it; every file only when the change crosses modules (wire protocol, store,
  daemon transport, shared state) or before a release.
- Running the whole suite, or a UI test file beyond that smallest set, needs the person's
  explicit permission first — propose the set and wait for the answer; never start one
  on your own.
- Reproduce a flaky case alone rather than rerunning its file. `NEXO_STATE_DIR` keeps
  that run's state for inspection.
- Performance-critical paths: measure before and after, and report the numbers.
- A UI change: one focused automated check plus screenshots of the affected states.
- At handoff: what changed, where the behaviour belongs, what was validated, and which
  checks were not run.

## Writing

Docs carry what the code cannot: why a shape was chosen, what was rejected, what breaks
if it changes. Names, paths, numbers and lists belong in the code, where a check holds
them.
