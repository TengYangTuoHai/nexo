/** The new-thread picker chooses a device, then an agent, then a project — and for
 * an agent that keeps its own conversations, one of those or a fresh start.
 *
 * The agent is asked once per thread because a thread keeps it for life: the two
 * agents speak different protocols and keep different sessions, so this is not a
 * setting that can be changed on a thread that already has a conversation. */
import { computed, signal } from "nsh";
import folderIcon from "../assets/icons/folder.svg";
import monitorIcon from "../assets/icons/monitor.svg";
import serverIcon from "../assets/icons/server.svg";
import squarePenIcon from "../assets/icons/square-pen.svg";
import { t } from "nsh/i18n";
import { AGENT_CHOICES, agentWords } from "./agents";
import type { AgentChoice } from "./agents";
import { LOCAL_ENVIRONMENT } from "./environments";
import type { ProjectGroup } from "./projectGrouping";
import { PaletteDialog } from "./paletteDialog";
import type { PaletteRow } from "./paletteDialog";
import type { AgentKind } from "./protocol";

/** One conversation the environment's agent already holds. */
export type StoredSession = {
  sessionId: string;
  title: string;
  cwd: string;
  updatedAtMs: number | null;
};

type Environment = { id: string; label: string; ready: boolean };

export function NewThreadDialog(props: {
  environments: () => Environment[];
  groups: () => ProjectGroup[];
  currentProjectId: () => string | null;
  /** The agent the last thread was created with, so the list starts where the
   * user left off instead of at Pi every time. */
  currentAgent: () => AgentKind;
  /** The conversations the environment's agent already holds, once asked for. */
  sessions: () => StoredSession[];
  sessionsProblem: () => string | null;
  busy: () => boolean;
  error: () => string;
  /** Called when an agent is chosen, so the caller can load what that agent has. */
  onAgent: (agent: AgentKind, environmentId: string) => void;
  onChoose: (projectId: string, agent: AgentKind, sessionId?: string) => void;
  onClose: () => void;
}) {
  const environment = signal<string | null>(null);
  const agent = signal<AgentKind | null>(null);
  const project = signal<string | null>(null);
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
    <If when={environment() !== null && agent() === null}>
      <NewThreadAgents
        environment={() => props.environments().find((entry) => entry.id === environment()) ?? { id: environment() ?? "", label: environment() ?? "", ready: false }}
        currentAgent={props.currentAgent}
        busy={props.busy}
        error={() => connectionError() || props.error()}
        onChoose={(chosen) => {
          connectionError.set("");
          agent.set(chosen);
          props.onAgent(chosen, environment() ?? "");
        }}
        onBack={() => { connectionError.set(""); environment.set(null); }}
        onClose={props.onClose}
      />
    </If>
    <If when={environment() !== null && agent() !== null && project() === null}>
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
          /* Pi's conversations are resumed by a file the daemon already holds, so
           * a Pi thread starts fresh here. A harness host keeps its own store, and
           * one of those conversations can be started on instead. */
          if (agent() === "dsh") {
            project.set(id);
            return;
          }
          props.onChoose(id, agent() ?? "pi");
        }}
        onBack={() => { connectionError.set(""); agent.set(null); }}
        onClose={props.onClose}
      />
    </If>
    <If when={environment() !== null && agent() === "dsh" && project() !== null}>
      <NewThreadSessions
        sessions={props.sessions}
        problem={props.sessionsProblem}
        busy={props.busy}
        error={() => connectionError() || props.error()}
        onChoose={(sessionId) => props.onChoose(project() ?? "", "dsh", sessionId)}
        onBack={() => { connectionError.set(""); project.set(null); }}
        onClose={props.onClose}
      />
    </If>
  </>;
}

/** Start fresh, or continue one of the conversations the harness host already has. */
function NewThreadSessions(props: {
  sessions: () => StoredSession[];
  problem: () => string | null;
  busy: () => boolean;
  error: () => string;
  onChoose: (sessionId?: string) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const rows = computed<PaletteRow[]>(() => [
    {
      id: "fresh",
      icon: squarePenIcon,
      title: t("sessions.fresh"),
      subtitle: t("sessions.freshSubtitle"),
    },
    ...props.sessions().map((session) => ({
      id: session.sessionId,
      icon: folderIcon,
      title: session.title,
      subtitle: session.cwd,
      // What the row is searched by: its title and the directory it ran in.
      keywords: [session.sessionId.slice(0, 8)],
    })),
  ]);
  return <PaletteDialog
    testID="sidebar-new-thread-dialog"
    backdropTestID="sidebar-new-thread-backdrop"
    group={t("sessions.group")}
    placeholder={t("sessions.placeholder")}
    accessibilityLabel={t("sessions.title")}
    searchAccessibilityLabel={t("sessions.search")}
    prefixIcon={squarePenIcon}
    rows={rows}
    rowTestIDPrefix="sidebar-new-thread-session-"
    emptyLabel={t("sessions.empty")}
    busy={props.busy}
    busyLabel={t("common.creatingThread")}
    error={() => props.error() || props.problem() || ""}
    highlight="fresh"
    onSelect={(id) => props.onChoose(id === "fresh" ? undefined : id)}
    onBack={props.onBack}
    onClose={props.onClose}
  />;
}

/** Which agent the thread runs. One row per agent this build can start. */
function NewThreadAgents(props: {
  environment: () => Environment;
  currentAgent: () => AgentKind;
  busy: () => boolean;
  error: () => string;
  onChoose: (agent: AgentKind) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const rows = computed<PaletteRow[]>(() =>
    AGENT_CHOICES.map((choice) => ({
      id: choice.id,
      icon: choice.icon,
      title: agentWords(choice.id).title,
      subtitle: agentWords(choice.id).subtitle,
      ...(choice.id === props.currentAgent() ? { subtitlePrefix: t("agents.lastUsed") } : {}),
    })),
  );
  return <PaletteDialog
    testID="sidebar-new-thread-dialog"
    backdropTestID="sidebar-new-thread-backdrop"
    group={t("agents.step", { environment: props.environment().label })}
    placeholder={t("agents.placeholder")}
    accessibilityLabel={t("agents.title")}
    searchAccessibilityLabel={t("agents.search")}
    prefixIcon={squarePenIcon}
    rows={rows}
    rowTestIDPrefix="sidebar-new-thread-agent-"
    emptyLabel={t("agents.empty")}
    busy={props.busy}
    busyLabel={t("common.creatingThread")}
    error={props.error}
    highlight={rows().find((row) => row.id === props.currentAgent())?.id ?? rows()[0]?.id ?? null}
    onSelect={(id) => {
      const choice: AgentChoice | undefined = AGENT_CHOICES.find((entry) => entry.id === id);
      if (choice) props.onChoose(choice.id);
    }}
    onBack={props.onBack}
    onClose={props.onClose}
  />;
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
