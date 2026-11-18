import { cleanup, effect, signal } from "nsh";
import { t } from "nsh/i18n";
import { commandsForThread } from "./appModel";
import type { DaemonCommands, ProjectScript, ProjectScriptResult, ProjectScripts } from "./daemonCommands";

type DraftRow = ProjectScript & { id: number };
type Draft = { revision: number; rows: DraftRow[]; setupId: number | null };

export function createProjectScripts(threadId: () => string | null) {
  const config = signal<ProjectScripts | null>(null);
  const draft = signal<Draft | null>(null);
  const busy = signal<"read" | "save" | "run" | null>("read");
  const error = signal("");
  const output = signal<{ name: string; result: ProjectScriptResult } | null>(null);
  let nextId = 0;
  let generation = 0;
  let id: string | null = null;
  let commands: DaemonCommands | null = null;

  async function perform(
    operation: NonNullable<ReturnType<typeof busy>>,
    action: (daemon: DaemonCommands, id: string, current: () => boolean) => Promise<void>,
  ) {
    const token = ++generation;
    const current = () => token === generation;
    busy.set(operation);
    error.set("");
    try {
      if (commands === null || id === null) throw new Error(t("environment.isDisconnected"));
      await action(commands, id, current);
    } catch (failure) {
      if (current()) error.set(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (current()) busy.set(null);
    }
  }

  function load() {
    void perform("read", async (daemon, id, current) => {
      const result = await daemon.projectScripts(id);
      if (current()) config.set(result);
    });
  }

  effect(() => {
    const nextId = threadId();
    const nextCommands = commandsForThread(nextId);
    if (nextId === id && nextCommands === commands && generation > 0) return;
    id = nextId;
    commands = nextCommands;
    config.set(null);
    draft.set(null);
    output.set(null);
    load();
  });
  cleanup(() => { generation++; });

  function edit() {
    const saved = config();
    if (saved === null || busy() !== null) return;
    const rows = saved.scripts.map((script) => ({ ...script, id: nextId++ }));
    draft.set({ revision: saved.revision, rows, setupId: rows.find((row) => row.name === saved.setup)?.id ?? null });
  }

  function add() {
    const current = draft();
    if (current !== null && current.rows.length < 16) {
      draft.set({ ...current, rows: [...current.rows, { id: nextId++, name: "", command: "" }] });
    }
  }

  function update(row: DraftRow) {
    const current = draft();
    if (current !== null) {
      draft.set({ ...current, rows: current.rows.map((entry) => entry.id === row.id ? row : entry) });
    }
  }

  function remove(rowId: number) {
    const current = draft();
    if (current !== null) {
      draft.set({ ...current, rows: current.rows.filter((entry) => entry.id !== rowId), setupId: current.setupId === rowId ? null : current.setupId });
    }
  }

  function toggleSetup(rowId: number) {
    const current = draft();
    if (current !== null) draft.set({ ...current, setupId: current.setupId === rowId ? null : rowId });
  }

  function cancel() {
    draft.set(null);
    error.set("");
    load();
  }

  function save() {
    const currentDraft = draft();
    if (currentDraft === null || busy() !== null) return;
    const scripts = currentDraft.rows.map(({ name, command }) => ({ name: name.trim(), command }));
    const setup = currentDraft.rows.find((row) => row.id === currentDraft.setupId)?.name.trim() ?? null;
    void perform("save", async (daemon, id, current) => {
      const saved = await daemon.saveProjectScripts(id, { revision: currentDraft.revision, scripts, setup });
      if (current()) {
        config.set(saved);
        draft.set(null);
      }
    });
  }

  function run(name: string) {
    const currentConfig = config();
    if (currentConfig === null || busy() !== null) return;
    output.set(null);
    void perform("run", async (daemon, id, current) => {
      const result = await daemon.runProjectScript(id, name, currentConfig.revision);
      if (current()) output.set({ name, result });
    });
  }

  return { config, draft, busy, error, output, load, edit, add, update, remove, toggleSetup, cancel, save, run };
}
