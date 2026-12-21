/** Reads stored model favorites once and shows them in order, so the test can
 * seed storage with an ei favorite and see whether the reader kept it. */
import { mount, signal, Text, View } from "nsh";
import { favoriteKey, modelFavorites, readStoredFavorites } from "../../src/modelFavorites";

function Probe() {
  const shown = signal("reading");
  void readStoredFavorites().then(() => {
    shown.set(modelFavorites().map(favoriteKey).join(",") || "none");
  });
  return (
    <View testID="probe">
      <Text testID="favorites">{shown()}</Text>
    </View>
  );
}

mount(Probe);
