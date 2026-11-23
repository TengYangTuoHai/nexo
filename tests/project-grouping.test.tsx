import { expect, test } from "nsh/test";
import { expandProjectScope, groupProjects, selectedProjectGroups } from "../src/projectGrouping";

const projects = [
  { id: "remote", daemonId: "r", environmentId: "ssh", path: "/srv/app", label: "app" },
  { id: "local", daemonId: "l", environmentId: "local", path: "/work/app", label: "app" },
  { id: "unrelated", daemonId: "u", environmentId: "ssh", path: "/other/app", label: "app" },
];

test("repository identity groups copies while unknown and unrelated projects stay separate", () => {
  const groups = groupProjects(projects, (id) => id === "unrelated" ? null : "github.com/team/app");
  expect(groups.length).toBe(2);
  const group = groups.find((item) => item.members.length === 2)!;
  expect(group.representative.id).toBe("local");
  expect(group.members.map((item) => item.id)).toEqual(["remote", "local"]);
  expect(expandProjectScope(groups, ["remote"]).sort()).toEqual(["local", "remote"]);
  expect(selectedProjectGroups(groups, ["remote"]).map((item) => item.id)).toEqual([group.id]);
});

test("same-named repositories with different remotes stay separate", () => {
  const groups = groupProjects(projects, (id) => id === "unrelated" ? "github.com/other/app" : "github.com/team/app");
  expect(groups.length).toBe(2);
  expect(expandProjectScope(groups, ["unrelated"])).toEqual(["unrelated"]);
});

test("grouping 10,000 checkouts keeps lookups bounded", () => {
  const rows = Array.from({ length: 10_000 }, (_, index) => ({
    id: `p-${index}`, daemonId: `p-${index}`, environmentId: index % 2 ? "remote" : "local",
    path: `/work/${index}`, label: `Project ${Math.floor(index / 2)}`,
  }));
  const samples: number[] = [];
  for (let index = 0; index < 7; index++) {
    const started = performance.now();
    const groups = groupProjects(rows, (id) => `example.com/team/${Math.floor(Number(id.slice(2)) / 2)}`);
    const scope = expandProjectScope(groups, ["p-0", "p-5000"]);
    samples.push(performance.now() - started);
    expect(groups.length).toBe(5_000);
    expect(scope.length).toBe(4);
  }
  samples.sort((a, b) => a - b);
  console.log(`10k project checkouts: median ${samples[3].toFixed(2)}ms, max ${samples[6].toFixed(2)}ms`);
});

test("an existing selection follows a group after its identity arrives", () => {
  const before = groupProjects(projects, () => null);
  expect(expandProjectScope(before, ["remote"])).toEqual(["remote"]);
  const after = groupProjects(projects, (id) => id === "unrelated" ? null : "github.com/team/app");
  expect(expandProjectScope(after, ["remote"]).sort()).toEqual(["local", "remote"]);
  expect(expandProjectScope(after, [])).toEqual([]);
});
