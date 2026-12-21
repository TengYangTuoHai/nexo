/** Probe for the update channel switch while a check is running. The check in
 * flight is held for a moment by the test's stand-in, and the probe switches the
 * channel the moment the check starts, so the follow-up check can be observed.
 * The version the page shows is the channel the reply came from. */
import { effect, mount, Text, View } from "nsh";
import { checkForUpdates, currentChannel, setChannel, updateState } from "../../src/updater";

function Probe() {
  effect(() => {
    if (updateState().phase !== "checking" || currentChannel() !== "stable") return;
    const timer = setTimeout(() => {
      if (updateState().phase === "checking") setChannel("preview");
    }, 0);
    return () => clearTimeout(timer);
  });
  return (
    <View testID="updater-channel-probe" style={{ width: 360, height: 200, padding: 12, gap: 8 }}>
      <Text testID="updater-channel-state">
        {`${updateState().phase}|${updateState().channel}|${currentChannel()}|${updateState().version ?? ""}`}
      </Text>
      <Text testID="updater-channel-start" onPress={() => void checkForUpdates()}>start</Text>
    </View>
  );
}

mount(Probe);
