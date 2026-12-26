/**
 * The Settings window: an independent desktop window with a macOS-style sidebar
 * and compact grouped sections on the right.
 *
 * The state here mirrors what the daemon said, like `src/modelCatalog.ts` mirrors
 * Pi's catalog: the window reads these signals and the app's daemon calls write
 * them. A separate `<Window>` renders its own reactive root, so a value handed to
 * it as a prop would be the one it opened with; reading module signals keeps the
 * panel live after the daemon answers. The agent settings stay the daemon's
 * (`environment.agents` reads them, `environment.setAgent` writes them); what is
 * kept here is its answer, plus the binary-path drafts being typed, which are
 * this window's business.
 */

import { appInfo, effect, Image, openUrl, Scroll, signal, Text, View } from "nsh";
import type { ImageAsset } from "nsh";
import { Application, currentWindow, isAvailable, Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import {
  Dialog,
  DialogAction,
  Icon,
  Select,
  SettingsButton,
  SettingsField,
  SettingsNavItem,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  SettingsValue,
  StatusPill,
  tip,
} from "./ui";
import { THEME_APPEARANCES, palette, setThemeAppearance, themeAppearance, withAlpha } from "./theme";
import { EASE, MOTION, SCALE, duration } from "./motion";
import { LANGUAGE_CHOICES, appLanguage, languageName, setAppLanguage } from "./i18n";
import { TEXT_SCALE_CHOICES, appTextScale, setAppTextScale } from "./textScale";
import brainIcon from "../assets/icons/brain.svg";
import refreshIcon from "../assets/icons/refresh.svg";
import squareCheckIcon from "../assets/icons/square-check.svg";
import squareIcon from "../assets/icons/square.svg";
import wrenchIcon from "../assets/icons/wrench.svg";
import chevronRightIcon from "../assets/icons/chevron-right.svg";
import circleAlertIcon from "../assets/icons/circle-alert.svg";
import folderIcon from "../assets/icons/folder.svg";
import infoIcon from "../assets/icons/info.svg";
import monitorIcon from "../assets/icons/monitor.svg";
import serverIcon from "../assets/icons/server.svg";
import settingsIcon from "../assets/icons/settings.svg";
import terminalIcon from "../assets/icons/terminal.svg";
import undo2Icon from "../assets/icons/undo-2.svg";
import nexoIcon from "../assets/nexo-icon.png";
import { AGENT_CHOICES, agentMark, agentName } from "./agents";
import { AGENT_DEFAULT_BINARY } from "./agentSettings";
import { filterModels, type CatalogModel } from "./modelCatalog";
import { invertModelsHidden, isModelHidden, setModelHidden, setModelsHidden } from "./modelVisibility";
import type { AgentConfig, AgentKind, AgentSettings } from "./protocol";
import type { StartupProblem } from "./startupProblem";
import { projectMark } from "./projectIdentity";
import {
  cancelUpdateDownload,
  checkForUpdates,
  currentChannel,
  installUpdateNow,
  setChannel,
  updateState,
} from "./updater";
import { updateCanCheck, updateSummary, updateTone } from "./updateSummary";
import {
  LOCAL_ENVIRONMENT,
  addEnvironment,
  beginEnvironments,
  environmentBusy,
  environmentDraft,
  environmentError,
  environmentSessions,
  noteEnvironmentDraft,
  removeEnvironment,
  retryEnvironment,
  sshHosts,
} from "./environments";
import {
  createLanPairingCode,
  lanBusy,
  lanError,
  lanStatus,
  refreshLanStatus,
  revokeLanClient,
  setLanEnabled,
} from "./lanAccess";
import {
  configureRelay,
  importAlmaRelay,
  refreshRelayStatus,
  relayBusy,
  relayError,
  relayQr,
  relayStatus,
  removeRelayKey,
  rotateRelayCode,
  saveRelayServer,
  setRelayEnabled,
} from "./relayAccess";
import type { RelayState } from "./relayAccess";
import type { EnvironmentSession, SshHost } from "./environments";
import type { EnvironmentId } from "./threads";

const DEFAULT_TITLE_BAR_HEIGHT = 48;
const SIDEBAR_WIDTH = 192;

type SettingsSectionId = "general" | "environments" | "projects" | "agents" | "about";

const SECTIONS: ReadonlyArray<{ id: SettingsSectionId; icon: ImageAsset }> = [
  { id: "general", icon: settingsIcon as ImageAsset },
  { id: "environments", icon: serverIcon as ImageAsset },
  { id: "projects", icon: folderIcon as ImageAsset },
  { id: "agents", icon: brainIcon as ImageAsset },
  { id: "about", icon: infoIcon as ImageAsset },
];

/** What this build is. The window's About rows never change while it is open. */
const build = appInfo();

/** Which environment's Pi setting this page is reading. This scopes the settings
 * page only: every environment keeps its own daemon setting, and no page makes one
 * machine "the current" one for the app. */
const settingsEnvironment = signal<EnvironmentId>(LOCAL_ENVIRONMENT);

/** The environment the Agents page is reading. */
export function settingsEnvironmentId(): EnvironmentId {
  return settingsEnvironment();
}

/** The daemon's latest multi-agent settings snapshot, or null while loading. */
const agentsSnapshot = signal<AgentSettings | null>(null);
/** Whether the selected remote daemon is too old to expose `environment.agents`. */
const agentsUnsupported = signal(false);
/** A top-level error while reading `environment.agents`. */
const agentsLoadError = signal<string | null>(null);
/** Per-agent binary path drafts being typed in the fields. */
const binaryDrafts = signal<Partial<Record<AgentKind, string>>>({});
/** Per-agent write-in-flight flags, so one agent's toggle/save never locks the rest. */
const savingAgents = signal<Partial<Record<AgentKind, boolean>>>({});
/** Per-agent refusal messages from `environment.setAgent`, cleared when edited. */
const agentRefusals = signal<Partial<Record<AgentKind, string>>>({});
/** Per-agent launch-argument drafts being typed in the fields, as one line of
 * space-separated words: the daemon's list is that line split, so the field keeps
 * what was typed rather than a list the field would have to re-join. */
const argsDrafts = signal<Partial<Record<AgentKind, string>>>({});
/** The catalog of the agent whose drawer is open, as the machine on screen last
 * answered. It is kept here rather than in `src/modelCatalog.ts` because those rows
 * belong to the composer's machine, and this window may be reading another one. */
const agentModels = signal<AgentModelsState | null>(null);
/** The search text in the open drawer's Models list. */
const agentModelSearch = signal("");
/** The system's launch-at-login state, as `Application` last read it: `null`
 * while the read is in flight, so the switch shows no guess of its own. */
const launchAtLogin = signal<boolean | null>(null);
/** The last failure of a launch-at-login read or write, kept until the next one. */
const launchProblem = signal<string | null>(null);
/** This window cannot launch at login (a development build, a phone, a browser):
 * the setting does not exist here, so the row is not shown at all. A development
 * build is known at once; other platforms say so when asked. */
const launchUnsupported = signal(build.development);

/** Reads the system's launch-at-login state again. Asked at every open rather
 * than once at start, because the user may have changed it in the system's own
 * settings since the window was last open. */
function readLaunchAtLogin(): void {
  if (launchUnsupported()) return;
  launchProblem.set(null);
  Application.launchAtLogin().then(
    (enabled) => launchAtLogin.set(enabled),
    (failure) => {
      launchAtLogin.set(null);
      if (errorCode(failure) === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") {
        launchUnsupported.set(true);
        return;
      }
      launchProblem.set(failure instanceof Error ? failure.message : String(failure));
    },
  );
}

/** Turns launching at login on or off. The switch keeps what the user chose
 * rather than re-reading: on macOS the system reports the item off until the
 * user approves it in Login Items, and flipping the switch back would look
 * like the choice was refused. */
function toggleLaunchAtLogin(enabled: boolean): void {
  const previous = launchAtLogin();
  if (previous === null) return;
  launchProblem.set(null);
  launchAtLogin.set(enabled);
  Application.setLaunchAtLogin(enabled).catch((failure) => {
    launchAtLogin.set(previous);
    if (errorCode(failure) === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") {
      launchUnsupported.set(true);
      return;
    }
    launchProblem.set(failure instanceof Error ? failure.message : String(failure));
  });
}

/** An nsh failure's code ("" without one), for telling a platform without the
 * feature from a failure the user should read. */
function errorCode(failure: unknown): string {
  if (typeof failure !== "object" || failure === null || !("code" in failure)) return "";
  const code: unknown = failure.code;
  return typeof code === "string" ? code : "";
}

/** What one agent's binary-path field currently holds. */
export function agentBinaryDraft(agent: AgentKind): string {
  return binaryDrafts()[agent] ?? "";
}

/** What one agent's arguments field currently holds. */
export function agentArgsDraft(agent: AgentKind): string {
  return argsDrafts()[agent] ?? "";
}

/** The rows the drawer's Models list draws: the machine's catalog for one agent,
 * or `null` before it has answered. */
export type AgentModelsState = {
  environment: EnvironmentId;
  agent: AgentKind;
  models: CatalogModel[];
  problem: string | null;
  loading: boolean;
};

/** The catalog the open drawer is showing, if one is being read or was answered. */
export function agentModelsState(): AgentModelsState | null {
  return agentModels();
}

/** The search text in the open drawer's Models list. */
export function agentModelQuery(): string {
  return agentModelSearch();
}

/** Replaces the search text; the list follows it as it is typed. */
export function noteAgentModelQuery(value: string): void {
  agentModelSearch.set(value);
}

/** Starts a read of one agent's catalog for the drawer, dropping the previous
 * agent's rows and search so the list cannot show the wrong agent's models. */
export function beginAgentModelsRead(environmentId: EnvironmentId, agent: AgentKind): void {
  agentModels.set({ environment: environmentId, agent, models: [], problem: null, loading: true });
  agentModelSearch.set("");
}

/** Records the agent's catalog answer for the drawer's Models list. */
export function noteAgentModels(
  environmentId: EnvironmentId,
  agent: AgentKind,
  answer: { models: CatalogModel[]; problem: string | null },
): void {
  agentModels.set({
    environment: environmentId,
    agent,
    models: answer.models,
    problem: answer.problem,
    loading: false,
  });
}

/** Records why the drawer could not read the agent's catalog. */
export function failAgentModels(
  environmentId: EnvironmentId,
  agent: AgentKind,
  reason: string,
): void {
  agentModels.set({ environment: environmentId, agent, models: [], problem: reason, loading: false });
}

/** Updates one agent's arguments draft and retires its previous refusal. */
export function noteAgentArgsDraft(agent: AgentKind, value: string): void {
  argsDrafts.set({ ...argsDrafts(), [agent]: value });
  const currentRefusals = agentRefusals();
  if (agent in currentRefusals) {
    const next = { ...currentRefusals };
    delete next[agent];
    agentRefusals.set(next);
  }
}

/** Whether a write is already in flight for `agent`. */
export function agentSaving(agent: AgentKind): boolean {
  return savingAgents()[agent] === true;
}

/** Clears the window's daemon answer for a fresh open, so it cannot show the
 * previous open's answer while the new read is in flight. The section on screen is
 * the window's own state and starts at General with every mount. */
export function beginSettings(environmentId?: EnvironmentId): void {
  if (environmentId !== undefined) settingsEnvironment.set(environmentId);
  beginAgentsRead();
  readLaunchAtLogin();
}

/** Clears the previous agent settings read while a new one is in flight. */
export function beginAgentsRead(): void {
  agentsSnapshot.set(null);
  agentsUnsupported.set(false);
  agentsLoadError.set(null);
  binaryDrafts.set({});
  argsDrafts.set({});
  savingAgents.set({});
  agentRefusals.set({});
  agentModels.set(null);
  agentModelSearch.set("");
}

/** Records what the daemon says for every adapted agent. On an initial read
 * (`syncAgent === undefined`), every input follows the daemon's stored path; on
 * a single-agent update, only that agent's field is synced so unsaved edits in
 * other agents' fields are preserved. */
export function noteSettingsAgents(snapshot: AgentSettings, syncAgent?: AgentKind): void {
  agentsSnapshot.set(snapshot);
  agentsUnsupported.set(false);
  agentsLoadError.set(null);
  if (syncAgent === undefined) {
    const nextDrafts: Partial<Record<AgentKind, string>> = {};
    const nextArgs: Partial<Record<AgentKind, string>> = {};
    for (const entry of snapshot.agents) {
      nextDrafts[entry.agent] = entry.binaryPath ?? "";
      nextArgs[entry.agent] = entry.args.join(" ");
    }
    binaryDrafts.set(nextDrafts);
    argsDrafts.set(nextArgs);
  } else {
    const entry = snapshot.agents.find((item) => item.agent === syncAgent);
    if (entry !== undefined) {
      binaryDrafts.set({ ...binaryDrafts(), [syncAgent]: entry.binaryPath ?? "" });
      argsDrafts.set({ ...argsDrafts(), [syncAgent]: entry.args.join(" ") });
    }
  }
}

/** Records that the selected remote daemon does not implement `environment.agents`. */
export function noteAgentsUnsupported(unsupported: boolean): void {
  agentsUnsupported.set(unsupported);
}

/** Records a read failure for `environment.agents`. */
export function noteAgentsLoadError(message: string | null): void {
  agentsLoadError.set(message);
}

/** Updates one agent's binary-path draft and retires its previous refusal. */
export function noteAgentBinaryDraft(agent: AgentKind, value: string): void {
  binaryDrafts.set({ ...binaryDrafts(), [agent]: value });
  const currentRefusals = agentRefusals();
  if (agent in currentRefusals) {
    const next = { ...currentRefusals };
    delete next[agent];
    agentRefusals.set(next);
  }
}

/** Marks one agent's write as in flight or settled. */
export function noteAgentSaving(agent: AgentKind, active: boolean): void {
  savingAgents.set({ ...savingAgents(), [agent]: active });
}

/** Records or clears the daemon's refusal for one agent's write. */
export function noteAgentRefusal(agent: AgentKind, message: string | null): void {
  const next = { ...agentRefusals() };
  if (message === null) delete next[agent];
  else next[agent] = message;
  agentRefusals.set(next);
}

export type SettingsWindowProps = {
  startupProblem: () => StartupProblem | null;
  onCopyDetails: () => void;
  onToggleAgent: (agent: AgentKind, enabled: boolean) => void;
  onSaveAgentBinary: (agent: AgentKind) => void;
  onClearAgentBinary: (agent: AgentKind) => void;
  /** Saves the launch arguments typed for one agent, or clears them when empty. */
  onSaveAgentArgs: (agent: AgentKind) => void;
  /** Clears one agent's launch arguments so its own command line is the whole of it. */
  onClearAgentArgs: (agent: AgentKind) => void;
  /** Reads one agent's catalog again for the drawer's Models list. */
  onRefreshAgentModels: (agent: AgentKind) => void;
  onClose: () => void;
  /** Every project the window knows, in the order the list draws it: local first,
   * then the environments in their session order. */
  projects: () => ReadonlyArray<{ id: string; daemonId: string; label: string; path: string; environmentId: EnvironmentId }>;
  /** Whether the window registered this project itself, which is not a project
   * the user chose: it is the window's own checkout, and nothing asks it to go. */
  implicit: (id: string) => boolean;
  /** One deletion in flight, by its scoped id. */
  projectsBusy: () => string | null;
  projectDeleteError: () => string;
  onRemoveProject: (id: string) => void;
  deletingProject: () => { id: string; label: string; path: string } | null;
  onCancelRemoveProject: () => void;
  onConfirmRemoveProject: (id: string) => void;
};

export function SettingsWindow(props: SettingsWindowProps) {
  return (
    <Window
      id="settings"
      title={t("settings.title")}
      titleBar={{ style: "hidden", height: DEFAULT_TITLE_BAR_HEIGHT }}
      defaultSize={{ width: 700, height: 520 }}
      minSize={{ width: 600, height: 420 }}
      defaultPosition="parentCenter"
      resizable={true}
      maximizable={false}
      restoreBounds={true}
      closeOnPress={true}
      closeOnEscape={true}
      onOpenChange={(event) => {
        if (!event.open) props.onClose();
      }}
    >
      <SettingsWindowBody
        startupProblem={props.startupProblem}
        onCopyDetails={props.onCopyDetails}
        onToggleAgent={props.onToggleAgent}
        onSaveAgentBinary={props.onSaveAgentBinary}
        onClearAgentBinary={props.onClearAgentBinary}
        onSaveAgentArgs={props.onSaveAgentArgs}
        onClearAgentArgs={props.onClearAgentArgs}
        onRefreshAgentModels={props.onRefreshAgentModels}
        onClose={props.onClose}
        projects={props.projects}
        implicit={props.implicit}
        projectsBusy={props.projectsBusy}
        projectDeleteError={props.projectDeleteError}
        onRemoveProject={props.onRemoveProject}
        deletingProject={props.deletingProject}
        onCancelRemoveProject={props.onCancelRemoveProject}
        onConfirmRemoveProject={props.onConfirmRemoveProject}
      />
    </Window>
  );
}

function SettingsWindowBody(props: SettingsWindowProps) {
  /* Inside `<Window>` so `currentWindow()` returns the Settings window's ref. */
  const win = isAvailable ? currentWindow() : null;
  const barHeight = () => win?.titleBar().height || DEFAULT_TITLE_BAR_HEIGHT;
  const leadingInset = () => win?.titleBar().left ?? 0;
  const trailingInset = () => win?.titleBar().right ?? 0;

  /* The section on screen: this window's own state, starting at General. */
  const section = signal<SettingsSectionId>("general");
  /* Selected host in the SSH config picker before pressing Add. */
  const selectedSshHost = signal<string | null>(null);
  /* Which agent row currently has its inline binary-path drawer expanded. */
  const expandedAgent = signal<AgentKind | null>(null);
  /* The relay server URL being typed, seeded from the daemon's saved value. */
  const relayDraft = signal("");
  /* The relay registration key being typed; never read back from the daemon. */
  const relayKeyDraft = signal("");

  /* A drawer's Models list is that agent's own catalog on the machine on screen,
   * so it is read when the drawer opens rather than kept for the window's life: the
   * agent, not this window, decides what it offers. */
  effect(() => {
    const agent = expandedAgent();
    if (section() !== "agents" || agent === null) return;
    props.onRefreshAgentModels(agent);
  });

  /* The remote environment list is native state, so it is read when its page is
   * opened rather than kept for the window's life: another window, or an ssh config
   * edit, must not be hidden behind a list read on a previous open. */
  effect(() => {
    if (section() === "environments") {
      beginEnvironments();
      void refreshLanStatus();
      void refreshRelayStatus().then(() => {
        if (relayDraft() === "") relayDraft.set(relayStatus().serverUrl);
      });
    }
  });

  const relayStateLabel = (state: RelayState): string => t(`settings.relay.state.${state}`);
  /* The address the switch would dial: what is typed, else the saved one. Until
   * one of them exists the tunnel cannot open, so the switch waits for it rather
   * than sending a request the daemon refuses. */
  const relayServerReady = () => relayDraft().trim() !== "" || relayStatus().serverUrl !== "";

  const selectedEnvironment = () =>
    environmentSessions().find((session) => session.id === settingsEnvironment()) ?? null;
  const ready = () => selectedEnvironment()?.status === "live";
  const startupText = () => props.startupProblem()?.message ?? "";
  const canCopy = () => props.startupProblem() !== null;

  const statusLabel = (session: EnvironmentSession) =>
    session.status === "live"
      ? t("environment.connected")
      : session.status === "down"
        ? t("environment.disconnected")
        : session.status === "reconnecting"
          ? t("environment.reconnecting")
          : session.stage === ""
            ? t("environment.connecting")
            : t(`environment.stage.${session.stage}`);
  const statusColor = (session: EnvironmentSession) =>
    session.status === "live"
      ? palette.updateForeground
      : session.status === "down"
        ? palette.errorForeground
        : session.status === "reconnecting"
          ? palette.warning
          : palette.mutedForeground;
  const statusDot = (session: EnvironmentSession) =>
    session.status === "live"
      ? palette.update
      : session.status === "down"
        ? palette.error
        : session.status === "reconnecting"
          ? palette.warning
          : palette.secondaryLabel;

  return (
    <View
      testID="settings-window"
      style={{
        flex: 1,
        flexDirection: "row",
        minHeight: 0,
        backgroundColor: palette.groupedSurface,
      }}
    >
      {/* Left sidebar */}
      <View
        style={{
          width: SIDEBAR_WIDTH,
          flexShrink: 0,
          backgroundColor: palette.sidebar,
          borderRightWidth: 1,
          borderRightColor: palette.sidebarBorder,
        }}
      >
        <View
          desktop={{ windowDrag: true }}
          style={{
            height: barHeight(),
            flexShrink: 0,
            paddingLeft: Math.max(14, leadingInset() + 8),
            paddingRight: 12,
          }}
        />
        <View
          role="tablist"
          style={{
            flexDirection: "column",
            paddingHorizontal: 8,
            paddingTop: 2,
            gap: 2,
          }}
        >
          <Each of={SECTIONS} key={(item) => item.id}>
            {(item) => {
              const entry = item();
              return (
                <SettingsNavItem
                  testID={`settings-nav-${entry.id}`}
                  label={t(`settings.${entry.id}`)}
                  icon={entry.icon}
                  selected={section() === entry.id}
                  onPress={() => section.set(entry.id)}
                />
              );
            }}
          </Each>
        </View>
        <View style={{ flex: 1 }} />
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 10,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Text style={{ color: palette.sidebarMutedForeground, fontSize: 11, fontWeight: "500" }}>
            {`v${build.version ?? "?"}`}
          </Text>
          <Text style={{ color: palette.sidebarMutedForeground, fontSize: 10, fontFamily: "monospace" }}>
            {build.development ? t("settings.development") : t("settings.release")}
          </Text>
        </View>
      </View>

      {/* Right content column */}
      <View
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          backgroundColor: palette.groupedSurface,
        }}
      >
        <View
          desktop={{ windowDrag: true }}
          style={{
            height: barHeight(),
            flexShrink: 0,
            flexDirection: "row",
            alignItems: "center",
            paddingLeft: 22,
            paddingRight: Math.max(22, trailingInset() + 12),
            borderBottomWidth: 1,
            borderBottomColor: palette.border,
          }}
        >
          <Text
            testID="settings-section-title"
            style={{
              color: palette.foreground,
              fontSize: 15,
              fontWeight: "600",
              letterSpacing: -0.2,
              numberOfLines: 1,
            }}
          >
            {t(`settings.${section()}`)}
          </Text>
        </View>

        <Scroll
          style={{ flex: 1, minHeight: 0 }}
          contentStyle={{
            paddingHorizontal: 22,
            paddingTop: 18,
            paddingBottom: 24,
            gap: 18,
          }}
        >
          <If when={section() === "general"}>
            <SettingsSection testID="settings-interface" title={t("settings.interfaceSection")}>
              <SettingsRow
                first
                title={t("settings.theme.row")}
                description={t("settings.theme.description")}
                control={
                  <Select
                    testID="settings-theme-select"
                    accessibilityLabel={t("settings.theme.row")}
                    value={themeAppearance()}
                    items={THEME_APPEARANCES.map((o) => ({ value: o, title: t(`settings.theme.${o}`) }))}
                    onChange={(v) => {
                      if (v === "system" || v === "light" || v === "dark") setThemeAppearance(v);
                    }}
                  />
                }
              />
              <SettingsRow
                title={t("settings.textScale.row")}
                description={t("settings.textScale.description")}
                control={
                  <Select
                    testID="settings-text-scale-select"
                    accessibilityLabel={t("settings.textScale.row")}
                    value={appTextScale()}
                    items={TEXT_SCALE_CHOICES.map((c) => ({ value: c, title: t(`settings.textScale.${c}`) }))}
                    onChange={(v) => {
                      if (v === "system" || v === "small" || v === "default" || v === "large") setAppTextScale(v);
                    }}
                  />
                }
              />
              <SettingsRow
                title={t("settings.language.row")}
                description={t("settings.language.description")}
                control={
                  <Select
                    testID="settings-language-select"
                    accessibilityLabel={t("settings.language.row")}
                    value={appLanguage()}
                    items={LANGUAGE_CHOICES.map((c) => ({
                      value: c,
                      title: c === "system" ? t("settings.language.system") : (languageName(c) ?? c),
                    }))}
                    onChange={(v) => {
                      if (v === "system" || v === "en" || v === "zh" || v === "ja") setAppLanguage(v);
                    }}
                  />
                }
              />
            </SettingsSection>

            <If when={!launchUnsupported()}>
              <SettingsSection testID="settings-startup" title={t("settings.startup.section")}>
                <SettingsRow
                  first
                  title={t("settings.startup.row")}
                  description={t("settings.startup.description")}
                  control={
                    <SettingsSwitch
                      testID="settings-launch-at-login"
                      accessibilityLabel={t("settings.startup.row")}
                      checked={launchAtLogin() ?? false}
                      disabled={launchAtLogin() === null}
                      onChange={(checked) => toggleLaunchAtLogin(checked)}
                    />
                  }
                >
                  <If when={launchProblem() !== null}>
                    <Text testID="settings-launch-problem" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17 }}>
                      {launchProblem() ?? ""}
                    </Text>
                  </If>
                </SettingsRow>
              </SettingsSection>
            </If>
          </If>

          <If when={section() === "environments"}>
            <SettingsSection testID="settings-environments" title={t("settings.environments")}>
              <Each of={environmentSessions()} key={(session) => session.id}>
                {(item) => {
                  const session = item();
                  const local = session.id === LOCAL_ENVIRONMENT;
                  return (
                    <SettingsRow
                      first={local}
                      icon={<Icon src={local ? monitorIcon : serverIcon} size={15} tint={palette.iconMuted} style={{ flexShrink: 0 }} />}
                      title={local ? t("environment.thisMac") : session.label}
                      description={
                        local
                          ? t("settings.env.thisComputerDescription")
                          : session.status === "live"
                            ? t("settings.env.liveDescription")
                            : session.error !== ""
                              ? session.error
                              : session.status === "connecting"
                                ? session.stage === "downloading"
                                  ? t("settings.env.downloadingDaemon", { environment: session.label })
                                  : session.stage === "installing"
                                    ? t("settings.env.installingDaemon", { environment: session.label })
                                    : t("settings.env.preparingDaemon", { environment: session.label })
                                : t("settings.env.notConnected")
                      }
                      control={
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                          <StatusPill
                            testID={local ? "settings-connection" : `settings-connection-${session.id}`}
                            label={statusLabel(session)}
                            color={statusColor(session)}
                            dot={statusDot(session)}
                          />
                          <If when={session.status !== "live"}>
                            <SettingsButton
                              testID={`settings-retry-${session.id}`}
                              label={t("common.retry")}
                              enabled={environmentBusy() === null}
                              onPress={() => {
                                void retryEnvironment(session.id);
                              }}
                            />
                          </If>
                          <If when={!local}>
                            <SettingsButton
                              testID={`settings-remove-environment-${session.id}`}
                              label={t("common.remove")}
                              enabled={environmentBusy() === null}
                              onPress={() => removeEnvironment(session.id)}
                            />
                          </If>
                        </View>
                      }
                    />
                  );
                }}
              </Each>
              <If when={startupText() !== ""}>
                <SettingsRow
                  title={t("settings.pi.problem")}
                  control={
                    <SettingsButton
                      testID="settings-copy-details-inline"
                      label={t("common.copyDetails")}
                      enabled={canCopy()}
                      onPress={props.onCopyDetails}
                    />
                  }
                >
                  <Text testID="settings-environment-problem" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17 }}>
                    {startupText()}
                  </Text>
                </SettingsRow>
              </If>
            </SettingsSection>

            <SettingsSection testID="settings-add-environment" title={t("settings.env.addEnvironment")}>
              <SettingsRow
                first
                title={t("settings.env.fromSshConfig")}
                description={t("settings.env.sshDescription")}
              >
                <If when={sshHosts().length === 0}>
                  <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17 }}>
                    {t("settings.env.noHosts")}
                  </Text>
                </If>
                <If when={sshHosts().length > 0}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Select
                      testID="settings-ssh-host-select"
                      accessibilityLabel={t("settings.env.fromSshConfig")}
                      searchable
                      fullWidth
                      placeholder={t("settings.env.selectSshPlaceholder")}
                      searchPlaceholder={t("settings.env.searchSshPlaceholder")}
                      searchAccessibilityLabel={t("settings.env.searchSshPlaceholder")}
                      emptyText={t("settings.env.noMatchingHosts")}
                      value={selectedSshHost()}
                      items={sshHosts().map((host) => {
                        const detail = hostDetail(host);
                        const added = environmentSessions().some((s) => s.id === host.alias);
                        return {
                          value: host.alias,
                          title: detail !== "" ? `${host.alias} (${detail})` : host.alias,
                          keywords: detail !== "" ? [detail] : undefined,
                          disabled: added,
                        };
                      })}
                      onChange={(v) => selectedSshHost.set(v)}
                    />
                    <SettingsButton
                      testID="settings-ssh-host-add"
                      label={environmentBusy() !== null && environmentBusy() === selectedSshHost() ? t("common.adding") : t("common.add")}
                      primary
                      enabled={
                        selectedSshHost() !== null
                        && environmentBusy() === null
                        && !environmentSessions().some((s) => s.id === selectedSshHost())
                      }
                      onPress={() => {
                        const alias = selectedSshHost();
                        if (alias !== null) {
                          addEnvironment(alias);
                          selectedSshHost.set(null);
                        }
                      }}
                    />
                  </View>
                </If>
              </SettingsRow>
              <SettingsRow
                title={t("settings.env.orTarget")}
                description={t("settings.env.targetDescription")}
              >
                <View style={{ gap: 6 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <SettingsField
                      testID="environment-target-input"
                      value={environmentDraft()}
                      placeholder={t("settings.env.targetPlaceholder")}
                      monospace
                      style={{ flex: 1, minWidth: 0 }}
                      onChange={(v) => noteEnvironmentDraft(v)}
                    />
                    <SettingsButton
                      testID="settings-add-environment-confirm"
                      label={t("common.add")}
                      primary
                      enabled={environmentDraft().trim() !== "" && environmentBusy() === null}
                      onPress={() => addEnvironment(environmentDraft())}
                    />
                  </View>
                  <If when={environmentError() !== null}>
                    <Text testID="settings-environment-error" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17 }}>
                      {environmentError() ?? ""}
                    </Text>
                  </If>
                </View>
              </SettingsRow>
            </SettingsSection>

            <SettingsSection testID="settings-lan-section" title={t("settings.lan.section")}>
              <SettingsRow
                first
                title={t("settings.lan.enableRow")}
                description={t("settings.lan.enableDescription")}
                control={
                  <SettingsSwitch
                    testID="settings-lan-toggle"
                    accessibilityLabel={t("settings.lan.enableRow")}
                    checked={lanStatus().enabled}
                    disabled={lanBusy()}
                    onChange={(checked) => void setLanEnabled(checked)}
                  />
                }
              />
              <SettingsRow
                title={t("settings.lan.addresses")}
                control={
                  <SettingsValue
                    value={
                      lanStatus().listening && lanStatus().addresses.length > 0
                        ? lanStatus().addresses.join(", ")
                        : lanStatus().listening && lanStatus().port > 0
                          ? `0.0.0.0:${lanStatus().port}`
                          : t("settings.lan.notListening")
                    }
                  />
                }
              />
              <If when={lanStatus().enabled}>
                <SettingsRow
                  title={t("settings.lan.pairRow")}
                  description={t("settings.lan.pairDescription")}
                  control={
                    <SettingsButton
                      testID="settings-lan-pair-code"
                      label={t("settings.lan.generateCode")}
                      primary
                      enabled={!lanBusy() && lanStatus().listening}
                      onPress={() => void createLanPairingCode()}
                    />
                  }
                >
                  <If when={lanStatus().activePairingCode !== null}>
                    <Text
                      testID="settings-lan-active-code"
                      style={{
                        color: palette.foreground,
                        fontSize: 15,
                        fontWeight: "600",
                        fontFamily: "monospace",
                        letterSpacing: 1.5,
                      }}
                    >
                      {t("settings.lan.codeExpires", {
                        code: lanStatus().activePairingCode?.code ?? "",
                        minutes: Math.max(
                          1,
                          Math.ceil(((lanStatus().activePairingCode?.expiresAtMs ?? 0) - Date.now()) / 60_000),
                        ),
                      })}
                    </Text>
                  </If>
                </SettingsRow>
              </If>
              <SettingsRow title={t("settings.lan.pairedDevices")}>
                <View style={{ gap: 6 }}>
                  <If when={lanStatus().clients.length === 0}>
                    <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17 }}>
                      {t("settings.lan.noDevices")}
                    </Text>
                  </If>
                  <Each of={lanStatus().clients} key={(client) => client.id}>
                    {(client) => (
                      <View
                        testID={`settings-lan-client-${client().id}`}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          paddingVertical: 2,
                        }}
                      >
                        <Text style={{ color: palette.foreground, fontSize: 13, fontWeight: "500" }}>
                          {client().name}
                        </Text>
                        <SettingsButton
                          testID={`settings-lan-revoke-${client().id}`}
                          label={t("settings.lan.revoke")}
                          enabled={!lanBusy()}
                          onPress={() => void revokeLanClient(client().id)}
                        />
                      </View>
                    )}
                  </Each>
                </View>
              </SettingsRow>
              <If when={lanError() !== null}>
                <View
                  style={{
                    paddingHorizontal: 14,
                    paddingBottom: 11,
                    borderTopWidth: 1,
                    borderTopColor: palette.border,
                    paddingTop: 10,
                  }}
                >
                  <Text testID="settings-lan-error" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17 }}>
                    {lanError() ?? ""}
                  </Text>
                </View>
              </If>
            </SettingsSection>

            <SettingsSection testID="settings-relay-section" title={t("settings.relay.section")}>
              <SettingsRow
                first
                title={t("settings.relay.enableRow")}
                description={t("settings.relay.enableDescription")}
                control={
                  <SettingsSwitch
                    testID="settings-relay-toggle"
                    accessibilityLabel={t("settings.relay.enableRow")}
                    checked={relayStatus().enabled}
                    disabled={relayBusy() || (!relayStatus().enabled && !relayServerReady())}
                    onChange={(checked) => {
                      /* Turning the tunnel on dials what was typed, saving the
                       * address and key in the same request; turning it off
                       * never saves an edit. */
                      const typed = relayDraft().trim();
                      const key = relayKeyDraft().trim();
                      const savesServer = checked && typed !== "" && typed !== relayStatus().serverUrl;
                      void setRelayEnabled(checked, savesServer ? typed : undefined, checked ? key : undefined).then((ok) => {
                        if (!ok) return;
                        if (savesServer) relayDraft.set(relayStatus().serverUrl);
                        if (checked && key !== "") relayKeyDraft.set("");
                      });
                    }}
                  />
                }
              >
                <If when={!relayStatus().enabled && !relayServerReady()}>
                  <Text
                    testID="settings-relay-needs-server"
                    style={{ color: palette.mutedForeground, fontSize: 11.5, lineHeight: 16 }}
                  >
                    {t("settings.relay.needsServer")}
                  </Text>
                </If>
              </SettingsRow>
              <SettingsRow
                title={t("settings.relay.serverRow")}
                description={t("settings.relay.serverDescription")}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <SettingsField
                    testID="settings-relay-url"
                    value={relayDraft()}
                    placeholder={t("settings.relay.serverPlaceholder")}
                    monospace
                    style={{ flex: 1, minWidth: 0 }}
                    onChange={(value) => relayDraft.set(value)}
                  />
                  <SettingsButton
                    testID="settings-relay-url-save"
                    label={t("settings.relay.saveServer")}
                    primary
                    enabled={
                      relayDraft().trim() !== ""
                      && relayDraft().trim() !== relayStatus().serverUrl
                      && !relayBusy()
                    }
                    onPress={() => {
                      const key = relayKeyDraft().trim();
                      void saveRelayServer(relayDraft().trim(), key === "" ? undefined : key).then((ok) => {
                        if (!ok) return;
                        relayDraft.set(relayStatus().serverUrl);
                        if (key !== "") relayKeyDraft.set("");
                      });
                    }}
                  />
                </View>
              </SettingsRow>
              <SettingsRow
                title={t("settings.relay.importRow")}
                description={t("settings.relay.importDescription")}
                control={
                  <SettingsButton
                    testID="settings-relay-import-alma"
                    label={t("settings.relay.importAction")}
                    enabled={!relayBusy()}
                    onPress={() => {
                      void importAlmaRelay().then((ok) => {
                        if (ok) relayDraft.set(relayStatus().serverUrl);
                      });
                    }}
                  />
                }
              />
              <SettingsRow
                title={t("settings.relay.keyRow")}
                description={
                  relayStatus().registrationKeySet
                    ? t("settings.relay.keyDescriptionSet")
                    : t("settings.relay.keyDescription")
                }
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <SettingsField
                    testID="settings-relay-key"
                    value={relayKeyDraft()}
                    placeholder={
                      relayStatus().registrationKeySet
                        ? t("settings.relay.keyPlaceholderSet")
                        : t("settings.relay.keyPlaceholder")
                    }
                    masked
                    style={{ flex: 1, minWidth: 0 }}
                    onChange={(value) => relayKeyDraft.set(value)}
                  />
                  <SettingsButton
                    testID="settings-relay-key-save"
                    label={t("settings.relay.saveKey")}
                    enabled={relayKeyDraft().trim() !== "" && !relayBusy()}
                    onPress={() => {
                      void configureRelay({ registrationKey: relayKeyDraft().trim() }).then((ok) => {
                        if (ok) relayKeyDraft.set("");
                      });
                    }}
                  />
                  <If when={relayStatus().registrationKeySet}>
                    <SettingsButton
                      testID="settings-relay-key-remove"
                      label={t("settings.relay.removeKey")}
                      enabled={!relayBusy()}
                      onPress={() => void removeRelayKey()}
                    />
                  </If>
                </View>
              </SettingsRow>
              <SettingsRow
                title={t("settings.relay.statusRow")}
                control={
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <SettingsValue value={relayStateLabel(relayStatus().state)} />
                    <SettingsButton
                      testID="settings-relay-refresh"
                      label={t("settings.relay.refresh")}
                      enabled={!relayBusy()}
                      onPress={() => void refreshRelayStatus()}
                    />
                  </View>
                }
              />
              <If when={relayStatus().enabled && relayStatus().connectCode !== ""}>
                <View>
                  <If when={relayQr() !== null}>
                    <SettingsRow
                      title={t("settings.relay.qrRow")}
                      description={t("settings.relay.qrDescription")}
                    >
                      <View style={{ alignItems: "center", paddingTop: 2 }}>
                        <Image
                          testID="settings-relay-qr"
                          src={relayQr()?.src ?? ""}
                          fadeDuration={0}
                          style={{ width: relayQr()?.pixels ?? 0, height: relayQr()?.pixels ?? 0 }}
                        />
                      </View>
                    </SettingsRow>
                  </If>
                  <SettingsRow
                    title={t("settings.relay.codeRow")}
                    description={t("settings.relay.codeDescription")}
                    control={
                      <SettingsButton
                        testID="settings-relay-rotate"
                        label={t("settings.relay.newCode")}
                        enabled={!relayBusy()}
                        onPress={() => void rotateRelayCode()}
                      />
                    }
                  >
                    <View style={{ gap: 4 }}>
                      <Text
                        testID="settings-relay-code"
                        style={{
                          color: palette.foreground,
                          fontSize: 12,
                          fontFamily: "monospace",
                        }}
                      >
                        {relayStatus().connectCode}
                      </Text>
                      <If when={relayStatus().pairingUrl !== null}>
                        <Text
                          testID="settings-relay-link"
                          style={{
                            color: palette.mutedForeground,
                            fontSize: 11,
                            lineHeight: 16,
                            fontFamily: "monospace",
                          }}
                        >
                          {relayStatus().pairingUrl ?? ""}
                        </Text>
                      </If>
                    </View>
                  </SettingsRow>
                </View>
              </If>
              <If when={relayError() !== null}>
                <View
                  style={{
                    paddingHorizontal: 14,
                    paddingBottom: 11,
                    borderTopWidth: 1,
                    borderTopColor: palette.border,
                    paddingTop: 10,
                  }}
                >
                  <Text testID="settings-relay-error" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17 }}>
                    {relayError() ?? ""}
                  </Text>
                </View>
              </If>
            </SettingsSection>
          </If>

          <If when={section() === "projects"}>
            <ProjectsSection
              testID="settings-projects"
              rows={() => props.projects()}
              implicit={props.implicit}
              busy={() => props.projectsBusy()}
              error={() => props.projectDeleteError()}
              onRemove={(id) => props.onRemoveProject(id)}
            />
          </If>

          <If when={section() === "agents"}>
            <View testID="settings-agents" style={{ gap: 12 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  paddingHorizontal: 2,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
                  <Text
                    testID="settings-agents-summary"
                    style={{
                      color: palette.foreground,
                      fontSize: 12,
                      fontWeight: "600",
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {t("settings.agentsPage.enabledCount", {
                      enabled:
                        agentsSnapshot()?.agents.filter((entry) => entry.enabled).length
                        ?? AGENT_CHOICES.length,
                      total: AGENT_CHOICES.length,
                    })}
                  </Text>
                  <If when={agentsSnapshot() !== null}>
                    <View
                      testID="settings-agents-path-source"
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: palette.border,
                        backgroundColor: palette.card,
                        paddingHorizontal: 7,
                        paddingVertical: 2.5,
                      }}
                    >
                      <Icon src={terminalIcon} size={11} tint={palette.mutedForeground} />
                      <Text style={{ color: palette.mutedForeground, fontSize: 11, fontWeight: "500" }}>
                        {agentsSnapshot()?.pathSource === "loginShell"
                          ? t("settings.agentsPage.pathSourceShortLoginShell")
                          : t("settings.agentsPage.pathSourceShortInherited")}
                      </Text>
                    </View>
                  </If>
                </View>
                <If when={environmentSessions().length > 1}>
                  <Select
                    testID="settings-agent-environment-select"
                    accessibilityLabel={t("settings.agentsPage.environment")}
                    value={settingsEnvironment()}
                    items={environmentSessions().map((s) => ({
                      value: s.id,
                      title: s.id === LOCAL_ENVIRONMENT ? t("environment.thisMac") : s.label,
                    }))}
                    onChange={(v) => {
                      if (v !== null) {
                        expandedAgent.set(null);
                        settingsEnvironment.set(v);
                      }
                    }}
                  />
                </If>
              </View>

              <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17, paddingHorizontal: 2 }}>
                {t("settings.agentsPage.description")}
              </Text>

              <If when={!ready()}>
                <Text testID="settings-unavailable" style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17, paddingHorizontal: 2 }}>
                  {t("settings.agentsPage.unavailable")}
                </Text>
              </If>

              <If when={ready() && agentsUnsupported()}>
                <Text testID="settings-agents-unsupported" style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17, paddingHorizontal: 2 }}>
                  {t("settings.agentsPage.unsupportedDaemon")}
                </Text>
              </If>

              <If when={ready() && agentsLoadError() !== null}>
                <Text testID="settings-agents-load-error" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17, paddingHorizontal: 2 }}>
                  {agentsLoadError() ?? ""}
                </Text>
              </If>

              <SettingsSection testID="settings-agents-list">
                <Each of={AGENT_CHOICES} key={(choice) => choice.id}>
                  {(item, idx) => {
                    const agent = item().id;
                    return (
                      <AgentSettingsRow
                        agent={agent}
                        first={idx() === 0}
                        ready={ready}
                        expanded={() => expandedAgent() === agent}
                        onToggleExpand={() =>
                          expandedAgent.set(expandedAgent() === agent ? null : agent)
                        }
                        onToggle={(enabled) => props.onToggleAgent(agent, enabled)}
                        onSaveBinary={() => props.onSaveAgentBinary(agent)}
                        onClearBinary={() => props.onClearAgentBinary(agent)}
                        onSaveArgs={() => props.onSaveAgentArgs(agent)}
                        onClearArgs={() => props.onClearAgentArgs(agent)}
                        onRefreshModels={() => props.onRefreshAgentModels(agent)}
                      />
                    );
                  }}
                </Each>
              </SettingsSection>
            </View>
          </If>

          <If when={section() === "about"}>
            <View testID="settings-about" style={{ gap: 18 }}>
              <SettingsSection>
                <View style={{ padding: 16, flexDirection: "row", alignItems: "center", gap: 14 }}>
                  <Image src={nexoIcon} style={{ width: 48, height: 48, borderRadius: 12 }} />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ color: palette.foreground, fontSize: 16, fontWeight: "700", letterSpacing: -0.3 }}>
                      {t("app.name")}
                    </Text>
                    <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>
                      {`v${build.version ?? t("common.unknown")} (${build.build ?? "?"})`}
                    </Text>
                  </View>
                  <View
                    style={{
                      flexShrink: 0,
                      borderRadius: 999,
                      borderWidth: 1,
                      borderColor: withAlpha(build.development ? palette.development : palette.release, 0.4),
                      backgroundColor: withAlpha(build.development ? palette.development : palette.release, 0.14),
                      paddingHorizontal: 9,
                      paddingVertical: 3,
                    }}
                  >
                    <Text style={{ color: build.development ? palette.development : palette.release, fontSize: 11, fontWeight: "600" }}>
                      {build.development ? t("settings.development") : t("settings.release")}
                    </Text>
                  </View>
                </View>
              </SettingsSection>

              <SettingsSection testID="settings-update" title={t("settings.update.section")}>
                <SettingsRow
                  first
                  title={t("settings.update.row")}
                  description={t("settings.update.description")}
                  control={
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Text
                        testID="settings-update-state"
                        style={{ color: updateTone(), fontSize: 12, lineHeight: 17, textAlign: "right", maxWidth: 200 }}
                      >
                        {updateSummary()}
                      </Text>
                      <If when={updateState().phase === "ready"}>
                        <SettingsButton
                          testID="settings-update-install"
                          label={t("settings.update.installNow")}
                          primary
                          enabled
                          onPress={() => void installUpdateNow()}
                        />
                      </If>
                      <If when={updateState().phase === "available"}>
                        <SettingsButton
                          testID="settings-update-open"
                          label={t("settings.update.openDownload")}
                          enabled
                          onPress={() => {
                            const url = updateState().url;
                            if (url !== null) void openUrl(url);
                          }}
                        />
                      </If>
                      <If when={updateState().phase === "downloading"}>
                        <SettingsButton
                          testID="settings-update-cancel"
                          label={t("settings.update.cancelDownload")}
                          enabled
                          onPress={() => cancelUpdateDownload()}
                        />
                      </If>
                      <If when={updateCanCheck()}>
                        <SettingsButton
                          testID="settings-update-check"
                          label={t("settings.update.check")}
                          enabled
                          onPress={() => void checkForUpdates()}
                        />
                      </If>
                    </View>
                  }
                />
                <SettingsRow
                  title={t("settings.update.channelTitle")}
                  description={t("settings.update.channelDescription")}
                  control={
                    <Select
                      testID="settings-update-channel-select"
                      accessibilityLabel={t("settings.update.channelTitle")}
                      value={currentChannel()}
                      disabled={updateState().phase === "unavailable"}
                      items={[
                        { value: "stable", title: t("settings.update.channelStable") },
                        { value: "preview", title: t("settings.update.channelPreview") },
                      ]}
                      onChange={(v) => {
                        if (v === "stable" || v === "preview") setChannel(v);
                      }}
                    />
                  }
                />
              </SettingsSection>

              <SettingsSection title={t("settings.pi.details")}>
                <SettingsRow
                  first
                  title={t("settings.version")}
                  control={<SettingsValue value={`${build.version ?? t("common.unknown")} (${build.build ?? "?"})`} />}
                />
                <SettingsRow
                  title={t("settings.channel")}
                  control={<SettingsValue value={build.development ? t("settings.development") : t("settings.release")} />}
                />
                <SettingsRow
                  title={t("settings.applicationId")}
                  control={<SettingsValue value={build.id ?? t("common.unknown")} />}
                />
                <SettingsRow
                  title={t("settings.pi.details")}
                  description={t("settings.pi.copyDetailsDescription")}
                  control={
                    <SettingsButton
                      testID="settings-copy-details"
                      label={t("common.copyDetails")}
                      enabled={canCopy()}
                      onPress={props.onCopyDetails}
                    />
                  }
                />
              </SettingsSection>
            </View>
          </If>
        </Scroll>
      </View>
      <If when={props.deletingProject() !== null}>
        <Dialog
          testID="delete-project-dialog"
          animation="none"
          backdropTestID="delete-project-backdrop"
          backdropStyle={{ backgroundColor: palette.scrim }}
          onOpenChange={(event) => { if (!event.open) props.onCancelRemoveProject(); }}
          style={{
            position: "absolute",
            top: 110,
            alignSelf: "center",
            width: 430,
            maxWidth: "92%",
            borderRadius: 16,
            borderWidth: 1,
            borderColor: palette.border,
            backgroundColor: palette.popover,
            padding: 18,
            gap: 9,
          }}
        >
          <Text testID="delete-project-title" style={{ color: palette.foreground, fontSize: 15, lineHeight: 21 }}>
            {t("dialogs.deleteProject.title", { title: props.deletingProject()?.label ?? "" })}
          </Text>
          <Text testID="delete-project-detail" style={{ color: palette.mutedForeground, fontSize: 13, lineHeight: 19 }}>
            {t("dialogs.deleteProject.body")}
          </Text>
          <Text testID="delete-project-path" style={{ color: palette.secondaryLabel, fontSize: 12, lineHeight: 18 }}>
            {props.deletingProject()?.path ?? ""}
          </Text>
          <View class="flex-row items-center justify-end" style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6, paddingTop: 6 }}>
            <DialogAction testID="delete-project-cancel" label={t("common.cancel")} disabled={() => false} onPress={props.onCancelRemoveProject} />
            <DialogAction
              testID="delete-project-delete"
              label={t("common.remove")}
              primary
              destructive
              disabled={() => false}
              onPress={() => {
                const target = props.deletingProject();
                if (target !== null) props.onConfirmRemoveProject(target.id);
              }}
            />
          </View>
        </Dialog>
      </If>
    </View>
  );
}

/** The address under one ssh-config host, or its other names. */
function hostDetail(host: SshHost): string {
  if (host.user !== "" || host.hostname !== "") {
    return `${host.user === "" ? "" : `${host.user}@`}${host.hostname}`;
  }
  return host.aliases.length > 0 ? t("settings.env.also", { aliases: host.aliases.join(", ") }) : "";
}

/** The models one agent offers, with a switch per row.
 *
 * The list is the agent's own catalog on the machine on screen, read when the
 * drawer opens: the agent decides what it has, and this only decides what the
 * pickers offer. Turning a row off hides it from the pickers and tells the agent
 * nothing, so a switch is a preference of this window and never a write to the
 * daemon — which is also why the switches work before the agent has a binary. */
function AgentModelsList(props: {
  agent: AgentKind;
  ready: () => boolean;
  onRefresh: () => void;
}) {
  const state = (): AgentModelsState | null => {
    const current = agentModelsState();
    if (current === null) return null;
    if (current.agent !== props.agent || current.environment !== settingsEnvironmentId()) return null;
    return current;
  };
  const models = () => state()?.models ?? [];
  const shown = () => filterModels(models(), agentModelQuery());
  const problem = () => state()?.problem ?? null;
  const loading = () => props.ready() && (state() === null || state()?.loading === true);
  const onCount = () => models().filter((model) => !isModelHidden(model)).length;
  const canRead = () => props.ready();

  return (
    <View style={{ gap: 8, paddingTop: 9, borderTopWidth: 1, borderTopColor: palette.border }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
          <Icon src={squareCheckIcon} size={12} tint={palette.mutedForeground} />
          <Text style={{ color: palette.foreground, fontSize: 11.5, fontWeight: "600" }}>
            {t("settings.agentsPage.models")}
          </Text>
          <If when={models().length > 0}>
            <Text
              testID={`settings-agent-models-count-${props.agent}`}
              style={{ color: palette.mutedForeground, fontSize: 11, fontVariant: ["tabular-nums"] }}
            >
              {t("settings.agentsPage.modelsOn", { on: onCount(), total: models().length })}
            </Text>
          </If>
        </View>
        <View
          testID={`settings-agent-models-refresh-${props.agent}`}
          role="button"
          accessibilityLabel={t("settings.agentsPage.refreshModels")}
          disabled={!canRead()}
          onPress={props.onRefresh}
          hoverStyle={{ backgroundColor: withAlpha(palette.foreground, 0.06) }}
          activeStyle={{ transform: `scale(${SCALE.press})` }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            borderRadius: 6,
            paddingHorizontal: 7,
            paddingVertical: 3,
            opacity: canRead() ? 1 : 0.45,
            cursor: canRead() ? "pointer" : "default",
            transitionProperty: "background-color, transform",
            transitionDuration: duration(MOTION.instant),
            transitionTimingFunction: EASE.settle,
          }}
        >
          <Icon src={refreshIcon} size={11} tint={palette.foreground} />
          <Text style={{ color: palette.foreground, fontSize: 11, fontWeight: "500" }}>
            {t("settings.agentsPage.refreshModels")}
          </Text>
        </View>
      </View>

      <If when={loading()}>
        <Text
          testID={`settings-agent-models-loading-${props.agent}`}
          style={{ color: palette.mutedForeground, fontSize: 11.5 }}
        >
          {t("settings.agentsPage.modelsLoading")}
        </Text>
      </If>

      <If when={!loading() && problem() !== null}>
        <Text
          testID={`settings-agent-models-problem-${props.agent}`}
          style={{ color: palette.mutedForeground, fontSize: 11.5, lineHeight: 16 }}
        >
          {problem() ?? ""}
        </Text>
      </If>

      <If when={!loading() && problem() === null && models().length === 0}>
        <Text style={{ color: palette.mutedForeground, fontSize: 11.5 }}>
          {t("settings.agentsPage.modelsEmpty")}
        </Text>
      </If>

      <If when={models().length > 0}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <SettingsField
            testID={`settings-agent-models-search-${props.agent}`}
            value={agentModelQuery()}
            placeholder={t("settings.agentsPage.searchModels")}
            style={{ flex: 1, minWidth: 0, backgroundColor: palette.card }}
            onChange={(value) => noteAgentModelQuery(value)}
          />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <View
              testID={`settings-agent-models-all-${props.agent}`}
              role="button"
              accessibilityLabel={t("settings.agentsPage.modelsAll")}
              onPress={() => setModelsHidden(shown(), false)}
              hoverStyle={{ backgroundColor: withAlpha(palette.foreground, 0.06) }}
              style={{
                borderRadius: 6,
                paddingHorizontal: 7,
                paddingVertical: 3,
                cursor: "pointer",
                transitionProperty: "background-color",
                transitionDuration: duration(MOTION.instant),
                transitionTimingFunction: EASE.out,
              }}
            >
              <Text style={{ color: palette.mutedForeground, fontSize: 11, fontWeight: "500" }}>
                {t("settings.agentsPage.modelsAll")}
              </Text>
            </View>
            <View
              testID={`settings-agent-models-invert-${props.agent}`}
              role="button"
              accessibilityLabel={t("settings.agentsPage.modelsInvert")}
              onPress={() => invertModelsHidden(shown())}
              hoverStyle={{ backgroundColor: withAlpha(palette.foreground, 0.06) }}
              style={{
                borderRadius: 6,
                paddingHorizontal: 7,
                paddingVertical: 3,
                cursor: "pointer",
                transitionProperty: "background-color",
                transitionDuration: duration(MOTION.instant),
                transitionTimingFunction: EASE.out,
              }}
            >
              <Text style={{ color: palette.mutedForeground, fontSize: 11, fontWeight: "500" }}>
                {t("settings.agentsPage.modelsInvert")}
              </Text>
            </View>
          </View>
        </View>

        <View
          testID={`settings-agent-models-${props.agent}`}
          style={{
            borderRadius: 8,
            borderWidth: 1,
            borderColor: palette.border,
            backgroundColor: palette.card,
            paddingHorizontal: 4,
            paddingVertical: 4,
            gap: 1,
          }}
        >
          <Each of={shown()} key={(model) => `${model.provider}/${model.id}`}>
            {(item) => {
              const model = item();
              const on = () => !isModelHidden(model);
              return (
                <View
                  testID={`settings-agent-model-${props.agent}-${model.provider}-${model.id}`}
                  role="checkbox"
                  accessibilityLabel={model.name}
                  accessibilityState={{ checked: on() }}
                  onPress={() => setModelHidden(model, on())}
                  hoverStyle={{ backgroundColor: withAlpha(palette.foreground, 0.05) }}
                  activeStyle={{ transform: `scale(${SCALE.press})` }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 7,
                    paddingVertical: 5,
                    borderRadius: 6,
                    cursor: "pointer",
                    transitionProperty: "background-color, transform",
                    transitionDuration: duration(MOTION.instant),
                    transitionTimingFunction: EASE.settle,
                  }}
                >
                  <Icon
                    src={on() ? squareCheckIcon : squareIcon}
                    size={14}
                    tint={on() ? palette.foreground : palette.iconMuted}
                    style={{ flexShrink: 0 }}
                  />
                  <Text
                    style={{
                      flex: 1,
                      minWidth: 0,
                      color: on() ? palette.foreground : palette.mutedForeground,
                      fontSize: 12,
                      numberOfLines: 1,
                      textOverflow: "ellipsis",
                    }}
                  >
                    {model.name}
                  </Text>
                  <Text
                    style={{
                      flexShrink: 0,
                      color: palette.mutedForeground,
                      fontSize: 11,
                      numberOfLines: 1,
                    }}
                  >
                    {model.provider}
                  </Text>
                </View>
              );
            }}
          </Each>
          <If when={shown().length === 0}>
            <Text style={{ color: palette.mutedForeground, fontSize: 11.5, paddingHorizontal: 7, paddingVertical: 6 }}>
              {t("settings.agentsPage.noMatchingModels")}
            </Text>
          </If>
        </View>
      </If>
    </View>
  );
}

/** One collapsible provider row inside the unified Agents surface: compact by
 * default so all adapted agents are visible at a glance, expanding an indented
 * recessed binary-path drawer on click. */
function AgentSettingsRow(props: {
  agent: AgentKind;
  first: boolean;
  ready: () => boolean;
  expanded: () => boolean;
  onToggleExpand: () => void;
  onToggle: (enabled: boolean) => void;
  onSaveBinary: () => void;
  onClearBinary: () => void;
  onSaveArgs: () => void;
  onClearArgs: () => void;
  onRefreshModels: () => void;
}) {
  const mark = agentMark(props.agent);
  const config = (): AgentConfig | null =>
    agentsSnapshot()?.agents.find((entry) => entry.agent === props.agent) ?? null;
  const enabled = () => config()?.enabled ?? true;
  const configured = () => config()?.binaryPath ?? "";
  const configuredArgs = () => config()?.args ?? [];
  const argsDraft = () => argsDrafts()[props.agent] ?? "";
  const resolved = () => config()?.resolved ?? null;
  const problem = () => config()?.problem ?? null;
  const draft = () => binaryDrafts()[props.agent] ?? "";
  const saving = () => savingAgents()[props.agent] === true;
  const refusal = () => agentRefusals()[props.agent] ?? null;
  const loading = () => props.ready() && config() === null && !agentsUnsupported() && agentsLoadError() === null;
  const interactive = () => props.ready() && config() !== null && !saving() && !agentsUnsupported();
  const canSave = () => interactive() && draft().trim() !== configured();
  const canClear = () => interactive() && configured() !== "";
  /* The daemon reads the field as words, so the same words mean the same list: a
   * save that would not change the list is not offered. */
  const argsWords = (text: string) => text.split(/\s+/).filter((word) => word !== "");
  const canSaveArgs = () =>
    interactive() && argsWords(argsDraft()).join(" ") !== configuredArgs().join(" ");
  const canClearArgs = () => interactive() && configuredArgs().length > 0;
  const isOpen = () => props.expanded() && !agentsUnsupported();

  const statusKind = (): "loading" | "disabled" | "ready" | "missing" => {
    if (loading()) return "loading";
    if (!enabled()) return "disabled";
    return resolved() !== null ? "ready" : "missing";
  };

  const badgeLabel = () => {
    const kind = statusKind();
    if (kind === "loading") return t("settings.agentsPage.statusLoading");
    if (kind === "disabled") return t("settings.agentsPage.statusDisabled");
    if (kind === "ready") return t("settings.agentsPage.statusReady");
    return t("settings.agentsPage.statusMissing");
  };
  const badgeBg = () => {
    const kind = statusKind();
    if (kind === "ready") return withAlpha(palette.success, 0.12);
    if (kind === "missing") return withAlpha(palette.warning, 0.14);
    return palette.muted;
  };
  const badgeBorder = () => {
    const kind = statusKind();
    if (kind === "ready") return withAlpha(palette.success, 0.28);
    if (kind === "missing") return withAlpha(palette.warning, 0.32);
    return palette.border;
  };
  const badgeDot = () => {
    const kind = statusKind();
    if (kind === "ready") return palette.success;
    if (kind === "missing") return palette.warning;
    return palette.secondaryLabel;
  };
  const badgeText = () => {
    const kind = statusKind();
    if (kind === "ready" || kind === "missing") return palette.foreground;
    return palette.mutedForeground;
  };

  const subtitlePath = () => (!loading() && enabled() ? resolved() : null);
  const showMissingHint = () => !loading() && enabled() && config() !== null && resolved() === null;

  return (
    <View
      testID={`settings-agent-${props.agent}`}
      style={{
        borderTopWidth: props.first ? 0 : 1,
        borderTopColor: palette.border,
      }}
    >
      <View
        hoverStyle={{
          backgroundColor: isOpen()
            ? withAlpha(palette.primary, 0.05)
            : withAlpha(palette.foreground, 0.025),
        }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 14,
          paddingVertical: 10,
          gap: 10,
          backgroundColor: isOpen() ? withAlpha(palette.primary, 0.035) : "transparent",
          transitionProperty: "background-color",
          transitionDuration: duration(MOTION.instant),
          transitionTimingFunction: EASE.out,
        }}
      >
        {/* Main clickable area expands/collapses the inline binary-path drawer */}
        <View
          testID={`settings-agent-row-${props.agent}`}
          role="button"
          accessibilityLabel={t("settings.agentsPage.configure", { name: agentName(props.agent) })}
          accessibilityState={{ expanded: isOpen() }}
          onPress={props.onToggleExpand}
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            cursor: "pointer",
          }}
        >
          <View
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: palette.border,
              backgroundColor: palette.muted,
              boxShadow: [{ x: 0, y: 1, blur: 2, color: withAlpha(palette.shadow, 0.25) }],
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              opacity: enabled() ? 1 : 0.42,
            }}
          >
            <Icon src={mark.src} size={16} tint={mark.tint} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text
                style={{
                  color: enabled() ? palette.foreground : palette.mutedForeground,
                  fontSize: 13.5,
                  fontWeight: "600",
                  letterSpacing: -0.15,
                  numberOfLines: 1,
                }}
              >
                {agentName(props.agent)}
              </Text>
              <If when={configured() !== ""}>
                <View
                  testID={`settings-agent-custom-${props.agent}`}
                  style={{
                    borderRadius: 5,
                    backgroundColor: withAlpha(palette.primary, 0.12),
                    paddingHorizontal: 5.5,
                    paddingVertical: 1,
                    flexShrink: 0,
                  }}
                >
                  <Text style={{ color: palette.primary, fontSize: 10, fontWeight: "600" }}>
                    {t("settings.agentsPage.customPathActive")}
                  </Text>
                </View>
              </If>
            </View>
            <If when={subtitlePath() !== null}>
              <Text
                tooltip={tip(subtitlePath() ?? "")}
                style={{
                  color: palette.mutedForeground,
                  fontSize: 11.5,
                  lineHeight: 15,
                  fontFamily: "monospace",
                  numberOfLines: 1,
                  textOverflow: "ellipsis-middle",
                }}
              >
                {subtitlePath() ?? ""}
              </Text>
            </If>
            <If when={showMissingHint()}>
              <Text
                style={{
                  color: palette.warning,
                  fontSize: 11.5,
                  lineHeight: 15,
                  numberOfLines: 1,
                }}
              >
                {t("settings.agentsPage.missingHint")}
              </Text>
            </If>
          </View>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              flexShrink: 0,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: badgeBorder(),
              backgroundColor: badgeBg(),
              paddingHorizontal: 8,
              paddingVertical: 2.5,
            }}
          >
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: badgeDot(),
              }}
            />
            <Text
              testID={`settings-agent-status-${props.agent}`}
              style={{ color: badgeText(), fontSize: 11, fontWeight: "500" }}
            >
              {badgeLabel()}
            </Text>
          </View>
        </View>

        {/* Independent trailing controls: Switch + rotating disclosure chevron */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <SettingsSwitch
            testID={`settings-agent-toggle-${props.agent}`}
            accessibilityLabel={t("settings.agentsPage.toggleLabel", { name: agentName(props.agent) })}
            checked={enabled()}
            disabled={!interactive()}
            onChange={(checked) => props.onToggle(checked)}
          />
          <View
            testID={`settings-agent-expand-${props.agent}`}
            role="button"
            accessibilityLabel={t("settings.agentsPage.configure", { name: agentName(props.agent) })}
            accessibilityState={{ expanded: isOpen() }}
            onPress={props.onToggleExpand}
            hoverStyle={{ backgroundColor: withAlpha(palette.foreground, 0.06) }}
            activeStyle={{ transform: `scale(${SCALE.press})` }}
            style={{
              width: 24,
              height: 24,
              borderRadius: 6,
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              transitionProperty: "background-color, transform",
              transitionDuration: duration(MOTION.instant),
              transitionTimingFunction: EASE.settle,
            }}
          >
            <View
              style={{
                transform: isOpen() ? "rotate(90deg)" : "rotate(0deg)",
                transitionProperty: "transform",
                transitionDuration: duration(MOTION.instant),
                transitionTimingFunction: EASE.inOut,
              }}
            >
              <Icon
                src={chevronRightIcon}
                size={13}
                tint={isOpen() ? palette.foreground : palette.iconMuted}
              />
            </View>
          </View>
        </View>
      </View>

      {/* Indented recessed drawer aligned under the agent name */}
      <If when={isOpen()}>
        <View
          testID={`settings-agent-body-${props.agent}`}
          style={{
            backgroundColor: palette.codeBackground,
            borderTopWidth: 1,
            borderTopColor: palette.border,
            paddingLeft: 58,
            paddingRight: 14,
            paddingVertical: 11,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon src={terminalIcon} size={12} tint={palette.mutedForeground} />
              <Text style={{ color: palette.foreground, fontSize: 11.5, fontWeight: "600" }}>
                {t("settings.agentsPage.binaryPath")}
              </Text>
            </View>
            <If
              when={configured() !== ""}
              else={
                <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>
                  {t("settings.agentsPage.autoDetected")}
                </Text>
              }
            >
              <View
                testID={`settings-agent-clear-${props.agent}`}
                role="button"
                accessibilityLabel={t("settings.agentsPage.usePath")}
                disabled={!canClear()}
                onPress={props.onClearBinary}
                hoverStyle={{ backgroundColor: withAlpha(palette.foreground, 0.06) }}
                activeStyle={{ transform: `scale(${SCALE.press})` }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  borderRadius: 6,
                  paddingHorizontal: 7,
                  paddingVertical: 3,
                  opacity: canClear() ? 1 : 0.45,
                  cursor: canClear() ? "pointer" : "default",
                  transitionProperty: "background-color, transform",
                  transitionDuration: duration(MOTION.instant),
                  transitionTimingFunction: EASE.settle,
                }}
              >
                <Icon src={undo2Icon} size={11} tint={palette.foreground} />
                <Text style={{ color: palette.foreground, fontSize: 11, fontWeight: "500" }}>
                  {t("settings.agentsPage.usePath")}
                </Text>
              </View>
            </If>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <SettingsField
              testID={`settings-agent-input-${props.agent}`}
              value={draft()}
              placeholder={t("settings.agentsPage.binaryPlaceholder", { name: AGENT_DEFAULT_BINARY[props.agent] })}
              disabled={!interactive()}
              monospace
              style={{ flex: 1, minWidth: 0, backgroundColor: palette.card }}
              onChange={(value) => noteAgentBinaryDraft(props.agent, value)}
            />
            <SettingsButton
              testID={`settings-agent-save-${props.agent}`}
              label={t("settings.agentsPage.save")}
              primary
              enabled={canSave()}
              onPress={props.onSaveBinary}
            />
          </View>

          {/* Extra launch arguments: one word per token, appended to the agent's own */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingTop: 9,
              borderTopWidth: 1,
              borderTopColor: palette.border,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon src={wrenchIcon} size={12} tint={palette.mutedForeground} />
              <Text style={{ color: palette.foreground, fontSize: 11.5, fontWeight: "600" }}>
                {t("settings.agentsPage.arguments")}
              </Text>
            </View>
            <If
              when={configuredArgs().length > 0}
              else={
                <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>
                  {t("settings.agentsPage.argumentsNone")}
                </Text>
              }
            >
              <View
                testID={`settings-agent-args-clear-${props.agent}`}
                role="button"
                accessibilityLabel={t("settings.agentsPage.clearArguments")}
                disabled={!canClearArgs()}
                onPress={props.onClearArgs}
                hoverStyle={{ backgroundColor: withAlpha(palette.foreground, 0.06) }}
                activeStyle={{ transform: `scale(${SCALE.press})` }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  borderRadius: 6,
                  paddingHorizontal: 7,
                  paddingVertical: 3,
                  opacity: canClearArgs() ? 1 : 0.45,
                  cursor: canClearArgs() ? "pointer" : "default",
                  transitionProperty: "background-color, transform",
                  transitionDuration: duration(MOTION.instant),
                  transitionTimingFunction: EASE.settle,
                }}
              >
                <Icon src={undo2Icon} size={11} tint={palette.foreground} />
                <Text style={{ color: palette.foreground, fontSize: 11, fontWeight: "500" }}>
                  {t("settings.agentsPage.clearArguments")}
                </Text>
              </View>
            </If>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <SettingsField
              testID={`settings-agent-args-input-${props.agent}`}
              value={argsDraft()}
              placeholder={t("settings.agentsPage.argumentsPlaceholder")}
              disabled={!interactive()}
              monospace
              style={{ flex: 1, minWidth: 0, backgroundColor: palette.card }}
              onChange={(value) => noteAgentArgsDraft(props.agent, value)}
            />
            <SettingsButton
              testID={`settings-agent-args-save-${props.agent}`}
              label={t("settings.agentsPage.save")}
              primary
              enabled={canSaveArgs()}
              onPress={props.onSaveArgs}
            />
          </View>

          <Text style={{ color: palette.mutedForeground, fontSize: 11, lineHeight: 15 }}>
            {t("settings.agentsPage.argumentsHint", { name: agentName(props.agent) })}
          </Text>

          <AgentModelsList agent={props.agent} ready={props.ready} onRefresh={props.onRefreshModels} />

          <If when={refusal() !== null}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 7,
                borderRadius: 7,
                backgroundColor: palette.errorSurface,
                paddingHorizontal: 10,
                paddingVertical: 7,
              }}
            >
              <Icon src={circleAlertIcon} size={13} tint={palette.errorForeground} style={{ marginTop: 1.5, flexShrink: 0 }} />
              <Text
                testID={`settings-agent-error-${props.agent}`}
                style={{ flex: 1, color: palette.errorForeground, fontSize: 11.5, lineHeight: 16 }}
              >
                {refusal() ?? ""}
              </Text>
            </View>
          </If>

          <If when={refusal() === null && config() !== null && resolved() !== null}>
            <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
              <Text style={{ color: palette.mutedForeground, fontSize: 11, flexShrink: 0 }}>
                {t("settings.agentsPage.resolvedLabel")}
              </Text>
              <Text
                style={{
                  color: palette.secondaryLabel,
                  fontSize: 11,
                  fontFamily: "monospace",
                  flex: 1,
                  minWidth: 0,
                }}
              >
                {resolved() ?? ""}
              </Text>
            </View>
          </If>

          <If when={refusal() === null && config() !== null && resolved() === null && problem() !== null}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
              <Icon src={circleAlertIcon} size={12} tint={palette.warning} style={{ marginTop: 2, flexShrink: 0 }} />
              <Text
                testID={`settings-agent-problem-${props.agent}`}
                style={{ flex: 1, color: palette.mutedForeground, fontSize: 11.5, lineHeight: 16 }}
              >
                {problem() ?? ""}
              </Text>
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}

function ProjectsSection(props: {
  testID: string;
  rows: () => ReadonlyArray<{ id: string; daemonId: string; label: string; path: string; environmentId: EnvironmentId }>;
  implicit: (id: string) => boolean;
  busy: () => string | null;
  error: () => string;
  onRemove: (id: string) => void;
}) {
  const session = (id: EnvironmentId) => environmentSessions().find((entry) => entry.id === id) ?? null;
  const label = (id: EnvironmentId) => (id === LOCAL_ENVIRONMENT ? t("environment.thisMac") : (session(id)?.label ?? id));
  return (
    <SettingsSection testID={props.testID}>
      <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17, paddingHorizontal: 14, paddingVertical: 11 }}>
        {t("settings.projectsDescription")}
      </Text>
      <If when={props.rows().length === 0}>
        <Text
          style={{
            color: palette.mutedForeground,
            fontSize: 12.5,
            paddingHorizontal: 14,
            paddingVertical: 14,
            borderTopWidth: 1,
            borderTopColor: palette.border,
          }}
        >
          {t("settings.projectsEmpty")}
        </Text>
      </If>
      <Each of={props.rows()} key={(row) => row.id}>
        {(item) => {
          const row = item();
          const mark = projectMark(row.label);
          const remote = row.environmentId !== LOCAL_ENVIRONMENT;
          const connected = session(row.environmentId)?.status === "live";
          const implicit = props.implicit(row.id);
          return (
            <View
              testID={`settings-project-row-${row.daemonId}`}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
                paddingHorizontal: 14,
                paddingVertical: 10,
                borderTopWidth: 1,
                borderTopColor: palette.border,
              }}
            >
              <View
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 6,
                  backgroundColor: mark.tint,
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <Text style={{ color: mark.color, fontSize: 11, fontWeight: "600" }}>{mark.monogram}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text style={{ color: palette.foreground, fontSize: 13, fontWeight: "500" }}>{row.label}</Text>
                <Text
                  tooltip={tip(row.path)}
                  style={{
                    color: palette.mutedForeground,
                    fontSize: 11.5,
                    numberOfLines: 1,
                    textOverflow: "ellipsis-middle",
                  }}
                >
                  {row.path}
                </Text>
              </View>
              <View style={{ flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                  <Icon src={remote ? serverIcon : monitorIcon} size={13} tint={palette.mutedForeground} />
                  <Text style={{ color: palette.mutedForeground, fontSize: 11.5 }}>{label(row.environmentId)}</Text>
                </View>
                <If when={!implicit}>
                  <SettingsButton
                    testID={`settings-remove-project-${row.daemonId}`}
                    label={t("common.remove")}
                    enabled={connected && props.busy() === null}
                    onPress={() => props.onRemove(row.id)}
                  />
                </If>
              </View>
            </View>
          );
        }}
      </Each>
      <If when={props.error() !== ""}>
        <Text
          testID="settings-project-error"
          style={{
            color: palette.errorForeground,
            fontSize: 12,
            lineHeight: 17,
            paddingHorizontal: 14,
            paddingBottom: 11,
          }}
        >
          {props.error()}
        </Text>
      </If>
    </SettingsSection>
  );
}
