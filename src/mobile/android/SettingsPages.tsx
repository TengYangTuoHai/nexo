/**
 * Android Material 3 Settings & Language pages.
 *
 * Settings is a real navigation-stack page (not a bottom sheet) and serves as
 * the home for Machines, Appearance, Text scale, Language and About.
 */

import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import { appLanguage, LANGUAGE_CHOICES, languageName, setAppLanguage } from "../../i18n";
import { appTextScale, setAppTextScale, TEXT_SCALE_CHOICES } from "../../textScale";
import { m3, setThemeAppearance, themeAppearance } from "../../theme";
import { environmentSessions } from "../../environments";
import {
  cancelUpdateDownload,
  checkForUpdates,
  currentChannel,
  installUpdateNow,
  openAndroidInstallSettings,
  setChannel,
  updateState,
} from "../../updater";
import { updateCanCheck, updateSummary } from "../../updateSummary";
import manifest from "../../../nsh.json";
import { Icon } from "../../ui";
import {
  M3Button,
  M3ChoiceItem,
  M3Divider,
  M3InfoRow,
  M3ListItem,
  M3Page,
  M3ScrollForm,
  M3Section,
  M3SegmentedButton,
} from "./ui";
import serverIcon from "../../../assets/icons/server.svg";
import chartIcon from "../../../assets/icons/chart.svg";

export function AndroidSettingsPage(props: {
  onBack: () => void;
  onOpenMachines: () => void;
  onOpenLanguage: () => void;
  onOpenUsage: () => void;
}) {
  const currentLanguageLabel = () => {
    const lang = appLanguage();
    return lang === "system" ? t("settings.language.system") : (languageName(lang) ?? lang);
  };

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

        <M3Section title={t("settings.appearance")} footer={t("settings.theme.description")}>
          <View style={{ padding: 14 }}>
            <M3SegmentedButton
              options={[
                [t("settings.theme.system"), "system"],
                [t("settings.theme.light"), "light"],
                [t("settings.theme.dark"), "dark"],
              ] as const}
              value={themeAppearance()}
              onChange={(next) => setThemeAppearance(next)}
            />
          </View>
        </M3Section>

        <M3Section title={t("settings.textScale.row")} footer={t("settings.textScale.description")}>
          <View style={{ padding: 14 }}>
            <M3SegmentedButton
              options={TEXT_SCALE_CHOICES.map((choice) => [t(`settings.textScale.${choice}`), choice] as const)}
              value={appTextScale()}
              onChange={(next) => setAppTextScale(next)}
            />
          </View>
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
          <M3Divider />
          <M3ListItem
            testID="mobile-settings-language"
            headline={t("settings.language.row")}
            supportingText={currentLanguageLabel()}
            onPress={props.onOpenLanguage}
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
                  onPress={() => openAndroidInstallSettings()}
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
            <View style={{ padding: 14, gap: 10 }}>
              <Text style={{ color: m3.onSurface, fontSize: 15, fontWeight: "500" }}>
                {t("settings.update.channelRow")}
              </Text>
              <M3SegmentedButton
                options={[
                  [t("settings.update.channelStable"), "stable"],
                  [t("settings.update.channelPreview"), "preview"],
                ] as const}
                value={currentChannel() === "preview" ? "preview" : "stable"}
                onChange={(next) => setChannel(next)}
              />
              <Text style={{ color: m3.onSurfaceVariant, fontSize: 12, lineHeight: 17 }}>
                {t("settings.update.channelDescription")}
              </Text>
            </View>
          </If>
        </M3Section>

        <M3Section title={t("settings.about")}>
          <M3InfoRow label={t("settings.version")} value={`${manifest.version} (${manifest.build})`} mono />
          <M3Divider />
          <M3InfoRow label={t("settings.applicationId")} value={manifest.id} mono />
        </M3Section>
      </M3ScrollForm>
    </M3Page>
  );
}

export function AndroidLanguagePage(props: { onBack: () => void }) {
  return (
    <M3Page
      testID="mobile-language-page"
      title={t("settings.language.row")}
      onBack={props.onBack}
    >
      <M3ScrollForm>
        <M3Section title={t("settings.language.section")} footer={t("settings.language.description")}>
          <Each of={LANGUAGE_CHOICES} key={(choice) => choice}>
            {(choice, index) => (
              <View>
                {index() === 0 ? null : <M3Divider />}
                <M3ChoiceItem
                  testID={`mobile-language-${choice()}`}
                  headline={choice() === "system" ? t("settings.language.system") : (languageName(choice()) ?? choice())}
                  selected={appLanguage() === choice()}
                  onPress={() => {
                    setAppLanguage(choice());
                    props.onBack();
                  }}
                />
              </View>
            )}
          </Each>
        </M3Section>
      </M3ScrollForm>
    </M3Page>
  );
}
