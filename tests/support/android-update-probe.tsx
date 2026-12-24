/** Probe for the Android update flow on a headless host: `nsh/updater` is stood
 * in so the state transitions (`downloading` -> `ready` / `permission` /
 * `available` / `failed` and the one-shot foreground resume retry) run without
 * a real APK or system installer. */
import { mount, Text, View } from "nsh";
import { checkForUpdates, resumeAndroidUpdate, updateState } from "../../src/updater";

function Probe() {
  return (
    <View testID="android-update-probe" style={{ width: 320, height: 240, padding: 12, gap: 8, backgroundColor: "#000000" }}>
      <Text testID="android-update-phase">{updateState().phase}</Text>
      <Text testID="android-update-status">{`${updateState().phase}|${updateState().message ?? ""}|${updateState().received}|${updateState().total ?? ""}`}</Text>
      <Text testID="android-update-check" onPress={() => void checkForUpdates()}>check</Text>
      <Text testID="android-update-resume" onPress={() => resumeAndroidUpdate()}>resume</Text>
    </View>
  );
}

mount(Probe);
