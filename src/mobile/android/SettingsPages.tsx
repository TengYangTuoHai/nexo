/**
 * Android Material 3 Settings page.
 *
 * Settings is a real navigation-stack page (not a bottom sheet) and serves as
 * the home for Machines, Appearance & language, Usage, Updates and About.
 */

import { Image, Text, View, appInfo } from "nsh";
import { t } from "nsh/i18n";
import { appLanguage, LANGUAGE_CHOICES, languageName, setAppLanguage } from "../../i18n";
import { appTextScale, setAppTextScale, TEXT_SCALE_CHOICES } from "../../textScale";
import { THEME_APPEARANCES, m3, palette, setThemeAppearance, themeAppearance, withAlpha } from "../../theme";
import { environmentSessions } from "../../environments";
import {
  cancelUpdateDownload,
  checkForUpdates,
  currentChannel,
  installUpdateNow,
  setChannel,
  updateState,
} from "../../updater";
import { updateCanCheck, updateSummary } from "../../updateSummary";
import manifest from "../../../nsh.json";
import { Icon } from "../../ui";
import {
  M3Button,
  M3Divider,
  M3InfoRow,
  M3ListItem,
  M3Page,
  M3ScrollForm,
  M3Section,
  M3SelectRow,
} from "./ui";
import serverIcon from "../../../assets/icons/server.svg";
import chartIcon from "../../../assets/icons/chart.svg";
import nexoIcon from "../../../assets/nexo-icon.png";

export function AndroidSettingsPage(props: {
  onBack: () => void;
  onOpenMachines: () => void;
  onOpenUsage: () => void;
}) {
  const machinesSummary = () => {
    const sessions = environmentSessions();
    if (sessions.length === 0) return t("mobile.machinesSheet.noMachinesYet");
    const live = sessions.filter((s) => s.status === "live").length;
    if (live === sessions.length) return t("mobile.machinesSheet.statusConnected");
    return `${live} / ${sessions.length} ${t("mobile.machinesSheet.statusConnected")}`;
  };

  const updateStateColor = () => {
    const phase = updateState().phase;
    if (phase === "failed") return m3.error;
    if (phase === "ready" || phase === "permission") return m3.primary;
    return m3.onSurfaceVariant;
  };

  const isDevelopment = () => appInfo().development;

  return (
    <M3Page
      testID="mobile-settings-page"
      title={t("settings.title")}
      onBack={props.onBack}
    >
      <M3ScrollForm>
        <M3Section title={t("mobile.machines")} footer={t("mobile.machinesSheet.machinesFooter")}>
          <M3ListItem
            testID="mobile-settings-machines"
            headline={t("mobile.machines")}
            supportingText={machinesSummary()}
            leading={
              <View
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 12,
                  backgroundColor: m3.primaryContainer,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon src={serverIcon} size={20} tint={m3.onPrimaryContainer} />
              </View>
            }
            trailing={
              <View
                style={{
                  minWidth: 28,
                  height: 28,
                  paddingHorizontal: 8,
                  borderRadius: 14,
                  backgroundColor: m3.surfaceContainerHigh,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text
                  style={{
                    color: m3.onSurfaceVariant,
                    fontSize: 13,
                    fontWeight: "600",
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {`${environmentSessions().length}`}
                </Text>
              </View>
            }
            onPress={props.onOpenMachines}
          />
        </M3Section>

        <M3Section title={t("settings.interfaceSection")}>
          <M3SelectRow
            testID="mobile-settings-theme"
            headline={t("settings.theme.row")}
            items={THEME_APPEARANCES.map((choice) => ({
              value: choice,
              title: t(`settings.theme.${choice}`),
            }))}
            value={themeAppearance()}
            onChange={(next) => {
              const match = THEME_APPEARANCES.find((choice) => choice === next);
              if (match !== undefined) setThemeAppearance(match);
            }}
          />
          <M3Divider />
          <M3SelectRow
            testID="mobile-settings-text-scale"
            headline={t("settings.textScale.row")}
            items={TEXT_SCALE_CHOICES.map((choice) => ({
              value: choice,
              title: t(`settings.textScale.${choice}`),
            }))}
            value={appTextScale()}
            onChange={(next) => {
              const match = TEXT_SCALE_CHOICES.find((choice) => choice === next);
              if (match !== undefined) setAppTextScale(match);
            }}
          />
          <M3Divider />
          <M3SelectRow
            testID="mobile-settings-language"
            headline={t("settings.language.row")}
            items={LANGUAGE_CHOICES.map((choice) => ({
              value: choice,
              title: choice === "system" ? t("settings.language.system") : (languageName(choice) ?? choice),
            }))}
            value={appLanguage()}
            onChange={(next) => {
              const match = LANGUAGE_CHOICES.find((choice) => choice === next);
              if (match !== undefined) setAppLanguage(match);
            }}
          />
        </M3Section>

        <M3Section title={t("settings.general")}>
          <M3ListItem
            testID="mobile-settings-usage"
            headline={t("usageStats.title")}
            supportingText={t("usageStats.settingsSubtitle")}
            leading={
              <View
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 12,
                  backgroundColor: m3.primaryContainer,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon src={chartIcon} size={20} tint={m3.onPrimaryContainer} />
              </View>
            }
            onPress={props.onOpenUsage}
          />
        </M3Section>

        <M3Section title={t("settings.update.section")} footer={t("settings.update.androidDescription")}>
          <View style={{ padding: 16, gap: 12 }}>
            <Text
              testID="mobile-settings-update-state"
              style={{ color: updateStateColor(), fontSize: 14, lineHeight: 20 }}
            >
              {updateSummary()}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <If when={updateState().phase === "ready"}>
                <M3Button
                  testID="mobile-settings-update-install"
                  title={t("settings.update.installApk")}
                  compact
                  onPress={() => void installUpdateNow()}
                />
              </If>
              <If when={updateState().phase === "permission"}>
                <M3Button
                  testID="mobile-settings-update-permission"
                  title={t("settings.update.permissionAction")}
                  compact
                  onPress={() => void installUpdateNow()}
                />
              </If>
              <If when={updateState().phase === "downloading"}>
                <M3Button
                  testID="mobile-settings-update-cancel"
                  title={t("settings.update.cancelDownload")}
                  variant="outlined"
                  compact
                  onPress={() => cancelUpdateDownload()}
                />
              </If>
              <If when={updateCanCheck()}>
                <M3Button
                  testID="mobile-settings-update-check"
                  title={t("settings.update.check")}
                  variant="tonal"
                  compact
                  onPress={() => void checkForUpdates()}
                />
              </If>
            </View>
          </View>
          <If when={updateState().phase !== "unavailable"}>
            <M3Divider />
            <M3SelectRow
              testID="mobile-settings-update-channel"
              headline={t("settings.update.channelTitle")}
              supportingText={t("settings.update.channelDescription")}
              items={[
                { value: "stable", title: t("settings.update.channelStable") },
                { value: "preview", title: t("settings.update.channelPreview") },
              ]}
              value={currentChannel() === "preview" ? "preview" : "stable"}
              onChange={(next) => setChannel(next === "preview" ? "preview" : "stable")}
            />
          </If>
        </M3Section>

        <M3Section title={t("settings.about")}>
          <View
            style={{
              paddingHorizontal: 16,
              paddingVertical: 14,
              flexDirection: "row",
              alignItems: "center",
              gap: 14,
            }}
          >
            <Image src={nexoIcon} style={{ width: 42, height: 42, borderRadius: 10 }} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={{ color: m3.onSurface, fontSize: 16, fontWeight: "600" }}>
                {t("app.name")}
              </Text>
              <Text style={{ color: m3.onSurfaceVariant, fontSize: 13 }}>
                {`v${manifest.version} (${manifest.build})`}
              </Text>
            </View>
            <View
              style={{
                flexShrink: 0,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: withAlpha(isDevelopment() ? palette.development : palette.release, 0.4),
                backgroundColor: withAlpha(isDevelopment() ? palette.development : palette.release, 0.14),
                paddingHorizontal: 9,
                paddingVertical: 3,
              }}
            >
              <Text
                style={{
                  color: isDevelopment() ? palette.development : palette.release,
                  fontSize: 11,
                  fontWeight: "600",
                }}
              >
                {isDevelopment() ? t("settings.development") : t("settings.release")}
              </Text>
            </View>
          </View>
          <M3Divider />
          <M3InfoRow label={t("settings.version")} value={`${manifest.version} (${manifest.build})`} mono />
          <M3Divider />
          <M3InfoRow label={t("settings.applicationId")} value={manifest.id} mono />
        </M3Section>
      </M3ScrollForm>
    </M3Page>
  );
}
