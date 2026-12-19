/** Minimal probe for the app's styled `Tooltip` and `tip()` helper across both
 * appearances, exercising `IconButton`, `Button` and `tip()` on a bare `View`. */

import { mount, signal, Text, View } from "nsh";
import { Button, IconButton, tip } from "../../src/ui";
import { palette, setThemeAppearance } from "../../src/theme";
import sidebarIcon from "../../assets/icons/sidebar.svg";

function Probe() {
  const hint = signal("First hint");
  return (
    <View
      testID="tooltip-probe"
      style={{
        flex: 1,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 20,
        padding: 40,
        backgroundColor: palette.background,
      }}
    >
      <IconButton
        testID="probe-icon-btn"
        src={sidebarIcon}
        label="Toggle sidebar"
        onPress={() => {}}
      />
      <Button
        testID="probe-btn"
        label="Swap hint"
        tooltip={hint()}
        onPress={() => hint.set("Updated hint")}
      />
      <View
        testID="probe-empty"
        tooltip={tip("")}
        style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, backgroundColor: palette.accent }}
      >
        <Text style={{ color: palette.foreground, fontSize: 12 }}>No tooltip</Text>
      </View>
      <Button
        testID="probe-dark"
        variant="ghost"
        size="sm"
        label="Dark"
        onPress={() => setThemeAppearance("dark")}
      />
      <Button
        testID="probe-light"
        variant="ghost"
        size="sm"
        label="Light"
        onPress={() => setThemeAppearance("light")}
      />
    </View>
  );
}

mount(Probe);
