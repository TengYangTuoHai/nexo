/** The agents a thread can run, and the words a person chooses between.
 *
 * The choice belongs to the thread, not to the app: each agent keeps its own
 * transport and its own session identity, so a thread runs the agent it was
 * created with for as long as it exists. This module is only the picker's
 * vocabulary — what a kind is called and what choosing it means.
 */

import type { ImageAsset } from "nsh";
import dshMark from "../assets/icons/dsh-sparkle.svg";
import piMark from "../assets/pi-mark.svg";
import type { AgentKind, WorkMode } from "./protocol";

export type AgentChoice = {
  id: AgentKind;
  title: string;
  subtitle: string;
  /** The agent's own mark, for a row that names it. */
  icon: ImageAsset;
};

/** The agents this build can run, in the order the picker offers them. */
export const AGENT_CHOICES: AgentChoice[] = [
  {
    id: "pi",
    title: "Pi",
    subtitle: "Pi's own RPC session",
    icon: piMark,
  },
  {
    id: "dsh",
    title: "DeepSeek Harness",
    subtitle: "Its own resident web host",
    icon: dshMark,
  },
];

/** The mark to draw for a thread of this agent, and the tint a monochrome one
 * needs. Pi's mark carries its own colours; the harness's is a stroke drawing. */
export function agentMark(agent: AgentKind): { src: ImageAsset; tint?: string } {
  return agent === "dsh" ? { src: dshMark, tint: "#a1a1a1" } : { src: piMark };
}

/** The work modes one agent can honour, in T3 Code's order.
 *
 * Pi asks nothing before a tool call, so all three are offered as the preference
 * they are — the window records it and Pi cannot act on it. DeepSeek Harness asks
 * through its protocol and the daemon answers, but its ask names the call without
 * its kind, so accepting edits alone is not something it can promise. */
export function workModesFor(agent: AgentKind): readonly WorkMode[] {
  return agent === "dsh"
    ? ["supervised", "fullAccess"]
    : ["supervised", "autoAcceptEdits", "fullAccess"];
}
