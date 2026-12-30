/**
 * The access permission control: the thread's work modes in a menu, opened from
 * the composer's permission chip or the model picker's footer.
 *
 * The menu draws the agent's catalog as rows — the mode's mark, its name and
 * what choosing it does — the way the composition menu draws its own list, and
 * the check marks the mode the thread runs.
 *
 * The *modes* belong to the thread's agent, and the daemon reports them: Pi's are
 * T3 Code's own three (minus `auto`, a provider's review neither agent has), and a
 * DeepSeek Harness host names its permission presets — the stock table ships
 * `workspace-write` and `danger-full-access`, a profile may configure its own
 * (including `read-only`), and `auto` joins a live catalog while its experimental
 * review integration is registered — which bundle a sandbox mode with an approval
 * policy; omp names its four approval tiers. The *value* is the thread's and lives
 * on its row, because it decides what the daemon allows without asking:
 * `sessionPreference` only carries the last pick into a new thread's first
 * submission, rather than keeping a second copy of a live thread's answer.
 *
 * This module draws the control and reports what was picked; the caller owns where
 * that is written and which modes the thread's agent offers.
 *
 * Both triggers open the same menu, and a pick closes it before the mode
 * changes, so a chip that appears or goes with the new mode is never the anchor
 * the open selector is chasing.
 */

import { Text, View, effect, signal } from "nsh";
import type { ImageAsset, ViewRef } from "nsh";
import { Dialog, DialogAction, Icon, MenuItem, WorkingSpinner } from "./ui";
import { m3, palette } from "./theme";
import { t } from "nsh/i18n";
import { android } from "./platform";
import { M3Banner, M3ChoiceItem, M3Divider, M3Section, M3Text } from "./mobile/android/ui";
import type { TranslationKey } from "nsh/i18n";
import type { AgentKind, WorkMode } from "./protocol";

import lockIcon from "../assets/icons/lock.svg";
import penLineIcon from "../assets/icons/pen-line.svg";
import shieldOffIcon from "../assets/icons/shield-off.svg";
import eyeIcon from "../assets/icons/eye.svg";
import brainIcon from "../assets/icons/brain.svg";

/** The protocol's own word for the mode, under the name this UI has used for it. */
export type PermissionMode = WorkMode;

/** One selectable mode, as the daemon described it plus the mark this UI draws. */
export type PermissionOption = {
  mode: PermissionMode;
  label: string;
  description: string;
  icon: ImageAsset;
  /** The agent whose catalog this option came from, when known. The same id
   * can mean different things for different agents (DSH's and Codex's
   * `read-only` are not the same preset), so the UI's words for an id are
   * only applied to the agent that owns them. */
  agent?: AgentKind;
};

/** What a thread runs with when nothing else is known: T3 Code's
 * `defaultRuntimeMode`, and the mode the composer does not show a chip for. */
export const defaultPermissionMode: PermissionMode = "fullAccess";

/** What a fresh thread of this agent starts with, matching the daemon's shipped
 * catalog. A draft has no row to ask, so its control still needs a true label. */
export function defaultWorkModeFor(agent: AgentKind): PermissionMode {
  if (agent === "dsh" || agent === "codex") return "workspace-write";
  if (agent === "claude" || agent === "agy") return "default";
  if (agent === "omp") return "write";
  return defaultPermissionMode;
}

/** The marks a mode is drawn with.
 *
 * The label and the description come from the agent — a harness host defines its
 * own presets — but a glyph cannot: this table names the ids it knows and falls
 * back to the padlock for the rest, which is never misleading about *when* a mode
 * asks. */
const ICONS: Record<string, ImageAsset> = {
  supervised: lockIcon,
  autoAcceptEdits: penLineIcon,
  fullAccess: shieldOffIcon,
  // Codex's `read-only` uses the padlock; the DSH-only marks (`auto`'s brain,
  // `read-only`'s eye and the derived `custom`) are chosen by `modeIcon`.
  "read-only": lockIcon,
  "workspace-write": penLineIcon,
  "danger-full-access": shieldOffIcon,
  // Claude Code's permission modes. The catalog's names are shown as the agent
  // reported them; only the glyph is this side's.
  default: lockIcon,
  acceptEdits: penLineIcon,
  "accept-edits": penLineIcon,
  plan: lockIcon,
  dontAsk: lockIcon,
  auto: penLineIcon,
  bypassPermissions: shieldOffIcon,
  bypass: shieldOffIcon,
};

/** The glyph for one mode id. Most ids have one mark whichever agent names
 * them; DSH's experimental reviewer and derived custom state draw their own,
 * and a profile's unknown id falls back to the padlock. */
function modeIcon(mode: PermissionMode, agent?: AgentKind | null): ImageAsset {
  if (agent === "dsh") {
    if (mode === "auto") return brainIcon;
    if (mode === "read-only" || mode === "custom") return eyeIcon;
  }
  return ICONS[mode] ?? lockIcon;
}

/** The ids whose words are this UI's own, as their glyphs are. A harness names
 * its presets itself and those names are shown as the agent reported them,
 * except for the stock preset ids the host ships under its own names: those
 * get the UI's words when the host's name is still the id itself, and keep
 * the host's name when a profile gave the preset a display name of its own. */
const KNOWN_MODES: Record<string, { label: TranslationKey; description: TranslationKey }> = {
  supervised: { label: "permissions.supervised", description: "permissions.supervisedDescription" },
  autoAcceptEdits: {
    label: "permissions.autoAcceptEdits",
    description: "permissions.autoAcceptEditsDescription",
  },
  fullAccess: { label: "permissions.fullAccess", description: "permissions.fullAccessDescription" },
  // DSH's stock presets, and the experimental reviewer preset, which the host
  // only lists while its integration is live. `custom` is the host's derived
  // not-a-preset state, so it is never a switch target — only a label for a
  // thread whose knobs match no preset.
  "read-only": { label: "permissions.dshReadOnly", description: "permissions.dshReadOnlyDescription" },
  "workspace-write": {
    label: "permissions.dshWorkspaceWrite",
    description: "permissions.dshWorkspaceWriteDescription",
  },
  "danger-full-access": {
    label: "permissions.dshDangerFullAccess",
    description: "permissions.dshDangerFullAccessDescription",
  },
  auto: { label: "permissions.dshAuto", description: "permissions.dshAutoDescription" },
  custom: { label: "permissions.dshCustom", description: "permissions.dshCustomDescription" },
};

/** Whether a mode id is one of the stock DSH preset ids. Only those get the
 * UI's words when the host's name is still the id itself; a profile's own
 * preset keeps the name the host reported. */
function isDshPresetId(mode: PermissionMode): boolean {
  return mode === "read-only" || mode === "workspace-write" || mode === "danger-full-access" || mode === "auto";
}

/** Whether an option belongs to the DSH host, so its ids may take the UI's
 * words. An option with no agent recorded (a catalog folded before the
 * agent was known) is not treated as DSH's: the fallback keeps its id. */
function isDshOption(option: PermissionOption): boolean {
  return option.agent === "dsh";
}

/** Whether picking this option takes a second look: DSH's unconfined presets,
 * which drop the sandbox or the approval prompt. A pick of
 * `danger-full-access` without the confirmation is one tap from writing
 * anywhere without asking. Only DSH's ids count — Codex's `danger-full-access`
 * is its own agent's word, and its confirmation is its own business. */
export function requiresConfirmation(option: PermissionOption): boolean {
  return option.agent === "dsh" && (option.mode === "danger-full-access" || option.mode === "auto");
}

/** One mode row from the daemon's catalog. */
export type WorkModeRow = { id: string; name: string; description: string | null };

/** The daemon's rows as the selector draws them, in the order the agent listed. */
export function permissionOptionsFrom(rows: WorkModeRow[], agent?: AgentKind): PermissionOption[] {
  return rows.map((row) => ({
    mode: row.id,
    label: row.name,
    description: row.description ?? "",
    icon: modeIcon(row.id, agent),
    ...(agent === undefined ? {} : { agent }),
  }));
}

/** The option for one mode id, when the catalog has it. */
export function permissionOptionIn(
  options: PermissionOption[],
  mode: PermissionMode,
): PermissionOption | null {
  return options.find((option) => option.mode === mode) ?? null;
}

/** What a mode is called. Read where it is shown — a language picked in settings
 * reaches the chip and the selector, and a mode the app has no words for keeps the
 * agent's own name. */
export function modeLabel(option: PermissionOption): string {
  const known = KNOWN_MODES[option.mode];
  if (known === undefined) return option.label;
  /* A DSH preset a profile named itself keeps that name; only the stock
   * ids, which the host reports as their own id, take the UI's words. */
  if (isDshOption(option) && isDshPresetId(option.mode) && option.label !== option.mode) return option.label;
  if (isDshPresetId(option.mode) && !isDshOption(option)) return option.label;
  return t(known.label);
}

/** One line on what choosing the mode does, in the same words' source. */
export function modeDescription(option: PermissionOption): string {
  const known = KNOWN_MODES[option.mode];
  if (known === undefined) return option.description;
  /* A profile's own display name brings its own description with it. */
  if (isDshOption(option) && isDshPresetId(option.mode) && option.label !== option.mode) return option.description;
  if (isDshPresetId(option.mode) && !isDshOption(option)) return option.description;
  return t(known.description);
}

/** The catalog the daemon last reported for the thread on screen. */
const catalog = signal<PermissionOption[]>([]);
/** The agent that catalog belongs to. A draft reusing the same agent's answer
 * avoids a second request whose late re-render can interrupt typing. */
const catalogAgent = signal<AgentKind | null>(null);
/** Whether the latest work-mode read is still in flight, and why the last one
 * failed. The catalog stays readable while a refresh runs, so a loaded list
 * does not flicker; an empty list uses these to say loading or failed. */
const catalogFetching = signal(false);
const catalogProblem = signal<string | null>(null);

export function workModesFetching(): boolean {
  return catalogFetching();
}

export function workModesProblem(): string | null {
  return catalogProblem();
}

/** A new catalog read starts. Called by the app model that owns the request. */
export function beginWorkModesRead(): void {
  catalogFetching.set(true);
  catalogProblem.set(null);
}

/** A catalog read failed; the next open or retry asks again. */
export function failWorkModesRead(message: string): void {
  catalogFetching.set(false);
  catalogProblem.set(message);
}

/** The modes the current thread's agent offers, as it named them. */
export function availableWorkModes(): PermissionOption[] {
  return catalog();
}

/** Which agent the loaded catalog belongs to. */
export function workModeCatalogAgent(): AgentKind | null {
  return catalogAgent();
}

/** Folds a `pi.availableWorkModes` answer: `{ modes: [{id, name, description}] }`. */
export function noteWorkModes(raw: unknown, agent: AgentKind): void {
  catalogFetching.set(false);
  catalogProblem.set(null);
  if (typeof raw !== "object" || raw === null) return;
  const rows = (raw as { modes?: unknown }).modes;
  if (!Array.isArray(rows)) return;
  const parsed: WorkModeRow[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const entry = row as { id?: unknown; name?: unknown; description?: unknown };
    if (typeof entry.id !== "string" || entry.id === "") continue;
    parsed.push({
      id: entry.id,
      name: typeof entry.name === "string" && entry.name !== "" ? entry.name : entry.id,
      description: typeof entry.description === "string" ? entry.description : null,
    });
  }
  catalog.set(permissionOptionsFrom(parsed, agent));
  catalogAgent.set(agent);
}

/** One mode as the control draws it, falling back to its id before the catalog
 * has arrived — a mode is a claim about the thread, not about this window. */
export function workModeOption(mode: PermissionMode, agent?: AgentKind | null): PermissionOption {
  const found = permissionOptionIn(availableWorkModes(), mode);
  if (found !== null && (agent === undefined || agent === null || found.agent === undefined || found.agent === agent)) {
    return found;
  }
  return {
    mode,
    label: mode,
    description: "",
    icon: modeIcon(mode, agent),
    ...(agent === undefined || agent === null ? {} : { agent }),
  };
}

/** Which trigger has the selector open, or none. One at a time, so two menus
 * cannot be on screen pointing at different controls. */
export type PermissionsMenuTarget = "composer" | "picker" | null;

export const permissionsMenu = signal<PermissionsMenuTarget>(null);

export function closePermissionsMenu(): void {
  permissionsMenu.set(null);
}

/** The selector's sheet, the width the app's other menus use. */
export const PERMISSIONS_MENU_WIDTH = 288;

/** A DSH unconfined preset held for its second look: `danger-full-access`
 * drops the sandbox and `auto` runs without one too, and either is one tap
 * from writing anywhere without asking. The held value carries the picker's own
 * callback too, so one root-level confirmation serves every selector and a
 * confirmed pick still lands where that selector would have written it.
 * Module-level, not a component local, because the menu closes the moment a
 * row is picked — a confirmation kept inside the menu's contents would unmount
 * with it, before the person could answer. */
type HeldWorkModePick = {
  option: PermissionOption;
  confirm: (mode: PermissionMode) => void;
};
const confirming = signal<HeldWorkModePick | null>(null);

/** Whether an unconfined work-mode confirmation dialog is currently open. */
export function isWorkModeConfirming(): boolean {
  return confirming() !== null;
}

/** Dismisses the work-mode confirmation dialog without applying the mode. */
export function cancelWorkModeConfirmation(): void {
  confirming.set(null);
}

/** The pick that goes through the second look: a DSH unconfined preset holds
 * here, a safe one is written at once. The caller owns where a confirmed
 * pick lands, so the menu and the mobile subpages share this one gate. */
export function gateWorkModePick(option: PermissionOption, onPick: (mode: PermissionMode) => void): void {
  if (requiresConfirmation(option)) {
    confirming.set({ option, confirm: onPick });
    return;
  }
  onPick(option.mode);
}

/** The second look itself, rendered once at the shell root so it survives both
 * the menu closing and the picker unmounting, and never draws twice when a
 * composer and a model picker are on screen together. */
export function WorkModeConfirmation() {
  return (
    <If when={confirming()}>
      {(held) => (
        <WorkModeConfirmDialog
          option={held().option}
          onConfirm={() => {
            const current = confirming();
            confirming.set(null);
            if (current !== null) current.confirm(current.option.mode);
          }}
          onCancel={() => confirming.set(null)}
        />
      )}
    </If>
  );
}

/** Android's Material 3 permission list: a tonal card of selectable mode rows,
 * with the agent's descriptions and the current mode checked. Used by both the
 * composer's permission sheet and the model picker's permission subpage, so the
 * two entries look and behave the same. */
export function PermissionChoiceList(props: {
  testID?: string;
  title?: string;
  mode: () => PermissionMode;
  options: PermissionOption[];
  onPick: (mode: PermissionMode) => void;
  onRetry?: () => void;
}) {
  const problem = () => workModesProblem();
  return (
    <View testID={props.testID} style={{ gap: 12 }}>
      <M3Section title={props.title} surface="container">
        {props.options.length > 0 ? (
          <Each of={props.options} key={(option) => option.mode}>
            {(entry, index) => {
              const option = entry();
              const selected = () => option.mode === props.mode();
              return (
                <View>
                  {index() === 0 ? null : <M3Divider />}
                  <M3ChoiceItem
                    testID={`permission-option-${option.mode}`}
                    headline={modeLabel(option)}
                    supportingText={modeDescription(option) || undefined}
                    supportingLines={3}
                    leading={
                      <Icon
                        src={option.icon}
                        size={20}
                        tint={selected() ? m3.primary : m3.onSurfaceVariant}
                      />
                    }
                    selected={selected()}
                    onPress={() => gateWorkModePick(option, props.onPick)}
                  />
                </View>
              );
            }}
          </Each>
        ) : workModesFetching() ? (
          <View style={{ padding: 16, flexDirection: "row", alignItems: "center", gap: 10 }}>
            <WorkingSpinner size={16} tint={m3.primary} />
            <M3Text size={14} color={m3.onSurfaceVariant}>
              {t("permissions.loading")}
            </M3Text>
          </View>
        ) : problem() !== null ? (
          <View style={{ padding: 12 }}>
            <M3Banner
              tone="error"
              message={problem() ?? ""}
              actionLabel={props.onRetry === undefined ? undefined : t("common.retry")}
              onAction={props.onRetry}
            />
          </View>
        ) : (
          <View style={{ padding: 16 }}>
            <M3Text size={14} color={m3.onSurfaceVariant}>
              {t("permissions.noOptions")}
            </M3Text>
          </View>
        )}
      </M3Section>
    </View>
  );
}

/** The modes as a menu's radio items: the mode's mark, its name and what
 * choosing it means, with the mode the thread runs checked. The checked item
 * takes the keyboard focus when the menu opens, so the arrows start where the
 * thread already is; a pick reports the mode and the menu closes natively. */
export function PermissionsMenuItems(props: {
  testID?: string;
  /** What this thread runs with now, as its row says. */
  mode: () => PermissionMode;
  /** Writes the pick where the caller keeps it. */
  onPick: (mode: PermissionMode) => void;
  /** The modes this thread's agent offers, left to right, as it named them. */
  options: PermissionOption[];
  onRetry?: () => void;
}) {
  const checkedItem = signal<ViewRef | null>(null);
  effect(() => {
    checkedItem()?.focus();
  });
  if (android) {
    return (
      <PermissionChoiceList
        testID={props.testID}
        title={t("permissions.title")}
        mode={props.mode}
        options={props.options}
        onPick={props.onPick}
        onRetry={props.onRetry}
      />
    );
  }
  return (
    <View testID={props.testID} style={{ gap: 2 }}>
      <Text
        style={{
          color: palette.mutedForeground,
          fontSize: 12,
          fontWeight: "500",
          paddingHorizontal: 8,
          paddingBottom: 4,
        }}
      >
        {t("permissions.title")}
      </Text>
      <Each of={props.options} key={(option) => option.mode}>
        {(entry) => {
          const option = entry();
          const checked = () => option.mode === props.mode();
          return (
            <MenuItem
              testID={`permission-option-${option.mode}`}
              ref={(node) => {
                if (checked()) checkedItem.set(node);
              }}
              role="menuitemradio"
              checked={checked()}
              icon={option.icon}
              iconTint={checked() ? palette.foreground : palette.mutedForeground}
              label={modeLabel(option)}
              description={modeDescription(option)}
              onSelect={() => gateWorkModePick(option, props.onPick)}
            />
          );
        }}
      </Each>
    </View>
  );
}

/** The second look a DSH unconfined preset asks for before it is written. The
 * wording is the host's own risk text, translated by this UI: the sandbox and
 * the approval prompt go, and a reviewer may stand in for them under `auto`.
 * The destructive confirm fills in the colour this app already uses for
 * something that went wrong, so the pick reads as the risk it is. */
function WorkModeConfirmDialog(props: {
  option: PermissionOption;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const isAuto = props.option.mode === "auto";
  return (
    <Dialog
      testID={`work-mode-confirm-${props.option.mode}`}
      role="alertdialog"
      onOpenChange={({ open }) => {
        if (!open) props.onCancel();
      }}
      style={{
        position: "absolute",
        top: "38%",
        alignSelf: "center",
        width: 390,
        maxWidth: "92%",
        borderRadius: 12,
        borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.popover,
        padding: 16,
        gap: 10,
      }}
    >
      <Text style={{ color: palette.foreground, fontSize: 15, fontWeight: "500" }}>
        {t(isAuto ? "permissions.dshAutoConfirmTitle" : "permissions.dshDangerConfirmTitle")}
      </Text>
      <Text style={{ color: palette.mutedForeground, fontSize: 13 }}>
        {t(isAuto ? "permissions.dshAutoConfirmDescription" : "permissions.dshDangerConfirmDescription")}
      </Text>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <DialogAction
          testID={`work-mode-confirm-${props.option.mode}-cancel`}
          label={t("common.cancel")}
          disabled={() => false}
          onPress={props.onCancel}
        />
        <DialogAction
          testID={`work-mode-confirm-${props.option.mode}-confirm`}
          label={t(isAuto ? "permissions.dshAutoConfirmEnable" : "permissions.dshDangerConfirmEnable")}
          primary
          destructive
          disabled={() => false}
          onPress={props.onConfirm}
        />
      </View>
    </Dialog>
  );
}
