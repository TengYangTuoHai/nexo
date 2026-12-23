/**
 * Native iOS / iPadOS Settings & Language navigation-stack pages.
 *
 * Follows UIKit Settings inset-grouped conventions, with Machines & SSH keys
 * housed at the top entry of Settings rather than cluttering the main bar.
 */

import { View } from "nsh";
import { t } from "nsh/i18n";
import { appLanguage, LANGUAGE_CHOICES, languageName, setAppLanguage } from "../../i18n";
import { appTextScale, setAppTextScale, TEXT_SCALE_CHOICES } from "../../textScale";
import { palette, setThemeAppearance, themeAppearance } from "../../theme";
import { environmentSessions } from "../../environments";
import manifest from "../../../nsh.json";
import { Icon } from "../../ui";
import {
  IosChoiceRow,
  IosForm,
  IosInfoRow,
  IosLinkRow,
  IosPage,
  IosRule,
  IosSection,
  IosSegments,
  c,
} from "./ui";
import serverIcon from "../../../assets/icons/server.svg";
import chartIcon from "../../../assets/icons/chart.svg";

export function IosSettingsPage(props: {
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

  return (
    <IosPage
      testID="mobile-settings-page"
      title={t("settings.title")}
      large={true}
      backTitle={t("settings.title")}
    >
      <IosForm>
        <IosSection title={t("mobile.machines")} footer={t("mobile.machinesSheet.machinesFooter")}>
          <IosLinkRow
            testID="mobile-settings-machines"
            title={t("mobile.machines")}
            subtitle={machinesSummary()}
            value={`${environmentSessions().length}`}
            leading={
              <View
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 7,
                  backgroundColor: c().accent,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon src={serverIcon} size={16} tint={palette.onData} />
              </View>
            }
            action={props.onOpenMachines}
          />
        </IosSection>

        <IosSection title={t("settings.appearance")} footer={t("settings.theme.description")}>
          <View style={{ padding: 10 }}>
            <IosSegments
              options={[
                [t("settings.theme.system"), "system"],
                [t("settings.theme.light"), "light"],
                [t("settings.theme.dark"), "dark"],
              ] as const}
              value={themeAppearance()}
              change={(next) => setThemeAppearance(next)}
            />
          </View>
        </IosSection>

        <IosSection title={t("settings.textScale.row")} footer={t("settings.textScale.description")}>
          <View style={{ padding: 10 }}>
            <IosSegments
              options={TEXT_SCALE_CHOICES.map((choice) => [t(`settings.textScale.${choice}`), choice] as const)}
              value={appTextScale()}
              change={(next) => setAppTextScale(next)}
            />
          </View>
        </IosSection>

        <IosSection title={t("settings.general")}>
          <IosLinkRow
            testID="mobile-settings-usage"
            title={t("usageStats.title")}
            subtitle={t("usageStats.settingsSubtitle")}
            leading={
              <View
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 7,
                  backgroundColor: c().accent,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon src={chartIcon} size={16} tint={palette.onData} />
              </View>
            }
            action={props.onOpenUsage}
          />
          <IosRule />
          <IosLinkRow
            testID="mobile-settings-language"
            title={t("settings.language.row")}
            value={currentLanguageLabel()}
            action={props.onOpenLanguage}
          />
        </IosSection>

        <IosSection title={t("settings.about")}>
          <IosInfoRow title={t("settings.version")} value={`${manifest.version} (${manifest.build})`} mono />
          <IosRule />
          <IosInfoRow title={t("settings.applicationId")} value={manifest.id} mono />
        </IosSection>
      </IosForm>
    </IosPage>
  );
}

export function IosLanguagePage(props: { onBack: () => void }) {
  return (
    <IosPage
      testID="mobile-language-page"
      title={t("settings.language.row")}
    >
      <IosForm>
        <IosSection title={t("settings.language.section")} footer={t("settings.language.description")}>
          <Each of={LANGUAGE_CHOICES} key={(choice) => choice}>
            {(choice, index) => (
              <View>
                {index() === 0 ? null : <IosRule />}
                <IosChoiceRow
                  testID={`mobile-language-${choice()}`}
                  title={choice() === "system" ? t("settings.language.system") : (languageName(choice()) ?? choice())}
                  selected={appLanguage() === choice()}
                  onPress={() => {
                    setAppLanguage(choice());
                    props.onBack();
                  }}
                />
              </View>
            )}
          </Each>
        </IosSection>
      </IosForm>
    </IosPage>
  );
}
