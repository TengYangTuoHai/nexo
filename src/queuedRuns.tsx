/**
 * The prompts waiting behind the running turn, drawn above the composer.
 */

import { Text, View } from "nsh";
import { Icon } from "./ui";
import type { ImageAsset } from "nsh";
import { t } from "nsh/i18n";
import {
  beginQueueEdit,
  cancelQueueEdit,
  editingQueueRow,
  queueBusy,
  queueExpanded,
  queuedFollowUps,
  removeQueued,
  sendQueuedNow,
} from "./appModel";
import {
  QUEUE_VISIBLE_ROWS,
  visibleQueueRows,
} from "./composerQueue";
import type { QueuedPrompt } from "./composerQueue";
import { android, ios } from "./platform";
import { m3, palette, withAlpha } from "./theme";
import arrowUpIcon from "../assets/icons/arrow-up.svg";
import pencilIcon from "../assets/icons/pencil.svg";
import xIcon from "../assets/icons/x.svg";

/* T3 Code's `QueuedRunsControl`: queued prompts wear their sent form with a
 * dashed edge, and each row can be sent now, edited, or removed. What the card
 * holds is `queuedFollowUps` — the prompts that wait for the whole turn, since a
 * steering prompt is already a row of the transcript.
 * Every signal is read where it is used, never held in a local: a component's
 * body runs once, and only these expressions re-run. */
export function QueuedRuns() {
  const rows = () => queuedFollowUps();
  return (
    <If when={rows().length > 0 || editingQueueRow() !== null}>
      <View
        testID="queued-runs"
        class="w-full flex-col items-end"
        style={{
          width: "100%",
          flexDirection: "column",
          alignItems: "flex-end",
          gap: 12,
          paddingTop: 12,
        }}
      >
        <Each of={visibleQueueRows(rows(), queueExpanded())} key={(row) => `${row.kind}-${row.index}`}>
          {(row) => <QueuedRunRow row={row()} />}
        </Each>
        {/* The row being rewritten left Pi's queue, but T3 Code keeps showing it
         * until the edit is saved or cancelled, so its Cancel stays reachable. */}
        <If when={editingQueueRow() !== null}>
          <QueuedRunRow row={editingQueueRow()!} />
        </If>
        <If when={rows().length > QUEUE_VISIBLE_ROWS}>
          <View
            onPress={() => queueExpanded.set(!queueExpanded())}
            class="flex-row items-center"
            style={{
              flexDirection: "row",
              alignItems: "center",
              minHeight: ios ? 44 : undefined,
              gap: 4,
              paddingHorizontal: ios ? 8 : 4,
              paddingBottom: ios ? 0 : 4,
            }}
          >
            <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>
              {queueExpanded() ? t("transcript.showLess") : t("transcript.showAllQueued", { count: rows().length })}
            </Text>
          </View>
        </If>
      </View>
    </If>
  );
}


export function isEditingQueueRow(row: QueuedPrompt): boolean {
  const editing = editingQueueRow();
  return editing !== null && editing.kind === row.kind && editing.index === row.index;
}


export function QueuedRunRow(props: { row: QueuedPrompt }) {
  return (
    <View
      testID={`queued-row-${props.row.kind}-${props.row.index}`}
      class="flex-col items-end"
      style={{ flexDirection: "column", alignItems: "flex-end", gap: 4, maxWidth: "80%" }}
    >
      <View
        class="w-full flex-col"
        style={{
          width: "100%",
          flexDirection: "column",
          borderWidth: 1,
          borderStyle: "dashed",
          borderColor: isEditingQueueRow(props.row) ? withAlpha(palette.primary, 0.6) : withAlpha(palette.mutedForeground, 0.4),
          borderRadius: 16,
          paddingHorizontal: 12,
          paddingVertical: 8,
        }}
      >
        <Text
          style={{
            color: isEditingQueueRow(props.row) ? palette.foreground : palette.mutedForeground,
            fontSize: 14,
            lineHeight: 20,
          }}
        >
          {props.row.text}
        </Text>
        <If when={props.row.files.length > 0}>
          <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 16, numberOfLines: 1 }}>
            {props.row.files.map((file) => file.name).join(", ")}
          </Text>
        </If>
      </View>
      <View class="flex-row items-center" style={{ flexDirection: "row", alignItems: "center", gap: 2, paddingRight: 4 }}>
        <Text style={{ color: palette.secondaryLabel, fontSize: 11, paddingHorizontal: 4 }}>
          {props.row.kind === "steering" ? t("transcript.thisTurn") : t("transcript.afterIt")}
        </Text>
        <If when={isEditingQueueRow(props.row)}>
          <Text style={{ color: palette.mutedForeground, fontSize: 12, paddingHorizontal: 4 }}>{t("transcript.editingInComposer")}</Text>
          <QueueAction label={t("common.cancel")} onPress={cancelQueueEdit} />
        </If>
        <If when={!isEditingQueueRow(props.row)}>
          <QueueAction icon={arrowUpIcon} label={t("transcript.sendNow")} onPress={() => sendQueuedNow(props.row)} disabled={() => queueBusy()} />
          <QueueAction
            icon={pencilIcon}
            accessibilityLabel={t("transcript.editQueued")}
            onPress={() => beginQueueEdit(props.row)}
            disabled={() => queueBusy() || editingQueueRow() !== null}
          />
          <QueueAction icon={xIcon} accessibilityLabel={t("transcript.removeFromQueue")} onPress={() => removeQueued(props.row)} disabled={() => queueBusy()} />
        </If>
      </View>
    </View>
  );
}


/** A row action of T3 Code's queue: `size="xs"` ghost, or `icon-xs` without a label. */
export function QueueAction(props: {
  icon?: ImageAsset;
  label?: string;
  accessibilityLabel?: string;
  onPress: () => void;
  /** Read where it is used: a component's body runs once, so a value held here
   * would never dim or brighten again. */
  disabled?: () => boolean;
}) {
  const tint = () => (props.disabled?.() === true ? palette.secondaryLabel : palette.mutedForeground);
  return (
    <View
      role="button"
      disabled={props.disabled?.() === true}
      onPress={() => {
        if (props.disabled?.() === true) return;
        props.onPress();
      }}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      class="flex-row items-center"
      android={android ? { ripple: { color: m3.ripple } } : undefined}
      hoverStyle={{ backgroundColor: palette.accent }}
      style={{
        height: ios ? 44 : android ? 34 : 24,
        minWidth: ios && props.label === undefined ? 44 : undefined,
        justifyContent: "center",
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: props.label === undefined ? (ios ? 10 : android ? 9 : 5) : (ios ? 12 : android ? 12 : 7),
        borderRadius: android ? 999 : ios ? 10 : 6,
      }}
    >
      <If when={props.icon !== undefined}>
        <Icon src={props.icon!} size={12} tint={tint()} />
      </If>
      <If when={props.label !== undefined}>
        <Text style={{ color: tint(), fontSize: 12 }}>{props.label}</Text>
      </If>
    </View>
  );
}
