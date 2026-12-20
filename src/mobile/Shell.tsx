/**
 * The phone's shell: a navigation stack over the thread list, and sheets for the
 * things that are not a place — machines, a new thread, a thread's details.
 *
 * What page is open is not shell state: the model's `activeThreadId` is the truth,
 * and the stack follows it. A swipe back clears that id, and a thread opened by a
 * notification or a new thread pushes its page without the shell remembering
 * anything of its own.
 */

import { effect, signal } from "nsh";
import { View } from "nsh";
import { NavStack, createNavStack } from "nsh/base";
import { activeThreadId, setActiveThread } from "../threads";
import { prefetchModelCatalog, startEnvironments } from "../appModel";
import { MachinesSheet, beginMachines } from "./MachinesSheet";
import { NewThreadSheet } from "./NewThreadSheet";
import { ThreadDetailsSheet, ThreadPage } from "./ThreadPage";
import { ThreadsPage } from "./ThreadsPage";
import { Sheet, SheetSurface, c } from "./components";
import { MessageSearchPanel } from "../messageSearchPanel";

type DialogName = "machines" | "new" | "details" | "search";

/** The thread list's route. Thread ids are routes too, so the stack keeps the
 * list's scroll position underneath an open thread. */
const ROOT = "threads";

export function MobileShell() {
  const stack = createNavStack<string>([ROOT]);
  const sheet = signal<DialogName | "">("");
  /* The same one start path the desktop runs: the hooks that fold snapshots into
   * the projection, the saved machines' connections, and the projects each daemon
   * lists. Without it a phone would connect to a daemon and show rows it cannot
   * name. */
  startEnvironments();

  effect(() => {
    if (activeThreadId() === null) return;
    void prefetchModelCatalog();
  });

  effect(() => {
    const open = activeThreadId();
    const routes = stack.routes();
    const top = routes.length === 0 ? null : routes[routes.length - 1];
    if (open === null) {
      if (routes.length > 1) stack.setRoutes([ROOT]);
      return;
    }
    if (top === open) return;
    stack.setRoutes([ROOT, open]);
  });

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: c().background }}>
      <NavStack state={stack} style={{ flex: 1 }}>
        {(route) =>
          route === ROOT ? (
            <ThreadsPage onNewThread={() => sheet.set("new")} onSearchMessages={() => sheet.set("search")} onEnvironments={() => {
              beginMachines();
              sheet.set("machines");
            }} />
          ) : (
            <ThreadPage id={route} onDetails={() => sheet.set("details")} />
          )
        }
      </NavStack>

      {sheet() === "machines" ? <MachinesSheet close={() => sheet.set("")} /> : null}

      {sheet() === "search" ? (
        <SheetSurface
          testID="message-search-dialog"
          detents={["large"]}
          defaultDetent="large"
          close={() => sheet.set("")}
          accessibilityLabel="Search"
          style={{ paddingTop: 8, backgroundColor: c().card }}
        >
          {(close) => <MessageSearchPanel close={close} />}
        </SheetSurface>
      ) : null}

      {sheet() === "new" ? (
        <Sheet testID="new-thread-sheet" title="New thread" close={() => sheet.set("")} detents={["medium", "large"]}>
          <NewThreadSheet close={() => sheet.set("")} />
        </Sheet>
      ) : null}

      {sheet() === "details" ? (
        <SheetSurface
          testID="thread-details-sheet"
          detents={["medium", "large"]}
          close={() => sheet.set("")}
          accessibilityLabel="Thread details"
        >
          {() => (
            <View style={{ flex: 1, minHeight: 0, paddingTop: 8 }}>
              <View style={{ flex: 1, minHeight: 0 }}>
                <ThreadDetailsSheet
                  id={activeThreadId() ?? ""}
                  close={() => {
                    sheet.set("");
                    if (activeThreadId() !== null) setActiveThread(activeThreadId());
                  }}
                />
              </View>
            </View>
          )}
        </SheetSurface>
      ) : null}
    </View>
  );
}
