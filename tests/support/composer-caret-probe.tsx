/** The real composer over a local daemon, with a second field beside it so a
 * test can move the keyboard focus away. Opened from
 * `tests/composer-caret-ui.test.tsx`. */
import { mount, platform, signal, View } from "nsh";
import { Input } from "nsh/base";
import { Composer } from "../../src/composerView";
import { draftEnvironment, projects, scopeProject, startNewThread } from "../../src/appModel";
import { addEnvironment, startEnvironment } from "../../src/environments";
import { palette, restoreThemeAppearance } from "../../src/theme";

if (!platform.desktop) addEnvironment("local");

const project = scopeProject({ id: "caret-probe-project", label: "Caret probe", path: "/tmp" }, "local");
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
      <View style={{ padding: 12 }}>
        <Input testID="probe-other" placeholder="Another field" />
      </View>
      <View style={{ flex: 1, minHeight: 0 }} />
      <View style={{ paddingHorizontal: 12, paddingBottom: 12 }}>
        {ready() ? <Composer autoFocus={false} /> : null}
      </View>
    </View>
  );
}

mount(Probe);
