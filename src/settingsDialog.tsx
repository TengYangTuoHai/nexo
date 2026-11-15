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
import { Dialog, Input } from "nsh/base";
import { THEME_APPEARANCES, setThemeAppearance, t, themeAppearance, withAlpha } from "./theme";
import infoIcon from "../assets/icons/info.svg";
import lockIcon from "../assets/icons/lock.svg";
import monitorIcon from "../assets/icons/monitor.svg";
import serverIcon from "../assets/icons/server.svg";
import settingsIcon from "../assets/icons/settings.svg";
import xIcon from "../assets/icons/x.svg";
import type { PiProgram } from "./protocol";
import type { StartupProblem } from "./startupProblem";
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

type SettingsSectionId = "general" | "harness" | "appearance" | "environments" | "about";

const SECTIONS: ReadonlyArray<{ id: SettingsSectionId; label: string; icon: ImageAsset }> = [
  { id: "general", label: "General", icon: settingsIcon as ImageAsset },
  { id: "harness", label: "Harness", icon: lockIcon as ImageAsset },
  { id: "appearance", label: "Appearance", icon: monitorIcon as ImageAsset },
  { id: "environments", label: "Environments", icon: serverIcon as ImageAsset },
  { id: "about", label: "About", icon: infoIcon as ImageAsset },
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
  const startsLabel = () => (resolved() === null ? "Would start" : "Starts");
  const startsValue = () => {
    const answer = resolved();
    return answer === null ? (program() === null ? "Checking…" : "nothing") : answer;
  };
  const pathFrom = () =>
    program()?.pathSource === "loginShell" ? "A login shell" : "The daemon's environment";
  const sectionLabel = () => SECTIONS.find((item) => item.id === section())?.label ?? "General";
  /** This computer's startup problem, which is not an environment row's error. */
  const startupText = () => props.startupProblem()?.message ?? "";
  const canCopy = () => props.startupProblem() !== null;
  const statusLabel = (session: EnvironmentSession) =>
    session.status === "live" ? "Connected" : session.status === "down" ? "Disconnected" : "Connecting";
  const environmentName = () => (settingsEnvironment() === LOCAL_ENVIRONMENT ? "this computer" : settingsEnvironment());
  const environmentDetail = () => {
    const session = selectedEnvironment();
    if (session === null) return "";
    if (session.status === "live") return `Pi settings and projects are read from ${environmentName()} and written back to it.`;
    if (session.status === "down") return `Nexo cannot reach ${environmentName()}. ${session.error}`;
    return `Connecting to ${environmentName()}. Its projects and Pi settings load once it answers.`;
  };
  const statusColor = (session: EnvironmentSession) =>
    session.status === "live" ? t.updateForeground : session.status === "down" ? t.errorForeground : t.mutedForeground;
  const statusDot = (session: EnvironmentSession) =>
    session.status === "live" ? t.update : session.status === "down" ? t.error : t.secondaryLabel;

  return (
    <Dialog
      testID="settings-dialog"
      animation="none"
      accessibilityLabel="Settings"
      // Escape stays the app's binding, which closes this dialog before it does
      // anything else. A press on the backdrop closes it here, as in T3 Code.
      closeOnEscape={false}
      onOpenChange={(event) => {
        if (!event.open) props.onClose();
      }}
      backdropTestID="settings-backdrop"
      backdropStyle={{ backgroundColor: t.scrim }}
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
        borderColor: t.border,
        backgroundColor: t.popover,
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
            backgroundColor: t.sidebar,
            borderRightWidth: 1,
            borderRightColor: t.border,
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
                    backgroundColor: section() === entry.id ? t.accent : "transparent",
                  }}
                  hoverStyle={{ backgroundColor: section() === entry.id ? t.accent : t.accent }}
                >
                  <Image
                    src={entry.icon}
                    style={{
                      width: 16,
                      height: 16,
                      flexShrink: 0,
                      tintColor: section() === entry.id ? t.foreground : t.mutedForeground,
                    }}
                  />
                  <Text
                    style={{
                      color: section() === entry.id ? t.foreground : t.mutedForeground,
                      fontSize: 13,
                      fontWeight: section() === entry.id ? "500" : "400",
                    }}
                  >
                    {entry.label}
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
              borderBottomColor: t.border,
            }}
          >
            <Text style={{ color: t.secondaryLabel, fontSize: 13 }}>Settings</Text>
            <Text style={{ color: t.secondaryLabel, fontSize: 13 }}>/</Text>
            <Text testID="settings-section-title" style={{ color: t.foreground, fontSize: 13, fontWeight: "500" }}>
              {sectionLabel()}
            </Text>
            <View style={{ flex: 1 }} />
            <View
              testID="settings-close"
              onPress={props.onClose}
              tooltip="Close"
              accessibilityLabel="Close settings"
              style={{ width: 28, height: 28, borderRadius: 8, alignItems: "center", justifyContent: "center" }}
              hoverStyle={{ backgroundColor: t.accent }}
            >
              <Image src={xIcon} style={{ width: 15, height: 15, tintColor: t.mutedForeground }} />
            </View>
          </View>

          <Scroll
            style={{ flex: 1, minHeight: 0 }}
            contentStyle={{ paddingHorizontal: 24, paddingTop: 20, paddingBottom: 28, gap: 24 }}
          >
            <If when={section() === "general"}>
              <SettingsSection testID="settings-general" title="Pi program">
                <SettingsRow
                  first
                  title="Environment"
                  description="Pi settings belong to the environment's daemon. Choosing one here reads that daemon; it does not switch the app."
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
                            hoverStyle={{ backgroundColor: chosen ? t.accent : t.accent }}
                            style={{
                              height: 26,
                              paddingHorizontal: 10,
                              borderRadius: 7,
                              justifyContent: "center",
                              borderWidth: 1,
                              borderColor: chosen ? t.border : t.border,
                              backgroundColor: chosen ? t.accent : "transparent",
                            }}
                          >
                            <Text style={{ color: chosen ? t.foreground : t.mutedForeground, fontSize: 12 }}>
                              {session.id === LOCAL_ENVIRONMENT ? "This Mac" : session.label}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </SettingsRow>
                <SettingsRow
                  title="Pi program"
                  description="The Pi Nexo starts for a new thread. Leave it empty to use the `pi` on the PATH the daemon has."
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
                        borderColor: t.border,
                        backgroundColor: t.muted,
                        opacity: ready() ? 1 : 0.5,
                      }}
                    >
                      <Input
                        testID="pi-program-input"
                        value={draft()}
                        placeholder="/path/to/pi"
                        disabled={!ready()}
                        style={{ flex: 1, minWidth: 0, color: t.foreground, fontSize: 13 }}
                        onChange={(event) => notePiDraft(event.value)}
                      />
                    </View>

                    <If when={refusal() !== null}>
                      <Text testID="settings-error" style={{ color: t.errorForeground, fontSize: 12, lineHeight: 17 }}>
                        {refusal() ?? ""}
                      </Text>
                    </If>

                    <If when={!ready()}>
                      <Text testID="settings-unavailable" style={{ color: t.mutedForeground, fontSize: 12, lineHeight: 17 }}>
                        Reconnect from Environments to change this setting.
                      </Text>
                    </If>

                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 2 }}>
                      <SettingsButton
                        testID="settings-save"
                        label="Save"
                        primary
                        enabled={canSave()}
                        onPress={props.onSave}
                      />
                      <SettingsButton
                        testID="settings-clear"
                        label="Use PATH"
                        enabled={canClear()}
                        onPress={props.onClear}
                      />
                    </View>
                  </View>
                </SettingsRow>
              </SettingsSection>

              <SettingsSection title="Resolution">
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
                <SettingsRow title="PATH from" control={<SettingsValue value={pathFrom()} muted />} />
                <If when={problem() !== null}>
                  <SettingsRow title="Problem">
                    <Text testID="settings-problem" style={{ color: t.errorForeground, fontSize: 12, lineHeight: 17 }}>
                      {problem() ?? ""}
                    </Text>
                  </SettingsRow>
                </If>
              </SettingsSection>
            </If>

            <If when={section() === "harness"}>
              <SettingsSection testID="settings-harness" title="DeepSeek Harness access">
                <SettingsRow
                  first
                  title="Keys"
                  description="The harness reads these from its own store. What is typed here goes to the host; this window never reads a value back."
                >
                  <View style={{ gap: 10, paddingTop: 2 }}>
                    <If when={props.credentialsProblem() !== null}>
                      <Text testID="settings-harness-problem" style={{ color: t.errorForeground, fontSize: 12, lineHeight: 17 }}>
                        {props.credentialsProblem() ?? ""}
                      </Text>
                    </If>
                    <If when={props.credentials().length === 0 && props.credentialsProblem() === null}>
                      <Text style={{ color: t.mutedForeground, fontSize: 12, lineHeight: 17 }}>
                        {props.credentialsBusy() ? "Asking the harness…" : "This harness names no keys."}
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
                                style={{ color: t.foreground, fontSize: 12, fontFamily: "monospace" }}
                              >
                                {row.reference}
                              </Text>
                              <Text style={{ color: t.mutedForeground, fontSize: 11, flex: 1, minWidth: 0 }}>
                                {`${row.provider} · ${row.configured ? (row.source === null ? "set" : `set (${row.source})`) : "not set"}`}
                              </Text>
                              <If when={row.configured && row.writable}>
                                <SettingsButton
                                  testID={`settings-harness-clear-${row.reference}`}
                                  label="Clear"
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
                                borderColor: t.border,
                                backgroundColor: t.muted,
                                opacity: row.writable ? 1 : 0.5,
                              }}
                            >
                              <Input
                                testID={`settings-harness-input-${row.reference}`}
                                value={props.credentialDraft(row.reference)}
                                placeholder={row.configured ? "Replace the stored key" : "Paste the key"}
                                disabled={!row.writable || busy()}
                                style={{ flex: 1, minWidth: 0, color: t.foreground, fontSize: 13 }}
                                onChange={(event) => props.onCredentialDraft(row.reference, event.value)}
                              />
                              <SettingsButton
                                testID={`settings-harness-save-${row.reference}`}
                                label="Save"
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
              <SettingsSection testID="settings-appearance" title="Appearance">
                <SettingsRow
                  first
                  title="Theme"
                  description="Follow the system's appearance, or pin one. The choice is kept for the next window."
                >
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
                    <Each of={THEME_APPEARANCES} key={(option) => option.id}>
                      {(item) => {
                        const option = item();
                        /* A function, not a value: this row's body runs once, and the
                         * pick is what makes the chosen chip change. */
                        const chosen = () => themeAppearance() === option.id;
                        return (
                          <View
                            testID={`settings-appearance-${option.id}`}
                            accessibilityLabel={option.label}
                            accessibilityState={{ selected: chosen() }}
                            onPress={() => setThemeAppearance(option.id)}
                            hoverStyle={{ backgroundColor: t.accent }}
                            style={{
                              height: 26,
                              paddingHorizontal: 10,
                              borderRadius: 7,
                              justifyContent: "center",
                              borderWidth: 1,
                              /* T3 Code's picked tile: `border-transparent bg-accent/30
                               * ring-2 ring-inset ring-ring`, so the accent ring is what
                               * marks the pick. */
                              borderColor: chosen() ? "transparent" : t.border,
                              backgroundColor: chosen() ? withAlpha(t.accent, 0.3) : "transparent",
                              boxShadow: chosen()
                                ? [{ x: 0, y: 0, blur: 0, spread: 1, color: t.ring, inset: true }]
                                : undefined,
                            }}
                          >
                            <Text style={{ color: chosen() ? t.foreground : t.mutedForeground, fontSize: 12 }}>
                              {option.label}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </SettingsRow>
              </SettingsSection>
            </If>

            <If when={section() === "environments"}>
              <SettingsSection testID="settings-environments" title="Environments">
                <Each of={environmentSessions()} key={(session) => session.id}>
                  {(item) => {
                    const session = item();
                    const local = session.id === LOCAL_ENVIRONMENT;
                    return (
                      <SettingsRow
                        first={local}
                        title={local ? "This Mac" : session.label}
                        description={
                          local
                            ? "Projects and threads on this computer."
                            : session.status === "live"
                              ? "SSH forward is open; this daemon has its own store, projects and Pi."
                              : session.error !== ""
                                ? session.error
                                : "Not connected. Nexo starts its daemon over SSH when it connects."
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
                                label="Retry"
                                enabled={environmentBusy() === null}
                                onPress={() => {
                                  void retryEnvironment(session.id);
                                }}
                              />
                            </If>
                            <If when={!local}>
                              <SettingsButton
                                testID={`settings-remove-environment-${session.id}`}
                                label="Remove"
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
                  <SettingsRow title="Problem">
                    <Text testID="settings-environment-problem" style={{ color: t.errorForeground, fontSize: 12, lineHeight: 17 }}>
                      {startupText()}
                    </Text>
                  </SettingsRow>
                </If>
                <SettingsRow
                  title="Details"
                  description="Copy the local environment's startup details into a report of the problem."
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 2 }}>
                    <SettingsButton
                      testID="settings-copy-details"
                      label="Copy details"
                      enabled={canCopy()}
                      onPress={props.onCopyDetails}
                    />
                  </View>
                </SettingsRow>
              </SettingsSection>

              <SettingsSection testID="settings-add-environment" title="Add environment">
                <SettingsRow
                  first
                  title="From your ssh config"
                  description="Hosts in ~/.ssh/config. Nexo reaches the machine the way ssh does, and starts or reuses its daemon."
                >
                  <View style={{ gap: 2, paddingTop: 4 }}>
                    <If when={sshHosts().length === 0}>
                      <Text style={{ color: t.mutedForeground, fontSize: 12, lineHeight: 17, paddingHorizontal: 8, paddingVertical: 6 }}>
                        Your ssh config lists no hosts.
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
                            hoverStyle={added ? undefined : { backgroundColor: t.accent }}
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
                            <Image src={serverIcon} style={{ width: 14, height: 14, flexShrink: 0, tintColor: t.mutedForeground }} />
                            <Text style={{ color: t.foreground, fontSize: 13 }}>{host.alias}</Text>
                            <Text style={{ color: t.mutedForeground, fontSize: 12, flex: 1, minWidth: 0 }}>{hostDetail(host)}</Text>
                            <Text style={{ color: t.secondaryLabel, fontSize: 12 }}>
                              {environmentBusy() === host.alias ? "Adding…" : added ? "Added" : "Add"}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </SettingsRow>
                <SettingsRow
                  title="Or an ssh target"
                  description="user@host, or an alias that is not in the list above. The machine needs nexo-daemon on its PATH (or in ~/.nexo/bin), and a key ssh can use without asking for a password."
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
                        borderColor: t.border,
                        backgroundColor: t.muted,
                      }}
                    >
                      <Input
                        testID="environment-target-input"
                        value={environmentDraft()}
                        placeholder="user@host"
                        style={{ flex: 1, minWidth: 0, color: t.foreground, fontSize: 13 }}
                        onChange={(event) => noteEnvironmentDraft(event.value)}
                      />
                    </View>
                    <If when={environmentError() !== null}>
                      <Text testID="settings-environment-error" style={{ color: t.errorForeground, fontSize: 12, lineHeight: 17 }}>
                        {environmentError() ?? ""}
                      </Text>
                    </If>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 2 }}>
                      <SettingsButton
                        testID="settings-add-environment-confirm"
                        label="Add environment"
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
              <SettingsSection testID="settings-about" title="Nexo">
                <SettingsRow
                  first
                  title="Version"
                  control={<SettingsValue value={`${build.version ?? "unknown"} (${build.build ?? "?"})`} />}
                />
                <SettingsRow
                  title="Channel"
                  control={<SettingsValue value={build.development ? "Development" : "Release"} />}
                />
                <SettingsRow
                  title="Application ID"
                  control={<SettingsValue value={build.id ?? "unknown"} />}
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
  return host.aliases.length > 0 ? `also ${host.aliases.join(", ")}` : "";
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
      <Text style={{ color: t.foreground, fontSize: 14, fontWeight: "600", paddingHorizontal: 2 }}>
        {props.title}
      </Text>
      <View
        style={{
          borderRadius: GROUP_RADIUS,
          borderWidth: 1,
          borderColor: t.border,
          backgroundColor: t.card,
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
        borderTopColor: t.border,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text style={{ color: t.foreground, fontSize: 13, fontWeight: "500" }}>{props.title}</Text>
          <If when={props.description !== undefined}>
            <Text style={{ color: t.mutedForeground, fontSize: 12, lineHeight: 17 }}>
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
        color: props.muted === true ? t.mutedForeground : t.foreground,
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
      hoverStyle={props.enabled ? { backgroundColor: primary ? withAlpha(t.primary, 0.9) : t.accent } : undefined}
      style={{
        height: 28,
        paddingHorizontal: 12,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
        borderColor: primary ? t.primary : t.border,
        backgroundColor: primary ? t.primary : "transparent",
        opacity: props.enabled ? 1 : 0.45,
      }}
    >
      <Text style={{ color: primary ? t.primaryForeground : t.foreground, fontSize: 13 }}>{props.label}</Text>
    </View>
  );
}
