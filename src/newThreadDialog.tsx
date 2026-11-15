/** Choosing where a thread would run.
 *
 * The picker chooses a device and then a project, and that is all: a project is not
 * a thread. The composer it opens says what the first prompt would run with (the
 * agent and model a person picks there, `src/modelPicker.tsx`), and the thread is
 * created when that prompt goes out (`createAndSend` in `src/appModel.ts`). A
 * project that is chosen and left alone therefore leaves nothing behind — no empty
 * row, no session file in Pi's store, no conversation on the harness host.
 *
 * The agent is not asked here. It is one of the things the composer's model picker
 * chooses, because it belongs to the same decision as the model: which agent runs
 * the first prompt. */

import { computed, signal } from "nsh";
import folderIcon from "../assets/icons/folder.svg";
import monitorIcon from "../assets/icons/monitor.svg";
import serverIcon from "../assets/icons/server.svg";
import squarePenIcon from "../assets/icons/square-pen.svg";
import { t } from "nsh/i18n";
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
    subtitle: entry.ready ? (entry.id === LOCAL_ENVIRONMENT ? t("environment.thisDevice") : entry.id) : t("environment.disconnected"),
    disabled: !entry.ready,
  })));
  return <>
    <If when={environment() === null}>
      <PaletteDialog
        testID="sidebar-new-thread-dialog"
        backdropTestID="sidebar-new-thread-backdrop"
        group={t("dialogs.newThread.environments")}
        placeholder={t("dialogs.newThread.environmentPlaceholder")}
        accessibilityLabel={t("dialogs.newThread.environmentLabel")}
        searchAccessibilityLabel={t("dialogs.newThread.searchEnvironments")}
        prefixIcon={squarePenIcon}
        rows={devices}
        rowTestIDPrefix="sidebar-new-thread-environment-"
        emptyLabel={t("dialogs.newThread.noMatchingEnvironments")}
        busy={props.busy}
        busyLabel={t("dialogs.newThread.creating")}
        error={() => connectionError() || props.error()}
        highlight={devices().find((row) => !row.disabled)?.id ?? null}
        onSelect={(id) => {
          if (!props.environments().some((entry) => entry.id === id && entry.ready)) {
            connectionError.set(t("environment.isDisconnected"));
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
            connectionError.set(t("environment.chooseAnother"));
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
      ...(target.id === props.currentProjectId() ? { subtitlePrefix: t("dialogs.newThread.currentPrefix") } : {}),
      disabled: !props.environment().ready,
    }] : [];
  }));
  return <PaletteDialog
    testID="sidebar-new-thread-dialog"
    backdropTestID="sidebar-new-thread-backdrop"
    group={t("dialogs.newThread.projects", { environment: props.environment().label })}
    placeholder={t("dialogs.newThread.projectPlaceholder")}
    accessibilityLabel={t("dialogs.newThread.projectsLabel")}
    searchAccessibilityLabel={t("dialogs.newThread.searchProjects")}
    prefixIcon={squarePenIcon}
    rows={rows}
    rowTestIDPrefix="sidebar-new-thread-project-"
    emptyLabel={rows().length === 0 ? t("dialogs.newThread.noProjects") : t("dialogs.newThread.noMatchingProjects")}
    busy={props.busy}
    busyLabel={t("dialogs.newThread.creating")}
    error={props.error}
    highlight={rows().find((row) => row.id === props.currentProjectId() && !row.disabled)?.id ?? rows().find((row) => !row.disabled)?.id ?? null}
    onSelect={props.onChoose}
    onBack={props.onBack}
    onClose={props.onClose}
  />;
}
