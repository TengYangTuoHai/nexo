import { expect, test } from "nsh/test";
import type { DaemonCommands } from "../src/daemonCommands";
import { ProjectRepositories } from "../src/projectRepositories";

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

test("repository probes are serial per daemon and cancelled when its store changes", async () => {
  const cache = new ProjectRepositories();
  const requested: string[] = [];
  const answers: Array<(key: string | null) => void> = [];
  const daemon = { projectRepository: (id: string) => {
    requested.push(id);
    return new Promise<string | null>((resolve) => answers.push(resolve));
  } } as unknown as DaemonCommands;
  const projects = [
    { id: "one", daemonId: "a", path: "/a" },
    { id: "two", daemonId: "b", path: "/b" },
  ];
  cache.refresh("remote", daemon, projects);
  expect(requested).toEqual(["a"]);
  cache.refresh("remote", daemon, projects);
  answers[0]("example.com/team/a");
  await pause();
  expect(requested).toEqual(["a", "b"]);
  expect(cache.key("one")).toBe("example.com/team/a");
  cache.clear("remote");
  answers[1]("example.com/team/b");
  await pause();
  expect(cache.key("one")).toBe(null);
  expect(cache.key("two")).toBe(null);
  cache.dispose();
});

test("a removed project cannot reappear when its probe finishes", async () => {
  const cache = new ProjectRepositories();
  let finish: (key: string | null) => void = () => {};
  const daemon = { projectRepository: () => new Promise<string | null>((resolve) => { finish = resolve; }) } as unknown as DaemonCommands;
  cache.refresh("remote", daemon, [{ id: "one", daemonId: "a", path: "/a" }]);
  cache.refresh("remote", daemon, []);
  finish("example.com/team/a");
  await pause();
  expect(cache.key("one")).toBe(null);
  cache.dispose();
});

test("repository probes are globally bounded across environments", async () => {
  const cache = new ProjectRepositories();
  let started = 0;
  const finish: Array<(key: string | null) => void> = [];
  const daemon = { projectRepository: () => { started++; return new Promise<string | null>((resolve) => finish.push(resolve)); } } as unknown as DaemonCommands;
  for (let index = 0; index < 8; index++) cache.refresh(`env-${index}`, daemon, [{ id: `p-${index}`, daemonId: `p-${index}`, path: "/a" }]);
  expect(started).toBe(4);
  finish[0](null);
  await pause();
  expect(started).toBe(5);
  cache.dispose();
  for (const answer of finish.slice(1)) answer(null);
});
