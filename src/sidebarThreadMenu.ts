/** Sidebar menu presentation, following T3's threadActionMenu.logic.ts. */
import type { MenuItem } from "nsh/desktop";
import type { Project } from "./protocol";
import { isSettled } from "./threads";
import type { ThreadShell } from "./threads";

export type SidebarThreadAction = "pin" | "unpin" | "settle" | "unsettle" | "rename" | "fork" | "archive" | "unarchive" | "delete" | "filter-by-project" | "copy-path" | "copy-branch" | "copy-thread-id";

/** Built only when a menu opens. The callback resolves the row again on selection. */
export function sidebarThreadMenu(input: {
  shell: ThreadShell;
  project: Project | undefined;
  scope: readonly string[];
  canMutate: boolean;
  /** Whether this thread's run is going right now, as the sidebar draws it. */
  working: boolean;
  onAction: (action: SidebarThreadAction) => void;
}): MenuItem[] {
  const { shell, project, scope, canMutate, working, onAction } = input;
  const item = (label: string, action: SidebarThreadAction, disabled = false): MenuItem => ({
    label, disabled, onSelect: () => onAction(action),
  });
  return [
    shell.pinnedAt === null
      ? item("Pin thread", "pin", !canMutate)
      : item("Unpin thread", "unpin", !canMutate),
    isSettled(shell)
      ? item("Un-settle thread", "unsettle", !canMutate)
      : item("Settle thread", "settle", !canMutate),
    { type: "separator" },
    item("Rename thread", "rename", !canMutate),
    // A fork is the agent's own branch of the conversation, which only an agent that
    // keeps one can make.
    ...(shell.agent === "dsh" ? [item("Fork conversation", "fork", !canMutate)] : []),
    ...(project ? [item(scope.includes(project.id) ? "Show all projects" : `Filter by ${project.label}`, "filter-by-project")] : []),
    { type: "separator" },
    {
      label: "Copy",
      submenu: [
        item("Path", "copy-path", !shell.worktreePath && !project?.path),
        ...(shell.branch ? [item("Branch", "copy-branch")] : []),
        item("Thread ID", "copy-thread-id"),
      ],
    },
    { type: "separator" },
    // Not offered while a run is going: the row would leave the list with work
    // still attached to it. The daemon does not refuse archiving a working thread
    // — a menu can outlive the run it was built for — so this is the offer being
    // honest, not the rule about what a row may hold.
    shell.archivedAt === null
      ? item("Archive thread", "archive", !canMutate || working)
      : item("Unarchive thread", "unarchive", !canMutate),
    // Deletion has no undo, so it asks first; see `App.tsx`'s confirm.
    item("Delete", "delete", !canMutate),
  ];
}
