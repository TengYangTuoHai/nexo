/** Sidebar menu presentation, following T3's threadActionMenu.logic.ts. */
import { t } from "nsh/i18n";
import type { MenuItem } from "nsh/desktop";
import { canForkConversation } from "./agentKinds";
import type { Project } from "./protocol";
import { archiveActionAllowed, isSettled } from "./threads";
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
      ? item(t("threadMenu.pin"), "pin", !canMutate)
      : item(t("threadMenu.unpin"), "unpin", !canMutate),
    isSettled(shell)
      ? item(t("threadMenu.unsettle"), "unsettle", !canMutate)
      : item(t("threadMenu.settle"), "settle", !canMutate),
    { type: "separator" },
    item(t("threadMenu.rename"), "rename", !canMutate),
    // A fork is the agent's own branch of the conversation, which only an agent that
    // keeps one can make.
    ...(canForkConversation(shell.agent) ? [item(t("threadMenu.fork"), "fork", !canMutate)] : []),
    ...(project ? [item(scope.includes(project.id) ? t("threadMenu.showAllProjects") : t("threadMenu.filterByProject", { project: project.label }), "filter-by-project")] : []),
    { type: "separator" },
    {
      label: t("threadMenu.copy"),
      submenu: [
        item(t("threadMenu.path"), "copy-path", !shell.worktreePath && !project?.path),
        ...(shell.branch ? [item(t("threadMenu.branch"), "copy-branch")] : []),
        item(t("threadMenu.id"), "copy-thread-id"),
      ],
    },
    { type: "separator" },
    // Not offered while a run is going: the row would leave the list with work
    // still attached to it. The daemon does not refuse archiving a working thread
    // — a menu can outlive the run it was built for — so this is the offer being
    // honest, not the rule about what a row may hold.
    item(
      shell.archivedAt === null ? t("threadMenu.archive") : t("threadMenu.unarchive"),
      shell.archivedAt === null ? "archive" : "unarchive",
      !canMutate || !archiveActionAllowed(shell, working),
    ),
    // Deletion has no undo, so it asks first; see `App.tsx`'s confirm.
    item(t("threadMenu.delete"), "delete", !canMutate),
  ];
}
