/** The agents a thread can run, and the words a person chooses between.
 *
 * The choice belongs to the thread, not to the app: each agent keeps its own
 * transport and its own session identity, so a thread runs the agent it was
 * created with for as long as it exists. This module is only the picker's
 * vocabulary — what a kind is called and what choosing it means.
 */

import type { ImageAsset } from "nsh";
import { t } from "nsh/i18n";
import agyMark from "../assets/agy-mark.svg";
import codexMark from "../assets/codex-mark.svg";
import claudeMark from "../assets/claude-mark.svg";
import dshMark from "../assets/dsh-mark.svg";
import eiMark from "../assets/ei-mark.svg";
import ompMark from "../assets/omp-mark.svg";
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
  { id: "ei", icon: eiMark },
  { id: "dsh", icon: dshMark },
  { id: "codex", icon: codexMark },
  { id: "claude", icon: claudeMark },
  { id: "omp", icon: ompMark },
  { id: "agy", icon: agyMark },
];

/** What an agent is called, read where it is shown so a language picked in settings
 * reaches the picker. */
export function agentName(agent: AgentKind): string {
  return t(`agents.${agent}Name`);
}

/** Each vendor's own color, named once: dsh is DeepSeek's blue whale, codex ships
 * a neutral glyph and claude its clay. A brand color is data about which vendor a
 * row names, not a state the app is in, so it is not a palette role and stays
 * identical in both appearances — a vendor's logo recolored by the window's theme
 * would be a different vendor's logo. */
const BRAND_TINT = {
  neutral: "#a1a1a1",
  dsh: "#4D6BFE",
  claude: "#d97757",
} as const;

/** The mark to draw for a thread of this agent, and the tint a monochrome one
 * needs. Pi's, omp's, ei's and agy's marks carry their own colours — omp's and
 * agy's are gradients, so a tint would flatten them to one — while the solid
 * shapes take the vendor's colour named in BRAND_TINT. */
export function agentMark(agent: AgentKind): { src: ImageAsset; tint?: string } {
  if (agent === "dsh") return { src: dshMark, tint: BRAND_TINT.dsh };
  if (agent === "codex") return { src: codexMark, tint: BRAND_TINT.neutral };
  if (agent === "claude") return { src: claudeMark, tint: BRAND_TINT.claude };
  if (agent === "omp") return { src: ompMark };
  if (agent === "ei") return { src: eiMark };
  if (agent === "agy") return { src: agyMark };
  return { src: piMark };
}

