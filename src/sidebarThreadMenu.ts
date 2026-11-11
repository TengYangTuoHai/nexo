/** Sidebar menu presentation, following T3's threadActionMenu.logic.ts. */
import type { MenuItem } from "nsh/desktop";
import type { Project } from "./protocol";
import { isSettled } from "./threads";
import type { ThreadShell } from "./threads";

export type SidebarThreadAction = "pin" | "unpin" | "settle" | "unsettle" | "rename" | "filter-by-project" | "copy-path" | "copy-branch" | "copy-thread-id";

/** Built only when a menu opens. The callback resolves the row again on selection. */
export function sidebarThreadMenu(input: {
  shell: ThreadShell;
  project: Project | undefined;
  scope: readonly string[];
  canMutate: boolean;
  onAction: (action: SidebarThreadAction) => void;
}): MenuItem[] {
  const { shell, project, scope, canMutate, onAction } = input;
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
    // The daemon explicitly refuses archive; deletion has no protocol operation.
    { label: "Archive thread", disabled: true },
    { label: "Delete", disabled: true },
  ];
}
