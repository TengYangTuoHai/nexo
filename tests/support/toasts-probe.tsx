/** Window-level notifications on their own: the real `AppNotifications` bridge,
 * with buttons that set the app's connection, startup and draft states, so the
 * toast layer can be checked and screenshotted without a daemon. */
import { mount, Text, View } from "nsh";
import { AppNotifications } from "../../src/notifications";
import { connectionError, draft, startupFailure } from "../../src/appModel";
import { MAX_PROMPT_CHARS } from "../../src/composer";
import { palette } from "../../src/theme";
import { showToast } from "../../src/toasts";

function Probe() {
  return (
    <View testID="probe" style={{ flex: 1, backgroundColor: palette.background }}>
      <View style={{ padding: 24, gap: 8, alignItems: "flex-start" }}>
        <View
          testID="probe-connection"
          onPress={() => connectionError.set("The server is busy; try again once it settles.")}
          style={{ paddingVertical: 4 }}
        >
          <Text style={{ color: palette.foreground }}>connection error</Text>
        </View>
        <View testID="probe-connection-clear" onPress={() => connectionError.set("")} style={{ paddingVertical: 4 }}>
          <Text style={{ color: palette.foreground }}>clear connection</Text>
        </View>
        <View
          testID="probe-draft"
          onPress={() => draft.set("x".repeat(MAX_PROMPT_CHARS + 3))}
          style={{ paddingVertical: 4 }}
        >
          <Text style={{ color: palette.foreground }}>invalid draft</Text>
        </View>
        <View testID="probe-draft-clear" onPress={() => draft.set("")} style={{ paddingVertical: 4 }}>
          <Text style={{ color: palette.foreground }}>clear draft</Text>
        </View>
        <View
          testID="probe-startup"
          onPress={() => startupFailure.set({
            title: "Nexo could not start",
            message: "The local daemon did not answer.",
            details: "READINESS_TIMEOUT: the local daemon did not answer.",
          })}
          style={{ paddingVertical: 4 }}
        >
          <Text style={{ color: palette.foreground }}>startup failure</Text>
        </View>
        <View testID="probe-startup-clear" onPress={() => startupFailure.set(null)} style={{ paddingVertical: 4 }}>
          <Text style={{ color: palette.foreground }}>clear startup</Text>
        </View>
        <View
          testID="probe-timed"
          onPress={() => showToast({ kind: "success", title: "Copied", message: "The prompt is on the clipboard.", timeout: 1000 })}
          style={{ paddingVertical: 4 }}
        >
          <Text style={{ color: palette.foreground }}>one timed toast</Text>
        </View>
      </View>
      <AppNotifications />
    </View>
  );
}

mount(Probe);
