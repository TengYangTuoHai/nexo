/**
 * The settings dialog: T3 Code's settings modal, on nsh primitives.
 *
 * T3 Code puts settings in a large modal with its sections on a left rail and the
 * chosen section's cards on the right. This is that shell for the settings Nexo
 * actually has: the app's appearance, which Pi the daemon starts, the
 * environments this window can reach, and the build this window is. There is no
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

import { appInfo, effect, Image, Scroll, signal, Text, View, windowSize } from "nsh";
import type { ImageAsset, JSX } from "nsh";
import { Dialog, Input, Switch } from "nsh/base";
import { THEME_APPEARANCES, setThemeAppearance, palette, themeAppearance, withAlpha } from "./theme";
import { t } from "nsh/i18n";
import { Application } from "nsh/desktop";
import { LANGUAGE_CHOICES, appLanguage, languageName, setAppLanguage } from "./i18n";
import folderIcon from "../assets/icons/folder.svg";
import infoIcon from "../assets/icons/info.svg";
import lockIcon from "../assets/icons/lock.svg";
import monitorIcon from "../assets/icons/monitor.svg";
import serverIcon from "../assets/icons/server.svg";
import settingsIcon from "../assets/icons/settings.svg";
import xIcon from "../assets/icons/x.svg";
import type { PiProgram } from "./protocol";
import type { StartupProblem } from "./startupProblem";
import { projectMark } from "./projectIdentity";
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
import type { EnvironmentSession, SshHost } from "./environments";
import type { EnvironmentId } from "./threads";

/** T3 Code's `sm:max-w-[80rem]` modal, narrowed to what three sections need, and
 * its `sm:max-h-[60rem]`, bounded by the window so it never runs off screen. */
const DIALOG_WIDTH = 880;
const DIALOG_HEIGHT = 600;
/** T3 Code's settings rail: `w-60`. */
const NAV_WIDTH = 216;
/** `rounded-2xl border` on the popup, `rounded-xl` on each settings group. */
const DIALOG_RADIUS = 16;
const GROUP_RADIUS = 12;
const HEADER_HEIGHT = 48;

type SettingsSectionId = "general" | "projects" | "harness" | "appearance" | "environments" | "about";

const SECTIONS: ReadonlyArray<{ id: SettingsSectionId; icon: ImageAsset }> = [
  { id: "general", icon: settingsIcon as ImageAsset },
  { id: "projects", icon: folderIcon as ImageAsset },
  { id: "harness", icon: lockIcon as ImageAsset },
  { id: "appearance", icon: monitorIcon as ImageAsset },
  { id: "environments", icon: serverIcon as ImageAsset },
  { id: "about", icon: infoIcon as ImageAsset },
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

/** The user picked another environment in the General page. The page's read effect
 * in the app follows the signal and reads that daemon's answer. */
export function noteSettingsEnvironment(id: EnvironmentId): void {
  settingsEnvironment.set(id);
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

/** One credential the harness host's providers name. */
export type HarnessCredentialRow = {
  reference: string;
  provider: string;
  configured: boolean;
  source: string | null;
  writable: boolean;
};

export type SettingsDialogProps = {
  /** What the harness host says it needs, and which of those are set. */
  credentials: () => HarnessCredentialRow[];
  credentialsProblem: () => string | null;
  credentialsBusy: () => boolean;
  /** The value being typed for one reference, kept by the caller. */
  credentialDraft: (reference: string) => string;
  onCredentialDraft: (reference: string, value: string) => void;
  onSaveCredential: (reference: string) => void;
  onClearCredential: (reference: string) => void;
  /** Asked for when the Harness page opens: the host may have to boot. */
  onHarnessOpen: () => void;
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
    if (section() === "environments") beginEnvironments();
    if (section() === "harness") props.onHarnessOpen();
  });
  /* Every one of these reads its signal where it is used, never into a local: a
   * component's body runs once, and it is the JSX expression that runs again when a
   * signal changes. A local here would be the answer as it was when the dialog
   * opened, which is exactly the stale state this dialog is meant to avoid. */

  /** The path the daemon named, or null while its answer has not arrived. */
  const resolved = () => {
    const answer = program();
    return answer === null ? null : answer.resolved;
  };
  /** The daemon's reason there is nothing to start, which is drawn only when there
   * is one. */
  const problem = () => program()?.problem ?? null;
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
  // The row's wording follows the answer: a daemon that named a program says what it
  // starts, one that could not says what it would start, which is the difference
  // between "this is running" and "this is what you would get".
  const startsLabel = () => (resolved() === null ? t("settings.pi.wouldStart") : t("settings.pi.starts"));
  const startsValue = () => {
    const answer = resolved();
    return answer === null ? (program() === null ? t("settings.pi.checking") : t("settings.pi.nothing")) : answer;
  };
  const pathFrom = () =>
    program()?.pathSource === "loginShell" ? t("settings.pi.loginShell") : t("settings.pi.daemonEnvironment");
  const sectionLabel = () => t(`settings.${section()}`);
  /** This computer's startup problem, which is not an environment row's error. */
  const startupText = () => props.startupProblem()?.message ?? "";
  const canCopy = () => props.startupProblem() !== null;
  const statusLabel = (session: EnvironmentSession) =>
    session.status === "live"
      ? t("environment.connected")
      : session.status === "down"
        ? t("environment.disconnected")
        : session.stage === ""
          ? t("environment.connecting")
          : t(`environment.stage.${session.stage}`);
  const environmentName = () => (settingsEnvironment() === LOCAL_ENVIRONMENT ? t("environment.thisComputer") : settingsEnvironment());
  const environmentDetail = () => {
    const session = selectedEnvironment();
    if (session === null) return "";
    if (session.status === "live") return t("settings.env.settingsReadFrom", { environment: environmentName() });
    if (session.status === "down") return t("settings.env.cannotReach", { environment: environmentName(), error: session.error });
    return t("settings.env.connectingTo", { environment: environmentName() });
  };
  const statusColor = (session: EnvironmentSession) =>
    session.status === "live" ? palette.updateForeground : session.status === "down" ? palette.errorForeground : palette.mutedForeground;
  const statusDot = (session: EnvironmentSession) =>
    session.status === "live" ? palette.update : session.status === "down" ? palette.error : palette.secondaryLabel;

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
        height: DIALOG_HEIGHT,
        maxHeight: "88%",
        borderRadius: DIALOG_RADIUS,
        borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.popover,
        overflow: "hidden",
      }}
    >
      <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
        {/* T3 Code's `SettingsSidebarNav`: one rail, the active section filled. */}
        <View
          style={{
            width: NAV_WIDTH,
            flexShrink: 0,
            paddingHorizontal: 10,
            paddingTop: 12,
            gap: 2,
            backgroundColor: palette.sidebar,
            borderRightWidth: 1,
            borderRightColor: palette.border,
          }}
        >
          <Each of={SECTIONS} key={(item) => item.id}>
            {(item) => {
              const entry = item();
              return (
                <View
                  testID={`settings-nav-${entry.id}`}
                  role="tab"
                  accessibilityState={{ selected: section() === entry.id }}
                  onPress={() => section.set(entry.id)}
                  style={{
                    height: 32,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    paddingHorizontal: 10,
                    borderRadius: 8,
                    backgroundColor: section() === entry.id ? palette.accent : "transparent",
                  }}
                  hoverStyle={{ backgroundColor: section() === entry.id ? palette.accent : palette.accent }}
                >
                  <Image
                    src={entry.icon}
                    style={{
                      width: 16,
                      height: 16,
                      flexShrink: 0,
                      tintColor: section() === entry.id ? palette.foreground : palette.mutedForeground,
                    }}
                  />
                  <Text
                    style={{
                      color: section() === entry.id ? palette.foreground : palette.mutedForeground,
                      fontSize: 13,
                      fontWeight: section() === entry.id ? "500" : "400",
                    }}
                  >
                    {t(`settings.${entry.id}`)}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>

        <View style={{ flex: 1, minWidth: 0, flexDirection: "column", minHeight: 0 }}>
          {/* T3 Code's content header: the breadcrumb, then the close control. */}
          <View
            style={{
              height: HEADER_HEIGHT,
              flexShrink: 0,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingLeft: 20,
              paddingRight: 12,
              borderBottomWidth: 1,
              borderBottomColor: palette.border,
            }}
          >
            <Text style={{ color: palette.secondaryLabel, fontSize: 13 }}>{t("settings.title")}</Text>
            <Text style={{ color: palette.secondaryLabel, fontSize: 13 }}>/</Text>
            <Text testID="settings-section-title" style={{ color: palette.foreground, fontSize: 13, fontWeight: "500" }}>
              {sectionLabel()}
            </Text>
            <View style={{ flex: 1 }} />
            <View
              testID="settings-close"
              onPress={props.onClose}
              tooltip={t("common.close")}
              accessibilityLabel={t("settings.close")}
              style={{ width: 28, height: 28, borderRadius: 8, alignItems: "center", justifyContent: "center" }}
              hoverStyle={{ backgroundColor: palette.accent }}
            >
              <Image src={xIcon} style={{ width: 15, height: 15, tintColor: palette.mutedForeground }} />
            </View>
          </View>

          <Scroll
            style={{ flex: 1, minHeight: 0 }}
            contentStyle={{ paddingHorizontal: 24, paddingTop: 20, paddingBottom: 28, gap: 24 }}
          >
            <If when={section() === "general"}>
              <SettingsSection testID="settings-language" title={t("settings.language.section")}>
                <SettingsRow
                  first
                  title={t("settings.language.row")}
                  description={t("settings.language.description")}
                >
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
                    <Each of={LANGUAGE_CHOICES} key={(option) => option}>
                      {(item) => {
                        const choice = item();
                        return (
                          <SettingsChip
                            testID={`settings-language-${choice}`}
                            /* Read when drawn, not when the row is made: the
                             * system's words are translated, the languages' own
                             * names are not. */
                            label={() => choice === "system" ? t("settings.language.system") : (languageName(choice) ?? choice)}
                            chosen={() => appLanguage() === choice}
                            onPress={() => setAppLanguage(choice)}
                          />
                        );
                      }}
                    </Each>
                  </View>
                </SettingsRow>
              </SettingsSection>

              <SettingsSection testID="settings-general" title={t("settings.pi.section")}>
                <SettingsRow
                  first
                  title={t("settings.pi.environment")}
                  description={t("settings.pi.environmentDescription")}
                >
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
                    <Each of={environmentSessions()} key={(session) => session.id}>
                      {(item) => {
                        const session = item();
                        const chosen = settingsEnvironment() === session.id;
                        return (
                          <View
                            testID={`settings-environment-chip-${session.id}`}
                            onPress={() => noteSettingsEnvironment(session.id)}
                            hoverStyle={{ backgroundColor: chosen ? palette.accent : palette.accent }}
                            style={{
                              height: 26,
                              paddingHorizontal: 10,
                              borderRadius: 7,
                              justifyContent: "center",
                              borderWidth: 1,
                              borderColor: chosen ? palette.border : palette.border,
                              backgroundColor: chosen ? palette.accent : "transparent",
                            }}
                          >
                            <Text style={{ color: chosen ? palette.foreground : palette.mutedForeground, fontSize: 12 }}>
                              {session.id === LOCAL_ENVIRONMENT ? t("environment.thisMac") : session.label}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </SettingsRow>
                <SettingsRow
                  title={t("settings.pi.program")}
                  description={t("settings.pi.programDescription")}
                >
                  <View style={{ gap: 8, paddingTop: 2 }}>
                    <View
                      style={{
                        height: 34,
                        flexDirection: "row",
                        alignItems: "center",
                        paddingHorizontal: 10,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: palette.border,
                        backgroundColor: palette.muted,
                        opacity: ready() ? 1 : 0.5,
                      }}
                    >
                      <Input
                        testID="pi-program-input"
                        value={draft()}
                        placeholder={t("settings.pi.programPlaceholder")}
                        disabled={!ready()}
                        style={{ flex: 1, minWidth: 0, color: palette.foreground, fontSize: 13 }}
                        onChange={(event) => notePiDraft(event.value)}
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

                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 2 }}>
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

              <SettingsSection title={t("settings.pi.resolution")}>
                <SettingsRow
                  first
                  title={startsLabel()}
                  control={
                    <SettingsValue
                      testID="settings-resolved"
                      value={startsValue()}
                      muted={resolved() === null}
                    />
                  }
                />
                <SettingsRow title={t("settings.pi.pathFrom")} control={<SettingsValue value={pathFrom()} muted />} />
                <If when={problem() !== null}>
                  <SettingsRow title={t("settings.pi.problem")}>
                    <Text testID="settings-problem" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17 }}>
                      {problem() ?? ""}
                    </Text>
                  </SettingsRow>
                </If>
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
                        trackClass="flex h-5 w-9 items-center rounded-full border border-border p-0.5 bg-input checked:bg-primary"
                        thumbClass="h-4 w-4 rounded-full bg-background transition-transform checked:translate-x-4"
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

            <If when={section() === "harness"}>
              <SettingsSection testID="settings-harness" title={t("settings.dsh.title")}>
                <SettingsRow
                  first
                  title={t("settings.dsh.keys")}
                  description={t("settings.dsh.keysDescription")}
                >
                  <View style={{ gap: 10, paddingTop: 2 }}>
                    <If when={props.credentialsProblem() !== null}>
                      <Text testID="settings-harness-problem" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17 }}>
                        {props.credentialsProblem() ?? ""}
                      </Text>
                    </If>
                    <If when={props.credentials().length === 0 && props.credentialsProblem() === null}>
                      <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17 }}>
                        {props.credentialsBusy() ? t("settings.dsh.asking") : t("settings.dsh.noKeys")}
                      </Text>
                    </If>
                    <Each of={props.credentials()} key={(row) => row.reference}>
                      {(item) => {
                        const row = item();
                        const busy = () => props.credentialsBusy();
                        const canSave = () =>
                          row.writable && !busy() && props.credentialDraft(row.reference).trim() !== "";
                        return (
                          <View style={{ gap: 6 }}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                              <Text
                                testID={`settings-harness-reference-${row.reference}`}
                                style={{ color: palette.foreground, fontSize: 12, fontFamily: "monospace" }}
                              >
                                {row.reference}
                              </Text>
                              <Text style={{ color: palette.mutedForeground, fontSize: 11, flex: 1, minWidth: 0 }}>
                                {`${row.provider} · ${row.configured ? (row.source === null ? t("settings.dsh.set") : t("settings.dsh.setFrom", { source: row.source })) : t("settings.dsh.notSet")}`}
                              </Text>
                              <If when={row.configured && row.writable}>
                                <SettingsButton
                                  testID={`settings-harness-clear-${row.reference}`}
                                  label={t("settings.dsh.clear")}
                                  enabled={!busy()}
                                  onPress={() => props.onClearCredential(row.reference)}
                                />
                              </If>
                            </View>
                            <View
                              style={{
                                height: 34,
                                flexDirection: "row",
                                alignItems: "center",
                                paddingHorizontal: 10,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: palette.border,
                                backgroundColor: palette.muted,
                                opacity: row.writable ? 1 : 0.5,
                              }}
                            >
                              <Input
                                testID={`settings-harness-input-${row.reference}`}
                                value={props.credentialDraft(row.reference)}
                                placeholder={row.configured ? t("settings.dsh.replace") : t("settings.dsh.paste")}
                                disabled={!row.writable || busy()}
                                style={{ flex: 1, minWidth: 0, color: palette.foreground, fontSize: 13 }}
                                onChange={(event) => props.onCredentialDraft(row.reference, event.value)}
                              />
                              <SettingsButton
                                testID={`settings-harness-save-${row.reference}`}
                                label={t("settings.dsh.save")}
                                primary
                                enabled={canSave()}
                                onPress={() => props.onSaveCredential(row.reference)}
                              />
                            </View>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </SettingsRow>
              </SettingsSection>
            </If>

            <If when={section() === "appearance"}>
              <SettingsSection testID="settings-appearance" title={t("settings.appearance")}>
                <SettingsRow
                  first
                  title={t("settings.theme.row")}
                  description={t("settings.theme.description")}
                >
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
                    <Each of={THEME_APPEARANCES} key={(option) => option}>
                      {(item) => {
                        const option = item();
                        return (
                          <SettingsChip
                            testID={`settings-appearance-${option}`}
                            label={() => t(`settings.theme.${option}`)}
                            chosen={() => themeAppearance() === option}
                            onPress={() => setThemeAppearance(option)}
                          />
                        );
                      }}
                    </Each>
                  </View>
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
                            <ConnectionStatus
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
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 2 }}>
                    <SettingsButton
                      testID="settings-copy-details"
                      label={t("common.copyDetails")}
                      enabled={canCopy()}
                      onPress={props.onCopyDetails}
                    />
                  </View>
                </SettingsRow>
              </SettingsSection>

              <SettingsSection testID="settings-add-environment" title={t("settings.env.addEnvironment")}>
                <SettingsRow
                  first
                  title={t("settings.env.fromSshConfig")}
                  description={t("settings.env.sshDescription")}
                >
                  <View style={{ gap: 2, paddingTop: 4 }}>
                    <If when={sshHosts().length === 0}>
                      <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17, paddingHorizontal: 8, paddingVertical: 6 }}>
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
                              height: 32,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 8,
                              paddingHorizontal: 8,
                              borderRadius: 6,
                              opacity: added ? 0.55 : 1,
                            }}
                          >
                            <Image src={serverIcon} style={{ width: 14, height: 14, flexShrink: 0, tintColor: palette.mutedForeground }} />
                            <Text style={{ color: palette.foreground, fontSize: 13 }}>{host.alias}</Text>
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
                  <View style={{ gap: 8, paddingTop: 2 }}>
                    <View
                      style={{
                        height: 34,
                        flexDirection: "row",
                        alignItems: "center",
                        paddingHorizontal: 10,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: palette.border,
                        backgroundColor: palette.muted,
                      }}
                    >
                      <Input
                        testID="environment-target-input"
                        value={environmentDraft()}
                        placeholder={t("settings.env.targetPlaceholder")}
                        style={{ flex: 1, minWidth: 0, color: palette.foreground, fontSize: 13 }}
                        onChange={(event) => noteEnvironmentDraft(event.value)}
                      />
                    </View>
                    <If when={environmentError() !== null}>
                      <Text testID="settings-environment-error" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 17 }}>
                        {environmentError() ?? ""}
                      </Text>
                    </If>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 2 }}>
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
            </If>

            <If when={section() === "about"}>
              <SettingsSection testID="settings-about" title={t("app.name")}>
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
            </If>
          </Scroll>
        </View>
      </View>
    </Dialog>
  );
}

/** The address under one ssh-config host, or its other names. */
function hostDetail(host: SshHost): string {
  if (host.user !== "" || host.hostname !== "") {
    return `${host.user === "" ? "" : `${host.user}@`}${host.hostname}`;
  }
  return host.aliases.length > 0 ? t("settings.env.also", { aliases: host.aliases.join(", ") }) : "";
}

/** One pick in a row of chips: T3 Code's picked tile, `border-transparent
 * bg-accent/30 ring-2 ring-inset ring-ring`, with a hairline on the ones that were
 * not picked. A language and an appearance are the same tile. */
function SettingsChip(props: { testID: string; label: () => string; chosen: () => boolean; onPress: () => void }) {
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.label()}
      accessibilityState={{ selected: props.chosen() }}
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: palette.accent }}
      style={{
        height: 26,
        paddingHorizontal: 10,
        borderRadius: 7,
        justifyContent: "center",
        borderWidth: 1,
        borderColor: props.chosen() ? "transparent" : palette.border,
        backgroundColor: props.chosen() ? withAlpha(palette.accent, 0.3) : "transparent",
        boxShadow: props.chosen()
          ? [{ x: 0, y: 0, blur: 0, spread: 1, color: palette.ring, inset: true }]
          : undefined,
      }}
    >
      <Text style={{ color: props.chosen() ? palette.foreground : palette.mutedForeground, fontSize: 12 }}>
        {props.label()}
      </Text>
    </View>
  );
}

/** The projects page: every project the window knows, local first then the
 * environments in their session order. A row is a project; the button next to it
 * is the whole deletion, which the app confirms through `DeleteProjectDialog`. */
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
      <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17, paddingHorizontal: 16, paddingTop: 12 }}>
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
                <Text tooltip={row.path} style={{ color: palette.mutedForeground, fontSize: 12, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
                  {row.path}
                </Text>
              </View>
              <View style={{ flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                  <Image src={remote ? serverIcon : monitorIcon} style={{ width: 13, height: 13, tintColor: palette.mutedForeground }} />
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

/** An environment's connection: a dot and a word, the same pair the app's banner
 * uses. The label carries the test id so a screen reader and a test read the same
 * fact. */
function ConnectionStatus(props: { testID: string; label: string; color: string; dot: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: props.dot }} />
      <Text testID={props.testID} style={{ color: props.color, fontSize: 12 }}>
        {props.label}
      </Text>
    </View>
  );
}

/** T3 Code's `SettingsSection`: a heading over one rounded group of rows. */
function SettingsSection(props: { testID?: string; title: string; children: JSX.Element }) {
  return (
    <View testID={props.testID} style={{ gap: 10 }}>
      <Text style={{ color: palette.foreground, fontSize: 14, fontWeight: "600", paddingHorizontal: 2 }}>
        {props.title}
      </Text>
      <View
        style={{
          borderRadius: GROUP_RADIUS,
          borderWidth: 1,
          borderColor: palette.border,
          backgroundColor: palette.card,
          overflow: "hidden",
        }}
      >
        {props.children}
      </View>
    </View>
  );
}

/** T3 Code's `SettingsRow`: the name and what it does on the left, the control on
 * the right, and anything the control needs to be wide in the row's own body. */
function SettingsRow(props: {
  first?: boolean;
  title: string;
  description?: string;
  control?: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    <View
      style={{
        paddingHorizontal: 16,
        paddingVertical: 14,
        gap: 8,
        borderTopWidth: props.first === true ? 0 : 1,
        borderTopColor: palette.border,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text style={{ color: palette.foreground, fontSize: 13, fontWeight: "500" }}>{props.title}</Text>
          <If when={props.description !== undefined}>
            <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17 }}>
              {props.description ?? ""}
            </Text>
          </If>
        </View>
        <If when={props.control !== undefined}>
          <View style={{ flexShrink: 0, alignItems: "flex-end", justifyContent: "center" }}>
            {props.control}
          </View>
        </If>
      </View>
      {props.children}
    </View>
  );
}

/** A row's read-only answer, right-aligned so a long path wraps instead of pushing
 * the row's name off the sheet. */
function SettingsValue(props: { testID?: string; value: string; muted?: boolean }) {
  return (
    <Text
      testID={props.testID}
      style={{
        color: props.muted === true ? palette.mutedForeground : palette.foreground,
        fontSize: 12,
        lineHeight: 17,
        textAlign: "right",
        maxWidth: 380,
      }}
    >
      {props.value}
    </Text>
  );
}

/** The dialog's actions. Disabled rather than hidden, so a row does not change
 * shape while a person is reading it. */
function SettingsButton(props: {
  testID: string;
  label: string;
  primary?: boolean;
  enabled: boolean;
  onPress: () => void;
}) {
  const primary = props.primary ?? false;
  return (
    <View
      testID={props.testID}
      onPress={props.enabled ? props.onPress : undefined}
      disabled={!props.enabled}
      accessibilityLabel={props.label}
      hoverStyle={props.enabled ? { backgroundColor: primary ? withAlpha(palette.primary, 0.9) : palette.accent } : undefined}
      style={{
        height: 28,
        paddingHorizontal: 12,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
        borderColor: primary ? palette.primary : palette.border,
        backgroundColor: primary ? palette.primary : "transparent",
        opacity: props.enabled ? 1 : 0.45,
      }}
    >
      <Text style={{ color: primary ? palette.primaryForeground : palette.foreground, fontSize: 13 }}>{props.label}</Text>
    </View>
  );
}
