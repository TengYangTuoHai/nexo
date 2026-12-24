/**
 * The window's notifications, bridged from the state that owns them to the
 * toast store and the one Toaster each shell places.
 *
 * A failure that belongs to a form (a field the person is editing) stays
 * inline next to that field. These three are window-level: a command or
 * stream failure, a startup failure, and the draft that refuses to be sent.
 */

import { effect, untracked } from "nsh";
import { t } from "nsh/i18n";
import {
  composerNotice,
  connectionError,
  copyStartupDetails,
  retryStartup,
  startupFailure,
} from "./appModel";
import { dismissToast, isToastActive, showToast, updateToast } from "./toasts";
import type { ToastContent } from "./toasts";
import { Toaster } from "./ui/toast";

const CONNECTION = "connection-error";
const STARTUP = "startup-failure";
const COMPOSER = "composer-notice";

export function AppNotifications() {
  /* One command/stream failure at a time: the signal already keeps the latest
   * message until the next action clears it, and its toast lives exactly as long. */
  let connection = "";
  effect(() => {
    const message = connectionError();
    if (message === connection) return;
    connection = message;
    untracked(() => {
      if (message === "") dismissToast(CONNECTION);
      else {
        showToast({
          id: CONNECTION,
          kind: "error",
          message,
          timeout: null,
          testID: CONNECTION,
          onDismiss: () => {
            connection = "";
            connectionError.set("");
          },
        });
      }
    });
  });

  /* Startup failure has two next steps, so its toast keeps the buttons until the
   * startup attempt replaces or clears it. */
  let startup: ReturnType<typeof startupFailure> = null;
  effect(() => {
    const problem = startupFailure();
    if (problem === startup) return;
    startup = problem;
    untracked(() => {
      if (problem === null) {
        dismissToast(STARTUP);
        return;
      }
      showToast({
        id: STARTUP,
        kind: "error",
        title: problem.title,
        message: problem.message,
        timeout: null,
        testID: STARTUP,
        actions: [
          { label: t("app.retryConnection"), testID: "startup-retry", onPress: retryStartup },
          { label: t("common.copyDetails"), testID: "startup-copy-details", onPress: copyStartupDetails },
        ],
      });
    });
  });

  /* An invalid draft updates its words without restarting the entrance, and its
   * toast leaves as soon as the draft is valid again. */
  let composer: string | null = null;
  effect(() => {
    const message = composerNotice();
    if (message === composer) return;
    composer = message;
    untracked(() => {
      if (message === null) {
        dismissToast(COMPOSER);
        return;
      }
      const content: ToastContent = {
        id: COMPOSER,
        kind: "error",
        message,
        timeout: null,
        testID: COMPOSER,
      };
      if (!isToastActive(COMPOSER) || !updateToast(COMPOSER, content)) showToast(content);
    });
  });

  return <Toaster />;
}
