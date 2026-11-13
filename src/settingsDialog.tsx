/**
 * The settings dialog: T3 Code's settings modal, on nsh primitives.
 *
 * T3 Code puts settings in a large modal with its sections on a left rail and the
 * chosen section's cards on the right. This is that shell for the settings Nexo
 * actually has: which Pi the daemon starts, the service connection it needs, and
 * the build this window is. A section is a real setting or a real answer — Nexo
 * has no appearance, model-default or thread-policy setting yet, and showing
 * disabled rows for them would promise behavior the app does not have.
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

import { appInfo, Image, Scroll, signal, Text, View, windowSize } from "nsh";
import type { ImageAsset, JSX } from "nsh";
import { Dialog, Input } from "nsh/base";
import activityIcon from "../assets/icons/activity.svg";
import infoIcon from "../assets/icons/info.svg";
import settingsIcon from "../assets/icons/settings.svg";
import xIcon from "../assets/icons/x.svg";
import type { PiProgram } from "./protocol";
import type { StartupProblem } from "./startupProblem";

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

/* T3 Code's dark tokens, as the rest of this app spells them. */
const SHEET = "#171719";
const NAV = "#131315";
const CARD = "#1c1c1f";
const FIELD = "#141416";
const BORDER = "#343438";
const DIVIDER = "#2a2a2e";
const HIGHLIGHT = "rgba(255,255,255,0.06)";
const HOVER = "rgba(255,255,255,0.04)";
const FOREGROUND = "#ededf0";
const MUTED_TEXT = "#8c8c96";
const FAINT_TEXT = "#6c6c72";
const PRIMARY = "#2563eb";
const PRIMARY_HOVER = "#1d4ed8";
/** The same red the composer's "Pi unavailable" and the connection banner use. */
const DANGER = "#f0b0a8";
const DANGER_DOT = "#df6a5f";
const LIVE = "#a4bbec";
const LIVE_DOT = "#6996d2";

type SettingsSectionId = "general" | "service" | "about";

const SECTIONS: ReadonlyArray<{ id: SettingsSectionId; label: string; icon: ImageAsset }> = [
  { id: "general", label: "General", icon: settingsIcon as ImageAsset },
  { id: "service", label: "Service", icon: activityIcon as ImageAsset },
  { id: "about", label: "About", icon: infoIcon as ImageAsset },
];

/** What this build is. The dialog's About rows never change while it is open. */
const build = appInfo();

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
export function beginSettings(): void {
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
  /** Getter, for live connection state from this dialog's reactive root. */
  connection: () => string;
  connectionError: () => string;
  startupProblem: () => StartupProblem | null;
  canRetry: () => boolean;
  onRetry: () => void;
  onCopyDetails: () => void;
  onSave: () => void;
  onClear: () => void;
  onClose: () => void;
};

export function SettingsDialog(props: SettingsDialogProps) {
  /* The section on screen: this dialog's own state, so every open starts at
   * General, the way a settings dialog starts at its first page. */
  const section = signal<SettingsSectionId>("general");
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
  const ready = () => props.connection() === "ready";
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
  /** The startup problem's words, or a reconnect's, whichever the connection has. */
  const problemText = () => {
    const startup = props.startupProblem();
    if (startup !== null) return startup.message;
    return props.connectionError();
  };
  const canCopy = () => props.startupProblem() !== null || props.connectionError() !== "";
  const connectionLabel = () =>
    props.connection() === "ready"
      ? "Connected"
      : props.connection() === "starting"
        ? "Connecting"
        : "Disconnected";
  const connectionDetail = () =>
    props.connection() === "ready"
      ? "The Nexo service is running. Pi settings are read from it and written back to it."
      : props.connection() === "starting"
        ? "Nexo is starting its background service. Pi settings will load once it answers."
        : "Nexo cannot reach its background service, so Pi settings cannot be read or changed.";
  const connectionColor = () =>
    props.connection() === "ready" ? LIVE : props.connection() === "starting" ? MUTED_TEXT : DANGER;
  const connectionDot = () =>
    props.connection() === "ready" ? LIVE_DOT : props.connection() === "starting" ? FAINT_TEXT : DANGER_DOT;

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
      backdropStyle={{ backgroundColor: "#00000080" }}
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
        borderColor: BORDER,
        backgroundColor: SHEET,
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
            backgroundColor: NAV,
            borderRightWidth: 1,
            borderRightColor: DIVIDER,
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
                    backgroundColor: section() === entry.id ? HIGHLIGHT : "transparent",
                  }}
                  hoverStyle={{ backgroundColor: section() === entry.id ? HIGHLIGHT : HOVER }}
                >
                  <Image
                    src={entry.icon}
                    style={{
                      width: 16,
                      height: 16,
                      flexShrink: 0,
                      tintColor: section() === entry.id ? FOREGROUND : MUTED_TEXT,
                    }}
                  />
                  <Text
                    style={{
                      color: section() === entry.id ? FOREGROUND : MUTED_TEXT,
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
              borderBottomColor: DIVIDER,
            }}
          >
            <Text style={{ color: FAINT_TEXT, fontSize: 13 }}>Settings</Text>
            <Text style={{ color: "#4a4a50", fontSize: 13 }}>/</Text>
            <Text testID="settings-section-title" style={{ color: FOREGROUND, fontSize: 13, fontWeight: "500" }}>
              {sectionLabel()}
            </Text>
            <View style={{ flex: 1 }} />
            <View
              testID="settings-close"
              onPress={props.onClose}
              tooltip="Close"
              accessibilityLabel="Close settings"
              style={{ width: 28, height: 28, borderRadius: 8, alignItems: "center", justifyContent: "center" }}
              hoverStyle={{ backgroundColor: HIGHLIGHT }}
            >
              <Image src={xIcon} style={{ width: 15, height: 15, tintColor: MUTED_TEXT }} />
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
                        borderColor: BORDER,
                        backgroundColor: FIELD,
                        opacity: ready() ? 1 : 0.5,
                      }}
                    >
                      <Input
                        testID="pi-program-input"
                        value={draft()}
                        placeholder="/path/to/pi"
                        disabled={!ready()}
                        style={{ flex: 1, minWidth: 0, color: FOREGROUND, fontSize: 13 }}
                        onChange={(event) => notePiDraft(event.value)}
                      />
                    </View>

                    <If when={refusal() !== null}>
                      <Text testID="settings-error" style={{ color: DANGER, fontSize: 12, lineHeight: 17 }}>
                        {refusal() ?? ""}
                      </Text>
                    </If>

                    <If when={!ready()}>
                      <Text testID="settings-unavailable" style={{ color: MUTED_TEXT, fontSize: 12, lineHeight: 17 }}>
                        Reconnect from Service to change this setting.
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
                    <Text testID="settings-problem" style={{ color: DANGER, fontSize: 12, lineHeight: 17 }}>
                      {problem() ?? ""}
                    </Text>
                  </SettingsRow>
                </If>
              </SettingsSection>
            </If>

            <If when={section() === "service"}>
              <SettingsSection testID="settings-service" title="Connection">
                <SettingsRow
                  first
                  title="Nexo service"
                  description={connectionDetail()}
                  control={
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <View
                        style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: connectionDot() }}
                      />
                      <Text testID="settings-connection" style={{ color: connectionColor(), fontSize: 12 }}>
                        {connectionLabel()}
                      </Text>
                    </View>
                  }
                />
                <If when={problemText() !== ""}>
                  <SettingsRow title="Problem">
                    <Text testID="settings-service-problem" style={{ color: DANGER, fontSize: 12, lineHeight: 17 }}>
                      {problemText()}
                    </Text>
                  </SettingsRow>
                </If>
                <SettingsRow
                  title="Recovery"
                  description="Retry the connection, or copy the details into a report of the problem."
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 2 }}>
                    <SettingsButton
                      testID="settings-retry"
                      label="Retry connection"
                      primary={!ready()}
                      enabled={props.canRetry()}
                      onPress={props.onRetry}
                    />
                    <SettingsButton
                      testID="settings-copy-details"
                      label="Copy details"
                      enabled={canCopy()}
                      onPress={props.onCopyDetails}
                    />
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

/** T3 Code's `SettingsSection`: a heading over one rounded group of rows. */
function SettingsSection(props: { testID?: string; title: string; children: JSX.Element }) {
  return (
    <View testID={props.testID} style={{ gap: 10 }}>
      <Text style={{ color: FOREGROUND, fontSize: 14, fontWeight: "600", paddingHorizontal: 2 }}>
        {props.title}
      </Text>
      <View
        style={{
          borderRadius: GROUP_RADIUS,
          borderWidth: 1,
          borderColor: DIVIDER,
          backgroundColor: CARD,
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
        borderTopColor: DIVIDER,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text style={{ color: FOREGROUND, fontSize: 13, fontWeight: "500" }}>{props.title}</Text>
          <If when={props.description !== undefined}>
            <Text style={{ color: MUTED_TEXT, fontSize: 12, lineHeight: 17 }}>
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
        color: props.muted === true ? MUTED_TEXT : FOREGROUND,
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
      hoverStyle={props.enabled ? { backgroundColor: primary ? PRIMARY_HOVER : HIGHLIGHT } : undefined}
      style={{
        height: 28,
        paddingHorizontal: 12,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
        borderColor: primary ? PRIMARY : BORDER,
        backgroundColor: primary ? PRIMARY : "transparent",
        opacity: props.enabled ? 1 : 0.45,
      }}
    >
      <Text style={{ color: primary ? "#ffffff" : FOREGROUND, fontSize: 13 }}>{props.label}</Text>
    </View>
  );
}
