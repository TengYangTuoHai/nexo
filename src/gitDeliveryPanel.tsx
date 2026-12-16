import { List, Scroll, Text, View, openUrl } from "nsh";
import { Button, Input } from "nsh/base";
import { t } from "nsh/i18n";
import { createGitDelivery } from "./gitDelivery";
import type { WorkspaceChange } from "./daemonCommands";
import { palette } from "./theme";
import { Icon } from "./ui";
import squareIcon from "../assets/icons/square.svg";
import squareCheckIcon from "../assets/icons/square-check.svg";

export function GitDeliveryPanel(props: {
  threadId: string | null;
  changes: () => readonly WorkspaceChange[];
  refreshChanges: () => void;
  back: () => void;
}) {
  const state = createGitDelivery(() => props.threadId, props.changes, props.refreshChanges);
  const canCommit = () => state.status() !== null && state.canWrite() && state.commitReason() === "" &&
    state.message().trim() !== "" && state.files().some((row) => state.selected().has(row.path));
  const canPush = () => state.canWrite() && (state.status()?.head ?? "") !== "" &&
    state.status()?.remote != null && state.status()?.branch != null;
  const branch = () => state.status()?.branch ?? t("gitDelivery.detached");
  const remote = () => state.status()?.remote ?? t("gitDelivery.noRemote");
  const pull = () => state.pullRequest();
  return (
    <Scroll testID="git-delivery-panel" style={{ flex: 1, minHeight: 0 }} keyboardShouldPersistTaps="always">
      <View style={{ padding: 14, gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Action label={t("common.back")} onPress={props.back} />
          <Text style={{ flex: 1, fontSize: 14, fontWeight: "600", color: palette.foreground }}>{t("gitDelivery.title")}</Text>
          <Action label={t("gitDelivery.refresh")} onPress={() => { props.refreshChanges(); state.reload(); }} disabled={state.busy() !== null} />
        </View>
        <If when={state.status() !== null}>
          <Text style={{ color: palette.mutedForeground, fontFamily: "monospace", fontSize: 12 }}>{branch()} · {remote()}</Text>
        </If>
        <If when={state.error() !== ""}>
          <Text testID="git-delivery-error" style={{ fontSize: 13, color: palette.errorForeground }}>{state.error()}</Text>
        </If>
        <If when={state.busy() !== null}>
          <Text testID="git-delivery-busy" style={{ fontSize: 13, color: palette.updateForeground }}>{t("gitDelivery.working")}</Text>
        </If>
        <If when={state.files().length > 0}>
          <Text style={{ fontSize: 13, fontWeight: "600", color: palette.foreground }}>{t("gitDelivery.select", { count: state.selected().size })}</Text>
          <List testID="git-delivery-files" each={state.files()} keyExtractor={(row) => row.path} estimatedItemSize={36}
            style={{ height: Math.min(238, 36 * state.files().length), borderRadius: 8, borderWidth: 1, borderColor: palette.border }}>
            {(row) => (
              <Button testID={`git-select-${row().path}`} accessibilityLabel={row().path}
                selected={state.selected().has(row().path)} onPress={() => state.toggle(row().path)}
                disabled={state.busy() !== null}
                style={{ minHeight: 36, paddingHorizontal: 8, alignItems: "center", flexDirection: "row", gap: 8 }}>
                <Icon src={state.selected().has(row().path) ? squareCheckIcon : squareIcon} size={16} tint={palette.updateForeground} />
                <Text style={{ flex: 1, minWidth: 0, color: palette.foreground, fontFamily: "monospace", fontSize: 12, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>{row().path}</Text>
                <If when={row().staged}>
                  <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{t("changes.staged")}</Text>
                </If>
              </Button>
            )}
          </List>
          <If when={state.commitReason() !== ""}>
            <Text style={{ color: palette.warning, fontSize: 12 }}>{state.commitReason()}</Text>
          </If>
          <Input testID="git-commit-message" value={state.message()} placeholder={t("gitDelivery.message")}
            accessibilityLabel={t("gitDelivery.message")} onChange={(event) => state.message.set(event.value)}
            style={{ minHeight: 40, paddingHorizontal: 10, borderWidth: 1, borderColor: palette.border, borderRadius: 8, color: palette.foreground, backgroundColor: palette.background }} />
          <Action id="git-commit" label={t("gitDelivery.commit")} onPress={state.commit} disabled={!canCommit()} />
        </If>
        <If when={state.status() !== null && state.files().length === 0}>
          <Text style={{ color: palette.mutedForeground, fontSize: 13 }}>{t("changes.empty")}</Text>
        </If>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Action id="git-push" label={t("gitDelivery.push")} onPress={() => state.confirmingPush.set(true)} disabled={!canPush()} />
          <Action id="git-pr-status" label={t("gitDelivery.pr")} onPress={state.checkPullRequest}
            disabled={state.busy() !== null || state.status()?.branch == null || state.status()?.remote == null} />
        </View>
        <If when={state.confirmingPush()}>
          <View style={{ borderRadius: 8, borderWidth: 1, borderColor: palette.border, padding: 10, gap: 8 }}>
            <Text style={{ color: palette.foreground, fontSize: 13 }}>{t("gitDelivery.confirmPush", { branch: branch(), remote: remote() })}</Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Action id="git-confirm-push" label={t("gitDelivery.push")} onPress={state.push} disabled={!canPush()} />
              <Action label={t("common.cancel")} onPress={() => state.confirmingPush.set(false)} />
            </View>
          </View>
        </If>
        <If when={pull() === null}>
          <Text style={{ color: palette.mutedForeground, fontSize: 13 }}>{t("gitDelivery.noPr")}</Text>
        </If>
        <If when={pull() != null}>
          <Button testID="git-pull-request" accessibilityLabel={t("gitDelivery.openPr")} onPress={() => {
            const url = pull()?.url;
            if (url !== undefined) void openUrl(url).catch(() => state.error.set(t("gitDelivery.cannotOpenPr")));
          }} style={{ minHeight: 48, borderWidth: 1, borderColor: palette.border, borderRadius: 8, padding: 10, gap: 5, alignItems: "flex-start" }}>
            <Text style={{ color: palette.updateForeground, fontSize: 13, fontWeight: "600" }}>{`#${pull()?.number} ${pull()?.title ?? ""}`}</Text>
            <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{prStatus(pull()?.state, pull()?.isDraft ?? false, pull()?.mergeStateStatus)}</Text>
          </Button>
        </If>
        <If when={state.output() !== ""}>
          <Text testID="git-delivery-result" style={{ fontFamily: "monospace", fontSize: 12, color: palette.foreground, backgroundColor: palette.codeBackground, padding: 10 }}>{state.output()}</Text>
        </If>
      </View>
    </Scroll>
  );
}

function prStatus(state: string | undefined, draft: boolean, merge: string | null | undefined) {
  const badge = draft ? t("gitDelivery.draft") : state === "OPEN" ? t("gitDelivery.open") :
    state === "MERGED" ? t("gitDelivery.merged") : state === "CLOSED" ? t("gitDelivery.closed") : state ?? "";
  return state === "OPEN" && merge ? `${badge} · ${merge}` : badge;
}

function Action(props: { id?: string; label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Button testID={props.id} accessibilityLabel={props.label} onPress={props.onPress} disabled={props.disabled}
      style={{ minHeight: 40, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: palette.border, justifyContent: "center", alignItems: "center", opacity: props.disabled ? 0.45 : 1 }}>
      <Text style={{ color: palette.foreground, fontSize: 13 }}>{props.label}</Text>
    </Button>
  );
}
