/** The chrome the sidebar's palettes share: a centered dialog over a dimmed backdrop,
 * one searchable list, and the status strip under it. Each palette keeps its own rows
 * and what choosing one means; the sizing, the search field, the key hints and the
 * busy and error strips are said once here. */
import { computed, Image, signal, Text, View, windowSize } from "nsh";
import type { ImageAsset } from "nsh";
import { Command, Dialog } from "nsh/base";
import type { CommandRef } from "nsh/base";
import { t } from "nsh/i18n";
import { palette } from "./theme";

/** One palette row: what it is, never what choosing it does. */
export interface PaletteRow {
  id: string;
  icon: ImageAsset;
  title: string;
  subtitle: string;
  /** Optional context before the subtitle, and an icon for its location. */
  subtitlePrefix?: string;
  subtitleIcon?: ImageAsset;
  /** Words the query matches besides the title and subtitle. */
  keywords?: string[];
  /** It cannot be chosen while the palette is open. */
  disabled?: boolean;
}

export function PaletteDialog(props: {
  testID: string;
  backdropTestID: string;
  /** The section every row of this palette sits under. */
  group: string;
  placeholder: string;
  accessibilityLabel: string;
  searchAccessibilityLabel: string;
  /** The glyph before the search field: what the palette is for. */
  prefixIcon: ImageAsset;
  rows: () => PaletteRow[];
  /** Finds a row in tests: this prefix plus the row's id. */
  rowTestIDPrefix: string;
  /** What the list says while no row matches the query. */
  emptyLabel: string;
  busy: () => boolean;
  busyLabel: string;
  error: () => string;
  /** The row to highlight once the palette takes the keyboard. */
  highlight?: string | null;
  onSelect: (id: string) => void;
  /** Go to the previous step while leaving the palette open. */
  onBack?: () => void;
  onClose: () => void;
}) {
  let list: CommandRef | null = null;
  const query = signal("");
  const busy = props.busy;
  const rowsById = computed(() => new Map(props.rows().map((row) => [row.id, row])));
  return (
    <Dialog
      testID={props.testID}
      animation="none"
      onOpen={() => { list?.focus(); if (props.highlight) list?.highlight(props.highlight); }}
      closeOnEscape={!busy()}
      closeOnBackdropPress={!busy()}
      onOpenChange={(event) => { if (!event.open) props.onClose(); }}
      backdropTestID={props.backdropTestID}
      backdropStyle={{ backgroundColor: palette.scrim }}
      style={{ position: "absolute", top: Math.max(60, windowSize().height * 0.1), alignSelf: "center", width: 560, maxWidth: "94%", maxHeight: "80%", borderRadius: 16, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.popover, overflow: "hidden" }}
    >
      <Command
        testID={`${props.testID}-list`}
        ref={(ref) => { list = ref; }}
        accessibilityLabel={props.accessibilityLabel}
        searchAccessibilityLabel={props.searchAccessibilityLabel}
        autoFocus
        query={query()}
        onQueryChange={(event) => query.set(event.query)}
        placeholder={props.placeholder}
        items={props.rows().map((row) => ({
          id: row.id,
          label: row.title,
          keywords: [row.subtitle, ...(row.keywords ?? [])],
          group: props.group,
          disabled: row.disabled === true || busy(),
        }))}
        onSelect={(event) => { if (!busy()) props.onSelect(event.id); }}
        onCancel={() => { if (!busy()) props.onClose(); }}
        searchBarStyle={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 10, gap: 10, borderBottomWidth: 1, borderBottomColor: palette.border }}
        searchStyle={{ height: 34, color: palette.foreground, fontSize: 15, backgroundColor: "transparent" }}
        searchPrefix={<Image src={props.prefixIcon} style={{ width: 17, height: 17, tintColor: palette.iconMuted }} />}
        listStyle={{ maxHeight: 320, padding: 8 }}
        groupStyle={{ paddingHorizontal: 10, paddingVertical: 8, color: palette.mutedForeground, fontSize: 11 }}
        itemClass="group rounded-lg focus:bg-accent hover:bg-accent disabled:opacity-45"
        itemStyle={{ paddingHorizontal: 10, paddingVertical: 12 }}
        renderItem={(item) => {
          const row = rowsById().get(item.id);
          return (
            <View testID={`${props.rowTestIDPrefix}${item.id}`} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <Image src={row?.icon ?? props.prefixIcon} style={{ width: 18, height: 18, tintColor: palette.iconMuted }} />
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ color: palette.foreground, fontSize: 14 }}>{item.label}</Text>
                <If when={(row?.subtitle ?? "") !== ""}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                    <If when={row?.subtitlePrefix !== undefined}><Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{row?.subtitlePrefix ?? ""}</Text></If>
                    <If when={row?.subtitleIcon !== undefined}><Image src={row?.subtitleIcon ?? props.prefixIcon} style={{ width: 12, height: 12, tintColor: palette.mutedForeground }} /></If>
                    <Text tooltip={row?.subtitle ?? ""} style={{ flex: 1, color: palette.mutedForeground, fontSize: 12, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>{row?.subtitle ?? ""}</Text>
                  </View>
                </If>
              </View>
            </View>
          );
        }}
        empty={<Text style={{ padding: 20, color: palette.mutedForeground, fontSize: 13 }}>{props.emptyLabel}</Text>}
      />
      <If when={busy()}>
        <Text testID="sidebar-project-progress" style={{ paddingHorizontal: 18, paddingVertical: 10, color: palette.updateForeground, fontSize: 12 }}>{props.busyLabel}</Text>
      </If>
      <If when={props.error() !== ""}>
        <Text testID="sidebar-project-error" style={{ padding: 18, color: palette.errorForeground, fontSize: 12, lineHeight: 18, numberOfLines: 5 }}>{props.error()}</Text>
      </If>
      <View style={{ flexDirection: "row", gap: 18, paddingHorizontal: 18, paddingVertical: 12, borderTopWidth: 1, borderTopColor: palette.border }}>
        <If when={props.onBack !== undefined}>
          <View testID="sidebar-new-thread-back" accessibilityLabel={t("dialogs.palette.chooseAnother")} onPress={!busy() ? props.onBack : undefined}>
            <Text style={{ color: palette.updateForeground, fontSize: 11 }}>{t("common.back")}</Text>
          </View>
        </If>
        <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{t("common.navigate")}</Text>
        <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{t("common.select")}</Text>
        <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{query() ? t("common.clearSearch") : t("common.closeDialog")}</Text>
      </View>
    </Dialog>
  );
}
