import { expect, test } from "nsh/test";
import { AGENT_KINDS, canForkConversation, isAgentKind } from "../src/agentKinds";

test("every wire agent is known, and only DeepSeek Harness can fork a conversation", () => {
  expect([...AGENT_KINDS]).toEqual(["pi", "dsh", "codex", "claude", "omp", "ei", "agy"]);
  for (const agent of AGENT_KINDS) expect(isAgentKind(agent)).toBe(true);
  expect(isAgentKind("unknown")).toBe(false);
  expect(isAgentKind(null)).toBe(false);
  expect(isAgentKind(7)).toBe(false);
  expect(AGENT_KINDS.filter((agent) => canForkConversation(agent))).toEqual(["dsh"]);
});
