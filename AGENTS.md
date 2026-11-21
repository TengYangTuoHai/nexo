# AGENTS.md

These instructions apply to the entire repository. All code changes must follow them.

## Core Standards

Build every change with clean code, cohesive modules, sound architecture, and clear separation of concerns. Features must fit naturally into the project's design; never bolt on functionality simply because it was requested.

High performance is a foundational requirement of this project. Design for a responsive UI, efficient processing, and predictable resource usage from the outset, rather than treating performance as a later improvement.

If there is no straightforward, clean way to implement a feature within the current structure, and a refactor is needed to keep the overall design sound, stop before implementing it. Explain the limitation, recommend a refactor, and wait for the user to agree on the direction. Do not implement a temporary patch first and suggest refactoring later.

## Test Scope

**A UI-only change does not justify a full UI regression.** This rule is binding.

- Run the smallest test set that proves the changed behavior. Prefer one test filtered with `--filter`; run a whole test file only when several of its cases exercise the change.
- Never rerun an entire test file merely to chase a flaky result. Reproduce that case alone; keep the isolated run's state with `NEXO_STATE_DIR` when inspection is useful.
- For a UI change, validation is one focused automated check plus actual screenshots of the affected states. Screenshots do not expand the required test scope.
- Run `scripts/test.sh` with no arguments only when the change crosses modules (wire protocol, store, daemon transport, shared state) or before a release.

## Before Implementation

- Read the relevant code and project documentation to understand data flow, state ownership, module boundaries, and existing conventions.
- Identify which module should own the new behavior and which callers it will affect.
- Prefer existing mechanisms. If they do not fit, decide whether to extend an existing abstraction or introduce a module with a clear responsibility.
- Choose the simplest complete design for known requirements. Do not introduce abstractions, configuration, or frameworks for hypothetical needs.
- Consider the performance cost of the proposed design, especially in rendering, streaming event handling, persistence, and subprocess communication.

## Architecture and Responsibilities

- Give each module a clear, cohesive responsibility. Interfaces should communicate inputs, outputs, and failure cases explicitly.
- Keep presentation and interaction in the UI layer. Place business rules, state transitions, persistence, and external process communication in their respective layers.
- Give state an explicit source of truth. Prefer deriving values from existing state over maintaining duplicate data that can fall out of sync. Cache derived values only when justified, with explicit invalidation rules.
- Keep dependencies clear and directional. Avoid circular dependencies, implicit global state, and access to another layer's implementation details.
- Place shared logic in the appropriate module. Do not duplicate a rule through copied code or additional special cases.
- Do not combine unrelated responsibilities just to reduce the number of changed files, or introduce layers that only forward calls without adding a meaningful boundary.

## Performance Requirements

- Keep blocking I/O, subprocess waits, and expensive computation off the UI thread and out of render paths.
- Design for growing thread counts, transcript lengths, and event volumes. Avoid repeated full-history scans, unnecessary serialization, and copying entire collections in frequently executed paths.
- Update only affected state and UI where practical. Batch or coalesce frequent updates when doing so preserves event ordering, correctness, and responsiveness.
- Keep memory use, pending work, and concurrency under control. Release resources when they are no longer needed, and avoid unbounded transient buffers or background tasks.
- Use profiling or focused benchmarks when changing performance-critical paths. Check representative workloads and relevant latency, throughput, or memory use rather than assuming an optimization helps.
- Preserve correctness and architectural boundaries when optimizing. Do not use speculative micro-optimizations or hidden coupling as substitutes for an efficient design.

## Repository Boundaries

Follow the existing division of responsibilities and place new logic where it belongs:

- `App.tsx`: UI composition, rendering, and interaction wiring.
- `src/composer.ts`, `src/composerQueue.ts`: composer behavior and prompt queue rules.
- `src/threads.ts`: thread state, event application, persistence, and derived state.
- `src/workspace.ts`: workspace state and decision rules.
- `src/lib.rs`: Pi subprocesses, the RPC protocol, and local Git and workspace operations.

These boundaries guide ownership; they do not require all new code to fit into these files. If a module starts taking on an independent responsibility, consider extracting it. If that requires a broader refactor first, follow the stop conditions below.

## When to Stop

Stop before implementation if a requirement depends on any of the following and cannot be addressed through a clean, localized change:

- Bypassing module boundaries to manipulate another layer's internal state.
- Maintaining the same business rule or authoritative state in multiple places.
- Accumulating special cases, temporary switches, or compensating logic to hide a structural problem.
- Redefining module responsibilities, dependency direction, or state ownership before a feature can fit.
- Introducing a known performance bottleneck that requires a structural refactor to avoid.

Explain the specific structural limitation, the problems a direct implementation would cause, the proposed refactor scope, and how the feature would fit afterward. Do not undertake a broad refactor without the user's agreement.

## Completion Criteria

- Fully implement the agreed requirements, including relevant error handling and necessary resource cleanup.
- Keep changes focused. Small, well-scoped structural improvements are allowed; unrelated changes are not.
- Follow **Test Scope**: run the affected tests, not the whole suite. New tests should verify observable behavior or meaningful boundaries rather than restating the implementation.
- Run the tests through `scripts/test.sh` (or `make test`), which gives the run a temporary state directory and daemon of its own. A bare `nsh test` connects to the daemon at `~/.nexo`, so every thread a UI test creates lands beside the person's real sessions.
- Validate the performance impact of changes to critical paths and report the evidence and any remaining uncertainty.
- Update affected callers, tests, and documentation when changing interfaces, state models, or usage.
- If the UI changes, including layout, styling, components, or interaction states, run the updated application and provide screenshots of the relevant interfaces and key states with a brief explanation at the end of the task. Use actual screenshots of the updated application, not mockups or old screenshots. If environment limitations prevent running the application or taking screenshots, state the reason and identify the visual verification that remains incomplete.
- Delete the sessions that testing leaves behind. Probe prompts, empty "New thread" rows, and rows renamed by UI tests (for example `… (kept)`) are test artifacts, not user threads: remove them from the app once the check is done. Delete them through the running daemon's `threads.delete`, not by editing `~/.nexo/store.db` directly, because the daemon keeps thread state in memory and would write the rows back.
- At handoff, briefly explain what changed, where the behavior belongs, validation results, and unresolved limitations. Explicitly state which checks were not run.

## Writing

- Keep only what adds information. Drop negations and defensive explanations that rule out nothing, and do not spell out common knowledge the reader obviously has, irrelevant exceptions, or qualifiers that do not change the conclusion.
- Rigor is not the same as covering every possible misunderstanding; accuracy is not the same as explaining every obvious exception.
