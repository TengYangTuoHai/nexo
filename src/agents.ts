/** The agents a thread can run, and the words a person chooses between.
 *
 * The choice belongs to the thread, not to the app: each agent keeps its own
 * transport and its own session identity, so a thread runs the agent it was
 * created with for as long as it exists. This module is only the picker's
 * vocabulary — what a kind is called and what choosing it means.
 */

import type { ImageAsset } from "nsh";
import { t } from "nsh/i18n";
import claudeMark from "../assets/claude-mark.svg";
import dshMark from "../assets/dsh-mark.svg";
import piMark from "../assets/pi-mark.svg";
import type { AgentKind } from "./protocol";

export type AgentChoice = {
  id: AgentKind;
  /** The agent's own mark, for a row that names it. */
  icon: ImageAsset;
};

/** The agents this build can run, in the order the picker offers them. */
export const AGENT_CHOICES: AgentChoice[] = [
  { id: "pi", icon: piMark },
  { id: "dsh", icon: dshMark },
  { id: "claude", icon: claudeMark },
];

/** What an agent is called, read where it is shown so a language picked in settings
 * reaches the picker. */
export function agentName(agent: AgentKind): string {
  return t(`agents.${agent}Name`);
}

/** The mark to draw for a thread of this agent, and the tint a monochrome one
 * needs. Pi's mark carries its own colours; the harness's and Claude Code's are one
 * solid shape, so the window decides what colour each takes. */
export function agentMark(agent: AgentKind): { src: ImageAsset; tint?: string } {
  switch (agent) {
    case "dsh":
      return { src: dshMark, tint: "#a1a1a1" };
    case "claude":
      return { src: claudeMark, tint: "#d97757" };
    default:
      return { src: piMark };
  }
}

