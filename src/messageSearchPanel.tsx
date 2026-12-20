import { List, Scroll, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { t } from "nsh/i18n";
import { environmentLabel } from "./appModel";
import { createMessageSearch, messageHitKey } from "./messageSearch";
import type { ScopedMessageHit } from "./messageSearch";
import { android } from "./platform";
import { m3, palette } from "./theme";
import { IconButton } from "./ui";
import backIcon from "../assets/icons/arrow-left.svg";
import closeIcon from "../assets/icons/x.svg";

export function MessageSearchPanel(props: { close: () => void; autofocus?: boolean; hideHeader?: boolean }) {
  const state = createMessageSearch();
  const notice = () => {
    if (state.busy()) return t("messageSearch.loading");
    if (Array.from(state.query().trim()).length < 3) return t("messageSearch.minimum");
    return state.hits().length === 0 ? t("messageSearch.empty") : "";
  };
  const bg = () => (android ? m3.surface : palette.card);
  const border = () => (android ? m3.outlineVariant : palette.border);
  return (
    <View testID="message-search-panel" style={{ flex: 1, minHeight: 0, backgroundColor: bg() }}>
      <If when={!props.hideHeader || state.selected() !== null}>
        <View style={{ minHeight: 48, paddingHorizontal: 14, flexDirection: "row", gap: 8, alignItems: "center", borderBottomWidth: 1, borderBottomColor: border() }}>
          <If when={state.selected() !== null}>
            <IconButton src={backIcon} label={t("common.back")} onPress={state.back} />
          </If>
          <Text style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: "600", color: android ? m3.onSurface : palette.foreground, numberOfLines: 1 }}>
            {state.selected()?.title ?? t("messageSearch.title")}
          </Text>
          <If when={!props.hideHeader}>
            <IconButton src={closeIcon} label={t("common.close")} testID="close-message-search" onPress={props.close} />
          </If>
        </View>
      </If>
      <If when={state.selected() === null}>
        <Input
          testID="message-search-input"
          accessibilityLabel={t("messageSearch.title")}
          placeholder={t("messageSearch.placeholder")}
          value={state.query()}
          maxLength={160}
          autoCorrect={false}
          autoFocus={props.autofocus && state.query() === ""}
          onChange={(event) => state.query.set(event.value)}
          style={
            android
              ? {
                  minHeight: 48,
                  marginHorizontal: 16,
                  marginVertical: 12,
                  paddingHorizontal: 18,
                  borderRadius: 999,
                  borderWidth: 0,
                  color: m3.onSurface,
                  placeholderColor: m3.onSurfaceVariant,
                  backgroundColor: m3.surfaceContainerHigh,
                  fontSize: 16,
                }
              : {
                  minHeight: 42,
                  marginHorizontal: 14,
                  marginVertical: 10,
                  paddingHorizontal: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: palette.border,
                  color: palette.foreground,
                  backgroundColor: palette.background,
                }
          }
        />
        <If when={notice() !== ""}>
          <Text testID="message-search-notice" style={{ color: palette.mutedForeground, fontSize: 13, padding: 14 }}>{notice()}</Text>
        </If>
        <If when={state.failures().length > 0}>
          <Text style={{ fontSize: 12, color: palette.warning, paddingHorizontal: 14, paddingBottom: 10, numberOfLines: 3 }}>{state.failures().join("\n")}</Text>
        </If>
        <List each={state.hits()} keyExtractor={messageHitKey} estimatedItemSize={76} keyboardShouldPersistTaps="always" style={{ flex: 1, minHeight: 0 }}>
          {(hit) => <HitRow hit={hit} open={(value) => { void state.open(value); }} />}
        </List>
      </If>
      <If when={state.selected() !== null}>
        <Scroll testID="searched-message" style={{ flex: 1, minHeight: 0 }}>
          <View style={{ padding: 16, gap: 10 }}>
            <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>
              {state.selected()?.project ?? ""} · {environmentLabel(state.selected()?.environmentId ?? "")}
            </Text>
            <If when={state.openError() !== ""}>
              <Text style={{ color: palette.errorForeground, fontSize: 13 }}>{state.openError()}</Text>
            </If>
            <If when={state.message() === null && state.openError() === ""}>
              <Text style={{ color: palette.mutedForeground, fontSize: 13 }}>{t("messageSearch.opening")}</Text>
            </If>
            <If when={state.message() !== null}>
              <Text style={{ color: palette.foreground, fontSize: 12, fontWeight: "600" }}>
                {state.message()?.role === "user" ? t("messageSearch.user") : t("messageSearch.assistant")}
              </Text>
              <Text testID="searched-message-body" style={{ color: palette.foreground, fontSize: 14, lineHeight: 22 }}>{state.message()?.body ?? ""}</Text>
              <If when={state.message()?.truncated === true}>
                <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{t("messageSearch.truncated")}</Text>
              </If>
            </If>
          </View>
        </Scroll>
      </If>
    </View>
  );
}

function HitRow(props: { hit: () => ScopedMessageHit; open: (hit: ScopedMessageHit) => void }) {
  const hit = () => props.hit();
  return (
    <View>
      <Button
        testID={`message-search-hit-${hit().messageId}`}
        accessibilityLabel={hit().title}
        onPress={() => props.open(hit())}
        android={android ? { ripple: { color: m3.ripple } } : undefined}
        hoverStyle={{ backgroundColor: palette.accent }}
        activeStyle={android ? undefined : { backgroundColor: palette.accent }}
        style={{
          minHeight: 76,
          paddingHorizontal: android ? 16 : 14,
          paddingVertical: 10,
          gap: 3,
          borderTopWidth: 1,
          borderTopColor: android ? m3.outlineVariant : palette.border,
        }}
      >
        <Text style={{ color: android ? m3.onSurface : palette.foreground, fontSize: android ? 15 : 14, fontWeight: "600", numberOfLines: 1 }}>{hit().title}</Text>
        <Text style={{ color: android ? m3.onSurfaceVariant : palette.mutedForeground, fontSize: 12, numberOfLines: 1 }}>{hit().project} · {environmentLabel(hit().environmentId)}</Text>
        <Text style={{ color: android ? m3.onSurface : palette.foreground, fontSize: 13, numberOfLines: 2 }}>{hit().snippet}</Text>
      </Button>
    </View>
  );
}
