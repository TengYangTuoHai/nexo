/** The new-thread palette, following T3 Code's `new-thread-in` command palette view:
 * the sidebar asks which project to start a session in, and the answer is a project. */
import folderIcon from "../assets/icons/folder.svg";
import squarePenIcon from "../assets/icons/square-pen.svg";
import { matchingProjects } from "./sidebar";
import type { Project } from "./protocol";
import { PaletteDialog } from "./paletteDialog";
import type { PaletteRow } from "./paletteDialog";

export function NewThreadDialog(props: {
  /** A project carries the environment its daemon listed it on, so choosing a
   * project also chooses where the thread runs. */
  projects: () => Array<Project & { environmentId: string }>;
  /** "This Mac" or the ssh target, for a row's subtitle. */
  environmentLabel: (environmentId: string) => string;
  /** The project the session on screen belongs to: the palette marks it and starts there. */
  currentProjectId: () => string | null;
  busy: () => boolean;
  error: () => string;
  onChoose: (projectId: string) => void;
  onClose: () => void;
}) {
  const current = props.currentProjectId();
  // The palette searches all known projects, not the sidebar's scope: the scope says
  // what the list shows, not where a session may start.
  const rows: PaletteRow[] = matchingProjects(props.projects(), "").map((project) => ({
    id: project.id,
    icon: folderIcon,
    title: project.label,
    subtitle: `${project.path} · ${props.environmentLabel(project.environmentId)}`,
    ...(project.id === current ? { note: "Current" } : {}),
  }));
  return (
    <PaletteDialog
      testID="sidebar-new-thread-dialog"
      backdropTestID="sidebar-new-thread-backdrop"
      group="Projects"
      placeholder="New thread in…"
      accessibilityLabel="Projects for a new thread"
      searchAccessibilityLabel="Search projects to start a thread in"
      prefixIcon={squarePenIcon}
      rows={rows}
      rowTestIDPrefix="sidebar-new-thread-project-"
      emptyLabel="No matching projects."
      busy={props.busy}
      busyLabel="Creating thread…"
      error={props.error}
      highlight={current ?? rows[0]?.id ?? null}
      onSelect={props.onChoose}
      onClose={props.onClose}
    />
  );
}
