/** Probe for the Android update flow on a headless host: the framework's
 * `checkForUpdate` is stood in so a manifest answer needs no network, while the
 * APK download, staging and installer call run through the real native class. */
import { mount, Text, View } from "nsh";
import { checkForUpdates, updateState } from "../../src/updater";

function Probe() {
  return (
    <View testID="android-update-probe" style={{ width: 320, height: 240, padding: 12, gap: 8, backgroundColor: "#000000" }}>
      <Text testID="android-update-phase">{updateState().phase}</Text>
      <Text testID="android-update-status">{`${updateState().phase}|${updateState().message ?? ""}|${updateState().received}|${updateState().total ?? ""}`}</Text>
      <Text testID="android-update-check" onPress={() => void checkForUpdates()}>check</Text>
    </View>
  );
}

mount(Probe);
