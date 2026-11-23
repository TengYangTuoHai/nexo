import { expect, test } from "nsh/test";
import { shellFromProtocol } from "../src/daemonProjection";
import { checkThreadShell } from "../src/protocolCheck";
import { PROTOCOL_FIXTURES } from "../src/protocolFixtures";
import { matchingProjects, nextThreadAfterClose, selectProjectScope, sidebarThreads } from "../src/sidebar";
import type { ThreadShell } from "../src/threads";

const now = 1_700_000_000_000;
const projects = [
  { id: "a", label: "Alpha", path: "/work/alpha" },
  { id: "b", label: "Beta", path: "/work/beta" },
];
const registry = Object.fromEntries(projects.map((project) => [project.id, project]));
function shell(overrides: Partial<ThreadShell>): ThreadShell {
  return {
    ...shellFromProtocol(checkThreadShell(PROTOCOL_FIXTURES["thread-shell"])),
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    runEndedAt: null,
    settledOverride: null,
    project: "a",
    ...overrides,
  };
}

test("project scope supports replacement, Shift toggles and All projects without touching search", () => {
  expect(selectProjectScope([], "a")).toEqual(["a"]);
  expect(selectProjectScope(["a"], "b", true)).toEqual(["a", "b"]);
  expect(selectProjectScope(["a", "b"], "a", true)).toEqual(["b"]);
  expect(selectProjectScope(["a"], "b")).toEqual(["b"]);
  expect(selectProjectScope(["a"], null)).toEqual([]);
  expect(selectProjectScope(["a"], "a", true)).toEqual([]);
});

test("project picker searches labels and full paths and retains distinct same-named folders", () => {
  const items = [...projects, { id: "c", label: "Alpha", path: "/other/alpha" }];
  expect(matchingProjects(items, " ALPHA ").map((project) => project.id)).toEqual(["c", "a"]);
  expect(matchingProjects(items, "/work/b").map((project) => project.id)).toEqual(["b"]);
  expect(matchingProjects(items, "missing")).toEqual([]);
});

test("thread search finds a device without mixing its projects with another device", () => {
  const rows = [
    shell({ id: "local-thread", environmentId: "local", project: "a" }),
    shell({ id: "remote-thread", environmentId: "build-host", project: "b" }),
  ];
  const labels = { local: "This Mac", "build-host": "Build server" };
  expect(sidebarThreads(rows, registry, [], "build server", now, labels).active.map((row) => row.id)).toEqual(["remote-thread"]);
  expect(sidebarThreads(rows, registry, ["a"], "build server", now, labels).total).toBe(0);
  const groupLabels = { a: "Team/shared", b: "Team/shared" };
  expect(sidebarThreads(rows, registry, [], "team/shared", now, labels, groupLabels).total).toBe(2);
  expect(sidebarThreads(rows, registry, [], "beta", now, labels, groupLabels).total).toBe(1);
});

test("project and search filters apply to Active, Working and Settled before the settled limit", () => {
  const otherProject = Array.from({ length: 30 }, (_, index) => shell({
    id: `other-${index}`, project: "b", title: "Fix Sidebar",
    settledOverride: "settled", settledAt: new Date(now + index * 1000).toISOString(),
  }));
  const rows = [
    ...otherProject,
    shell({ id: "active", title: "Fix Sidebar" }),
    shell({ id: "working", title: "Fix Sidebar", activityRunStatus: "running" }),
    shell({ id: "settled", title: "Fix Sidebar", settledOverride: "settled", settledAt: new Date(now - 1000).toISOString() }),
    shell({ id: "unrelated", title: "Unrelated" }),
  ];
  const view = sidebarThreads(rows, registry, ["a"], " sidebar ", now);
  expect(view.active.map((row) => row.id)).toEqual(["active"]);
  expect(view.working.map((row) => row.id)).toEqual(["working"]);
  expect(view.settled.listed.map((row) => row.id)).toEqual(["settled"]);
  expect(view.settled.olderCount).toBe(0);
  expect(view.total).toBe(3);
  const all = sidebarThreads(rows, registry, [], "sidebar", now);
  expect(all.settled.listed.length).toBe(25);
  expect(all.settled.olderCount).toBe(6);
  expect(sidebarThreads(rows, registry, ["a", "b"], "nothing", now).total).toBe(0);
  expect(sidebarThreads(rows, registry, [], "beta", now).total).toBe(30);
});

test("branch search and working-exit grace share the existing shelf rules", () => {
  const rows = [shell({ id: "grace", branch: "feature/sidebar", runEndedAt: new Date(now).toISOString() })];
  expect(sidebarThreads(rows, registry, [], "feature/sidebar", now + 1000).working.length).toBe(1);
  expect(sidebarThreads(rows, registry, [], "feature/sidebar", now + 3000).active.length).toBe(1);
});

test("pins occupy one top section, keep working status, and yield to the Settled shelf", () => {
  const pins = [
    shell({ id: "pin-old", pinnedAt: new Date(now).toISOString(), createdAt: new Date(now - 2000).toISOString() }),
    shell({ id: "pin-new", pinnedAt: new Date(now).toISOString(), createdAt: new Date(now - 1000).toISOString(), activityRunStatus: "running" }),
    shell({ id: "pin-settled", pinnedAt: new Date(now).toISOString(), settledOverride: "settled" }),
    shell({ id: "other-project-pin", project: "b", pinnedAt: new Date(now).toISOString() }),
  ];
  const view = sidebarThreads([...pins, shell({ id: "ordinary" })], registry, ["a"], "", now);
  expect(view.pinned.map((row) => row.id)).toEqual(["pin-new", "pin-old"]);
  expect(view.active.map((row) => row.id)).toEqual(["ordinary"]);
  expect(view.working).toEqual([]);
  expect(view.settled.listed.map((row) => row.id)).toEqual(["pin-settled"]);
  expect(sidebarThreads(pins, registry, ["a"], "missing", now).pinned).toEqual([]);
  const unpinned = { ...pins[0], pinnedAt: null };
  expect(sidebarThreads([unpinned], registry, ["a"], "", now).active[0].id).toBe("pin-old");
});

test("settling the current row advances through visible unsettled rows and wraps", () => {
  const rows = [
    shell({ id: "pin", pinnedAt: new Date(now).toISOString() }),
    shell({ id: "idle" }),
    shell({ id: "working", activityRunStatus: "running" }),
    shell({ id: "settled", settledOverride: "settled" }),
  ];
  const view = sidebarThreads(rows, registry, [], "", now);
  expect(nextThreadAfterClose(view, "pin")).toBe("idle");
  expect(nextThreadAfterClose(view, "idle")).toBe("working");
  expect(nextThreadAfterClose(view, "working")).toBe("pin");
  expect(nextThreadAfterClose(view, "hidden")).toBe(null);
  expect(nextThreadAfterClose(sidebarThreads([rows[0]], registry, [], "", now), "pin")).toBe(null);
});

test("an archived row is in the archived shelf and in no other", () => {
  const rows = [
    shell({ id: "pin", pinnedAt: new Date(now).toISOString() }),
    shell({ id: "idle" }),
    shell({ id: "working", activityRunStatus: "running" }),
    shell({ id: "settled", settledOverride: "settled" }),
    shell({ id: "archived", archivedAt: new Date(now - 60_000).toISOString() }),
    // Pinned and settled before it was archived: archiving says where the row
    // shows, and a row shows in one shelf, so it leaves the others.
    shell({ id: "both", pinnedAt: new Date(now).toISOString(), settledOverride: "settled", archivedAt: new Date(now).toISOString() }),
  ];
  const view = sidebarThreads(rows, registry, [], "", now);
  expect(view.pinned.map((row) => row.id)).toEqual(["pin"]);
  expect(view.active.map((row) => row.id)).toEqual(["idle"]);
  expect(view.working.map((row) => row.id)).toEqual(["working"]);
  expect(view.settled.listed.map((row) => row.id)).toEqual(["settled"]);
  // Most recently archived first, and counted whole: the shelf holds the recent
  // ones and says how many older ones it left out.
  expect(view.archived.listed.map((row) => row.id)).toEqual(["both", "archived"]);
  expect(view.archived.olderCount).toBe(0);
  expect(view.total).toBe(rows.length);
});

test("sidebar projection benchmark: 10,000 thread shells, no transcript reads", () => {
  const rows = Array.from({ length: 10_000 }, (_, index) => shell({
    id: `t-${index}`, project: index % 2 ? "a" : "b", environmentId: index % 2 ? "remote" : "local",
    title: `Task ${index}`,
    activityRunStatus: index % 3 === 0 ? "running" : null,
    settledOverride: index % 5 === 0 ? "settled" : null,
    pinnedAt: index % 7 === 0 ? new Date(now).toISOString() : null,
    archivedAt: index % 11 === 0 ? new Date(now - index * 1000).toISOString() : null,
    latestUserAuthoredMessageAt: new Date(now - index * 1000).toISOString(),
  }));
  const samples: number[] = [];
  for (let index = 0; index < 7; index++) {
    const started = performance.now();
    const view = sidebarThreads(rows, registry, ["a"], "", now);
    samples.push(performance.now() - started);
    expect(view.total).toBe(5000);
    // Every row lands in exactly one shelf, including the archived ones, which
    // are pulled out before the pinned/inbox split rather than counted again.
    expect(
      view.pinned.length + view.active.length + view.working.length
      + view.settled.listed.length + view.settled.olderCount
      + view.archived.listed.length + view.archived.olderCount,
    ).toBe(5000);
  }
  samples.sort((a, b) => a - b);
  console.log(`10k sidebar shells, 5k scoped: median ${samples[3].toFixed(2)}ms, max ${samples[6].toFixed(2)}ms`);
  const deviceSearchSamples: number[] = [];
  for (let index = 0; index < 7; index++) {
    const started = performance.now();
    const view = sidebarThreads(rows, registry, [], "build server", now, { local: "This Mac", remote: "Build server" });
    deviceSearchSamples.push(performance.now() - started);
    expect(view.total).toBe(5000);
  }
  deviceSearchSamples.sort((a, b) => a - b);
  console.log(`10k sidebar shells, device search: median ${deviceSearchSamples[3].toFixed(2)}ms, max ${deviceSearchSamples[6].toFixed(2)}ms`);
});
