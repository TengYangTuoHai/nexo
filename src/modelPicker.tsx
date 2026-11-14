/**
 * The model picker: T3 Code's `ProviderModelPicker` on nsh primitives.
 *
 * It is an `Overlay` anchored to the composer's model control, which is what
 * T3 Code's popover does (`side="top" align="end"`): it opens above the control,
 * right-aligned to it, moves to the other side when the window has no room
 * there, and closes on a press outside it. Three columns in T3 Code's
 * proportions: the provider rail, the search and the model list, and the
 * thinking levels of the model the thread runs with. Under them sits the footer
 * T3 Code puts there: the permission control, which opens its own selector.
 *
 * The catalog is Pi's and lives in `src/modelCatalog.ts`; which model a thread
 * runs with lives on that thread's shell (`src/threads.ts`). The permission
 * mode is this window's until Pi can enforce one (`src/permissions.tsx`). This
 * module draws them and reports what the user aimed at — it changes nothing
 * itself. It draws both halves of the composer's model control: the open popover
 * here, and the thinking level the control carries while the popover is closed.
 */

import { Image, Overlay, Scroll, Text, View, computed, effect, keymap, signal } from "nsh";
import type { ScrollRef, ViewRef } from "nsh";
import { Input } from "nsh/base";
import type { ThreadModel } from "./threads";
import {
  availableModels,
  availableThinkingLevels,
  catalogFetching,
  filterModels,
  modelProviders,
  thinkingLevelLabel,
  type PiModel,
} from "./modelCatalog";
import {
  PermissionsPopover,
  closePermissionsMenu,
  type PermissionMode,
  type PermissionOption,
  workModeOption,
  permissionsMenu,
} from "./permissions";

import checkIcon from "../assets/icons/check.svg";
import chevronDownIcon from "../assets/icons/chevron-down.svg";
import piMark from "../assets/pi-mark.svg";
import searchIcon from "../assets/icons/search.svg";

/** T3 Code's `w-[min(560px,…)]` popover: a 44pt rail, a 324pt list, a 192pt
 * thinking column. */
const POPOVER_WIDTH = 560;
const RAIL_WIDTH = 44;
const LIST_WIDTH = 324;
const THINKING_WIDTH = 192;
/** `h-11` rail entries and search row, `h-[34px]` rows, `h-10` column header. */
const RAIL_ENTRY = 44;
const SEARCH_HEIGHT = 44;
const ROW_HEIGHT = 34;
const HEADER_HEIGHT = 40;
/** `max-h-64`: the list scrolls past eight rows rather than growing the popover. */
const LIST_MAX_HEIGHT = 256;
/** T3 Code's footer: `py-2` around a `h-7` permissions trigger. */
const FOOTER_HEIGHT = 44;
/** `rounded-xl border`, on the popover's own `--popover` sheet. */
const RADIUS = 12;
const BORDER = "#29292b";
const SHEET = "#111";
/** `bg-muted/30` rail and thinking column, `bg-accent` row under the cursor. */
const MUTED = "rgba(255,255,255,0.03)";
const HIGHLIGHT = "rgba(255,255,255,0.06)";
/** T3 Code's `--primary` (blue-600) on the rail's bar, its `#346bf1`
 * (`blue-500`) on the search's underline. */
const PRIMARY = "#2563eb";
const ACCENT = "#346bf1";
const FOREGROUND = "#f4f4f4";
const MUTED_TEXT = "#6c6c72";
/** The ⌘1 chip: `bg-muted rounded-md px-1.5 py-0.5 text-[11px]`. */
const CHIP = "#1f1f22";
/** T3 Code's effort suffix on the closed trigger: `text-muted-foreground`, and
 * `max-w-24 truncate`. */
const TRIGGER_MUTED = "#a1a1a1";
const EFFORT_MAX_WIDTH = 96;

/** The thinking level the composer's model control shows while the picker is
 * closed — T3 Code's `describeComposerEffort` suffix: the level's word after the
 * model's name, muted until the trigger is hot (under the pointer, or with the
 * picker open), when it takes the label's own colour. A session that has not
 * reported a level shows no word, because there is no level to name.
 *
 * `props` is read where it is used and never held in a local: a component's body
 * runs once, and only these expressions re-run when Pi answers another level. */
export function ModelEffort(props: { level: string | null; bright: boolean }) {
  return (
    <If when={props.level !== null}>
      <Text
        testID="model-effort"
        style={{
          color: props.bright ? FOREGROUND : TRIGGER_MUTED,
          fontSize: 14,
          flexShrink: 0,
          maxWidth: EFFORT_MAX_WIDTH,
          overflow: "hidden",
          textOverflow: "ellipsis",
          numberOfLines: 1,
        }}
      >
        {thinkingLevelLabel(props.level ?? "")}
      </Text>
    </If>
  );
}

/** The picker's own interaction state: what is typed, which row the keyboard is
 * on, which provider the rail has filtered to. */
const query = signal("");
const railFilter = signal<string | null>(null);
const highlighted = signal(0);

/** The rows on screen: the rail's provider, then the search. A derived value, so
 * the list, the keyboard and the rail all follow the same rows as the search
 * changes — a press cannot aim at a row that is gone. */
const rows = computed(() => {
  const filter = railFilter();
  const models = availableModels().filter((model) => filter === null || model.provider === filter);
  return filterModels(models, query());
});
/** The row the keyboard is on, kept inside the rows that are actually there. */
const index = computed(() => Math.min(highlighted(), Math.max(rows().length - 1, 0)));

/** What the picker is aimed at, and what it changes. */
export type ModelPickerProps = {
  /** The composer's model control, which the popover is placed against. */
  anchor: ViewRef | null;
  /** This thread's model, mirrored from Pi; null until Pi has named one. */
  current: ThreadModel | null;
  /** Pi's thinking level for it. */
  currentLevel: string | null;
  onPickModel: (model: PiModel) => void;
  onPickLevel: (level: string) => void;
  /** This thread's work mode, as its row says. */
  workMode: () => PermissionMode;
  /** The work modes this thread's agent offers, as it named them. */
  workOptions: PermissionOption[];
  onPickWorkMode: (mode: PermissionMode) => void;
  onClose: () => void;
};

/** A fresh open starts with an empty search and no rail filter, so every model Pi
 * has is reachable, and puts the cursor on the thread's own model — the one the
 * user last picked for it — rather than at the top of the list. */
export function beginModelPicker(current: ThreadModel | null): void {
  query.set("");
  railFilter.set(null);
  focusModel(current);
}

/** Moves the cursor to `model`'s row when the catalog has one. Opening asks Pi
 * for the catalog, so the rows a first open shows may only exist after the
 * answer; this runs again then. A model no row names leaves the cursor alone. */
export function focusModel(model: ThreadModel | null): void {
  if (model === null) return;
  const at = rows().findIndex((entry) => isCurrent(entry, model));
  if (at >= 0) highlighted.set(at);
}

export function ModelPicker(props: ModelPickerProps) {
  /* The list is eight rows tall, so a thread's model — or a row the arrows move
   * to — has to be brought into view: opening remembers it by showing it. */
  let listRef: ScrollRef | null = null;
  /* The footer's permissions trigger, which the selector it opens is placed
   * against. A signal rather than a plain variable: the selector mounts after
   * the trigger has been laid out, and it has to read the ref that layout left. */
  const footerTrigger = signal<ViewRef | null>(null);
  effect(() => {
    const at = index();
    listRef?.scrollTo({ y: at * ROW_HEIGHT, animated: false });
  });

  /* The keystrokes the picker owns while it is open. `when: "always"` because
   * the search field has the keyboard: Return picks a row instead of submitting,
   * the arrows move the highlight instead of the caret, and ⌘1…⌘9 pick a row the
   * way T3 Code's jump keys do. Re-binding when the rows change keeps a press
   * from aiming at a row the search has filtered out. Escape is left to the
   * app's own binding, which closes a menu before it aborts a run. */
  effect(() => {
    /* While the footer's permission selector is open it owns Left, Right and
     * Return: a Return there must pick a mode, not the model row behind it. */
    if (permissionsMenu() === "picker") return;
    const shown = rows();
    if (shown.length === 0) return;
    const at = index();
    const remove = keymap.bind(
      {
        up: () => highlighted.set(Math.max(at - 1, 0)),
        down: () => highlighted.set(Math.min(at + 1, shown.length - 1)),
        enter: () => props.onPickModel(shown[at]),
      },
      { when: "always" },
    );
    const jumps: Array<() => void> = [];
    for (let slot = 0; slot < Math.min(shown.length, 9); slot += 1) {
      const row = shown[slot];
      jumps.push(keymap.bind(`mod+${slot + 1}`, () => props.onPickModel(row), { when: "always" }));
    }
    return () => {
      remove();
      for (const off of jumps) off();
    };
  });

  return (
    <Overlay
      anchor={props.anchor}
      placement="top"
      align="end"
      offset={8}
      margin={16}
      onPressOutside={props.onClose}
      testID="model-picker"
      style={{
        width: POPOVER_WIDTH,
        maxWidth: "100%",
        borderRadius: RADIUS,
        borderWidth: 1,
        borderColor: BORDER,
        backgroundColor: SHEET,
        overflow: "hidden",
      }}
    >
      <View>
        <View style={{ flexDirection: "row", alignItems: "stretch" }}>
          <Rail
            providers={modelProviders(availableModels())}
            /* T3 Code marks the rail entry of the highlighted model, falling back
             * to the model the thread is on: the bar follows the cursor rather
             * than a filter the user has to remember to clear. */
            marked={railFilter() ?? rows()[index()]?.provider ?? props.current?.provider ?? null}
            onPick={(provider) => {
              /* A rail entry filters the list to that provider; pressing the one
               * already marked lifts the filter again. */
              railFilter.set(railFilter() === provider ? null : provider);
              highlighted.set(0);
            }}
          />

          <View style={{ width: LIST_WIDTH }}>
            <SearchRow />
            <If when={rows().length === 0}>
              <View style={{ height: ROW_HEIGHT * 2, alignItems: "center", justifyContent: "center" }}>
                <Text style={{ color: MUTED_TEXT, fontSize: 14 }}>
                  {catalogFetching() ? "Loading models…" : "No models found"}
                </Text>
              </View>
            </If>
            <Scroll
              ref={(node) => {
                listRef = node;
              }}
              style={{ maxHeight: LIST_MAX_HEIGHT, minHeight: 0 }}
            >
              <Each of={rows()} key={(model) => `${model.provider}/${model.id}`}>
                {(entry, at) => {
                  const model = entry();
                  /* A row keeps its key while the search moves it, so its place —
                   * and the jump key that place gives it — is read where the row is
                   * drawn and pressed, not captured when the key first appeared. */
                  return (
                    <ModelRow
                      model={model}
                      selected={isCurrent(model, props.current)}
                      hot={at() === index()}
                      jump={at() < 9 ? `⌘${at() + 1}` : null}
                      onPress={() => {
                        highlighted.set(at());
                        props.onPickModel(entry());
                      }}
                    />
                  );
                }}
              </Each>
            </Scroll>
          </View>

          <ThinkingColumn
            levels={availableThinkingLevels()}
            currentLevel={props.currentLevel}
            model={props.current}
            onPickLevel={props.onPickLevel}
          />
        </View>

        <PickerFooter
          anchor={(node) => {
            footerTrigger.set(node);
          }}
          mode={props.workMode}
        />
        <If when={permissionsMenu() === "picker"}>
          <PermissionsPopover
            anchor={footerTrigger()}
            onClose={closePermissionsMenu}
            mode={props.workMode}
            options={props.workOptions}
            onPick={props.onPickWorkMode}
            testID="picker-permissions-menu"
          />
        </If>
      </View>
    </Overlay>
  );
}

/** T3 Code's `ComposerPickerFooter`, reduced to the one control the picker has to
 * carry: the permission mode, on the row under the three columns. Its label is
 * the mode rather than the word "Permissions", which is the tooltip's and the
 * selector's caption's; the chevron says it opens upward. */
function PickerFooter(props: {
  anchor: (node: ViewRef) => void;
  mode: () => PermissionMode;
}) {
  return (
    <View
      style={{
        height: FOOTER_HEIGHT,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "flex-end",
        paddingHorizontal: 12,
        borderTopWidth: 1,
        borderTopColor: BORDER,
        backgroundColor: MUTED,
      }}
    >
      <View
        ref={props.anchor}
        testID="picker-permissions"
        accessibilityLabel={`Permissions: ${workModeOption(props.mode()).label}`}
        onPress={() => permissionsMenu.set(permissionsMenu() === "picker" ? null : "picker")}
        hoverStyle={{ backgroundColor: HIGHLIGHT }}
        style={{
          height: 28,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 8,
          borderRadius: 6,
        }}
      >
        <Image
          src={workModeOption(props.mode()).icon}
          style={{ width: 14, height: 14, flexShrink: 0, tintColor: TRIGGER_MUTED }}
        />
        <Text style={{ color: TRIGGER_MUTED, fontSize: 12 }}>{workModeOption(props.mode()).label}</Text>
        <Image
          src={chevronDownIcon}
          style={{ width: 12, height: 12, flexShrink: 0, tintColor: MUTED_TEXT, transform: "rotate(180deg)" }}
        />
      </View>
    </View>
  );
}

/** T3 Code's provider rail: `w-11 bg-muted/30`, 44pt entries, a 3×20pt bar of
 * `--primary` marking the one in view. */
function Rail(props: { providers: string[]; marked: string | null; onPick: (provider: string) => void }) {
  return (
    <View style={{ width: RAIL_WIDTH, backgroundColor: MUTED, borderRightWidth: 1, borderRightColor: BORDER }}>
      <Each of={props.providers} key={(name) => name}>
        {(entry) => {
          const provider = entry();
          /* The mark follows the cursor and the thread's model, which change
           * while the rail's rows stay keyed by provider: the comparison is read
           * where it is drawn, not captured here. */
          const marked = () => provider === props.marked;
          return (
            <View
              onPress={() => props.onPick(provider)}
              accessibilityLabel={provider}
              hoverStyle={{ backgroundColor: HIGHLIGHT }}
              style={{
                width: RAIL_ENTRY,
                height: RAIL_ENTRY,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: marked() ? HIGHLIGHT : "transparent",
              }}
            >
              <Image src={piMark} style={{ width: 20, height: 20, opacity: marked() ? 1 : 0.6 }} />
              <If when={marked()}>
                <View
                  style={{
                    position: "absolute",
                    right: 4,
                    width: 3,
                    height: 20,
                    borderRadius: 2,
                    backgroundColor: PRIMARY,
                  }}
                />
              </If>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

/** The search field: `h-11`, a 16pt muted icon, and the accent underline T3 Code
 * draws while it has the focus — which is always, while the picker is open. */
function SearchRow() {
  return (
    <View
      style={{
        height: SEARCH_HEIGHT,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 12,
        borderBottomWidth: 1,
        borderBottomColor: ACCENT,
      }}
    >
      <Image src={searchIcon} style={{ width: 16, height: 16, tintColor: MUTED_TEXT, flexShrink: 0 }} />
      <Input
        testID="model-search"
        /* The footer selector takes the keys that would edit this field; typing
         * into a search behind it would filter a list nobody can see. */
        readonly={permissionsMenu() === "picker"}
        value={query()}
        placeholder="Search models…"
        autoFocus
        onChange={(e) => {
          query.set(e.value);
          highlighted.set(0);
        }}
        style={{ flex: 1, minWidth: 0, color: FOREGROUND, fontSize: 14 }}
      />
    </View>
  );
}

/** One model: the provider's mark, the name, the check it carries when the
 * thread already runs on it, the provider's name, and the ⌘N that picks it. */
function ModelRow(props: {
  model: PiModel;
  selected: boolean;
  hot: boolean;
  jump: string | null;
  onPress: () => void;
}) {
  return (
    <View
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: HIGHLIGHT }}
      style={{
        height: ROW_HEIGHT,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 12,
        backgroundColor: props.hot ? HIGHLIGHT : "transparent",
      }}
    >
      <Image src={piMark} style={{ width: 16, height: 16, flexShrink: 0 }} />
      <Text
        style={{
          flex: 1,
          minWidth: 0,
          color: props.selected ? FOREGROUND : "rgba(244,244,244,0.85)",
          fontSize: 14,
          overflow: "hidden",
          textOverflow: "ellipsis",
          numberOfLines: 1,
        }}
      >
        {props.model.name}
      </Text>
      <If when={props.selected}>
        <Image
          accessibilityLabel="Current model"
          src={checkIcon}
          style={{ width: 14, height: 14, tintColor: FOREGROUND, flexShrink: 0 }}
        />
      </If>
      <Text
        style={{
          color: MUTED_TEXT,
          fontSize: 12,
          maxWidth: 72,
          overflow: "hidden",
          textOverflow: "ellipsis",
          numberOfLines: 1,
        }}
      >
        {props.model.provider}
      </Text>
      <If when={props.jump !== null}>
        <View style={{ backgroundColor: CHIP, borderRadius: 6, paddingHorizontal: 5, paddingVertical: 2 }}>
          <Text style={{ color: MUTED_TEXT, fontSize: 11 }}>{props.jump}</Text>
        </View>
      </If>
    </View>
  );
}

/** The thinking levels of the model the thread runs with: T3 Code's docked
 * effort column, `w-48 bg-muted/30 border-l`. */
function ThinkingColumn(props: {
  levels: string[];
  currentLevel: string | null;
  model: ThreadModel | null;
  onPickLevel: (level: string) => void;
}) {
  return (
    <View style={{ width: THINKING_WIDTH, backgroundColor: MUTED, borderLeftWidth: 1, borderLeftColor: BORDER }}>
      <View
        style={{
          height: HEADER_HEIGHT,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 12,
        }}
      >
        <Text style={{ color: MUTED_TEXT, fontSize: 14, flexShrink: 0 }}>Thinking</Text>
        <Text
          style={{
            color: MUTED_TEXT,
            fontSize: 12,
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            numberOfLines: 1,
          }}
        >
          {props.model?.name ?? ""}
        </Text>
      </View>
      <View style={{ height: 1, backgroundColor: BORDER }} />
      <Each of={props.levels} key={(level) => level}>
        {(entry) => {
          const level = entry();
          /* The check follows the level Pi accepted, which arrives after the
           * press: read the current level where the mark is drawn. */
          const selected = () => level === props.currentLevel;
          return (
            <View
              onPress={() => props.onPickLevel(level)}
              hoverStyle={{ backgroundColor: HIGHLIGHT }}
              style={{ height: ROW_HEIGHT, flexDirection: "row", alignItems: "center", paddingHorizontal: 12 }}
            >
              <Text style={{ color: selected() ? FOREGROUND : "rgba(244,244,244,0.85)", fontSize: 14, flex: 1 }}>
                {thinkingLevelLabel(level)}
              </Text>
              <If when={selected()}>
                <Image
                  testID={`thinking-selected-${level}`}
                  src={checkIcon}
                  style={{ width: 14, height: 14, tintColor: FOREGROUND, flexShrink: 0 }}
                />
              </If>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

function isCurrent(model: PiModel, current: ThreadModel | null): boolean {
  return current !== null && current.provider === model.provider && current.id === model.id;
}
