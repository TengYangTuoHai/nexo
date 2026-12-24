/**
 * Native iOS / iPadOS (Apple HIG / UIKit) shell.
 *
 * Uses a single root `<NavStack>` (`UINavigationController`) for all pushed
 * pages (conversations on compact screens, Settings, Machines, SSH Keys,
 * Workspace Changes, Project Scripts, Message Search) with native UIKit headers,
 * SF Symbols, and interactive edge swipe-back. On wide screens (`>= 840pt`,
 * landscape iPad), the root page renders a collapsible two-column iPadOS split
 * layout; below `840pt` (iPhone, narrow Split View, Slide Over), it switches
 * seamlessly to a single-column `NavPage` with `headerLargeTitle`.
 */

import {
  Keyboard,
  UrlScheme,
  View,
  cleanup,
  effect,
  lifecycle,
  localeSettings,
  signal,
  windowSize,
} from "nsh";
import { NavStack, createNavStack } from "nsh/base";
import { setLocale, t } from "nsh/i18n";
import { activeThreadId, dismissWatchedDoneMark, setActiveThread } from "../../threads";
import { projectedShell } from "../../daemonProjection";
import { completionToken } from "../../composerCompletion";
import { stopAllEnvironments } from "../../environments";
import { mobileHasLiveMachine } from "../connected";
import { appLanguage } from "../../i18n";
import { AppNotifications } from "../../notifications";
import { parsePairLink } from "../../pairLink";
import { availableWorkModes, WorkModeConfirmation } from "../../permissions";
import { preferredAgent, preferredModel } from "../../sessionPreference";
import {
  activeEnvironmentId,
  agentPresetChoice,
  closeModelPicker,
  composerCompletionHidden,
  composerCompletionKey,
  composerThinkingLevel,
  currentShell,
  draft,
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
  startEnvironments,
  threadWorkMode,
} from "../../appModel";
import { IosThreadsBody, IosThreadsSidebar, buildIosThreadsHeader } from "./ThreadsPane";
import { IOS_DRAFT_ROUTE, IosEmptySplitPane, IosThreadPage, IosThreadSplitPane } from "./ThreadPane";
import { IosLanguagePage, IosSettingsPage } from "./SettingsPages";
import { UsageDialog, openUsage, usageOpen } from "../../usageDialog";
import {
  IosHttpMachinePage,
  IosMachineFormPage,
  IosMachinesPage,
  IosPairHostPage,
  IosPairScanPage,
  IosPickJumpPage,
  beginIosHttpDetail,
  beginIosMachineEdit,
  beginIosMachines,
  beginIosPair,
  beginIosPairLink,
  iosChooseMachineKey,
  iosSelectedMachineKeyId,
} from "./MachinesPages";
import {
  IosAddKeyPage,
  IosKeyDetailPage,
  IosKeysPage,
  beginIosNewKey,
  openIosKeyDetail,
} from "./KeysPages";
import {
  IosMessageSearchPage,
  IosProjectScriptsPage,
  IosWorkspaceChangesPage,
} from "./WorkspacePages";
import { IosModelPickerSheet } from "./ModelPickerSheet";
import { IosNewThreadSheet } from "./NewThreadSheet";
import {
  IosBackgroundJobsSheet,
  IosProjectFilterSheet,
  IosThreadDetailsSheet,
} from "./Sheets";
import { IosPage, c, hapticSelection } from "./ui";

type SheetName = "new" | "details" | "jobs" | "filter" | "";

const ROOT_ROUTE = "root";
const THREAD_PREFIX = "thread:";
const CHANGES_PREFIX = "changes:";
const SCRIPTS_PREFIX = "scripts:";
const WIDE_BREAKPOINT = 840;

export function IosShell() {
  const stack = createNavStack<string>([ROOT_ROUTE]);
  const measuredWidth = signal<number | null>(null);
  const sidebarCollapsed = signal(false);
  const sheet = signal<SheetName>("");
  const draftOpen = signal(false);

  const viewportWidth = () => measuredWidth() ?? windowSize().width;
  const wide = () => viewportWidth() >= WIDE_BREAKPOINT;

  startEnvironments();

  const ticker = setInterval(() => {
    now.set(Date.now());
  }, 1000);
  cleanup(() => {
    clearInterval(ticker);
    projectRepositories.dispose();
    void stopAllEnvironments();
  });

  effect(() => {
    localeSettings();
    const chosen = appLanguage();
    setLocale(chosen === "system" ? null : chosen);
  });

  effect(() => {
    if (activeThreadId() === null && !draftOpen()) return;
    void prefetchModelCatalog();
  });

  effect(() => {
    if (modelMenuOpen()) Keyboard.dismiss();
  });

  effect(() => {
    if (activeThreadId() === null && !draftOpen()) return;
    refreshWorkModes();
  });

  effect(() => {
    if (lifecycle() !== "active") return;
    const id = activeThreadId();
    dismissWatchedDoneMark(id === null ? null : projectedShell(id), true);
  });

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

  /* Keep the pushed thread route aligned with `activeThreadId` / `draftOpen`
   * on compact widths, and fold it back into the right split pane when wide. */
  effect(() => {
    const open = activeThreadId();
    const draftActive = draftOpen();
    const isWide = wide();
    const routes = stack.routes();

    if (open !== null && draftActive) {
      draftOpen.set(false);
    }

    const activeRoute =
      open !== null
        ? `${THREAD_PREFIX}${open}`
        : draftActive
          ? `${THREAD_PREFIX}${IOS_DRAFT_ROUTE}`
          : null;

    if (isWide) {
      if (routes.length === 2 && routes[0] === ROOT_ROUTE && routes[1]!.startsWith(THREAD_PREFIX)) {
        stack.setRoutes([ROOT_ROUTE]);
      }
      return;
    }

    const onlyRootOrThread =
      routes.length === 1
        ? routes[0] === ROOT_ROUTE
        : routes.length === 2 && routes[0] === ROOT_ROUTE && routes[1]!.startsWith(THREAD_PREFIX);

    if (!onlyRootOrThread) return;

    if (activeRoute !== null) {
      if (routes.length !== 2 || routes[1] !== activeRoute) {
        stack.setRoutes([ROOT_ROUTE, activeRoute]);
      }
    } else if (routes.length === 2) {
      stack.setRoutes([ROOT_ROUTE]);
    }
  });

  const pushRoute = (route: string) => {
    Keyboard.dismiss();
    const routes = stack.routes();
    if (routes[routes.length - 1] !== route) {
      stack.push(route);
    }
  };

  const popRoute = () => {
    Keyboard.dismiss();
    if (stack.routes().length > 1) {
      stack.pop();
    }
  };

  const popToRoute = (target: string) => {
    Keyboard.dismiss();
    const routes = stack.routes();
    const idx = routes.lastIndexOf(target);
    if (idx >= 0) {
      stack.setRoutes(routes.slice(0, idx + 1));
    } else {
      popRoute();
    }
  };

  const openMachinesDirect = () => {
    beginIosMachines();
    pushRoute("machines");
  };

  /* A scanned or tapped `nexo://pair` link opens the pairing form; the person
   * still presses Pair, so the link only fills fields. */
  const openPairLink = (url: string) => {
    const link = parsePairLink(url);
    if (link === null) return;
    beginIosMachines();
    beginIosPairLink(link);
    if (stack.routes().includes("machines")) {
      popToRoute("machines");
    } else {
      pushRoute("machines");
    }
    pushRoute("machines:pair");
  };

  effect(() => {
    // A launch link is handed over while the listener registers; defer the form
    // writes to their own run.
    const stop = UrlScheme.on("open", ({ url }) => queueMicrotask(() => openPairLink(url)));
    return stop;
  });

  const leaveConversation = () => {
    if (draftOpen()) draftOpen.set(false);
    if (activeThreadId() !== null) setActiveThread(null);
    closeModelPicker();
    sheet.set("");
  };

  const openChanges = () => {
    const id = activeThreadId();
    if (id !== null) pushRoute(`${CHANGES_PREFIX}${id}`);
  };

  const openScripts = () => {
    const id = activeThreadId();
    if (id !== null) pushRoute(`${SCRIPTS_PREFIX}${id}`);
  };

  const renderRoute = (route: string) => {
    if (route === ROOT_ROUTE) {
      const header = () =>
        buildIosThreadsHeader({
          onNewThread: () => sheet.set("new"),
          onFilterProjects: () => sheet.set("filter"),
          onSettings: () => pushRoute("settings"),
          onMachines: openMachinesDirect,
        });

      const activeDetailId = () => {
        const id = activeThreadId();
        if (id !== null) return id;
        return draftOpen() ? IOS_DRAFT_ROUTE : null;
      };

      return (
        <IosPage
          testID="threads-page"
          title={t("mobile.threads")}
          large={!wide()}
          headerVisible={!wide()}
          backTitle={t("mobile.threads")}
          backgroundColor={c().groupedSurface}
          iosLeftItems={wide() ? undefined : header().iosLeftItems}
          iosRightItems={wide() ? undefined : header().iosRightItems}
          left={wide() ? undefined : header().left}
          right={wide() ? undefined : header().right}
        >
          <View style={{ flex: 1, minHeight: 0, backgroundColor: c().groupedSurface }}>
            <If when={!wide()}>
              <IosThreadsBody
                onOpenDraft={() => draftOpen.set(true)}
                onSearchMessages={() => pushRoute("search")}
                onMachines={openMachinesDirect}
              />
            </If>

            <If when={wide()}>
              <View
                testID="tablet-split-layout"
                style={{ flex: 1, minHeight: 0, flexDirection: "row", backgroundColor: c().groupedSurface }}
              >
                <If when={!sidebarCollapsed()}>
                  <IosThreadsSidebar
                    onNewThread={() => sheet.set("new")}
                    onOpenDraft={() => draftOpen.set(true)}
                    onSearchMessages={() => pushRoute("search")}
                    onFilterProjects={() => sheet.set("filter")}
                    onSettings={() => pushRoute("settings")}
                    onMachines={openMachinesDirect}
                  />
                </If>
                <If when={activeDetailId() !== null}>
                  <IosThreadSplitPane
                    id={activeDetailId() ?? IOS_DRAFT_ROUTE}
                    sidebarCollapsed={sidebarCollapsed()}
                    onToggleSidebar={() => {
                      hapticSelection();
                      sidebarCollapsed.set(!sidebarCollapsed());
                    }}
                    onDetails={() => sheet.set("details")}
                    onChanges={openChanges}
                    onJobs={() => sheet.set("jobs")}
                  />
                </If>
                <If when={activeDetailId() === null}>
                  <IosEmptySplitPane
                    hasMachines={mobileHasLiveMachine()}
                    sidebarCollapsed={sidebarCollapsed()}
                    onToggleSidebar={() => {
                      hapticSelection();
                      sidebarCollapsed.set(!sidebarCollapsed());
                    }}
                    onNewThread={() => sheet.set("new")}
                    onMachines={openMachinesDirect}
                  />
                </If>
              </View>
            </If>
          </View>
        </IosPage>
      );
    }

    if (route.startsWith(THREAD_PREFIX)) {
      const id = route.slice(THREAD_PREFIX.length);
      return (
        <IosThreadPage
          id={id}
          onBack={leaveConversation}
          onDetails={() => sheet.set("details")}
          onChanges={openChanges}
          onJobs={() => sheet.set("jobs")}
        />
      );
    }

    if (route === "settings") {
      return (
        <IosSettingsPage
          onOpenMachines={() => {
            beginIosMachines();
            pushRoute("machines");
          }}
          onOpenLanguage={() => pushRoute("settings:language")}
          onOpenUsage={() => openUsage()}
        />
      );
    }

    if (route === "settings:language") {
      return <IosLanguagePage onBack={popRoute} />;
    }

    if (route === "machines") {
      return (
        <IosMachinesPage
          onAddSsh={() => {
            beginIosMachineEdit(null);
            pushRoute("machines:edit");
          }}
          onEditSsh={(row) => {
            beginIosMachineEdit(row);
            pushRoute("machines:edit");
          }}
          onOpenHttp={(target) => {
            beginIosHttpDetail(target);
            pushRoute("machines:http");
          }}
          onPair={(found) => {
            beginIosPair(found);
            pushRoute("machines:pair");
          }}
          onOpenKeys={() => pushRoute("keys")}
        />
      );
    }

    if (route === "machines:edit") {
      return (
        <IosMachineFormPage
          onSaved={() => popToRoute("machines")}
          onPickKey={() => pushRoute("machines:pick-key")}
          onPickJump={() => pushRoute("machines:pick-jump")}
        />
      );
    }

    if (route === "machines:http") {
      return <IosHttpMachinePage onRemoved={() => popToRoute("machines")} />;
    }

    if (route === "machines:pair") {
      return (
        <IosPairHostPage
          onPaired={() => popToRoute("machines")}
          onScan={() => pushRoute("machines:scan")}
        />
      );
    }
    if (route === "machines:scan") {
      return (
        <IosPairScanPage
          onScanned={(link) => {
            beginIosPairLink(link);
            popToRoute("machines:pair");
          }}
        />
      );
    }

    if (route === "machines:pick-jump") {
      return <IosPickJumpPage onBack={popRoute} />;
    }

    if (route === "machines:pick-key") {
      return (
        <IosKeysPage
          pick={{
            current: iosSelectedMachineKeyId(),
            onPick: (id) => {
              iosChooseMachineKey(id);
              popRoute();
            },
          }}
          onOpenDetail={(id) => {
            openIosKeyDetail(id);
            pushRoute("keys:detail");
          }}
          onAdd={() => {
            beginIosNewKey();
            pushRoute("keys:add-for-machine");
          }}
        />
      );
    }

    if (route === "keys") {
      return (
        <IosKeysPage
          onOpenDetail={(id) => {
            openIosKeyDetail(id);
            pushRoute("keys:detail");
          }}
          onAdd={() => {
            beginIosNewKey();
            pushRoute("keys:add");
          }}
        />
      );
    }

    if (route === "keys:detail") {
      return <IosKeyDetailPage onRemoved={() => popToRoute("keys")} />;
    }

    if (route === "keys:add") {
      return <IosAddKeyPage onSaved={() => popToRoute("keys")} />;
    }

    if (route === "keys:add-for-machine") {
      return (
        <IosAddKeyPage
          onSaved={(id) => {
            iosChooseMachineKey(id);
            popToRoute("machines:edit");
          }}
        />
      );
    }

    if (route === "search") {
      return <IosMessageSearchPage onBack={popRoute} />;
    }

    if (route.startsWith(CHANGES_PREFIX)) {
      return <IosWorkspaceChangesPage threadId={route.slice(CHANGES_PREFIX.length)} />;
    }

    if (route.startsWith(SCRIPTS_PREFIX)) {
      return <IosProjectScriptsPage threadId={route.slice(SCRIPTS_PREFIX.length)} />;
    }

    return <View style={{ flex: 1, backgroundColor: c().groupedSurface }} />;
  };

  return (
    <View
      onLayout={(event) => {
        const width = event.bounds.size.width;
        if (width > 0 && measuredWidth() !== width) {
          measuredWidth.set(width);
        }
      }}
      style={{ flex: 1, minHeight: 0, backgroundColor: c().groupedSurface }}
    >
      <NavStack state={stack} style={{ flex: 1 }}>
        {renderRoute}
      </NavStack>

      {sheet() === "filter" ? <IosProjectFilterSheet close={() => sheet.set("")} /> : null}

      {sheet() === "new" ? (
        <IosNewThreadSheet
          close={() => sheet.set("")}
          onDraftStarted={() => {
            sheet.set("");
            draftOpen.set(true);
          }}
        />
      ) : null}

      {sheet() === "details" ? (
        <IosThreadDetailsSheet
          id={activeThreadId() ?? ""}
          onOpenChanges={openChanges}
          onOpenScripts={openScripts}
          onOpenJobs={() => sheet.set("jobs")}
          close={() => {
            sheet.set("");
            if (activeThreadId() !== null) setActiveThread(activeThreadId());
          }}
        />
      ) : null}

      {sheet() === "jobs" ? <IosBackgroundJobsSheet close={() => sheet.set("")} /> : null}

      {modelMenuOpen() ? (
        <IosModelPickerSheet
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

      <WorkModeConfirmation />
      <AppNotifications />
      <If when={usageOpen()}>
        <UsageDialog />
      </If>
    </View>
  );
}
