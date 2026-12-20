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
import manifest from "../../../nsh.json";
import { Icon } from "../../ui";
import {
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

export function AndroidSettingsPage(props: {
  onBack: () => void;
  onOpenMachines: () => void;
  onOpenLanguage: () => void;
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
            testID="mobile-settings-language"
            headline={t("settings.language.row")}
            supportingText={currentLanguageLabel()}
            onPress={props.onOpenLanguage}
          />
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
