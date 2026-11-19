import { computed, Image, List, Text, View, signal } from "nsh";
import { t } from "nsh/i18n";
import type { WorkspaceChange, WorkspaceChangePatch } from "./daemonCommands";
import { palette } from "./theme";
import { IconButton } from "./ui";
import { GitDeliveryPanel } from "./gitDeliveryPanel";
import { createWorkspaceChanges, workspaceChangeKey } from "./workspaceChanges";
import type { WorkspaceRead } from "./workspaceChanges";
import arrowLeft from "../assets/icons/arrow-left.svg";
import fileIcon from "../assets/icons/file-text.svg";
import refreshIcon from "../assets/icons/refresh.svg";
import closeIcon from "../assets/icons/x.svg";
import branchIcon from "../assets/icons/git-branch.svg";

const PATCH_LINE_LIMIT = 2_500;
const PATCH_LINE_WIDTH = 2_000;
const MONO = "monospace";

type Row = { key: string; file: WorkspaceChange; section: boolean };

export function WorkspaceChangesPanel(props: { threadId: string | null; close?: () => void; headerHeight?: number }) {
  const state = createWorkspaceChanges(() => props.threadId);
  const delivery = signal(false);
  const rows = computed(() => {
    const files = state.files();
    return files.map((file, index): Row => ({
      key: workspaceChangeKey(file),
      file,
      section: files[index - 1]?.kind !== file.kind,
    }));
  });
  const listNotice = () => {
    const summary = state.summary();
    if (summary.status === "error") return summary.message;
    if (summary.status === "loading") return t("changes.loading");
    if (!summary.data.isGitRepo) return t("changes.noRepository");
    return summary.data.files.length === 0 && !summary.data.truncated ? t("changes.empty") : "";
  };
  const mayBeTruncated = () => {
    const summary = state.summary();
    return summary.status === "ready" && summary.data.truncated;
  };
  const isRepository = () => {
    const summary = state.summary();
    return summary.status === "ready" && summary.data.isGitRepo;
  };

  return (
    <View testID="workspace-changes-panel" style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: palette.card }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: props.headerHeight ?? 48, paddingHorizontal: 12, borderBottomWidth: 1, borderBottomColor: palette.border }}>
        <If when={state.selected() !== null}>
          <IconButton src={arrowLeft} label={t("changes.backToFiles")} testID="workspace-changes-back" onPress={state.closeFile} />
        </If>
        <Text style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: "600", color: palette.foreground, numberOfLines: 1 }}>
          {t("changes.title")}
        </Text>
        <If when={!delivery()}>
          <IconButton src={refreshIcon} label={t("changes.refresh")} testID="workspace-changes-refresh" onPress={state.refresh} />
        </If>
        <If when={!delivery() && state.selected() === null && isRepository()}>
          <IconButton src={branchIcon} label={t("gitDelivery.title")} testID="open-git-delivery" onPress={() => delivery.set(true)} />
        </If>
        <If when={props.close !== undefined}>
          <IconButton src={closeIcon} label={t("common.close")} onPress={() => props.close?.()} />
        </If>
      </View>
      <If when={delivery()}>
        <GitDeliveryPanel threadId={props.threadId} changes={state.files} refreshChanges={state.refresh} back={() => delivery.set(false)} />
      </If>
      <If when={!delivery() && state.selected() === null}>
        <If when={listNotice() !== ""}>
          <Notice id="workspace-changes-notice" text={listNotice()} error={state.summary().status === "error"} />
        </If>
        <If when={rows().length > 0}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8 }}>
            <Text style={{ flex: 1, fontSize: 12, color: palette.mutedForeground }}>{t("changes.entries", { count: rows().length })}</Text>
            <LineCounts added={state.totals().added} removed={state.totals().removed} />
          </View>
        </If>
        <If when={mayBeTruncated()}>
          <Notice id="workspace-changes-truncated" text={t("changes.listTruncated")} />
        </If>
        <If when={rows().length > 0}>
          <List testID="workspace-changes-files" each={rows()} keyExtractor={(row) => row.key} estimatedItemSize={47} style={{ flex: 1, minHeight: 0 }} contentStyle={{ paddingBottom: 12 }}>
            {(row) => <FileRow row={row} open={state.openFile} />}
          </List>
        </If>
      </If>
      <If when={!delivery() && state.selected() !== null}>
        <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 4, borderBottomWidth: 1, borderBottomColor: palette.border }}>
          <Text testID="workspace-change-path" style={{ color: palette.foreground, fontFamily: MONO, fontSize: 13 }}>{state.selected()?.path ?? ""}</Text>
          <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{kindLabel(state.selected()?.kind)}</Text>
        </View>
        <PatchView result={state.patch()} />
      </If>
    </View>
  );
}

function kindLabel(kind: WorkspaceChange["kind"] | undefined): string {
  if (kind === "staged") return t("changes.staged");
  if (kind === "unstaged") return t("changes.unstaged");
  return t("changes.untracked");
}

function FileRow(props: { row: () => Row; open: (file: WorkspaceChange) => void }) {
  const file = () => props.row().file;
  return (
    <View>
      <If when={props.row().section}>
        <Text style={{ paddingTop: 12, paddingBottom: 5, paddingHorizontal: 16, fontSize: 12, fontWeight: "600", color: palette.mutedForeground }}>
          {kindLabel(file().kind)}
        </Text>
      </If>
      <View
        testID={`workspace-change-${file().kind}-${file().path}`}
        accessibilityLabel={`${kindLabel(file().kind)} · ${file().path}`}
        role="button"
        focusable
        onPress={() => props.open(file())}
        hoverStyle={{ backgroundColor: palette.accent }}
        activeStyle={{ backgroundColor: palette.accent }}
        style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16 }}
      >
        <Image src={fileIcon} style={{ width: 15, height: 15, tintColor: palette.iconMuted }} />
        <Text style={{ flex: 1, minWidth: 0, color: palette.foreground, fontFamily: MONO, fontSize: 12, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
          {file().path}
        </Text>
        <LineCounts added={file().added} removed={file().removed} />
      </View>
    </View>
  );
}

function LineCounts(props: { added: number | null; removed: number | null }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <If when={props.added !== null}>
        <Text style={{ color: palette.success, fontSize: 12, fontVariant: ["tabular-nums"] }}>+{props.added}</Text>
      </If>
      <If when={props.removed !== null}>
        <Text style={{ color: palette.error, fontSize: 12, fontVariant: ["tabular-nums"] }}>−{props.removed}</Text>
      </If>
    </View>
  );
}

function Notice(props: { text: string; id?: string; error?: boolean }) {
  return (
    <Text testID={props.id} style={{ paddingHorizontal: 16, paddingVertical: 12, fontSize: 13, color: props.error ? palette.errorForeground : palette.mutedForeground }}>
      {props.text}
    </Text>
  );
}

function PatchView(props: { result: WorkspaceRead<WorkspaceChangePatch> }) {
  const preview = computed(() => {
    const result = props.result;
    if (result.status !== "ready") return { lines: [], truncated: false };
    const lines = result.data.text === "" ? [] : result.data.text.replace(/\n$/, "").split("\n");
    const truncated = result.data.truncated || lines.length > PATCH_LINE_LIMIT || lines.some((line) => line.length > PATCH_LINE_WIDTH);
    return {
      lines: lines.slice(0, PATCH_LINE_LIMIT).map((line, index) => ({ line, index })),
      truncated,
    };
  });
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <If when={props.result.status === "loading"}>
        <Notice text={t("changes.loadingPatch")} />
      </If>
      <If when={props.result.status === "error"}>
        <Notice id="workspace-change-error" text={props.result.status === "error" ? props.result.message : ""} error />
      </If>
      <If when={preview().truncated}>
        <Notice id="workspace-patch-truncated" text={t("changes.patchTruncated")} />
      </If>
      <If when={props.result.status === "ready" && preview().lines.length === 0 && !preview().truncated}>
        <Notice text={t("changes.noPatch")} />
      </If>
      <If when={preview().lines.length > 0}>
        <List testID="workspace-change-patch" each={preview().lines} keyExtractor={(row) => String(row.index)} estimatedItemSize={20} style={{ flex: 1, minHeight: 0, backgroundColor: palette.codeBackground }}>
          {(row) => {
            const line = () => row().line;
            const added = () => line().startsWith("+");
            const removed = () => line().startsWith("-");
            const hunk = () => line().startsWith("@@");
            return (
              <Text style={{
                paddingHorizontal: 12, paddingVertical: 2, fontFamily: MONO, fontSize: 12, lineHeight: 16,
                color: hunk() ? palette.infoForeground : palette.foreground,
                backgroundColor: added() ? palette.diffAdditionSurface : removed() ? palette.diffDeletionSurface : "transparent",
              }}>
                {line().length > PATCH_LINE_WIDTH ? `${line().slice(0, PATCH_LINE_WIDTH)}…` : line() || " "}
              </Text>
            );
          }}
        </List>
      </If>
    </View>
  );
}
