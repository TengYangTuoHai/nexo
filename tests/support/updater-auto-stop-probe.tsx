/** Throwaway probe: the update flow of `src/updater.ts` asked to stop the download
 * it has started, which is what the settings page's Stop button does.
 *
 * The ask comes from inside the app because a test's press is not dispatched while a
 * native call is in flight; the branch under test is the flow's answer to a stop, not
 * which control asked for one. */
import { effect, mount, Text, View } from "nsh";
import { cancelUpdateDownload, checkForUpdates, updateState } from "../../src/updater";

function Probe() {
  effect(() => {
    if (updateState().phase === "downloading") cancelUpdateDownload();
  });
  return (
    <View testID="probe" style={{ width: 420, padding: 16, backgroundColor: "#000000", gap: 8 }}>
      <Text testID="probe-phase">{updateState().phase}</Text>
      <Text testID="probe-message">{updateState().message ?? ""}</Text>
      <Text testID="probe-check" onPress={() => void checkForUpdates()}>check</Text>
    </View>
  );
}

mount(Probe);
