/**
 * The phone's conversation: one thread's message area with its composer.
 *
 * The composer sits at the bottom above the keyboard, where the system puts it.
 */

import { View, Text, safeAreaInsets, keyboardFrame, signal } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { activeThreadId } from "../threads";
import { projectedShell } from "../daemonProjection";
import {
  dismissThread, openThread,
} from "../appModel";
import { Composer } from "../composerView";
import { Transcript } from "../transcript";
import { WorkspaceChangesPanel } from "../workspaceChangesPanel";
import { ProjectScriptsPanel } from "../projectScriptsPanel";
import { HeaderButton, Page } from "./components";
import { c } from "./components";
import infoIcon from "../../assets/icons/info.svg";

export function ThreadPage(props: { id: string; onDetails: () => void }) {
  const insets = safeAreaInsets();
  const shell = () => projectedShell(props.id);

  return (
    <Page
      title={shell()?.title ?? "Thread"}
      backTitle="Threads"
      onDismiss={() => dismissThread(props.id)}
      right={<HeaderButton testID="thread-details" label="Thread details" onPress={props.onDetails} icon={infoIcon} />}
      rightSymbol="info.circle"
    >
      <View style={{ flex: 1, minHeight: 0 }}>
        <If when={activeThreadId() === props.id}>
          <Transcript compact />
        </If>
        <View
          style={{
            paddingHorizontal: 10,
            paddingTop: 2,
            paddingBottom: Math.max(insets().bottom, keyboardFrame().height > 0 ? keyboardFrame().height + 6 : 10),
          }}
        >
          <Composer autoFocus={false} />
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
