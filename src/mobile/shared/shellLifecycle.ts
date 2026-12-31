/** Shared shell lifecycle effects, deep-link pairing handler, and navigation
 * actions for the iOS and Android shells. */

import {
  Keyboard,
  UrlScheme,
  cleanup,
  effect,
  lifecycle,
  localeSettings,
} from "nsh";
import type { Signal } from "nsh";
import { setLocale } from "nsh/i18n";
import { activeThreadId, dismissWatchedDoneMark } from "../../threads";
import { projectedShell } from "../../daemonProjection";
import { completionToken } from "../../composerCompletion";
import { stopAllEnvironments } from "../../environments";
import { closeFilePreview, onFilePreviewOpen } from "../../filePreview";
import { appLanguage } from "../../i18n";
import { DRAFT_KEY, saveComposerDraft } from "../../model/composerDrafts";
import { parsePairLink } from "../../pairLink";
import {
  closeModelPicker,
  composerCompletionHidden,
  composerCompletionKey,
  dismissThread,
  draft,
  modelMenuOpen,
  noteCompletionWord,
  prefetchModelCatalog,
  projectRepositories,
  refreshCommands,
  refreshWorkModes,
  startClockTicker,
  startEnvironments,
} from "../../appModel";
import { mobileDraftOpen } from "../connected";
import { beginMachines, beginPairLink } from "./machinesModel";

export function attachMobileShellLifecycle(options: {
  draftOpen: Signal<boolean>;
  closeSheet: () => void;
  hasRoute: (route: string) => boolean;
  push: (route: string) => void;
  popTo: (route: string) => void;
  changesPrefix: string;
  scriptsPrefix: string;
  filePreviewRoute: string;
}): {
  openMachinesDirect: () => void;
  openPairLink: (url: string) => void;
  leaveConversation: () => void;
  openChanges: () => void;
  openScripts: () => void;
} {
  startEnvironments();

  const stopClock = startClockTicker();
  cleanup(() => {
    stopClock();
    projectRepositories.dispose();
    void stopAllEnvironments();
  });

  effect(() => {
    localeSettings();
    const chosen = appLanguage();
    setLocale(chosen === "system" ? null : chosen);
  });

  effect(() => {
    mobileDraftOpen.set(options.draftOpen());
  });

  effect(() => {
    if (activeThreadId() === null && !options.draftOpen()) return;
    void prefetchModelCatalog();
  });

  effect(() => {
    if (modelMenuOpen()) Keyboard.dismiss();
  });

  effect(() => {
    if (activeThreadId() === null && !options.draftOpen()) return;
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

  const openMachinesDirect = () => {
    beginMachines();
    options.push("machines");
  };

  /* A scanned or tapped `nexo://pair` link opens the pairing form; the person
   * still presses Pair, so the link only fills fields. */
  const openPairLink = (url: string) => {
    const link = parsePairLink(url);
    if (link === null) return;
    beginMachines();
    beginPairLink(link);
    if (options.hasRoute("machines")) {
      options.popTo("machines");
    } else {
      options.push("machines");
    }
    options.push("machines:pair");
  };

  effect(() => {
    // A launch link is handed over while the listener registers; defer the form
    // writes to their own run.
    const stop = UrlScheme.on("open", ({ url }) => queueMicrotask(() => openPairLink(url)));
    return stop;
  });

  cleanup(
    onFilePreviewOpen(() => {
      if (!options.hasRoute(options.filePreviewRoute)) {
        options.push(options.filePreviewRoute);
      }
    }),
  );

  const leaveConversation = () => {
    if (options.draftOpen()) {
      saveComposerDraft(DRAFT_KEY);
      options.draftOpen.set(false);
    }
    const id = activeThreadId();
    if (id !== null) dismissThread(id);
    closeFilePreview();
    closeModelPicker();
    options.closeSheet();
  };

  const openChanges = () => {
    const id = activeThreadId();
    if (id !== null) options.push(`${options.changesPrefix}${id}`);
  };

  const openScripts = () => {
    const id = activeThreadId();
    if (id !== null) options.push(`${options.scriptsPrefix}${id}`);
  };

  return {
    openMachinesDirect,
    openPairLink,
    leaveConversation,
    openChanges,
    openScripts,
  };
}
