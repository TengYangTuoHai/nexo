/**
 * The phone's conversation: one thread's transcript with its composer.
 *
 * The rows are `src/transcript.tsx`'s, the same cells the desktop draws, so a tool
 * call, a diff or a terminal reads the same on both. What differs is the lane: a
 * phone has no room for the actions column beside a row, and the composer sits at
 * the bottom above the keyboard, where the system puts it.
 */

import { View, Text, List, safeAreaInsets, keyboardFrame, signal } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { activeThreadId, setActiveThread } from "../threads";
import { projectedMessagePaging, projectedShell } from "../daemonProjection";
import {
  ESTIMATED_ROW_HEIGHT,
  FOLLOW_END_THRESHOLD,
  TIMELINE_INSET,
  laneInset,
  laneWidth,
  laneWidthOf,
  loadOlderMessages,
  loadingMessages,
  openThread,
  transcriptWidth,
  visibleRows,
} from "../appModel";
import { Composer } from "../composerView";
import { TimelineCell, WorkingRow } from "../transcript";
import { WorkspaceChangesPanel } from "../workspaceChangesPanel";
import { ProjectScriptsPanel } from "../projectScriptsPanel";
import { Page } from "./components";
import { c } from "./components";

export function ThreadPage(props: { id: string; onDetails: () => void }) {
  const insets = safeAreaInsets();
  const shell = () => projectedShell(props.id);
  const older = () => projectedMessagePaging(props.id).cursor !== null;

  return (
    <Page
      title={shell()?.title ?? "Thread"}
      backTitle="Threads"
      onDismiss={() => {
        if (activeThreadId() === props.id) setActiveThread(null);
      }}
      right={<View accessibilityLabel="Thread details" role="button" focusable onPress={props.onDetails} activeStyle={{ opacity: 0.4 }} style={{ width: 44, height: 44 }} />}
      rightSymbol="info.circle"
    >
      <View style={{ flex: 1, minHeight: 0 }}>
        {older() ? (
          <View testID="load-older-messages" accessibilityLabel="Load older messages" onPress={() => void loadOlderMessages()} style={{ paddingVertical: 8, alignItems: "center" }}>
            <Text style={{ color: c().muted, fontSize: 13 }}>{loadingMessages() ? "Loading earlier messages…" : "Load older messages"}</Text>
          </View>
        ) : null}
        <List
          testID="transcript"
          each={visibleRows()}
          initialScrollIndex={Math.max(0, visibleRows().length - 1)}
          keyExtractor={(row) => row.id}
          estimatedItemSize={ESTIMATED_ROW_HEIGHT}
          maintainVisibleContentPosition={{ autoscrollToBottomThreshold: FOLLOW_END_THRESHOLD }}
          style={{ flex: 1, minHeight: 0 }}
          onLayout={(event) => {
            transcriptWidth.set(event.bounds.size.width);
            laneWidth.set(laneWidthOf(event.bounds.size.width));
          }}
          contentStyle={{ paddingTop: TIMELINE_INSET, paddingBottom: TIMELINE_INSET, paddingHorizontal: laneInset() }}
          footer={() => <WorkingRow />}
        >
          {(item) => <TimelineCell item={item} />}
        </List>
        <View
          style={{
            paddingHorizontal: 10,
            paddingTop: 2,
            paddingBottom: Math.max(insets().bottom, keyboardFrame().height > 0 ? keyboardFrame().height + 6 : 10),
          }}
        >
          <Composer />
        </View>
      </View>
    </Page>
  );
}

/** The thread menu the desktop shows on a row's right-click, as a sheet on a phone. */
export function ThreadDetailsSheet(props: { id: string; close: () => void }) {
  const panel = signal<"changes" | "scripts" | null>(null);
  const shell = () => projectedShell(props.id);
  const lines = () => {
    const value = shell();
    if (value === null) return [];
    const rows: Array<[string, string]> = [["Project", value.project], ["Branch", value.branch ?? "—"]];
    rows.push(["Environment", value.environmentId]);
    if (value.worktreePath !== null) rows.push(["Worktree", value.worktreePath]);
    rows.push(["Model", value.model === null ? "—" : value.model.name]);
    rows.push(["Thinking", value.thinkingLevel ?? "—"]);
    rows.push(["Session", value.sessionId ?? "—"]);
    return rows;
  };
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <If when={panel() === "changes"}>
        <WorkspaceChangesPanel threadId={props.id} close={props.close} />
      </If>
      <If when={panel() === "scripts"}>
        <ProjectScriptsPanel threadId={props.id} close={props.close} />
      </If>
      <If when={panel() === null}>
        <View style={{ padding: 16, gap: 12 }}>
          <Each of={lines()} key={(row) => row[0]}>
            {(row) => (
              <View style={{ gap: 2 }}>
                <Text style={{ color: c().muted, fontSize: 12 }}>{row()[0]}</Text>
                <Text style={{ color: c().text, fontSize: 15, fontFamily: row()[0] === "Session" || row()[0] === "Worktree" ? "ui-monospace" : "system-ui" }}>{row()[1]}</Text>
              </View>
            )}
          </Each>
        </View>
        <DetailsAction id="mobile-workspace-changes" label={t("changes.title")} onPress={() => panel.set("changes")} />
        <DetailsAction id="mobile-project-scripts" label={t("scripts.title")} onPress={() => panel.set("scripts")} />
        <DetailsAction label={t("common.close")} onPress={props.close} />
      </If>
    </View>
  );
}

function DetailsAction(props: { id?: string; label: string; onPress: () => void }) {
  return (
    <Button testID={props.id} accessibilityLabel={props.label} onPress={props.onPress} style={{ marginHorizontal: 16, marginBottom: 8, minHeight: 44, borderRadius: 12, borderWidth: 1, borderColor: c().border, justifyContent: "center", alignItems: "center" }}>
      <Text style={{ color: c().accent, fontSize: 16 }}>{props.label}</Text>
    </Button>
  );
}

/** Opens a thread the list named, from the shell. Kept here so a deep link and a
 * row press take one path. */
export function openFromShell(id: string) {
  openThread(id);
}
