/** A window whose only job is to read the stored update channel once and say what
 * it read: `update-channel.test.tsx` seeds the storage and checks the answer, so
 * the read and the switch a launch makes are covered without a feed or an installed
 * app.
 *
 * It shows two things, because they can disagree: the channel this install follows,
 * and the one a check would actually pass to `checkForUpdate`. A build that read
 * the storage but kept asking the default feed would show "preview" and "latest".
 */
import { mount, Text, View } from "nsh";
import { readStoredChannel, rememberChannel, updateChannel, STABLE_CHANNEL } from "../../src/updateChannel";

function Probe() {
  const following = () => updateChannel();
  /* What `src/updater.ts` passes: no name for the default source. */
  const passed = () => (following() === STABLE_CHANNEL ? "latest" : following());
  return (
    <View testID="probe" style={{ width: 320, height: 200, gap: 8, padding: 8 }}>
      <Text testID="probe-channel">{`${following()}|${passed()}`}</Text>
      <View
        testID="probe-switch"
        onPress={() => rememberChannel(following() === "preview" ? "stable" : "preview")}
        style={{ width: 80, height: 30 }}
      >
        <Text>{`Switch (${following()})`}</Text>
      </View>
    </View>
  );
}

/* The launch's read happens before the first frame that depends on it: a window
 * that rendered the default and switched later would be the failure this covers. */
readStoredChannel().then(() => mount(Probe));
