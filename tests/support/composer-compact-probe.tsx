/** The real composer over a local daemon on a phone's idiom: a draft thread with
 * an empty or one-line draft, so the compact row and its growth can be observed.
 * Opened from `tests/composer-compact-ui.test.tsx`. */
import { mount, platform, signal, View } from "nsh";
import { Composer } from "../../src/composerView";
import { draftEnvironment, projects, scopeProject, startNewThread } from "../../src/appModel";
import { addEnvironment, startEnvironment } from "../../src/environments";
import { palette, restoreThemeAppearance } from "../../src/theme";

/* A phone has no local daemon, so make the probe's local test daemon reachable
 * the way the device adds a saved environment. */
if (!platform.desktop) addEnvironment("local");

const project = scopeProject({ id: "compact-probe-project", label: "Compact probe", path: "/tmp" }, "local");
projects.set({ [project.id]: project });

const ready = signal(false);
void startEnvironment("local").then(() => {
  draftEnvironment.set("local");
  startNewThread(project.id);
  ready.set(true);
});

void restoreThemeAppearance();

function Probe() {
  return (
    <View style={{ flex: 1, backgroundColor: palette.background }}>
      <View style={{ flex: 1, minHeight: 0 }} />
      <View style={{ paddingHorizontal: 12, paddingBottom: 12 }}>
        {ready() ? <Composer autoFocus={false} /> : null}
      </View>
    </View>
  );
}

mount(Probe);
