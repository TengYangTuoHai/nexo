/** The new-thread picker first chooses a device, then one of its projects. */
import { computed, signal } from "nsh";
import folderIcon from "../assets/icons/folder.svg";
import monitorIcon from "../assets/icons/monitor.svg";
import serverIcon from "../assets/icons/server.svg";
import squarePenIcon from "../assets/icons/square-pen.svg";
import { LOCAL_ENVIRONMENT } from "./environments";
import type { ProjectGroup } from "./projectGrouping";
import { PaletteDialog } from "./paletteDialog";
import type { PaletteRow } from "./paletteDialog";

type Environment = { id: string; label: string; ready: boolean };

export function NewThreadDialog(props: {
  environments: () => Environment[];
  groups: () => ProjectGroup[];
  currentProjectId: () => string | null;
  busy: () => boolean;
  error: () => string;
  onChoose: (projectId: string) => void;
  onClose: () => void;
}) {
  const environment = signal<string | null>(null);
  const connectionError = signal("");
  const devices = computed<PaletteRow[]>(() => props.environments().map((entry) => ({
    id: entry.id,
    icon: entry.id === LOCAL_ENVIRONMENT ? monitorIcon : serverIcon,
    title: entry.label,
    subtitle: entry.ready ? (entry.id === LOCAL_ENVIRONMENT ? "This device" : entry.id) : "Disconnected",
    disabled: !entry.ready,
  })));
  return <>
    <If when={environment() === null}>
      <PaletteDialog
        testID="sidebar-new-thread-dialog"
        backdropTestID="sidebar-new-thread-backdrop"
        group="Environments"
        placeholder="Choose an environment…"
        accessibilityLabel="Choose an environment for a new thread"
        searchAccessibilityLabel="Search environments for a new thread"
        prefixIcon={squarePenIcon}
        rows={devices}
        rowTestIDPrefix="sidebar-new-thread-environment-"
        emptyLabel="No matching environments."
        busy={props.busy}
        busyLabel="Creating thread…"
        error={() => connectionError() || props.error()}
        highlight={devices().find((row) => !row.disabled)?.id ?? null}
        onSelect={(id) => {
          if (!props.environments().some((entry) => entry.id === id && entry.ready)) {
            connectionError.set("This environment is disconnected.");
            return;
          }
          connectionError.set("");
          environment.set(id);
        }}
        onClose={props.onClose}
      />
    </If>
    <If when={environment() !== null}>
      <NewThreadProjects
        environment={() => props.environments().find((entry) => entry.id === environment()) ?? { id: environment() ?? "", label: environment() ?? "", ready: false }}
        groups={props.groups}
        currentProjectId={props.currentProjectId}
        busy={props.busy}
        error={() => connectionError() || props.error()}
        onChoose={(id) => {
          if (!props.environments().some((entry) => entry.id === environment() && entry.ready)) {
            connectionError.set("This environment is disconnected. Go back to choose another.");
            return;
          }
          props.onChoose(id);
        }}
        onBack={() => { connectionError.set(""); environment.set(null); }}
        onClose={props.onClose}
      />
    </If>
  </>;
}

function NewThreadProjects(props: {
  environment: () => Environment;
  groups: () => ProjectGroup[];
  currentProjectId: () => string | null;
  busy: () => boolean;
  error: () => string;
  onChoose: (projectId: string) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const rows = computed<PaletteRow[]>(() => props.groups().flatMap((group) => {
    const members = group.members.filter((project) => project.environmentId === props.environment().id);
    const target = members.find((project) => project.id === props.currentProjectId()) ?? members[0];
    return target ? [{
      id: target.id,
      icon: folderIcon,
      title: group.label,
      subtitle: target.path,
      keywords: group.members.flatMap((member) => [member.label, member.path]),
      ...(target.id === props.currentProjectId() ? { subtitlePrefix: "Current ·" } : {}),
      disabled: !props.environment().ready,
    }] : [];
  }));
  return <PaletteDialog
    testID="sidebar-new-thread-dialog"
    backdropTestID="sidebar-new-thread-backdrop"
    group={`Projects · ${props.environment().label}`}
    placeholder="New thread in…"
    accessibilityLabel="Projects for a new thread"
    searchAccessibilityLabel="Search projects to start a thread in"
    prefixIcon={squarePenIcon}
    rows={rows}
    rowTestIDPrefix="sidebar-new-thread-project-"
    emptyLabel={rows().length === 0 ? "No projects on this device. Add a project to continue." : "No matching projects."}
    busy={props.busy}
    busyLabel="Creating thread…"
    error={props.error}
    highlight={rows().find((row) => row.id === props.currentProjectId() && !row.disabled)?.id ?? rows().find((row) => !row.disabled)?.id ?? null}
    onSelect={props.onChoose}
    onBack={props.onBack}
    onClose={props.onClose}
  />;
}
