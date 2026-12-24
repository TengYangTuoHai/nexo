/**
 * The Settings window: an independent desktop window with a macOS-style sidebar
 * and compact grouped sections on the right.
 *
 * The state here mirrors what the daemon said, like `src/modelCatalog.ts` mirrors
 * Pi's catalog: the window reads these signals and the app's daemon calls write
 * them. A separate `<Window>` renders its own reactive root, so a value handed to
 * it as a prop would be the one it opened with; reading module signals keeps the
 * panel live after the daemon answers. The setting itself stays the daemon's
 * (`environment.piProgram` reads it, `environment.setPiProgram` writes it); what
 * is kept here is its answer, plus the text being typed, which is this window's
 * business.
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
import { LANGUAGE_CHOICES, appLanguage, languageName, setAppLanguage } from "./i18n";
import { TEXT_SCALE_CHOICES, appTextScale, setAppTextScale } from "./textScale";
import brainIcon from "../assets/icons/brain.svg";
import folderIcon from "../assets/icons/folder.svg";
import infoIcon from "../assets/icons/info.svg";
import monitorIcon from "../assets/icons/monitor.svg";
import serverIcon from "../assets/icons/server.svg";
import settingsIcon from "../assets/icons/settings.svg";
import nexoIcon from "../assets/nexo-icon.png";
import type { PiProgram } from "./protocol";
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

/** The daemon's answer, or null while it has not been read. */
const program = signal<PiProgram | null>(null);
/** The text in the field: what is being typed, and what a Save sends. */
const draft = signal("");
/** A write is in flight, so the buttons cannot be pressed twice. */
const saving = signal(false);
/** The daemon's last refusal, kept until the draft changes so it can be read while
 * the path that caused it is being fixed. */
const refusal = signal<string | null>(null);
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

/** What the field holds, for the caller that is about to send it. */
export function piDraft(): string {
  return draft();
}

/** Whether a write is already going, for a caller that must not start a second. */
export function piSaving(): boolean {
  return saving();
}

/** Clears the window's daemon answer for a fresh open, so it cannot show the
 * previous open's answer while the new read is in flight. The section on screen is
 * the window's own state and starts at General with every mount. */
export function beginSettings(environmentId?: EnvironmentId): void {
  if (environmentId !== undefined) settingsEnvironment.set(environmentId);
  beginPiRead();
  readLaunchAtLogin();
}

/** Clears the previous read while the new one is in flight. The environment the
 * page is scoped to is the caller's choice, not something a read resets. */
export function beginPiRead(): void {
  program.set(null);
  draft.set("");
  saving.set(false);
  refusal.set(null);
}

/** Records what the daemon says it starts. The field follows the setting, not the
 * other way round: this is the answer, and the field is the draft. */
export function notePiProgram(answer: PiProgram): void {
  program.set(answer);
  draft.set(answer.configured ?? "");
}

/** The text typed into the field, which retires the refusal it is fixing. */
export function notePiDraft(value: string): void {
  draft.set(value);
  refusal.set(null);
}

/** A write has started or finished. */
export function notePiSaving(active: boolean): void {
  saving.set(active);
}

/** The daemon's reason for refusing a write, or null once it has been fixed. */
export function notePiRefusal(message: string | null): void {
  refusal.set(message);
}

export type SettingsWindowProps = {
  startupProblem: () => StartupProblem | null;
  onCopyDetails: () => void;
  onSave: () => void;
  onClear: () => void;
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
        onSave={props.onSave}
        onClear={props.onClear}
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

  /* The remote environment list is native state, so it is read when its page is
   * opened rather than kept for the window's life: another window, or an ssh config
   * edit, must not be hidden behind a list read on a previous open. */
  effect(() => {
    if (section() === "environments") {
      beginEnvironments();
      void refreshLanStatus();
    }
  });

  const configured = () => program()?.configured ?? "";
  const canSave = () => program() !== null && !saving() && draft().trim() !== configured();
  const canClear = () => program() !== null && !saving() && configured() !== "";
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
            <SettingsSection testID="settings-agents">
              <If when={environmentSessions().length > 1}>
                <SettingsRow
                  first
                  title={t("settings.pi.environment")}
                  description={t("settings.pi.environmentDescription")}
                  control={
                    <Select
                      testID="settings-pi-environment-select"
                      accessibilityLabel={t("settings.pi.environment")}
                      value={settingsEnvironment()}
                      items={environmentSessions().map((s) => ({
                        value: s.id,
                        title: s.id === LOCAL_ENVIRONMENT ? t("environment.thisMac") : s.label,
                      }))}
                      onChange={(v) => {
                        if (v !== null) settingsEnvironment.set(v);
                      }}
                    />
                  }
                />
              </If>
              <SettingsRow
                first={environmentSessions().length <= 1}
                title={t("settings.pi.program")}
                description={t("settings.pi.programDescription")}
              >
                <View style={{ gap: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <SettingsField
                      testID="pi-program-input"
                      value={draft()}
                      placeholder={t("settings.pi.programPlaceholder")}
                      disabled={!ready()}
                      monospace
                      style={{ flex: 1, minWidth: 0 }}
                      onChange={(v) => notePiDraft(v)}
                    />
                    <SettingsButton
                      testID="settings-save"
                      label={t("settings.pi.save")}
                      primary
                      enabled={canSave()}
                      onPress={props.onSave}
                    />
                    <SettingsButton
                      testID="settings-clear"
                      label={t("settings.pi.usePath")}
                      enabled={canClear()}
                      onPress={props.onClear}
                    />
                  </View>
                  <If when={refusal() !== null}>
                    <Text testID="settings-error" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17 }}>
                      {refusal() ?? ""}
                    </Text>
                  </If>
                  <If when={!ready()}>
                    <Text testID="settings-unavailable" style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17 }}>
                      {t("settings.pi.unavailable")}
                    </Text>
                  </If>
                </View>
              </SettingsRow>
            </SettingsSection>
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
