/** Throwaway probe: the update flow of `src/updater.ts` on its own, so its phases
 * can be read while the framework's own calls are stood in by the test. */
import { mount, Text, View } from "nsh";
import { cancelUpdateDownload, checkForUpdates, updateState } from "../../src/updater";

function Probe() {
  return (
    <View testID="probe" style={{ width: 420, padding: 16, backgroundColor: "#000000", gap: 8 }}>
      <Text testID="probe-phase">{updateState().phase}</Text>
      <Text testID="probe-message">{updateState().message ?? ""}</Text>
      <Text testID="probe-check" onPress={() => void checkForUpdates()}>check</Text>
      <Text testID="probe-cancel" onPress={() => cancelUpdateDownload()}>cancel</Text>
    </View>
  );
}

mount(Probe);
