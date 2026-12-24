import { Scroll, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { t } from "nsh/i18n";
import { createProjectScripts } from "./projectScripts";
import { android } from "./platform";
import { m3, palette } from "./theme";
import { IconButton } from "./ui";
import closeIcon from "../assets/icons/x.svg";

export function ProjectScriptsPanel(props: { threadId: string | null; close?: () => void; headerHeight?: number; hideHeader?: boolean }) {
  const state = createProjectScripts(() => props.threadId);
  const result = () => state.output()?.result ?? null;
  return (
    <View testID="project-scripts-panel" style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: android ? m3.surface : palette.card }}>
      <If when={!props.hideHeader}>
        <View style={{ minHeight: props.headerHeight ?? 48, gap: 8, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: palette.border }}>
          <Text style={{ flex: 1, color: palette.foreground, fontSize: 14, fontWeight: "600" }}>{t("scripts.title")}</Text>
          <If when={props.close !== undefined}>
            <IconButton src={closeIcon} label={t("common.close")} onPress={() => props.close?.()} />
          </If>
        </View>
      </If>
      <Scroll style={{ flex: 1, minHeight: 0 }} keyboardShouldPersistTaps="always">
        <View style={{ padding: 14, gap: 12 }}>
          <If when={state.error() !== ""}>
            <Text testID="project-scripts-error" style={{ color: palette.errorForeground, fontSize: 13 }}>{state.error()}</Text>
          </If>
          <If when={state.config() === null && state.busy() === null}>
            <Action label={t("common.retry")} press={state.load} />
          </If>
          <If when={state.busy() === "read"}>
            <Text style={{ color: palette.mutedForeground, fontSize: 13 }}>{t("scripts.loading")}</Text>
          </If>
          <If when={state.config() !== null && state.draft() === null}>
            <If when={(state.config()?.scripts.length ?? 0) === 0}>
              <Text style={{ color: palette.mutedForeground, fontSize: 13 }}>{t("scripts.empty")}</Text>
            </If>
            <Each of={state.config()?.scripts ?? []} key={(script) => script.name}>
              {(script) => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: palette.border }}>
                  <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <Text style={{ color: palette.foreground, fontSize: 13, fontWeight: "600" }}>{script().name}</Text>
                    <Text style={{ color: palette.mutedForeground, fontFamily: "monospace", fontSize: 12, numberOfLines: 3 }}>{script().command}</Text>
                    <If when={script().name === state.config()?.setup}>
                      <Text style={{ color: palette.updateForeground, fontSize: 12 }}>{t("scripts.setup")}</Text>
                    </If>
                  </View>
                  <Action id={`run-project-script-${script().name}`} label={t("scripts.run")} disabled={state.busy() !== null} press={() => state.run(script().name)} />
                </View>
              )}
            </Each>
            <Action id="edit-project-scripts" label={t("scripts.edit")} disabled={state.busy() !== null} press={state.edit} />
          </If>
          <If when={state.draft() !== null}>
            <Each of={state.draft()?.rows ?? []} key={(row) => row.id}>
              {(row) => (
                <View style={{ gap: 8, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: palette.border }}>
                  <Input testID={`script-name-${row().id}`} value={row().name} placeholder={t("scripts.name")} accessibilityLabel={t("scripts.name")} autoCorrect={false}
                    style={fieldStyle()} onChange={(event) => state.update({ ...row(), name: event.value })} />
                  <Input testID={`script-command-${row().id}`} value={row().command} placeholder={t("scripts.command")} accessibilityLabel={t("scripts.command")} autoCorrect={false}
                    style={fieldStyle()} onChange={(event) => state.update({ ...row(), command: event.value })} />
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    <Action label={state.draft()?.setupId === row().id ? t("scripts.clearSetup") : t("scripts.setSetup")} disabled={state.busy() !== null} press={() => state.toggleSetup(row().id)} />
                    <Action label={t("common.remove")} disabled={state.busy() !== null} press={() => state.remove(row().id)} />
                  </View>
                </View>
              )}
            </Each>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Action id="add-project-script" label={t("scripts.add")} disabled={state.busy() !== null || (state.draft()?.rows.length ?? 0) >= 16} press={state.add} />
              <Action id="save-project-scripts" label={t("scripts.save")} disabled={state.busy() !== null} press={state.save} />
              <Action label={t("common.cancel")} disabled={state.busy() !== null} press={state.cancel} />
            </View>
          </If>
          <If when={state.busy() === "run"}>
            <Text testID="project-script-running" style={{ color: palette.updateForeground, fontSize: 13 }}>{t("scripts.running")}</Text>
          </If>
          <If when={result() !== null}>
            <View testID="project-script-result" style={{ padding: 12, gap: 8, borderRadius: 8, backgroundColor: palette.codeBackground }}>
              <Text style={{ color: result()?.exitCode === 0 ? palette.success : palette.errorForeground, fontSize: 13, fontWeight: "600" }}>
                {state.output()?.name ?? ""} · {result()?.exitCode == null ? t("scripts.signaled") : t("scripts.exit", { code: result()!.exitCode! })}
              </Text>
              <Text style={{ fontFamily: "monospace", fontSize: 12, color: palette.foreground }}>{result()?.output ?? ""}</Text>
              <If when={result()?.truncated === true}>
                <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{t("scripts.truncated")}</Text>
              </If>
            </View>
          </If>
        </View>
      </Scroll>
    </View>
  );
}

function Action(props: { id?: string; label: string; press: () => void; disabled?: boolean }) {
  return (
    <Button
      testID={props.id}
      onPress={props.press}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      android={android ? { ripple: { color: m3.ripple } } : undefined}
      style={
        android
          ? {
              minHeight: 42,
              borderRadius: 999,
              backgroundColor: m3.secondaryContainer,
              paddingHorizontal: 16,
              justifyContent: "center",
              alignItems: "center",
              overflow: "hidden",
              opacity: props.disabled ? 0.4 : 1,
            }
          : {
              minHeight: 40,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: palette.border,
              paddingHorizontal: 10,
              justifyContent: "center",
              alignItems: "center",
              opacity: props.disabled ? 0.45 : 1,
            }
      }
    >
      <Text style={{ color: android ? m3.onSecondaryContainer : palette.foreground, fontSize: android ? 14 : 13, fontWeight: android ? "500" : "400" }}>
        {props.label}
      </Text>
    </Button>
  );
}

function fieldStyle() {
  if (android) {
    return {
      minHeight: 48,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: m3.outline,
      paddingHorizontal: 14,
      color: m3.onSurface,
      backgroundColor: m3.surfaceContainerLowest,
      fontSize: 15,
    };
  }
  return {
    minHeight: 40, borderRadius: 8, borderWidth: 1, borderColor: palette.border, paddingHorizontal: 10,
    color: palette.foreground, backgroundColor: palette.background, fontSize: 13,
  };
}
