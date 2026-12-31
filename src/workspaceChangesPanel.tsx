import { computed, List, Text, View, signal } from "nsh";
import { Icon, IconButton } from "./ui";
import { t } from "nsh/i18n";
import type { WorkspaceChange, WorkspaceChangePatch } from "./daemonCommands";
import { android } from "./platform";
import { m3, palette } from "./theme";
import { DiffView, Input } from "nsh/base";
import type { DiffSide, DiffViewRef } from "nsh/base";
import { GitDeliveryPanel } from "./gitDeliveryPanel";
import { createWorkspaceChanges, workspaceChangeKey } from "./workspaceChanges";
import type { WorkspaceRead } from "./workspaceChanges";
import arrowLeft from "../assets/icons/arrow-left.svg";
import arrowUp from "../assets/icons/arrow-up.svg";
import chevronDown from "../assets/icons/chevron-down.svg";
import fileIcon from "../assets/icons/file-text.svg";
import refreshIcon from "../assets/icons/refresh.svg";
import searchIcon from "../assets/icons/search.svg";
import closeIcon from "../assets/icons/x.svg";
import branchIcon from "../assets/icons/git-branch.svg";

const MONO = "monospace";

/** A patch row keeps the height the panel gave them, which is also the diff
 * view's own default: only the font is the panel's. */
const PATCH_LINE_HEIGHT = 20;

type Row = { key: string; file: WorkspaceChange; section: boolean };

export function WorkspaceChangesPanel(props: { threadId: string | null; close?: () => void; headerHeight?: number; hideTitle?: boolean }) {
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
    <View testID="workspace-changes-panel" style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: android ? m3.surface : palette.card }}>
      <If when={!props.hideTitle || !delivery() || state.selected() !== null}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: props.headerHeight ?? 48, paddingLeft: props.hideTitle && state.selected() === null ? 16 : 12, paddingRight: 10, borderBottomWidth: 1, borderBottomColor: android ? m3.outlineVariant : palette.border }}>
          <If when={state.selected() !== null}>
            <IconButton src={arrowLeft} label={t("changes.backToFiles")} testID="workspace-changes-back" onPress={state.closeFile} />
          </If>
          <If when={!props.hideTitle || state.selected() !== null}>
            <Text style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: "600", color: android ? m3.onSurface : palette.foreground, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
              {props.hideTitle ? (state.selected()?.path ?? "") : t("changes.title")}
            </Text>
          </If>
          <If when={props.hideTitle && state.selected() === null}>
            <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 }}>
              <If when={rows().length > 0}>
                <Text style={{ fontSize: 12, fontWeight: "500", color: palette.mutedForeground, numberOfLines: 1 }}>
                  {t("changes.entries", { count: rows().length })}
                </Text>
                <LineCounts added={state.totals().added} removed={state.totals().removed} />
              </If>
            </View>
          </If>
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
      </If>
      <If when={delivery()}>
        <GitDeliveryPanel threadId={props.threadId} changes={state.files} refreshChanges={state.refresh} back={() => delivery.set(false)} />
      </If>
      <If when={!delivery() && state.selected() === null}>
        <If when={listNotice() !== ""}>
          <Notice id="workspace-changes-notice" text={listNotice()} error={state.summary().status === "error"} />
        </If>
        <If when={!props.hideTitle && rows().length > 0}>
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
        android={android ? { ripple: { color: m3.ripple } } : undefined}
        hoverStyle={{ backgroundColor: palette.accent }}
        activeStyle={android ? undefined : { backgroundColor: palette.accent }}
        style={{ minHeight: android ? 52 : 44, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16 }}
      >
        <Icon src={fileIcon} size={15} tint={palette.iconMuted} />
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

type PatchMatch = { side: DiffSide; line: number; path: string };

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Finds lines in a unified diff patch matching `query` (case-insensitive) as
 * 0-based file line coordinates suitable for `DiffView.revealLine`. */
export function findPatchMatches(patch: string, query: string): PatchMatch[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [];
  const matches: PatchMatch[] = [];
  let currentPath = "";
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const raw of patch.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      inHunk = false;
      currentPath = "";
      continue;
    }
    if (!inHunk && raw.startsWith("--- ")) {
      const target = raw.slice(4).trim();
      if (target !== "/dev/null" && !currentPath) {
        currentPath = target.startsWith("a/") ? target.slice(2) : target;
      }
      continue;
    }
    if (!inHunk && raw.startsWith("+++ ")) {
      const target = raw.slice(4).trim();
      if (target !== "/dev/null") {
        currentPath = target.startsWith("b/") ? target.slice(2) : target;
      }
      continue;
    }
    const header = HUNK_HEADER_RE.exec(raw);
    if (header !== null) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith("+")) {
      if (currentPath && raw.slice(1).toLowerCase().includes(needle)) {
        matches.push({ side: "new", line: newLine - 1, path: currentPath });
      }
      newLine++;
    } else if (raw.startsWith("-")) {
      if (currentPath && raw.slice(1).toLowerCase().includes(needle)) {
        matches.push({ side: "old", line: oldLine - 1, path: currentPath });
      }
      oldLine++;
    } else if (raw.startsWith(" ")) {
      if (currentPath && raw.slice(1).toLowerCase().includes(needle)) {
        matches.push({ side: "new", line: newLine - 1, path: currentPath });
      }
      oldLine++;
      newLine++;
    }
  }
  return matches;
}

export function PatchView(props: { result: WorkspaceRead<WorkspaceChangePatch> }) {
  const query = signal("");
  const matchIndex = signal(0);
  let diffRef: DiffViewRef | null = null;
  const patchText = () => props.result.status === "ready" ? props.result.data.text : "";
  const matches = computed(() => findPatchMatches(patchText(), query()));
  const hasQuery = () => query().trim() !== "";
  const jumpTo = (index: number) => {
    const list = matches();
    if (list.length === 0) return;
    const wrapped = ((index % list.length) + list.length) % list.length;
    matchIndex.set(wrapped);
    const target = list[wrapped]!;
    diffRef?.revealLine(target.side, target.line, { path: target.path, vertical: "center" });
  };
  const updateQuery = (value: string) => {
    query.set(value);
    matchIndex.set(0);
    if (value.trim() !== "") jumpTo(0);
  };
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <If when={props.result.status === "loading"}>
        <Notice text={t("changes.loadingPatch")} />
      </If>
      <If when={props.result.status === "error"}>
        <Notice id="workspace-change-error" text={props.result.status === "error" ? props.result.message : ""} error />
      </If>
      <If when={props.result.status === "ready" && props.result.data.truncated}>
        <Notice id="workspace-patch-truncated" text={t("changes.patchTruncated")} />
      </If>
      <If when={props.result.status === "ready" && props.result.data.text === ""}>
        <Notice text={t("changes.noPatch")} />
      </If>
      <If when={props.result.status === "ready" && props.result.data.text !== ""}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderBottomWidth: 1,
            borderBottomColor: android ? m3.outlineVariant : palette.border,
            backgroundColor: android ? m3.surface : palette.card,
          }}
        >
          <Icon src={searchIcon} size={14} tint={palette.mutedForeground} />
          <Input
            testID="diff-search-input"
            accessibilityLabel={t("changes.searchPlaceholder")}
            placeholder={t("changes.searchPlaceholder")}
            value={query()}
            autoCorrect={false}
            submitBehavior="submit"
            onChange={(event) => updateQuery(event.value)}
            onSubmit={() => jumpTo(matchIndex() + 1)}
            style={{
              flex: 1,
              minWidth: 0,
              height: 28,
              fontSize: 12,
              color: android ? m3.onSurface : palette.foreground,
              backgroundColor: "transparent",
              padding: 0,
              borderWidth: 0,
            }}
          />
          <If when={hasQuery()}>
            <Text testID="diff-search-count" style={{ fontSize: 11, color: palette.mutedForeground, fontVariant: ["tabular-nums"] }}>
              {matches().length === 0
                ? t("changes.searchNoMatches")
                : t("changes.searchCount", { current: matchIndex() + 1, total: matches().length })}
            </Text>
          </If>
          <If when={hasQuery() && matches().length > 0}>
            <IconButton src={arrowUp} label={t("changes.searchPrev")} testID="diff-search-prev" onPress={() => jumpTo(matchIndex() - 1)} />
            <IconButton src={chevronDown} label={t("changes.searchNext")} testID="diff-search-next" onPress={() => jumpTo(matchIndex() + 1)} />
          </If>
          <If when={query() !== ""}>
            <IconButton src={closeIcon} label={t("changes.searchClear")} testID="diff-search-clear" onPress={() => updateQuery("")} />
          </If>
        </View>
        <DiffView
          ref={(node) => { diffRef = node; }}
          testID="workspace-change-patch"
          patch={patchText()}
          layout="unified"
          indicators="bars"
          inline="word"
          softWrap
          expandAll
          fontFamily={MONO}
          fontSize={12}
          lineHeight={PATCH_LINE_HEIGHT}
          styles={{
            side: { backgroundColor: palette.codeBackground },
            lineNumber: { color: palette.mutedForeground },
            separator: { color: palette.infoForeground },
            lineAdded: { backgroundColor: palette.diffAdditionSurface },
            lineDeleted: { backgroundColor: palette.diffDeletionSurface },
          }}
          style={{ flex: 1, minHeight: 0, backgroundColor: palette.codeBackground }}
        />
      </If>
    </View>
  );
}
