/**
 * Unified resizable right sidebar for desktop sessions.
 *
 * Hosts Terminal, Workspace changes, Project scripts, and contextual Markdown
 * file previews inside one `ResizablePanel`, sharing one persisted width and
 * one top header bar aligned to the window's title bar.
 */

import { View } from "nsh";
import { Button } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { t } from "nsh/i18n";
import type { TerminalSession } from "./daemonCommands";
import { FilePreviewPanel } from "./filePreviewPanel";
import { EASE, MOTION, SCALE, duration, motionAllowed } from "./motion";
import { ProjectScriptsPanel } from "./projectScriptsPanel";
import type { RightPanelTab } from "./rightPanelState";
import { TerminalPanel } from "./terminalPanel";
import type { TerminalShortcuts } from "./terminalPanel";
import { palette } from "./theme";
import type { EnvironmentId } from "./threads";
import { Icon, IconButton, PanelTab, PanelTabs, focusRing, tip } from "./ui";
import { WorkspaceChangesPanel } from "./workspaceChangesPanel";
import closeIcon from "../assets/icons/x.svg";
import fileTextIcon from "../assets/icons/file-text.svg";
import gitBranchIcon from "../assets/icons/git-branch.svg";
import terminalIcon from "../assets/icons/terminal.svg";
import wrenchIcon from "../assets/icons/wrench.svg";

/** Sub-toolbar height inside embedded right-sidebar panels. */
const SUB_TOOLBAR_HEIGHT = 40;
/** Compact PTY tab-strip height inside the embedded terminal panel. */
const TERMINAL_SUB_TOOLBAR_HEIGHT = 38;

export function RightPanel(props: {
  threadId: string;
  environmentId: EnvironmentId;
  threadKey: string;
  activeTab: RightPanelTab;
  headerHeight: number;
  hasFileTab: boolean;
  fileTabTooltip: string | null;
  onSelectTab: (tab: RightPanelTab) => void;
  onCloseFileTab: () => void;
  onClose: () => void;
  onTerminalKeyboardFocus: (shortcuts: TerminalShortcuts | null) => void;
  onAddTerminalContext: (threadKey: string, session: TerminalSession, text: string) => void;
}) {
  return (
    <View
      testID="unified-right-panel"
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        borderLeftWidth: 1,
        borderLeftColor: palette.border,
        backgroundColor: props.activeTab === "terminal" ? palette.background : palette.card,
      }}
    >
      <View
        desktop={{ windowDrag: true }}
        style={{
          height: props.headerHeight,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: 10,
          paddingRight: (titleBar().right ?? 0) + 10,
          borderBottomWidth: 1,
          borderBottomColor: palette.border,
          backgroundColor: palette.sidebar,
        }}
      >
        <PanelTabs accessibilityLabel={t("rightPanel.tabsLabel")}>
          <PanelTab
            testID="right-panel-tab-terminal"
            icon={terminalIcon}
            label={t("rightPanel.terminal")}
            selected={props.activeTab === "terminal"}
            onPress={() => props.onSelectTab("terminal")}
          />
          <PanelTab
            testID="right-panel-tab-changes"
            icon={gitBranchIcon}
            label={t("rightPanel.changes")}
            selected={props.activeTab === "changes"}
            onPress={() => props.onSelectTab("changes")}
          />
          <PanelTab
            testID="right-panel-tab-scripts"
            icon={wrenchIcon}
            label={t("rightPanel.scripts")}
            selected={props.activeTab === "scripts"}
            onPress={() => props.onSelectTab("scripts")}
          />
          <If when={props.hasFileTab}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
              <PanelTab
                testID="right-panel-tab-file"
                icon={fileTextIcon}
                label={t("rightPanel.file")}
                tooltip={props.fileTabTooltip ?? undefined}
                selected={props.activeTab === "file"}
                onPress={() => props.onSelectTab("file")}
              />
              <Button
                testID="right-panel-tab-file-close"
                accessibilityLabel={t("rightPanel.closeFile")}
                tooltip={tip(t("rightPanel.closeFile"))}
                desktop={{ windowDrag: false }}
                onPress={props.onCloseFileTab}
                hoverStyle={{ backgroundColor: palette.accent }}
                activeStyle={{
                  transform: motionAllowed() ? `scale(${SCALE.icon})` : undefined,
                  opacity: 0.9,
                }}
                focusVisibleStyle={focusRing()}
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 6,
                  flexShrink: 0,
                  alignItems: "center",
                  justifyContent: "center",
                  transitionProperty: "background-color, transform, opacity",
                  transitionDuration: duration(MOTION.instant),
                  transitionTimingFunction: EASE.settle,
                }}
              >
                <Icon src={closeIcon} size={12} tint={palette.iconMuted} />
              </Button>
            </View>
          </If>
        </PanelTabs>
        <IconButton
          testID="right-panel-close"
          src={closeIcon}
          label={t("rightPanel.close")}
          onPress={props.onClose}
        />
      </View>

      <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <Each
          of={props.activeTab === "terminal" ? [props.threadKey] : []}
          key={(key) => key}
        >
          {(key) => (
            <TerminalPanel
              threadId={props.threadId}
              environmentId={props.environmentId}
              threadKey={key()}
              toolbarHeight={TERMINAL_SUB_TOOLBAR_HEIGHT}
              embedded
              close={props.onClose}
              onKeyboardFocus={props.onTerminalKeyboardFocus}
              onAddContext={(session, selected) =>
                props.onAddTerminalContext(key(), session, selected)}
            />
          )}
        </Each>
        <If when={props.activeTab === "changes"}>
          <WorkspaceChangesPanel
            threadId={props.threadId}
            hideTitle
            headerHeight={SUB_TOOLBAR_HEIGHT}
          />
        </If>
        <If when={props.activeTab === "scripts"}>
          <ProjectScriptsPanel
            threadId={props.threadId}
            hideHeader
          />
        </If>
        <If when={props.activeTab === "file"}>
          <FilePreviewPanel
            headerHeight={SUB_TOOLBAR_HEIGHT}
          />
        </If>
      </View>
    </View>
  );
}
