/** The real composer over a local daemon, built to observe whether an Input
 * inside it holds the keyboard focus. Opened from
 * `tests/composer-mobile-keyboard-ui.test.tsx`. */
import { mount, platform, signal, Text, View } from "nsh";
import { Composer } from "../../src/composerView";
import { draftEnvironment, projects, scopeProject, startNewThread } from "../../src/appModel";
import { addEnvironment, environmentReady, environmentSession, startEnvironment } from "../../src/environments";

/* A phone has no local daemon, so make the probe's local test daemon reachable
 * the way the device adds a saved environment. */
if (!platform.desktop) addEnvironment("local");

const project = scopeProject({ id: "keyboard-probe-project", label: "Keyboard probe", path: "/tmp" }, "local");
projects.set({ [project.id]: project });

const ready = signal(false);

void startEnvironment("local").then(() => {
  draftEnvironment.set("local");
  startNewThread(project.id);
  ready.set(true);
});

function Probe() {
  const focused = signal(false);
  return (
    <View style={{ flex: 1 }}>
      <Text testID="probe-environment">{environmentSession("local")?.status ?? "none"}</Text>
      <Text testID="probe-error">{environmentSession("local")?.error ?? ""}</Text>
      <View onFocusIn={() => focused.set(true)} onFocusOut={() => focused.set(false)}>
        {ready() ? <Composer autoFocus={false} /> : null}
      </View>
      <Text testID="probe-focus">{focused() ? "focused" : "blurred"}</Text>
    </View>
  );
}

mount(Probe);
