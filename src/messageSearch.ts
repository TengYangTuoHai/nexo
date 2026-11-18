import { cleanup, effect, signal } from "nsh";
import { t } from "nsh/i18n";
import { environmentLabel, openThread } from "./appModel";
import type { MessageSearchHit, SearchMessage } from "./daemonCommands";
import { commandsForEnvironment, environmentSessions } from "./environments";

const MAX_RESULTS = 64;
const SEARCH_CONCURRENCY = 4;

export type ScopedMessageHit = MessageSearchHit & { environmentId: string };
type SearchRound = { term: string; token: number; environments: string[]; disconnected: number };

export function messageHitKey(hit: ScopedMessageHit): string {
  return JSON.stringify([hit.environmentId, hit.threadId, hit.messageId]);
}

export function createMessageSearch() {
  const query = signal("");
  const hits = signal<ScopedMessageHit[]>([]);
  const failures = signal<string[]>([]);
  const busy = signal(false);
  const selected = signal<ScopedMessageHit | null>(null);
  const message = signal<SearchMessage | null>(null);
  const openError = signal("");
  let token = 0;
  let reading = false;
  let queued: SearchRound | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let signature = "";
  let messageToken = 0;

  async function searchQueued() {
    if (reading) return;
    reading = true;
    try {
      while (queued !== null) {
        const round: SearchRound = queued;
        queued = null;
        const found: ScopedMessageHit[] = [];
        const failed: string[] = [];
        for (let offset = 0; offset < round.environments.length && round.token === token; offset += SEARCH_CONCURRENCY) {
          const next = round.environments.slice(offset, offset + SEARCH_CONCURRENCY);
          await Promise.all(next.map(async (id) => {
            try {
              const daemon = commandsForEnvironment(id);
              if (daemon === null) throw new Error(t("environment.isDisconnected"));
              const results = await daemon.searchMessages(round.term);
              found.push(...results.map((result) => ({ ...result, environmentId: id })));
            } catch (error) {
              failed.push(`${environmentLabel(id)} · ${error instanceof Error ? error.message : String(error)}`);
            }
          }));
        }
        if (round.token !== token) continue;
        if (round.disconnected > 0) failed.push(t("messageSearch.disconnected", { count: round.disconnected }));
        hits.set(found.sort((left, right) => (right.atMs ?? 0) - (left.atMs ?? 0) || messageHitKey(left).localeCompare(messageHitKey(right))).slice(0, MAX_RESULTS));
        failures.set(failed);
        busy.set(false);
      }
    } finally {
      reading = false;
    }
  }

  effect(() => {
    const term = query().trim();
    const sessions = environmentSessions();
    const environments = sessions.filter((session) => session.status === "live").map((session) => session.id);
    const disconnected = sessions.length - environments.length;
    const nextSignature = JSON.stringify([term, environments, disconnected]);
    if (signature === nextSignature) return;
    signature = nextSignature;
    const revision = ++token;
    clearTimeout(timer);
    queued = null;
    hits.set([]);
    failures.set([]);
    const ready = Array.from(term).length >= 3;
    busy.set(ready);
    if (!ready) return;
    timer = setTimeout(() => {
      queued = { term, token: revision, environments, disconnected };
      void searchQueued();
    }, 220);
  });

  function back() {
    messageToken++;
    selected.set(null);
  }

  async function open(hit: ScopedMessageHit) {
    const revision = ++messageToken;
    selected.set(hit);
    message.set(null);
    openError.set("");
    openThread(hit.threadId, hit.environmentId);
    try {
      const daemon = commandsForEnvironment(hit.environmentId);
      if (daemon === null) throw new Error(t("environment.isDisconnected"));
      const opened = await daemon.searchMessage(hit.threadId, hit.messageId);
      if (revision === messageToken) message.set(opened);
    } catch (error) {
      if (revision === messageToken) openError.set(error instanceof Error ? error.message : String(error));
    }
  }

  cleanup(() => {
    token++;
    messageToken++;
    queued = null;
    clearTimeout(timer);
  });
  return { query, hits, failures, busy, selected, message, openError, open, back };
}
