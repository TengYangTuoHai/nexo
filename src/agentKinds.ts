/** The agent program names the wire and the store use, plus the capabilities
 * that belong to the agent rather than to the window. Kept free of views and
 * translations so stored preferences and pure rules can read it. */
import type { AgentKind } from "./protocol";

/** Every agent this build knows, keyed by its wire word. The `satisfies` makes
 * the compiler refuse a new `AgentKind` that is not listed here, so a stored
 * value guard can never forget one again. */
const KNOWN_AGENTS = {
  pi: true,
  dsh: true,
  codex: true,
  claude: true,
  omp: true,
  ei: true,
  agy: true,
} as const satisfies Record<AgentKind, true>;

export const AGENT_KINDS: readonly AgentKind[] = Object.keys(KNOWN_AGENTS) as AgentKind[];

/** Whether a stored or incoming value is one of the wire words. */
export function isAgentKind(value: unknown): value is AgentKind {
  return typeof value === "string" && (AGENT_KINDS as readonly string[]).includes(value);
}

/** Whether the agent can branch a conversation into another thread. Only
 * DeepSeek Harness exposes a session fork on its protocol; the others refuse
 * it, so the window does not offer it for them. */
export function canForkConversation(agent: AgentKind): boolean {
  return agent === "dsh";
}
