/** The transcript's user rows: which stored messages become bubbles, and how
 * consecutive user turns group. Presentation reads these and decides nothing
 * itself. */

import type { ChatMessage, MessageFile, PromptIntent } from "./threads";

export type UserMessageRow = {
  kind: "user";
  id: string;
  text: string;
  images: readonly string[];
  files: readonly MessageFile[];
  at: number | null;
  intent?: PromptIntent;
  groupedWithPrevious: boolean;
  groupedWithNext: boolean;
  continuesSteer: boolean;
  pending?: boolean;
  echo?: boolean;
};

export type PendingSteer = { id: string; text: string; files: readonly MessageFile[] };
export type LocalSubmission = {
  id: string;
  text: string;
  images: readonly string[];
  files: readonly MessageFile[];
  at: number;
  intent?: PromptIntent;
};

export function isSteerIntent(intent: PromptIntent | undefined): boolean {
  return intent === "steer" || intent === "promoted_queued_to_steer";
}

export function showsSteerMarker(row: UserMessageRow): boolean {
  return isSteerIntent(row.intent) && !row.continuesSteer;
}

/** The user messages of a thread, in order, with the grouping flags the bubble
 * corners and row spacing read. Assistant messages break a group; the steering
 * prompts the host already holds follow the stored rows. */
export function userMessageRows(
  messages: readonly ChatMessage[],
  pendingSteers: readonly PendingSteer[] = [],
  localSubmission: LocalSubmission | null = null,
): UserMessageRow[] {
  const rows: UserMessageRow[] = [];
  let previousWasUser = false;
  let previousWasSteer = false;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.role !== "user") {
      previousWasUser = false;
      previousWasSteer = false;
      continue;
    }
    const steer = isSteerIntent(message.intent);
    rows.push({
      kind: "user",
      id: message.id,
      text: message.text,
      images: message.images ?? [],
      files: message.files ?? [],
      at: message.at,
      ...(message.intent === undefined ? {} : { intent: message.intent }),
      groupedWithPrevious: previousWasUser,
      groupedWithNext: messages[index + 1]?.role === "user",
      continuesSteer: previousWasUser && previousWasSteer && steer,
    });
    previousWasUser = true;
    previousWasSteer = steer;
  }
  for (let index = 0; index < pendingSteers.length; index += 1) {
    const steer = pendingSteers[index];
    rows.push({
      kind: "user",
      id: `pending:${steer.id}`,
      text: steer.text,
      images: [],
      files: steer.files,
      at: null,
      intent: "steer",
      groupedWithPrevious: previousWasUser,
      groupedWithNext: index < pendingSteers.length - 1,
      continuesSteer: previousWasUser && previousWasSteer,
      pending: true,
    });
    previousWasUser = true;
    previousWasSteer = true;
  }
  if (localSubmission !== null) {
    const steer = localSubmission.intent === "steer";
    rows.push({
      kind: "user",
      id: localSubmission.id,
      text: localSubmission.text,
      images: localSubmission.images,
      files: localSubmission.files,
      at: localSubmission.at,
      ...(localSubmission.intent === undefined ? {} : { intent: localSubmission.intent }),
      groupedWithPrevious: previousWasUser,
      groupedWithNext: false,
      continuesSteer: previousWasUser && previousWasSteer && steer,
      pending: true,
      echo: true,
    });
  }
  return rows;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** A message clock: `HH:mm` today, `M/D HH:mm` earlier this year, and
 * `YYYY/M/D HH:mm` before that. */
export function formatMessageClock(at: number, now: number = Date.now()): string {
  const date = new Date(at);
  const current = new Date(now);
  const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (
    date.getFullYear() === current.getFullYear()
    && date.getMonth() === current.getMonth()
    && date.getDate() === current.getDate()
  ) {
    return clock;
  }
  const day = `${date.getMonth() + 1}/${date.getDate()}`;
  return date.getFullYear() === current.getFullYear()
    ? `${day} ${clock}`
    : `${date.getFullYear()}/${day} ${clock}`;
}
