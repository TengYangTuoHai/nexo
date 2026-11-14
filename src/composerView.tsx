/**
 * The composer: the draft, its images, the queue and the controls under it.
 *
 * A phone and a desktop send the same prompt through the same model, so the
 * component is shared and the shells only place it.
 */

import { cleanup, Clipboard, computed, createAnimatedValue, createMotion, Easing, effect, Image, keymap, LayoutAnimation, List, mount, Picker, signal, Scroll, Text, View, windowSize } from "nsh";
import type { ImageAsset, JSX, ListRef, PressEvent, ScrollRef, ViewRef } from "nsh";
import { Dialog, HoverCard, Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { currentWindow, isAvailable, Menu, titleBar } from "nsh/desktop";
import type { MenuItem } from "nsh/desktop";
import { Bootstrap } from "nexo/native";
import { DaemonCommands, DaemonFailure } from "./daemonCommands";
import { DEFAULT_PROJECT_ID } from "./protocol";
import type { Project, PromptImage } from "./protocol";
import { startupProblem } from "./startupProblem";
import type { StartupProblem } from "./startupProblem";
import {
  LOCAL_ENVIRONMENT,
  commandsForEnvironment,
  environmentReady,
  environmentSession,
  environmentSessions,
  retryEnvironment,
  setEnvironmentHooks,
  startAllEnvironments,
  startEnvironment,
  stopAllEnvironments,
} from "./environments";
import {
  applyEvents,
  applyThreadPage,
  applyTranscriptPage,
  clearProjection,
  projectedMessagePaging,
  projectedThreadPaging,
  applySnapshot,
  isSettled,
  isThreadWorking,
  lastActivityMs,
  projectedQueue,
  projectedQueueRevision,
  projectedMessages,
  projectedSetup,
  projectedShell,
  projectedStreaming,
  projectedThreadIds,
} from "./daemonProjection";
import { nextThreadAfterClose, selectProjectScope, sidebarThreads } from "./sidebar";
import { sidebarThreadMenu } from "./sidebarThreadMenu";
import { projectMark } from "./projectIdentity";
import { scopedProjectId } from "./environmentIdentity";
import { expandProjectScope, groupProjects, selectedProjectGroups } from "./projectGrouping";
import { ProjectRepositories } from "./projectRepositories";
import {
  readStoredSidebarWidth,
  resolveInitialSidebarWidth,
  resolveSidebarMaximumWidth,
  resolveSidebarMinimumWidth,
  storeSidebarWidth,
} from "./sidebarWidth";
import type { SidebarThreadAction } from "./sidebarThreadMenu";
import { SidebarThreadRename } from "./sidebarThreadRename";
import { AddProjectDialog } from "./addProjectDialog";
import { NewThreadDialog } from "./newThreadDialog";
import { SidebarProjectPanel } from "./sidebarProjectPanel";
import { restoreThemeAppearance, t, withAlpha } from "./theme";
import { ModelEffort, ModelPicker, beginModelPicker, focusModel } from "./modelPicker";
import {
  PermissionsPopover,
  closePermissionsMenu,
  defaultPermissionMode,
  permissionMode,
  permissionOption,
  permissionsMenu,
} from "./permissions";
import { MarkdownBody, promptHasList } from "./markdownView";
import {
  beginSettings,
  notePiDraft,
  notePiProgram,
  notePiRefusal,
  notePiSaving,
  beginPiRead,
  piDraft,
  piSaving,
  settingsEnvironmentId,
  SettingsDialog,
} from "./settingsDialog";
import {
  clearThinkingLevels,
  noteAvailableModels,
  noteThinkingLevels,
  setCatalogFetching,
  thinkingLevelLabel,
  type PiModel,
} from "./modelCatalog";
import {
  forgetModel,
  forgetThinkingLevel,
  preferredModel,
  preferredThinkingLevel,
  readStoredPreference,
  rememberModel,
  rememberThinkingLevel,
} from "./sessionPreference";
import { activeThreadId, setActiveThread, sidebarRunStatus } from "./threads";
import {
  dismissThreadNotification,
  quietThreadNotification,
  startThreadNotifications,
} from "./threadNotifications";
import type {
  ChatMessage,
  EnvironmentId,
  PendingRuntimeRequest,
  PromptIntent,
  ThreadShell,
  ToolCallRow,
} from "./threads";
import {
  MAX_PROMPT_CHARS,
  promptHistoryEntries,
  promptLengthError,
  resolveDispatchMode,
  stepPromptHistory,
} from "./composer";
import {
  addPastedImages,
  MAX_DRAFT_IMAGES,
  promptImages,
  releaseImages,
} from "./promptImages";
import type { ComposerImage } from "./promptImages";
import {
  COLLAPSED_FADE_HEIGHT,
  dayStartMs,
  firstLine,
  foldedPrompt,
  formatPromptTime,
  formatPromptTimestampTooltip,
  formatRunDuration,
  formatWorkingDuration,
  latestCompletedParagraphFirstLine,
  LIVE_ROW_ID,
  processGroupTitle,
  reasoningText,
  showsSteerMarker,
  timelineRows,
} from "./timeline";
import type {
  CallRow,
  ProcessActivity,
  ProcessRow,
  ThoughtRow,
  TimelineRow,
  ToolVariant,
  TranscriptRow as TranscriptItem,
  TurnFoldRow,
} from "./timeline";
import {
  editQueued,
  promoteQueued,
  QUEUE_VISIBLE_ROWS,
  requeueAfterEdit,
  withoutQueued,
  visibleQueueRows,
} from "./composerQueue";
import type { QueuedPrompt } from "./composerQueue";
import {
  branchNameFromPrompt,
  formatWorktreePathForDisplay,
  resolveCurrentWorkspaceLabel,
  resolveEffectiveEnvMode,
  resolveEnvModeLabel,
  resolveLockedWorkspaceLabel,
  resolvePreviousWorktreeLabel,
  resolvePreviousWorktreeSeed,
  setupBlocksSend,
  setupHeaderLabel,
  setupStageLabel,
} from "./workspace";
import type { EnvMode, SetupSnapshot, SetupStage } from "./workspace";
import piMark from "../assets/pi-mark.svg";
import nexoIcon from "../assets/nexo-icon.png";
import folderGit2Icon from "../assets/icons/folder-git-2.svg";
import folderGitIcon from "../assets/icons/folder-git.svg";
import folderIcon from "../assets/icons/folder.svg";
import activityIcon from "../assets/icons/activity.svg";
import arrowUpIcon from "../assets/icons/arrow-up.svg";
import arrowLeftIcon from "../assets/icons/arrow-left.svg";
import arrowRightIcon from "../assets/icons/arrow-right.svg";
import calendarClockIcon from "../assets/icons/calendar-clock.svg";
import chartIcon from "../assets/icons/chart.svg";
import chevronDownIcon from "../assets/icons/chevron-down.svg";
import checkIcon from "../assets/icons/check.svg";
import clockIcon from "../assets/icons/clock.svg";
import composeIcon from "../assets/icons/compose.svg";
import copyIcon from "../assets/icons/copy.svg";
import cornerUpRightIcon from "../assets/icons/corner-up-right.svg";
import filterIcon from "../assets/icons/filter.svg";
import fileTextIcon from "../assets/icons/file-text.svg";
import folderPlusIcon from "../assets/icons/folder-plus.svg";
import gitBranchIcon from "../assets/icons/git-branch.svg";
import listPlusIcon from "../assets/icons/list-plus.svg";
import messageSquareIcon from "../assets/icons/message-square.svg";
import paperclipIcon from "../assets/icons/paperclip.svg";
import panelBottomIcon from "../assets/icons/panel-bottom.svg";
import panelRightIcon from "../assets/icons/panel-right.svg";
import pencilIcon from "../assets/icons/pencil.svg";
import pinIcon from "../assets/icons/pin.svg";
import pinOffIcon from "../assets/icons/pin-off.svg";
import undoIcon from "../assets/icons/undo-2.svg";
import redo2Icon from "../assets/icons/redo-2.svg";
import dshThinkIcon from "../assets/icons/dsh-think.svg";
import dshBrowseIcon from "../assets/icons/dsh-browse.svg";
import dshSearchIcon from "../assets/icons/dsh-search.svg";
import dshEditIcon from "../assets/icons/dsh-edit.svg";
import dshApiIcon from "../assets/icons/dsh-api.svg";
import dshSparkleIcon from "../assets/icons/dsh-sparkle.svg";
import dshChevronIcon from "../assets/icons/dsh-chevron-down.svg";
import refreshIcon from "../assets/icons/refresh.svg";
import searchIcon from "../assets/icons/search.svg";
import serverIcon from "../assets/icons/server.svg";
import monitorIcon from "../assets/icons/monitor.svg";
import settingsIcon from "../assets/icons/settings.svg";
import sidebarIcon from "../assets/icons/sidebar.svg";
import spinnerIcon from "../assets/icons/spinner.svg";
import squareMenuIcon from "../assets/icons/square-menu.svg";
import stopIcon from "../assets/icons/stop.svg";
import xIcon from "../assets/icons/x.svg";

import {
  EDITOR_LINE_HEIGHT,
  MAX_EDITOR_HEIGHT,
  MIN_EDITOR_HEIGHT,
  admitDraftImages,
  allShells,
  alternateModifier,
  answerDialog,
  busy,
  connection,
  currentShell,
  dialogAnswer,
  dialogAnswerFor,
  dialogBusy,
  dispatchPrompt,
  draft,
  draftEnvMode,
  draftImageError,
  draftImages,
  historyIndex,
  isGitRepo,
  modelControlHover,
  modelMenuOpen,
  now,
  openModelPicker,
  openPermissionSelector,
  pendingDialog,
  pickDraftImages,
  projectActionBusy,
  projectDirectory,
  removeActiveWorktree,
  removeDraftImage,
  setModelControl,
  setPermissionControl,
  setup,
  startFromOrigin,
  stopRun,
  usePreviousWorktree,
  workspaceMenuOpen,
} from "./appModel";
import { MenuRow, PiMark, WorkingSpinner } from "./ui";
/** One image the draft holds: its preview, and the button that takes it out. T3
 * Code's attachment chip, at the 56pt a thumbnail needs to be worth looking at. */
export function DraftImage(props: { image: () => ComposerImage }) {
  const hovered = signal(false);
  return (
    <View
      testID={`draft-image-${props.image().id}`}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      style={{ position: "relative", width: 56, height: 56 }}
    >
      <Image
        src={props.image().preview}
        style={{ width: 56, height: 56, borderRadius: 10, backgroundColor: t.muted }}
      />
      <View
        testID={`draft-image-remove-${props.image().id}`}
        accessibilityLabel="Remove image"
        onPress={() => removeDraftImage(props.image().id)}
        /* A chip over an image keeps a dark fill in both appearances: it sits on
         * the picture, not on a themed surface. */
        hoverStyle={{ backgroundColor: "rgba(0,0,0,0.88)" }}
        style={{
          position: "absolute",
          top: 3,
          right: 3,
          width: 18,
          height: 18,
          borderRadius: 9,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "rgba(0,0,0,0.62)",
          opacity: hovered() ? 1 : 0,
          transitionProperty: "opacity",
          transitionDuration: 120,
        }}
      >
        <Image src={xIcon} style={{ width: 9, height: 9, tintColor: "#ededee" }} />
      </View>
    </View>
  );
}


export function Composer() {
  const ready = () => connection() === "ready";
  const running = () => busy();
  const hasDraft = () => draft().trim() !== "";
  /* What the draft says about itself: a paste it refused, or a prompt over Pi's
   * limit. One line, because either one is the reason a send would be lost. */
  const notice = () => draftImageError() ?? tooLong();
  /* T3 Code: Stop while the composer holds text stays a send button, so a steer
   * is one click away; only an empty composer shows the red stop. */
  const showStop = () => running() && !hasDraft();
  const mode = () => resolveDispatchMode({ running: running(), alternateModifier: alternateModifier() });
  const tooLong = () => promptLengthError(draft());

  return (
    <View class="w-full" style={{ width: "100%" }}>
      <If when={pendingDialog() !== null}>
        <RuntimeDialogCard question={pendingDialog()!} />
      </If>
      <If when={setupCardVisible()}>
        <WorktreeSetupCard />
      </If>
      <View
        testID="composer-card"
        class="w-full flex-col overflow-hidden"
        style={{
          width: "100%",
          borderRadius: 16,
          borderWidth: 1,
          borderColor: t.border,
          backgroundColor: t.card,
          backdropFilter: "blur(16px) saturate(1.08)",
          boxShadow: [
            { x: 0, y: 14, blur: 32, spread: -18, color: t.shadow },
            { x: 0, y: 1, blur: 0, color: t.glint, inset: true },
          ],
        }}
      >
        <View class="w-full" style={{ width: "100%", paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8 }}>
          <If when={draftImages().length > 0}>
            <View
              testID="composer-images"
              style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingBottom: 10 }}
            >
              <Each of={draftImages()} key={(image) => image.id}>
                {(image) => <DraftImage image={image} />}
              </Each>
            </View>
          </If>
          <Input
            testID="composer-input"
            readonly={projectActionBusy() || permissionsMenu() === "composer"}
            value={draft()}
            onChange={(event) => {
              draft.set(event.value);
              historyIndex.set(null);
            }}
            onPaste={(event) => admitDraftImages(event.files)}
            onSubmit={() => dispatchPrompt(false)}
            placeholder="Ask anything. @ files, $ skills, / commands"
            multiline
            submitBehavior="submit"
            autoFocus
            style={{
              width: "100%",
              minHeight: MIN_EDITOR_HEIGHT,
              maxHeight: MAX_EDITOR_HEIGHT,
              padding: 4,
              color: t.foreground,
              placeholderColor: t.placeholder,
              caretColor: t.primary,
              fontSize: 14,
              lineHeight: EDITOR_LINE_HEIGHT,
              backgroundColor: "transparent",
              borderWidth: 0,
            }}
          />
          <If when={notice() !== null}>
            <Text testID="composer-notice" style={{ color: t.error, fontSize: 12, paddingHorizontal: 12, paddingBottom: 8 }}>{notice()}</Text>
          </If>
        </View>

        <View class="flex-row items-center w-full" style={{ flexDirection: "row", alignItems: "center", width: "100%", paddingHorizontal: 8, paddingBottom: 8 }}>
          <View
            testID="composer-attach"
            onPress={pickDraftImages}
            accessibilityLabel="Attach images"
            class="items-center justify-center"
            hoverStyle={{ backgroundColor: t.accent }}
            activeStyle={{ backgroundColor: t.accent }}
            style={{ width: 28, height: 28, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 8, marginRight: 8 }}
          >
            <Image src={paperclipIcon} style={{ width: 16, height: 16, tintColor: t.mutedForeground, transform: "translateY(1px)" }} />
          </View>

          <If when={!ready()}>
            <Text style={{ color: connection() === "disconnected" ? t.error : t.mutedForeground, fontSize: 12, marginRight: 8 }}>
              {connection() === "disconnected" ? "Environment unavailable" : "Connecting to Nexo…"}
            </Text>
          </If>

          <View class="flex-1 flex-row items-center justify-end" style={{ flexDirection: "row", alignItems: "center", flex: 1, minWidth: 0, justifyContent: "flex-end", gap: 2 }}>
            <ComposerControl
              testID="model-control"
              ref={(node) => {
                setModelControl(node);
              }}
              onPress={openModelPicker}
              onHoverChange={(hovered) => modelControlHover.set(hovered)}
              label={currentShell()?.model?.name ?? "Choose model"}
              suffix={
                <ModelEffort
                  level={currentShell()?.thinkingLevel ?? null}
                  bright={modelMenuOpen() || modelControlHover()}
                />
              }
              icon={<PiMark size={16} />}
              maxWidth={224}
            />
            {/* T3 Code shows this chip only while the thread's mode differs from
             * the default: the presence of the chip is the signal that this thread
             * is not running Full access. It opens the same selector the picker's
             * footer does. */}
            <If when={permissionMode() !== defaultPermissionMode}>
              <ComposerControl
                testID="permissions-control"
                ref={(node) => {
                  setPermissionControl(node);
                }}
                accessibilityLabel={`Permissions: ${permissionOption(permissionMode()).label}`}
                onPress={openPermissionSelector}
                label={permissionOption(permissionMode()).label}
                icon={
                  <Image
                    src={permissionOption(permissionMode()).icon}
                    style={{ width: 12, height: 12, tintColor: t.mutedForeground }}
                  />
                }
                small
              />
            </If>
          </View>

          <If when={showStop()}>
            <View
              testID="composer-stop"
              onPress={stopRun}
              accessibilityLabel="Stop generation"
              class="items-center justify-center"
              hoverStyle={{ backgroundColor: t.error }}
              style={{
                width: 32,
                height: 32,
                flexShrink: 0,
                marginLeft: 8,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 16,
                backgroundColor: t.error,
                boxShadow: [
                  { x: 0, y: 1, blur: 2, color: withAlpha(t.error, 0.24) },
                  { x: 0, y: 1, blur: 0, color: t.glint, inset: true },
                ],
              }}
            >
              <Image src={stopIcon} style={{ width: 12, height: 12, tintColor: t.primaryForeground }} />
            </View>
          </If>
          <If when={!showStop()}>
            <View
              testID="composer-send"
              disabled={projectActionBusy()}
              onPress={() => dispatchPrompt(alternateModifier())}
              onPressDown={(event) => alternateModifier.set(event.modifiers.platform || event.modifiers.control)}
              onPressUp={() => alternateModifier.set(false)}
              accessibilityLabel={running() ? (mode() === "queue" ? "Queue message" : "Steer message") : "Submit message"}
              class="items-center justify-center"
              hoverStyle={{ backgroundColor: ready() && hasDraft() ? withAlpha(t.primary, 0.9) : t.muted, transform: "scale(1.05)" }}
              style={{
                width: 32,
                height: 32,
                flexShrink: 0,
                marginLeft: 8,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 16,
                backgroundColor: ready() && hasDraft() ? t.primary : t.muted,
                transitionProperty: "background-color, transform",
                transitionDuration: 150,
                boxShadow: [
                  { x: 0, y: 1, blur: 2, color: ready() && hasDraft() ? withAlpha(t.primary, 0.24) : "transparent" },
                  { x: 0, y: 1, blur: 0, color: t.glint, inset: true },
                ],
              }}
            >
              <Image
                src={running() ? (mode() === "queue" ? listPlusIcon : cornerUpRightIcon) : arrowUpIcon}
                style={{ width: running() ? 16 : 14, height: running() ? 16 : 14, tintColor: ready() && hasDraft() ? t.primaryForeground : t.mutedForeground }}
              />
            </View>
          </If>
        </View>
      </View>

      {/* T3 Code's context strip: the workspace the next turn runs in, then the
          project and the branch it is on. */}
      <View
        class="flex-row items-center w-full"
        style={{ flexDirection: "row", alignItems: "center", width: "100%", paddingHorizontal: 8, paddingTop: 8, gap: 8 }}
      >
        <WorkspaceControl />
        <Text style={{ color: t.secondaryLabel, fontSize: 12 }}>
          {projectDirectory().split(/[\\/]/).pop() || "Workspace"}
        </Text>
        <If when={currentShell() !== null && (currentShell()!.branch !== null || currentShell()!.worktreePath !== null)}>
          <Text style={{ color: t.mutedForeground, fontSize: 12 }}>
            {`· ${currentShell()!.branch ?? formatWorktreePathForDisplay(currentShell()!.worktreePath!)}`}
          </Text>
        </If>
      </View>
      <If when={workspaceMenuOpen()}>
        <WorkspaceMenu />
      </If>
    </View>
  );
}


/**
 * T3 Code's workspace control: what the next turn runs in. A thread already in a
 * checkout is locked to it, so the row goes quiet text rather than a menu.
 *
 * Every value is read where it is used: a component's body runs once, so a value
 * held in a local there would never change again.
 */
export function WorkspaceControl() {
  const worktreePath = () => currentShell()?.worktreePath ?? null;
  const preparing = () => {
    const snapshot = setup();
    return snapshot !== null && snapshot.phase === "running";
  };
  const effective = () =>
    resolveEffectiveEnvMode({
      worktreePath: worktreePath(),
      draftEnvMode: draftEnvMode(),
      preparingWorktree: preparing(),
    });
  const label = () =>
    worktreePath() !== null
      ? resolveLockedWorkspaceLabel(worktreePath(), effective())
      : effective() === "worktree"
        ? resolveEnvModeLabel("worktree")
        : resolveCurrentWorkspaceLabel(null);
  const interactive = () => isGitRepo() && worktreePath() === null;
  const tint = () => (worktreePath() !== null ? t.secondaryLabel : t.mutedForeground);
  return (
    <View
      onPress={() => {
        if (!interactive()) return;
        workspaceMenuOpen.set(!workspaceMenuOpen());
      }}
      accessibilityLabel="Choose workspace"
      hoverStyle={{ backgroundColor: interactive() ? t.accent : "transparent" }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 6,
        paddingVertical: 4,
        borderRadius: 6,
        flexShrink: 0,
      }}
    >
      <Image
        src={worktreePath() !== null ? folderGitIcon : effective() === "worktree" ? folderGit2Icon : folderIcon}
        style={{ width: 12, height: 12, tintColor: tint(), flexShrink: 0 }}
      />
      <Text style={{ color: tint(), fontSize: 12 }}>{label()}</Text>
    </View>
  );
}


/** The workspace menu: T3 Code's `Workspace` group, plus where a checkout starts from. */
export function WorkspaceMenu() {
  const shells = allShells();
  const shell = currentShell();
  const current = shell?.worktreePath ?? null;
  const previous = resolvePreviousWorktreeSeed(shells, current);
  const chosen = () => (draftEnvMode() === "worktree" ? "✓" : undefined);
  const localChosen = () => (draftEnvMode() === "local" ? "✓" : undefined);
  return (
    <View
      class="absolute z-20 rounded-2xl border border-border bg-card p-2"
      style={{ position: "absolute", left: 8, bottom: 34, zIndex: 20, width: 300, borderRadius: 16, borderWidth: 1, borderColor: t.border, backgroundColor: t.card, padding: 8 }}
    >
      <Text style={{ color: t.secondaryLabel, fontSize: 11, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 6 }}>WORKSPACE</Text>
      <MenuRow
        iconSrc={folderIcon}
        iconTint={t.mutedForeground}
        title={resolveCurrentWorkspaceLabel(null)}
        trailing={localChosen()}
        onPress={() => {
          draftEnvMode.set("local");
          workspaceMenuOpen.set(false);
        }}
      />
      <MenuRow
        iconSrc={folderGit2Icon}
        iconTint={t.mutedForeground}
        title={resolveEnvModeLabel("worktree")}
        trailing={chosen()}
        onPress={() => {
          draftEnvMode.set("worktree");
          workspaceMenuOpen.set(false);
        }}
      />
      <If when={previous !== null}>
        <MenuRow
          iconSrc={folderGitIcon}
          iconTint={t.mutedForeground}
          title={resolvePreviousWorktreeLabel(previous!)}
          onPress={() => {
            workspaceMenuOpen.set(false);
            usePreviousWorktree();
          }}
        />
      </If>
      <View style={{ height: 1, backgroundColor: t.border, marginVertical: 8 }} />
      <MenuRow
        icon="↻"
        title="Start from the remote tip"
        trailing={startFromOrigin() ? "on" : "off"}
        onPress={() => startFromOrigin.set(!startFromOrigin())}
      />
      <If when={current !== null}>
        <MenuRow
          icon={"✕"}
          title={`Remove ${formatWorktreePathForDisplay(current!)}`}
          onPress={() => {
            workspaceMenuOpen.set(false);
            removeActiveWorktree();
          }}
        />
      </If>
    </View>
  );
}


/**
 * A finished card is a record of what happened, not a fixture above the composer:
 * it leaves once read, a failure lingering longer. Timed off the app's own tick
 * rather than a timer, so it cannot outlive the window that showed it. It belongs
 * to the thread that started it, so it does not follow that thread's composer.
 */
/** So a card whose snapshot has already been cleared still renders empty rows
 * rather than reading through a null. */
const EMPTY_SETUP: SetupSnapshot = {
  threadId: "",
  phase: "done",
  startedAtMs: 0,
  endedAtMs: 0,
  branch: null,
  baseRef: null,
  worktreePath: null,
  stages: [],
  error: null,
  sequence: 0,
};

export function setupCardVisible(): boolean {
  const snapshot = setup();
  if (snapshot === null || snapshot.threadId !== activeThreadId()) return false;
  if (snapshot.phase === "running") return true;
  const endedAt = snapshot.endedAtMs ?? snapshot.startedAtMs;
  return endedAt + (snapshot.phase === "done" ? 6_000 : 15_000) > now();
}

/* Pi's own question, drawn from the runtime row.
 *
 * Pi blocks the turn until something answers: a `confirm` wants yes or no, a
 * `select` one of its options, an `input` or `editor` some text. Nothing here
 * decides anything — the answer goes to the daemon, which writes it to the process
 * that asked and clears the row. The card is therefore only ever as current as the
 * row: a question answered in another window, or resolved by Pi's own timeout,
 * disappears from here with it.
 *
 * Pi's deadline is shown rather than raced. When it passes, Pi decides on its own
 * and the daemon refuses a late answer, so the card says what is about to happen.
 */
export function RuntimeDialogCard(props: { question: PendingRuntimeRequest }) {
  const question = () => props.question;
  /* Read where used: the body runs once, and the question changes per ask. */
  const typed = () =>
    dialogAnswerFor() === question().id ? dialogAnswer() : (question().prefill ?? "");
  const setTyped = (value: string) => {
    dialogAnswerFor.set(question().id);
    dialogAnswer.set(value);
  };
  const leftMs = () => {
    const expiresAt = question().expiresAt;
    if (expiresAt === null) return Number.NaN;
    const expires = Date.parse(expiresAt);
    return Number.isFinite(expires) ? expires - now() : Number.NaN;
  };
  const needsText = () => question().kind === "input" || question().kind === "editor";
  return (
    <View
      testID="runtime-dialog"
      class="w-full flex-col rounded-2xl border"
      style={{
        width: "100%",
        marginBottom: 10,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: withAlpha(t.primary, 0.35),
        backgroundColor: t.card,
        paddingHorizontal: 14,
        paddingTop: 10,
        paddingBottom: 10,
      }}
    >
      <View class="flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: t.foreground, fontSize: 13, fontWeight: "500" }}>
          {question().title ?? "Pi is asking"}
        </Text>
        <If when={Number.isFinite(leftMs())}>
          <Text style={{ color: t.secondaryLabel, fontSize: 12 }}>{`answering itself in ${Math.max(0, Math.ceil(leftMs() / 1000))}s`}</Text>
        </If>
      </View>
      <If when={question().message !== null}>
        <Text style={{ color: t.mutedForeground, fontSize: 13, lineHeight: 19, paddingTop: 4 }}>{question().message}</Text>
      </If>
      <If when={needsText()}>
        <Input
          testID="runtime-dialog-answer"
          value={typed()}
          onChange={(event) => setTyped(event.value)}
          onSubmit={() => answerDialog({ value: typed() })}
          placeholder={question().placeholder ?? ""}
          multiline={question().kind === "editor"}
          submitBehavior="submit"
          style={{
            width: "100%",
            minHeight: question().kind === "editor" ? 72 : 30,
            marginTop: 8,
            marginBottom: 4,
            color: t.foreground,
            caretColor: t.primary,
            fontSize: 14,
            lineHeight: 20,
            backgroundColor: "transparent",
            borderWidth: 0,
            padding: 0,
          }}
        />
      </If>
      <View class="flex-col" style={{ paddingTop: 6, gap: 4 }}>
        <Each of={question().options} key={(option) => option}>
          {(option) => (
            <DialogAction
              label={option()}
              primary
              disabled={() => dialogBusy()}
              onPress={() => answerDialog({ value: option() })}
            />
          )}
        </Each>
      </View>
      <View class="flex-row items-center justify-end" style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6, paddingTop: 8 }}>
        <DialogAction label="Cancel" disabled={() => dialogBusy()} onPress={() => answerDialog({ cancelled: true })} />
        <If when={question().kind === "confirm"}>
          <DialogAction label="Confirm" primary disabled={() => dialogBusy()} onPress={() => answerDialog({ confirmed: true })} />
        </If>
        <If when={needsText()}>
          <DialogAction label="Answer" primary disabled={() => dialogBusy()} onPress={() => answerDialog({ value: typed() })} />
        </If>
      </View>
    </View>
  );
}


/** One answer to a question: a ghost, or the filled one for the answer the
 * question is really asking for. `destructive` fills it in the colour this app
 * already uses for something that went wrong, so an ending reads as the damage it
 * does rather than as a routine confirmation. */
export function DialogAction(props: {
  label: string;
  primary?: boolean;
  destructive?: boolean;
  disabled: () => boolean;
  onPress: () => void;
  /** Defaults to the runtime dialog's own, which is what most of these answer. */
  testID?: string;
}) {
  const off = () => props.disabled();
  const fill = () => (props.destructive ? t.destructive : t.primary);
  return (
    <View
      testID={props.testID ?? `runtime-dialog-${props.label.toLowerCase()}`}
      onPress={props.onPress}
      accessibilityLabel={props.label}
      class="flex-row items-center"
      hoverStyle={{ backgroundColor: props.primary ? (props.destructive ? withAlpha(t.destructive, 0.9) : withAlpha(t.primary, 0.9)) : t.accent }}
      style={{
        height: 28,
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 10,
        borderRadius: 8,
        backgroundColor: props.primary && !off() ? fill() : "transparent",
        borderWidth: props.primary ? 0 : 1,
        borderColor: t.border,
      }}
    >
      <Text style={{ color: off() ? t.secondaryLabel : props.primary ? t.primaryForeground : t.mutedForeground, fontSize: 13 }}>
        {props.label}
      </Text>
    </View>
  );
}


export function WorktreeSetupCard() {
  /* Read where used: the body runs once, and the snapshot changes per stage. */
  const row = () => setup() ?? EMPTY_SETUP;
  const headerColor = () => (row().phase === "failed" ? t.error : t.mutedForeground);
  const elapsed = () => `${Math.max(0, Math.round(((row().endedAtMs ?? now()) - row().startedAtMs) / 1000))}s`;
  return (
    <View
      testID="worktree-setup"
      class="w-full flex-col rounded-2xl border border-border bg-card"
      style={{
        width: "100%",
        marginBottom: 10,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: t.border,
        backgroundColor: t.card,
        paddingHorizontal: 14,
        paddingTop: 10,
        paddingBottom: 12,
      }}
    >
      <View class="flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: headerColor(), fontSize: 13 }}>{setupHeaderLabel(row())}</Text>
        <Text style={{ color: t.secondaryLabel, fontSize: 12 }}>{elapsed()}</Text>
      </View>
      <If when={row().branch !== null}>
        <Text style={{ color: t.secondaryLabel, fontSize: 12, paddingTop: 2 }}>
          {`${row().branch}${row().baseRef !== null ? ` ← ${row().baseRef}` : ""}`}
        </Text>
      </If>
      <View class="flex-col" style={{ paddingTop: 8, gap: 4 }}>
        <Each of={row().stages} key={(stage) => stage.id}>
          {(stage) => <SetupStageRow stage={stage} />}
        </Each>
      </View>
      <If when={row().error !== null}>
        <Text style={{ color: t.error, fontSize: 12, paddingTop: 6 }}>{row().error}</Text>
      </If>
      <If when={row().phase !== "running" && row().worktreePath !== null}>
        <Text style={{ color: t.secondaryLabel, fontSize: 12, paddingTop: 6 }}>
          {formatWorktreePathForDisplay(row().worktreePath!)}
        </Text>
      </If>
    </View>
  );
}


export function SetupStageRow(props: { stage: () => SetupStage }) {
  const stage = () => props.stage();
  const glyph = () => {
    switch (stage().status) {
      case "done":
        return "✓";
      case "failed":
        return "✕";
      case "warning":
        return "!";
      case "skipped":
        return "–";
      case "pending":
        return "○";
      case "running":
        return "";
    }
  };
  const color = () =>
    stage().status === "failed"
      ? t.error
      : stage().status === "warning"
        ? t.warning
        : stage().status === "pending"
          ? t.secondaryLabel
          : t.mutedForeground;
  return (
    <View class="flex-row items-center" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <If when={stage().status === "running"}>
        <WorkingSpinner size={12} tint={t.update} />
      </If>
      <If when={stage().status !== "running"}>
        <Text style={{ color: color(), fontSize: 12, width: 12, textAlign: "center" }}>{glyph()}</Text>
      </If>
      <Text style={{ color: color(), fontSize: 12 }}>{setupStageLabel(stage().id)}</Text>
      <If when={stage().detail !== null}>
        <Text style={{ color: t.secondaryLabel, fontSize: 11, numberOfLines: 1 }}>{stage().detail}</Text>
      </If>
    </View>
  );
}


/** A footer control of T3 Code's composer: `ComposerControl`, sm and xs. */
export function ComposerControl(props: {
  label: string;
  icon: JSX.Element;
  onPress: () => void;
  /** T3 Code's `triggerSuffix`: what the control shows after its label. */
  suffix?: JSX.Element;
  /** The pointer entering and leaving the control, for a suffix that follows it. */
  onHoverChange?: (hovered: boolean) => void;
  small?: boolean;
  maxWidth?: number;
  /** The view, for a popover that is placed against it. */
  ref?: (node: ViewRef) => void;
  testID?: string;
  /** What the control is called when its own label is not enough: the permissions
   * chip reads as `Permissions: Supervised`, not just "Supervised". */
  accessibilityLabel?: string;
}) {
  const height = 28;
  const hover = props.onHoverChange;
  return (
    <View
      ref={props.ref}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      onPress={props.onPress}
      onMouseEnter={hover === undefined ? undefined : () => hover(true)}
      onMouseLeave={hover === undefined ? undefined : () => hover(false)}
      class="flex-row items-center justify-center"
      hoverStyle={{ backgroundColor: t.accent }}
      activeStyle={{ backgroundColor: t.accent }}
      style={{
        height,
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        paddingHorizontal: props.small ? 7 : 8,
        borderRadius: 8,
      }}
    >
      {props.icon}
      <Text
        style={{
          color: props.small ? t.mutedForeground : withAlpha(t.foreground, 0.8),
          fontSize: props.small ? 12 : 14,
          maxWidth: props.maxWidth ?? 224,
          overflow: "hidden",
          textOverflow: "ellipsis",
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
      {props.suffix ?? null}
    </View>
  );
}

