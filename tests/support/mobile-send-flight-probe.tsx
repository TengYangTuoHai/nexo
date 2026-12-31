/** Mobile conversation pane probe (iOS `IosThreadSplitPane` / Android
 * `AndroidThreadPane`) wired to the isolated local test daemon, used by
 * `tests/send-flight-ui.test.tsx` to verify `SendFlight` on mobile platforms. */
import { mount, platform, signal, View } from "nsh";
import { draftEnvironment, projects, scopeProject, startNewThread } from "../../src/appModel";
import { addEnvironment, startEnvironment } from "../../src/environments";
import { activeThreadId } from "../../src/threads";
import { IOS_DRAFT_ROUTE, IosThreadSplitPane } from "../../src/mobile/ios/ThreadPane";
import { ANDROID_DRAFT_ROUTE, AndroidThreadPane } from "../../src/mobile/android/ThreadPane";

if (!platform.desktop) addEnvironment("local");

const project = scopeProject({ id: "mobile-flight-project", label: "Mobile flight", path: "/tmp" }, "local");
projects.set({ [project.id]: project });

const ready = signal(false);
void startEnvironment("local").then(() => {
  draftEnvironment.set("local");
  startNewThread(project.id);
  ready.set(true);
});

const noop = () => {};

function MobileFlightProbe() {
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <If when={ready()}>
        {platform.os === "ios" ? (
          <IosThreadSplitPane
            id={activeThreadId() ?? IOS_DRAFT_ROUTE}
            sidebarCollapsed
            onToggleSidebar={noop}
            onDetails={noop}
            onChanges={noop}
            onJobs={noop}
          />
        ) : (
          <AndroidThreadPane
            id={activeThreadId() ?? ANDROID_DRAFT_ROUTE}
            tablet
            sidebarCollapsed
            onExpandSidebar={noop}
            onDetails={noop}
            onChanges={noop}
            onJobs={noop}
          />
        )}
      </If>
    </View>
  );
}

mount(MobileFlightProbe);
