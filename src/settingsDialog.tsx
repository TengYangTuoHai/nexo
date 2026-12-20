/**
 * The settings dialog: T3 Code's settings modal, on nsh primitives.
 *
 * T3 Code puts settings in a large modal with its sections on a left rail and the
 * chosen section's cards on the right. This is that shell, Apple-style, for the
 * settings Nexo actually has: the app's appearance, which Pi the daemon starts,
 * the environments this window can reach, and the build this window is. There is no
 * separate "service" page: the local daemon is simply the environment called This
 * Mac, and an SSH machine is another environment with the same projects, threads
 * and Pi settings underneath. A section is a real setting or a real answer — Nexo
 * has no model-default or thread-policy setting yet, and showing disabled rows for
 * them would promise behavior the app does not have.
 *
 * The state here mirrors what the daemon said, like `src/modelCatalog.ts` mirrors
 * Pi's catalog: the dialog reads these signals and the app's daemon calls write
 * them. A dialog's content is its own reactive root, so a value handed to it as
 * a prop would be the one it opened with; the dialog would show "Checking…" even
 * after the daemon answered. The setting itself stays the daemon's
 * (`environment.piProgram` reads it, `environment.setPiProgram` writes it); what
 * is kept here is its answer, plus the text being typed, which is this window's
 * business.
 */

import { appInfo, effect, Image, openUrl, Scroll, signal, Text, View, windowSize } from "nsh";
import { Icon, tip } from "./ui";
import type { ImageAsset } from "nsh";
import { Dialog, Switch } from "nsh/base";
import {
  IconTile,
  RailEntry,
  SegmentedControl,
  SettingsButton,
  SettingsField,
  SettingsHero,
  SettingsRow,
  SettingsSection,
  SettingsValue,
  StatusPill,
} from "./ui";
import { THEME_APPEARANCES, setThemeAppearance, palette, themeAppearance, withAlpha } from "./theme";
import { EASE, MOTION, SCALE, duration } from "./motion";
import { t } from "nsh/i18n";
import { Application } from "nsh/desktop";
import { LANGUAGE_CHOICES, appLanguage, languageName, setAppLanguage } from "./i18n";
import { TEXT_SCALE_CHOICES, appTextScale, setAppTextScale } from "./textScale";
import brainIcon from "../assets/icons/brain.svg";
import folderIcon from "../assets/icons/folder.svg";
import infoIcon from "../assets/icons/info.svg";
import monitorIcon from "../assets/icons/monitor.svg";
import serverIcon from "../assets/icons/server.svg";
import settingsIcon from "../assets/icons/settings.svg";
import nexoIcon from "../assets/nexo-icon.png";
import xIcon from "../assets/icons/x.svg";
import type { PiProgram } from "./protocol";
import type { StartupProblem } from "./startupProblem";
import { projectMark } from "./projectIdentity";
import { cancelUpdateDownload, checkForUpdates, currentChannel, installUpdateNow, setChannel, updateState } from "./updater";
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

/** The shell: a large modal on a left rail, bounded by the window so it never
 * runs off screen. */
const DIALOG_WIDTH = 920;
const DIALOG_HEIGHT = 640;
const NAV_WIDTH = 232;
const DIALOG_RADIUS = 22;
const HEADER_HEIGHT = 60;

type SettingsSectionId = "general" | "agents" | "projects" | "appearance" | "environments" | "about";

/** The dialog's identity hues: which shelf a row is, which kind of machine a row
 * names. These are deliberately not palette roles — a role says what state
 * something is in (danger, selected, live), while these say which thing it is and
 * stay the same in both appearances. Putting them in `nsh.json` would invite a
 * future theme to restyle a section by accident, so they are named once here and
 * every hue appears exactly once. */
const HUES = {
  gray: "#8e8e93",
  cyan: "#64d2ff",
  blue: "#0a84ff",
  orange: "#ff9f0a",
  green: "#30d158",
  indigo: "#5e5ce6",
} as const;

const SECTIONS: ReadonlyArray<{ id: SettingsSectionId; icon: ImageAsset; hue: string }> = [
  { id: "general", icon: settingsIcon as ImageAsset, hue: HUES.gray },
  { id: "agents", icon: brainIcon as ImageAsset, hue: HUES.cyan },
  { id: "projects", icon: folderIcon as ImageAsset, hue: HUES.blue },
  { id: "appearance", icon: monitorIcon as ImageAsset, hue: HUES.orange },
  { id: "environments", icon: serverIcon as ImageAsset, hue: HUES.green },
  { id: "about", icon: infoIcon as ImageAsset, hue: HUES.blue },
];

/** What this build is. The dialog's About rows never change while it is open. */
const build = appInfo();

/** Which environment's Pi setting this page is reading. This scopes the settings
 * page only: every environment keeps its own daemon setting, and no page makes one
 * machine "the current" one for the app. */
const settingsEnvironment = signal<EnvironmentId>(LOCAL_ENVIRONMENT);

/** The environment the General page is reading. */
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
 * settings since the dialog was last open. */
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

/** Clears the dialog's daemon answer for a fresh open, so it cannot show the
 * previous open's answer while the new read is in flight. The section on screen is
 * the dialog's own state and starts at General with every mount. */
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

export type SettingsDialogProps = {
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
};

export function SettingsDialog(props: SettingsDialogProps) {
  /* The section on screen: this dialog's own state, so every open starts at
   * General, the way a settings dialog starts at its first page. */
  const section = signal<SettingsSectionId>("general");
  /* The remote environment list is native state, so it is read when its page is
   * opened rather than kept for the dialog's life: another window, or an ssh config
   * edit, must not be hidden behind a list read on a previous open. */
  effect(() => {
    if (section() === "environments") {
      beginEnvironments();
      void refreshLanStatus();
    }
  });
  /* Every one of these reads its signal where it is used, never into a local: a
   * component's body runs once, and it is the JSX expression that runs again when a
   * signal changes. A local here would be the answer as it was when the dialog
   * opened, which is exactly the stale state this dialog is meant to avoid. */

  /** The setting as the daemon holds it, which is what the field was filled from and
   * what a Save is compared against. */
  const configured = () => program()?.configured ?? "";
  // A save is only worth pressing when the field says something the daemon does not
  // already know, and a clear only when there is a setting to clear. Both are read
  // off the daemon's answer rather than remembered, so the buttons cannot drift into
  // offering an action that was already taken.
  const canSave = () => program() !== null && !saving() && draft().trim() !== configured();
  const canClear = () => program() !== null && !saving() && configured() !== "";
  const selectedEnvironment = () => environmentSessions().find((session) => session.id === settingsEnvironment()) ?? null;
  const ready = () => selectedEnvironment()?.status === "live";
  const sectionLabel = () => t(`settings.${section()}`);
  /** This computer's startup problem, which is not an environment row's error. */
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
    <Dialog
      testID="settings-dialog"
      animation="none"
      accessibilityLabel={t("settings.title")}
      // Escape stays the app's binding, which closes this dialog before it does
      // anything else. A press on the backdrop closes it here, as in T3 Code.
      closeOnEscape={false}
      onOpenChange={(event) => {
        if (!event.open) props.onClose();
      }}
      backdropTestID="settings-backdrop"
      backdropStyle={{ backgroundColor: palette.scrim }}
      style={{
        position: "absolute",
        top: Math.max(32, Math.round((windowSize().height - Math.min(DIALOG_HEIGHT, windowSize().height - 96)) / 2)),
        alignSelf: "center",
        width: DIALOG_WIDTH,
        maxWidth: "94%",
        maxHeight: "88%",
        height: DIALOG_HEIGHT,
        borderRadius: DIALOG_RADIUS,
        borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.glass,
        backdropFilter: "blur(16px) saturate(1.08)",
        glassEffect: "regular",
        overflow: "hidden",
        boxShadow: [
          { x: 0, y: 14, blur: 32, spread: -18, color: palette.shadow },
          { x: 0, y: 1, blur: 0, color: palette.glint, inset: true },
        ],
      }}
    >
      <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
        {/* The rail: the app's mark, its sections, and where this window came from. */}
        <View
          role="tablist"
          style={{
            width: NAV_WIDTH,
            flexShrink: 0,
            flexDirection: "column",
            paddingHorizontal: 10,
            paddingTop: 12,
            paddingBottom: 10,
            backgroundColor: palette.sidebar,
            borderRightWidth: 1,
            borderRightColor: palette.border,
          }}
        >
          <View style={{ flexDirection: "column", paddingHorizontal: 10, paddingTop: 4, paddingBottom: 14 }}>
            <Text
              testID="settings-rail-title"
              style={{ color: palette.foreground, fontSize: 22, fontWeight: "700", letterSpacing: -0.5, numberOfLines: 1 }}
            >
              {t("settings.title")}
            </Text>
          </View>
          <View style={{ flexDirection: "column", gap: 4 }}>
            <Each of={SECTIONS} key={(item) => item.id}>
              {(item) => {
                const entry = item();
                return (
                  <RailEntry
                    testID={`settings-nav-${entry.id}`}
                    label={t(`settings.${entry.id}`)}
                    icon={entry.icon}
                    hue={entry.hue}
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
              borderTopWidth: 1,
              borderTopColor: palette.border,
              paddingTop: 12,
              paddingHorizontal: 10,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <Text style={{ color: palette.mutedForeground, fontSize: 11, fontWeight: "500", letterSpacing: -0.1 }}>
              {`v${build.version ?? "?"}`}
            </Text>
            <Text style={{ color: palette.mutedForeground, fontSize: 10, fontFamily: "monospace", letterSpacing: -0.1 }}>
              {build.development ? "dev" : "release"}
            </Text>
          </View>
        </View>

        <View style={{ flex: 1, minWidth: 0, flexDirection: "column", minHeight: 0 }}>
          {/* The content column's header: what the section is called, then where it is. */}
          <View
            style={{
              height: HEADER_HEIGHT,
              flexShrink: 0,
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: 26,
              borderBottomWidth: 1,
              borderBottomColor: palette.border,
              backgroundColor: palette.groupedSurface,
            }}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text testID="settings-section-title" style={{ color: palette.foreground, fontSize: 22, fontWeight: "700", letterSpacing: -0.5, numberOfLines: 1 }}>
                {sectionLabel()}
              </Text>
            </View>
            <View
              testID="settings-close"
              onPress={props.onClose}
              tooltip={tip(t("common.close"))}
              accessibilityLabel={t("settings.close")}
              hoverStyle={{ backgroundColor: palette.accent, borderColor: palette.ring }}
              activeStyle={{ transform: `scale(${SCALE.icon})` }}
              style={{
                width: 32,
                height: 32,
                flexShrink: 0,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: palette.border,
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
                transitionProperty: "transform, background-color, border-color",
                transitionDuration: duration(MOTION.instant),
                transitionTimingFunction: EASE.settle,
              }}
            >
              <Icon src={xIcon} size={16} tint={palette.mutedForeground} />
            </View>
          </View>

          <Scroll
            style={{ flex: 1, minHeight: 0, backgroundColor: palette.groupedSurface }}
            contentStyle={{ paddingHorizontal: 28, paddingTop: 20, paddingBottom: 28, gap: 22 }}
          >
            <If when={section() === "general"}>
              <SettingsSection testID="settings-language" title={t("settings.language.section")}>
                <SettingsRow
                  first
                  title={t("settings.language.row")}
                  description={t("settings.language.description")}
                >
                  <SegmentedControl
                    testIDPrefix="settings-language"
                    options={LANGUAGE_CHOICES.map((choice) => ({
                      id: choice,
                      label: () => choice === "system" ? t("settings.language.system") : (languageName(choice) ?? choice),
                      chosen: () => appLanguage() === choice,
                      onPress: () => setAppLanguage(choice),
                    }))}
                  />
                </SettingsRow>
              </SettingsSection>

              <If when={!launchUnsupported()}>
                <SettingsSection testID="settings-startup" title={t("settings.startup.section")}>
                  <SettingsRow
                    first
                    title={t("settings.startup.row")}
                    description={t("settings.startup.description")}
                    control={
                      <Switch
                        testID="settings-launch-at-login"
                        accessibilityLabel={t("settings.startup.row")}
                        checked={launchAtLogin() ?? false}
                        disabled={launchAtLogin() === null}
                        trackClass="flex h-6 w-11 items-center rounded-full p-0.5 bg-input checked:bg-primary transition-colors"
                        thumbClass="h-5 w-5 rounded-full transition-transform checked:translate-x-5"
                        thumbStyle={{ backgroundColor: palette.switchThumb, boxShadow: [{ x: 0, y: 1, blur: 2, color: palette.switchThumbShadow }] }}
                        onChange={(event) => toggleLaunchAtLogin(event.checked)}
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

            <If when={section() === "agents"}>
              <SettingsSection testID="settings-agents" title={t("settings.pi.section")}>
                <SettingsRow
                  first
                  title={t("settings.pi.program")}
                  description={t("settings.pi.programDescription")}
                >
                  <View style={{ gap: 8 }}>
                    <SettingsField
                      testID="pi-program-input"
                      value={draft()}
                      placeholder={t("settings.pi.programPlaceholder")}
                      disabled={!ready()}
                      monospace
                      onChange={(value) => notePiDraft(value)}
                    />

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

                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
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
                  </View>
                </SettingsRow>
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

            <If when={section() === "appearance"}>
              <SettingsSection testID="settings-appearance" title={t("settings.appearance")}>
                <SettingsRow
                  first
                  title={t("settings.theme.row")}
                  description={t("settings.theme.description")}
                >
                  <SegmentedControl
                    testIDPrefix="settings-appearance"
                    options={THEME_APPEARANCES.map((option) => ({
                      id: option,
                      label: () => t(`settings.theme.${option}`),
                      chosen: () => themeAppearance() === option,
                      onPress: () => setThemeAppearance(option),
                    }))}
                  />
                </SettingsRow>
                <SettingsRow
                  title={t("settings.textScale.row")}
                  description={t("settings.textScale.description")}
                >
                  <SegmentedControl
                    testIDPrefix="settings-text-scale"
                    options={TEXT_SCALE_CHOICES.map((choice) => ({
                      id: choice,
                      label: () => t(`settings.textScale.${choice}`),
                      chosen: () => appTextScale() === choice,
                      onPress: () => setAppTextScale(choice),
                    }))}
                  />
                </SettingsRow>
              </SettingsSection>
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
                        icon={<IconTile icon={local ? monitorIcon : serverIcon} color={local ? HUES.indigo : HUES.blue} size={26} glyph={13} />}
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
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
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
                  <SettingsRow title={t("settings.pi.problem")}>
                    <Text testID="settings-environment-problem" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17 }}>
                      {startupText()}
                    </Text>
                  </SettingsRow>
                </If>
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

              <SettingsSection testID="settings-add-environment" title={t("settings.env.addEnvironment")}>
                <SettingsRow
                  first
                  title={t("settings.env.fromSshConfig")}
                  description={t("settings.env.sshDescription")}
                >
                  <View style={{ gap: 4 }}>
                    <If when={sshHosts().length === 0}>
                      <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17, paddingHorizontal: 10, paddingVertical: 6 }}>
                        {t("settings.env.noHosts")}
                      </Text>
                    </If>
                    <Each of={sshHosts()} key={(host) => host.alias}>
                      {(item) => {
                        const host = item();
                        const added = environmentSessions().some((session) => session.id === host.alias);
                        return (
                          <View
                            testID={`settings-ssh-${host.alias}`}
                            onPress={added ? undefined : () => addEnvironment(host.alias)}
                            hoverStyle={added ? undefined : { backgroundColor: palette.accent }}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 9,
                              paddingHorizontal: 10,
                              paddingVertical: 6,
                              borderRadius: 8,
                              opacity: added ? 0.55 : 1,
                            }}
                          >
                            <Icon src={serverIcon} size={13} tint={palette.mutedForeground} style={{ flexShrink: 0 }} />
                            <Text style={{ color: palette.foreground, fontSize: 13, fontWeight: "500", letterSpacing: -0.1 }}>{host.alias}</Text>
                            <Text style={{ color: palette.mutedForeground, fontSize: 12, flex: 1, minWidth: 0 }}>{hostDetail(host)}</Text>
                            <Text style={{ color: palette.secondaryLabel, fontSize: 12 }}>
                              {environmentBusy() === host.alias ? t("common.adding") : added ? t("common.added") : t("common.add")}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </SettingsRow>
                <SettingsRow
                  title={t("settings.env.orTarget")}
                  description={t("settings.env.targetDescription")}
                >
                  <View style={{ gap: 8 }}>
                    <SettingsField
                      testID="environment-target-input"
                      value={environmentDraft()}
                      placeholder={t("settings.env.targetPlaceholder")}
                      monospace
                      onChange={(value) => noteEnvironmentDraft(value)}
                    />
                    <If when={environmentError() !== null}>
                      <Text testID="settings-environment-error" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17 }}>
                        {environmentError() ?? ""}
                      </Text>
                    </If>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <SettingsButton
                        testID="settings-add-environment-confirm"
                        label={t("settings.env.addEnvironment")}
                        primary
                        enabled={environmentDraft().trim() !== "" && environmentBusy() === null}
                        onPress={() => addEnvironment(environmentDraft())}
                      />
                    </View>
                  </View>
                </SettingsRow>
              </SettingsSection>

              <SettingsSection testID="settings-lan-section" title={t("settings.lan.section")}>
                <SettingsRow
                  first
                  title={t("settings.lan.enableRow")}
                  description={t("settings.lan.enableDescription")}
                  control={
                    <Switch
                      testID="settings-lan-toggle"
                      accessibilityLabel={t("settings.lan.enableRow")}
                      checked={lanStatus().enabled}
                      disabled={lanBusy()}
                      trackClass="flex h-6 w-11 items-center rounded-full p-0.5 bg-input checked:bg-primary transition-colors"
                      thumbClass="h-5 w-5 rounded-full transition-transform checked:translate-x-5"
                      thumbStyle={{ backgroundColor: palette.switchThumb, boxShadow: [{ x: 0, y: 1, blur: 2, color: palette.switchThumbShadow }] }}
                      onChange={(event) => void setLanEnabled(event.checked)}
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
                          fontSize: 16,
                          fontWeight: "600",
                          fontFamily: "ui-monospace, Menlo, monospace",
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
                            paddingVertical: 4,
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
                  <SettingsRow title="">
                    <Text testID="settings-lan-error" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17 }}>
                      {lanError() ?? ""}
                    </Text>
                  </SettingsRow>
                </If>
              </SettingsSection>
            </If>

            <If when={section() === "about"}>
              <View testID="settings-about" style={{ gap: 22 }}>
                <SettingsHero>
                  <View style={{ padding: 28, flexDirection: "row", alignItems: "center", gap: 22 }}>
                    <Image src={nexoIcon} style={{ width: 64, height: 64, borderRadius: 16 }} />
                    <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                      <Text style={{ color: palette.foreground, fontSize: 21, fontWeight: "700", letterSpacing: -0.4 }}>
                        {t("app.name")}
                      </Text>
                      <Text style={{ color: palette.mutedForeground, fontSize: 12.5, fontWeight: "500", lineHeight: 17 }}>
                        {`v${build.version ?? t("common.unknown")} (${build.build ?? "?"})`}
                      </Text>
                      <View
                        style={{
                          alignSelf: "flex-start",
                          marginTop: 4,
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: withAlpha(build.development ? palette.development : palette.release, 0.4),
                          backgroundColor: withAlpha(build.development ? palette.development : palette.release, 0.16),
                          paddingHorizontal: 10,
                          paddingTop: 4,
                          paddingBottom: 4,
                        }}
                      >
                        <Text style={{ color: build.development ? palette.development : palette.release, fontSize: 11.5, fontWeight: "600", letterSpacing: -0.1 }}>
                          {build.development ? t("settings.development") : t("settings.release")}
                        </Text>
                      </View>
                    </View>
                  </View>
                </SettingsHero>
                <SettingsSection testID="settings-update" title={t("settings.update.section")}>
                  <SettingsRow
                    first
                    title={t("settings.update.row")}
                    description={t("settings.update.description")}
                    control={
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Text
                          testID="settings-update-state"
                          style={{ color: updateTone(), fontSize: 12, lineHeight: 17, textAlign: "right", maxWidth: 320 }}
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
                  {/* The channel is a row of its own, below the check: a person on
                      stable has no preview to see, so the switch must not look like
                      part of "check now". */}
                  <SettingsRow
                    title={t("settings.update.channelRow")}
                    description={t("settings.update.channelDescription")}
                    control={
                      <Switch
                        testID="settings-update-preview"
                        accessibilityLabel={t("settings.update.channelRow")}
                        checked={currentChannel() === "preview"}
                        disabled={!updateCanCheck()}
                        trackClass="flex h-6 w-11 items-center rounded-full p-0.5 bg-input checked:bg-primary transition-colors"
                        thumbClass="h-5 w-5 rounded-full transition-transform checked:translate-x-5"
                        thumbStyle={{ backgroundColor: palette.switchThumb, boxShadow: [{ x: 0, y: 1, blur: 2, color: palette.switchThumbShadow }] }}
                        onChange={(event) => setChannel(event.checked ? "preview" : "stable")}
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
                </SettingsSection>
              </View>
            </If>
          </Scroll>
        </View>
      </View>
    </Dialog>
  );
}

/** What the update row says, in the page's words: the phase, and the version it
 * is about when there is one. A download without a size shows no percentage
 * rather than one guessed from what arrived. */
function updateSummary(): string {
  const current = updateState();
  const version = current.version ?? "";
  switch (current.phase) {
    case "unavailable":
      return t("settings.update.unavailable");
    case "idle":
      return t("settings.update.idle");
    case "checking":
      return t("settings.update.checking");
    case "current":
      return t("settings.update.current");
    case "available":
      return t("settings.update.available", { version });
    case "downloading":
      if (current.total === null || current.total <= 0) {
        return t("settings.update.downloading", { version });
      }
      return t("settings.update.downloadingPercent", {
        version,
        percent: Math.min(100, Math.round((current.received / current.total) * 100)),
      });
    case "cancelled":
      return t("settings.update.cancelled");
    case "ready":
      return t("settings.update.ready", { version });
    case "failed":
      return t("settings.update.failed", { message: current.message ?? t("common.unknown") });
  }
}

/** A check is worth offering when nothing is in flight: a download, a staged
 * release and a development build have nothing to ask. A cancelled download is not
 * in flight — stopping it deleted the partial file, so asking again starts over. */
function updateCanCheck(): boolean {
  const phase = updateState().phase;
  return phase === "idle" || phase === "current" || phase === "cancelled" || phase === "failed";
}

/** The state text's colour: a failure is the one the reader must notice, and a
 * release waiting for the quit is the one they are meant to act on. */
function updateTone(): string {
  const phase = updateState().phase;
  if (phase === "failed") return palette.errorForeground;
  if (phase === "ready") return palette.updateForeground;
  return palette.mutedForeground;
}

/** The address under one ssh-config host, or its other names. */
function hostDetail(host: SshHost): string {
  if (host.user !== "" || host.hostname !== "") {
    return `${host.user === "" ? "" : `${host.user}@`}${host.hostname}`;
  }
  return host.aliases.length > 0 ? t("settings.env.also", { aliases: host.aliases.join(", ") }) : "";
}
// Projects section moved below.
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
    <SettingsSection testID={props.testID} title={t("settings.projects")}>
      <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17, paddingHorizontal: 16, paddingVertical: 12 }}>
        {t("settings.projectsDescription")}
      </Text>
      <If when={props.rows().length === 0}>
        <Text style={{ color: palette.mutedForeground, fontSize: 13, paddingHorizontal: 16, paddingVertical: 16 }}>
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
                paddingHorizontal: 16,
                paddingVertical: 12,
                borderTopWidth: 1,
                borderTopColor: palette.border,
              }}
            >
              <View
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 7,
                  backgroundColor: mark.tint,
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <Text style={{ color: mark.color, fontSize: 11, fontWeight: "600" }}>{mark.monogram}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ color: palette.foreground, fontSize: 13, fontWeight: "500" }}>{row.label}</Text>
                <Text tooltip={tip(row.path)} style={{ color: palette.mutedForeground, fontSize: 12, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
                  {row.path}
                </Text>
              </View>
              <View style={{ flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                  <Icon src={remote ? serverIcon : monitorIcon} size={13} tint={palette.mutedForeground} />
                  <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{label(row.environmentId)}</Text>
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
        <Text testID="settings-project-error" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17, paddingHorizontal: 16, paddingBottom: 12 }}>
          {props.error()}
        </Text>
      </If>
    </SettingsSection>
  );
}
