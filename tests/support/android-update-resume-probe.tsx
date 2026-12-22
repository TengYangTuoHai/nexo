/** The Android shell's own resume effect (`src/mobile/android/Shell.tsx`), with
 * how often it ran beside it. Opened from `tests/android-update-resume.test.tsx`:
 * what that effect does must not depend on the update state, or coming back to
 * the app while Android still lacks the "install unknown apps" permission runs
 * the effect and this flow into each other. */
import { effect, mount, signal, Text, View } from "nsh";
import { checkForUpdates, resumeAndroidUpdate, updateState } from "../../src/updater";

/* How often the effect ran. Counted without a signal, so the probe does not
 * itself write one from inside an effect; the check below shows the count once
 * the update flow it started has settled. */
let runs = 0;
const shownRuns = signal("0");

function Probe() {
  effect(() => {
    runs += 1;
    resumeAndroidUpdate();
  });
  return (
    <View style={{ width: 320, height: 240, padding: 12, gap: 8 }}>
      <Text testID="probe-resume-runs">{shownRuns()}</Text>
      <Text testID="probe-update-phase">{updateState().phase}</Text>
      <Text
        testID="probe-check"
        onPress={() => {
          void checkForUpdates().then(() => shownRuns.set(`${runs}`));
        }}
      >
        check
      </Text>
    </View>
  );
}

mount(Probe);
