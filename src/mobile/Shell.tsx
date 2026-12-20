/**
 * The phone's shell: a navigation stack over the thread list, and sheets for the
 * things that are not a place — machines, a new thread, a thread's details, the
 * model picker, background tasks, search, project filter and settings.
 *
 * What page is open is derived from the model's `activeThreadId` and `draftOpen`:
 * pushing a thread or a draft follows them, a swipe or Android back clears them,
 * and sending the first prompt from a draft swaps it seamlessly to the created
 * thread.
 */

import { cleanup, effect, Keyboard, lifecycle, localeSettings, signal, View } from "nsh";
import { NavStack, createNavStack } from "nsh/base";
import { setLocale, t } from "nsh/i18n";
import { activeThreadId, dismissWatchedDoneMark, setActiveThread } from "../threads";
import { projectedShell } from "../daemonProjection";
import { completionToken } from "../composerCompletion";
import { stopAllEnvironments } from "../environments";
import { appLanguage } from "../i18n";
import { availableWorkModes } from "../permissions";
import { preferredAgent, preferredModel } from "../sessionPreference";
import {
  activeEnvironmentId,
  agentPresetChoice,
  chooseDraftSession,
  closeModelPicker,
  composerCompletionHidden,
  composerCompletionKey,
  composerThinkingLevel,
  currentShell,
  draft,
  draftSessionId,
  hostSessions,
  hostSessionsProblem,
  modelMenuOpen,
  noteCompletionWord,
  now,
  pickAgentPreset,
  pickModel,
  pickThinkingLevel,
  pickWorkMode,
  prefetchModelCatalog,
  projectRepositories,
  refreshCommands,
  refreshWorkModes,
  sessionPanel,
  startEnvironments,
  threadWorkMode,
} from "../appModel";
import { android } from "../platform";
import { AndroidShell } from "./android/Shell";
import { MessageSearchPanel } from "../messageSearchPanel";
import { BackgroundJobsSheet } from "./BackgroundJobsSheet";
import { DraftSessionSheet } from "./DraftSessionSheet";
import { MachinesSheet, beginMachines } from "./MachinesSheet";
import { ModelPickerSheet } from "./ModelPickerSheet";
import { NewThreadSheet } from "./NewThreadSheet";
import { ProjectFilterSheet } from "./ProjectFilterSheet";
import { SettingsSheet } from "./SettingsSheet";
import { DRAFT_ROUTE, ThreadDetailsSheet, ThreadPage } from "./ThreadPage";
import { ThreadsPage } from "./ThreadsPage";
import { SheetSurface, c } from "./components";

type DialogName = "machines" | "new" | "details" | "changes" | "jobs" | "search" | "filter" | "settings";

/** The thread list's route. Thread ids (and `DRAFT_ROUTE`) are routes too, so
 * the stack keeps the list's scroll position underneath an open thread. */
const ROOT = "threads";

export function MobileShell() {
  if (android) return <AndroidShell />;
  return <IosShell />;
}

function IosShell() {
  const stack = createNavStack<string>([ROOT]);
  const sheet = signal<DialogName | "">("");
  const draftOpen = signal(false);

  /* The same one start path the desktop runs: the hooks that fold snapshots into
   * the projection, the saved machines' connections, and the projects each daemon
   * lists. Without it a phone would connect to a daemon and show rows it cannot
   * name. */
  startEnvironments();

  /* Keep elapsed timers, relative timestamps, live stream rate and dialog
   * countdowns ticking just as the desktop shell does. */
  const ticker = setInterval(() => {
    now.set(Date.now());
  }, 1000);
  cleanup(() => {
    clearInterval(ticker);
    projectRepositories.dispose();
    void stopAllEnvironments();
  });

  /* Re-apply saved or system language whenever platform locale settings change. */
  effect(() => {
    localeSettings();
    const chosen = appLanguage();
    setLocale(chosen === "system" ? null : chosen);
  });

  /* Prefetch model catalog for both active threads and new-thread drafts. */
  effect(() => {
    if (activeThreadId() === null && !draftOpen()) return;
    void prefetchModelCatalog();
  });

  /* Dismiss the software keyboard when opening the model picker sheet so the
   * sheet opens at full height instead of being squeezed above the keyboard. */
  effect(() => {
    if (modelMenuOpen()) Keyboard.dismiss();
  });

  /* Keep the agent's available work modes loaded for the active thread or draft. */
  effect(() => {
    if (activeThreadId() === null && !draftOpen()) return;
    refreshWorkModes();
  });

  /* Clear done marks when viewing a thread in an active foreground app. */
  effect(() => {
    if (lifecycle() !== "active") return;
    const id = activeThreadId();
    dismissWatchedDoneMark(id === null ? null : projectedShell(id), true);
  });

  /* Drive `/`, `$`, and `@` composer completions on mobile as on desktop. */
  effect(() => {
    const token = completionToken(draft());
    const word = token === null ? "" : `${token.kind}:${token.query}`;
    const key = `${activeThreadId() ?? ""}:${word}`;
    if (key !== composerCompletionKey()) {
      composerCompletionKey.set(key);
      composerCompletionHidden.set(false);
    }
    noteCompletionWord(token === null ? null : token.kind);
    if (token !== null && token.kind !== "file") refreshCommands();
  });

  effect(() => {
    const open = activeThreadId();
    const routes = stack.routes();
    const top = routes.length === 0 ? null : routes[routes.length - 1];
    if (open !== null) {
      if (draftOpen()) draftOpen.set(false);
      if (top !== open) stack.setRoutes([ROOT, open]);
      return;
    }
    if (draftOpen()) {
      if (top !== DRAFT_ROUTE) stack.setRoutes([ROOT, DRAFT_ROUTE]);
      return;
    }
    if (routes.length > 1) stack.setRoutes([ROOT]);
  });

  const openMachines = () => {
    beginMachines();
    sheet.set("machines");
  };

  const leaveConversation = () => {
    if (draftOpen()) draftOpen.set(false);
    if (activeThreadId() !== null) setActiveThread(null);
    closeModelPicker();
    sheet.set("");
  };

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: c().background }}>
      <NavStack state={stack} style={{ flex: 1 }}>
        {(route) =>
          route === ROOT ? (
            <ThreadsPage
              onNewThread={() => sheet.set("new")}
              onOpenDraft={() => draftOpen.set(true)}
              onSearchMessages={() => sheet.set("search")}
              onFilterProjects={() => sheet.set("filter")}
              onSettings={() => sheet.set("settings")}
              onEnvironments={openMachines}
            />
          ) : (
            <ThreadPage
              id={route}
              onBack={leaveConversation}
              onDetails={() => sheet.set("details")}
              onChanges={() => sheet.set("changes")}
              onJobs={() => sheet.set("jobs")}
            />
          )
        }
      </NavStack>

      {sheet() === "machines" ? <MachinesSheet close={() => sheet.set("")} /> : null}

      {sheet() === "settings" ? (
        <SettingsSheet close={() => sheet.set("")} onOpenMachines={openMachines} />
      ) : null}

      {sheet() === "filter" ? <ProjectFilterSheet close={() => sheet.set("")} /> : null}

      {sheet() === "search" ? (
        <SheetSurface
          testID="message-search-dialog"
          detents={["large"]}
          defaultDetent="large"
          close={() => sheet.set("")}
          accessibilityLabel={t("messageSearch.title")}
          style={{ paddingTop: 8, backgroundColor: c().card }}
        >
          {(close) => <MessageSearchPanel close={close} />}
        </SheetSurface>
      ) : null}

      {sheet() === "new" ? (
        <NewThreadSheet
          close={() => sheet.set("")}
          onDraftStarted={() => {
            sheet.set("");
            draftOpen.set(true);
          }}
        />
      ) : null}

      {sheet() === "details" || sheet() === "changes" ? (
        <ThreadDetailsSheet
          id={activeThreadId() ?? ""}
          initialPanel={sheet() === "changes" ? "changes" : null}
          onOpenJobs={() => sheet.set("jobs")}
          close={() => {
            sheet.set("");
            if (activeThreadId() !== null) setActiveThread(activeThreadId());
          }}
        />
      ) : null}

      {sheet() === "jobs" ? <BackgroundJobsSheet close={() => sheet.set("")} /> : null}

      {modelMenuOpen() ? (
        <ModelPickerSheet
          agent={currentShell()?.agent ?? preferredAgent(activeEnvironmentId())}
          hasThread={currentShell() !== null}
          current={currentShell()?.model ?? preferredModel(activeEnvironmentId())}
          currentLevel={composerThinkingLevel()}
          onPickModel={pickModel}
          onPickLevel={pickThinkingLevel}
          agentPreset={agentPresetChoice}
          onPickAgentPreset={pickAgentPreset}
          workMode={threadWorkMode}
          workOptions={availableWorkModes()}
          onPickWorkMode={pickWorkMode}
          onClose={closeModelPicker}
        />
      ) : null}

      {sessionPanel() ? (
        <DraftSessionSheet
          sessions={hostSessions}
          problem={hostSessionsProblem}
          current={draftSessionId}
          onChoose={chooseDraftSession}
          onClose={() => sessionPanel.set(false)}
        />
      ) : null}
    </View>
  );
}
