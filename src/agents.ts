/** The agents a thread can run, and the words a person chooses between.
 *
 * The choice belongs to the thread, not to the app: each agent keeps its own
 * transport and its own session identity, so a thread runs the agent it was
 * created with for as long as it exists. This module is only the picker's
 * vocabulary — what a kind is called and what choosing it means.
 */

import type { ImageAsset } from "nsh";
import { t } from "nsh/i18n";
import dshMark from "../assets/icons/dsh-sparkle.svg";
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
];

/** What an agent is called and what choosing it means, read where they are shown
 * so a language picked in settings reaches the picker. */
export function agentWords(agent: AgentKind): { title: string; subtitle: string } {
  return {
    title: t(`agents.${agent}Name`),
    subtitle: t(`agents.${agent}Subtitle`),
  };
}

/** The mark to draw for a thread of this agent, and the tint a monochrome one
 * needs. Pi's mark carries its own colours; the harness's is a stroke drawing. */
export function agentMark(agent: AgentKind): { src: ImageAsset; tint?: string } {
  return agent === "dsh" ? { src: dshMark, tint: "#a1a1a1" } : { src: piMark };
}

