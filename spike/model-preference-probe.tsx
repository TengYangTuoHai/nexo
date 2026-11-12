/** A window whose only job is to read the stored model preference once and say
 * what it read: `model-preference.test.tsx` seeds the storage and checks the
 * answer, so the read that a launch makes is covered without a daemon. */
import { mount, signal, Text, View } from "nsh";
import { preferredModel, readStoredModel } from "../src/modelPreference";

function Probe() {
  const shown = signal("reading");
  void readStoredModel().then(() => {
    const model = preferredModel();
    shown.set(model === null ? "none" : `${model.provider}/${model.id}/${model.name}`);
  });
  return (
    <View testID="probe">
      <Text testID="preferred">{shown()}</Text>
    </View>
  );
}

mount(Probe);
