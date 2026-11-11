/**
 * The settings panel: the one place a person can say which Pi to run.
 *
 * It is an `Overlay` anchored to the sidebar's settings control, in the same shape
 * as the model picker's popover — it opens away from the control and closes on a
 * press outside it. Escape is left to the app's own binding, which closes a panel
 * before it does anything else, the way it already does for the picker. It is
 * deliberately small: one setting, because that is the one the daemon owns and a
 * person can get wrong. Anything else Nexo has no opinion about yet, and a panel of
 * disabled rows would be a promise the app has to keep.
 *
 * The state here mirrors what the daemon said, in the same shape as
 * `src/modelCatalog.ts` mirrors Pi's catalog: an overlay draws from these signals,
 * and the app's daemon calls write them. That is not a convenience — an overlay's
 * content is its own root, so a value handed to it as a prop would be the one it
 * opened with, and a panel that had just read the daemon would still be showing
 * "Checking…". The setting itself stays the daemon's (`environment.piProgram` reads
 * it, `environment.setPiProgram` writes it); what is kept here is its answer, plus
 * the text being typed, which is this window's business.
 */

import { Overlay, signal, Text, View } from "nsh";
import type { ViewRef } from "nsh";
import { Input } from "nsh/base";
import type { PiProgram } from "./protocol";
import type { StartupProblem } from "./startupProblem";

/** A popover the width of the sidebar it opens from, so a long path stays readable. */
const PANEL_WIDTH = 350;
const RADIUS = 12;
const BORDER = "#29292b";
const SHEET = "#111";
const FIELD = "#1a1a1c";
const MUTED = "rgba(255,255,255,0.03)";
const HIGHLIGHT = "rgba(255,255,255,0.06)";
const FOREGROUND = "#f4f4f4";
const MUTED_TEXT = "#6c6c72";
const PRIMARY = "#2563eb";
/** The same red the composer's "Pi unavailable" and the connection banner use. */
const DANGER = "#f0b0a8";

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

/** Clears the panel for a fresh open, so it cannot show the previous open's answer
 * while the new read is in flight. */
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

export type SettingsPanelProps = {
  /** The sidebar's settings control, which the panel is placed against. */
  anchor: ViewRef | null;
  /** Getters read live connection state from this overlay's reactive root. */
  connection: () => string;
  startupProblem: () => StartupProblem | null;
  canRetry: () => boolean;
  onRetry: () => void;
  onCopyDetails: () => void;
  onSave: () => void;
  onClear: () => void;
  onClose: () => void;
};

export function SettingsPanel(props: SettingsPanelProps) {
  /* Every one of these reads its signal where it is used, never into a local: a
   * component's body runs once, and it is the JSX expression that runs again when a
   * signal changes. A local here would be the answer as it was when the panel
   * opened, which is exactly the stale state this panel is meant to avoid. */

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
  // The row's wording follows the answer: a daemon that named a program says what it
  // starts, one that could not says what it would start, which is the difference
  // between "this is running" and "this is what you would get".
  const startsLabel = () => (resolved() === null ? "Would start" : "Starts");
  const startsValue = () => {
    const answer = resolved();
    return answer === null ? (program() === null ? "Checking…" : "nothing") : answer;
  };
  const pathFrom = () => {
    const answer = program();
    if (answer === null) return "…";
    return answer.pathSource === "loginShell"
      ? "a login shell"
      : "the daemon's own environment";
  };

  return (
    <Overlay
      anchor={props.anchor}
      placement="top"
      align="start"
      offset={8}
      margin={16}
      onPressOutside={props.onClose}
      testID="settings-panel"
      style={{
        width: PANEL_WIDTH,
        maxWidth: "100%",
        borderRadius: RADIUS,
        borderWidth: 1,
        borderColor: BORDER,
        backgroundColor: SHEET,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          height: 40,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 12,
          backgroundColor: MUTED,
        }}
      >
        <Text style={{ color: FOREGROUND, fontSize: 14, fontWeight: "500" }}>Settings</Text>
      </View>
      <View style={{ height: 1, backgroundColor: BORDER }} />

      <If when={props.connection() !== "ready"}>
        <View testID="settings-unavailable" style={{ padding: 12, gap: 10 }}>
          <Text style={{ color: FOREGROUND, fontSize: 14 }}>
            {props.startupProblem()?.title ?? (props.connection() === "starting" ? "Connecting to Nexo…" : "Nexo service unavailable")}
          </Text>
          <Text style={{ color: DANGER, fontSize: 12, lineHeight: 17 }}>
            {props.startupProblem()?.message ?? "Pi settings will be available when the Nexo service connects."}
          </Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <PanelButton testID="settings-retry" label="Retry connection" primary
              enabled={props.canRetry()} onPress={props.onRetry} />
            <PanelButton testID="settings-copy-details" label="Copy details"
              enabled={props.startupProblem() !== null} onPress={props.onCopyDetails} />
          </View>
        </View>
      </If>
      <If when={props.connection() === "ready"}>
      <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 14, gap: 8 }}>
        <Text style={{ color: FOREGROUND, fontSize: 14 }}>Pi program</Text>
        <Text style={{ color: MUTED_TEXT, fontSize: 12, lineHeight: 17 }}>
          The Pi Nexo starts for a new thread. Leave it empty to use the `pi` on the
          PATH the daemon has.
        </Text>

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
          }}
        >
          <Input
            testID="pi-program-input"
            value={draft()}
            placeholder="/path/to/pi"
            style={{ flex: 1, minWidth: 0, color: FOREGROUND, fontSize: 13 }}
            onChange={(event) => notePiDraft(event.value)}
          />
        </View>

        <If when={refusal() !== null}>
          <Text testID="settings-error" style={{ color: DANGER, fontSize: 12, lineHeight: 17 }}>
            {refusal() ?? ""}
          </Text>
        </If>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 2 }}>
          <PanelButton
            testID="settings-save"
            label="Save"
            primary
            enabled={canSave()}
            onPress={props.onSave}
          />
          <PanelButton
            testID="settings-clear"
            label="Use PATH"
            enabled={canClear()}
            onPress={props.onClear}
          />
        </View>
      </View>

      <View style={{ height: 1, backgroundColor: BORDER }} />
      <View style={{ paddingHorizontal: 12, paddingTop: 10, paddingBottom: 12, gap: 6 }}>
        <StatusRow
          label={startsLabel()}
          value={startsValue()}
          muted={resolved() === null}
        />
        <If when={problem() !== null}>
          <Text testID="settings-problem" style={{ color: DANGER, fontSize: 12, lineHeight: 17 }}>
            {problem() ?? ""}
          </Text>
        </If>
        <StatusRow label="PATH from" value={pathFrom()} muted />
      </View>
      </If>
    </Overlay>
  );
}

/** One line of the daemon's answer: what it says, and what it says about it. */
function StatusRow(props: { label: string; value: string; muted: boolean }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
      <Text style={{ color: MUTED_TEXT, fontSize: 12, width: 78, flexShrink: 0 }}>
        {props.label}
      </Text>
      <Text
        testID="settings-resolved"
        style={{
          color: props.muted ? MUTED_TEXT : FOREGROUND,
          fontSize: 12,
          flex: 1,
          minWidth: 0,
          lineHeight: 17,
        }}
      >
        {props.value}
      </Text>
    </View>
  );
}

/** The panel's two actions. Disabled rather than hidden, so the panel does not
 * change shape while a person is reading it. */
function PanelButton(props: {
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
      accessibilityLabel={props.label}
      hoverStyle={props.enabled ? { backgroundColor: primary ? "#1d4ed8" : HIGHLIGHT } : undefined}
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
