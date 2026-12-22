/** The real Android shell, wrapped to observe whether an Input inside it holds
 * the keyboard focus. Opened from
 * `tests/android-keyboard-lifecycle-ui.test.tsx`. */
import { effect, mount, platform, signal, Text, View } from "nsh";
import { AndroidShell } from "../../src/mobile/android/Shell";
import { registerSidebarProject } from "../../src/appModel";
import { addEnvironment, environmentSession } from "../../src/environments";

/* A phone has no local daemon, so make the probe's local test daemon reachable
 * the way the device adds a saved environment. */
if (!platform.desktop) addEnvironment("local");

let registered = false;

function Probe() {
  const focused = signal(false);
  /* The test daemon starts with no chosen project. Register the directory it
   * runs in, as the Android add-project flow does, so the new-thread sheet has
   * a project to open. */
  effect(() => {
    const session = environmentSession("local");
    if (registered || session?.status !== "live" || session.workingDirectory === "") return;
    registered = true;
    void registerSidebarProject("local", session.workingDirectory);
  });
  return (
    <View style={{ flex: 1 }}>
      <View
        style={{ flex: 1 }}
        onFocusIn={() => focused.set(true)}
        onFocusOut={() => focused.set(false)}
      >
        <AndroidShell />
      </View>
      <Text testID="probe-focus">{focused() ? "focused" : "blurred"}</Text>
    </View>
  );
}

mount(Probe);
