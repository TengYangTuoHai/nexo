/**
 * Native iOS / iPadOS Settings navigation-stack page.
 *
 * Follows UIKit Settings inset-grouped conventions with compact dropdown rows
 * matching desktop Settings, and Machines & SSH keys housed at the top entry.
 */

import { appInfo, Image, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { appLanguage, LANGUAGE_CHOICES, languageName, setAppLanguage } from "../../i18n";
import { appTextScale, setAppTextScale, TEXT_SCALE_CHOICES } from "../../textScale";
import {
  THEME_APPEARANCES,
  palette,
  setThemeAppearance,
  themeAppearance,
  withAlpha,
} from "../../theme";
import { environmentSessions } from "../../environments";
import manifest from "../../../nsh.json";
import nexoIcon from "../../../assets/nexo-icon.png";
import { Icon } from "../../ui";
import {
  IosForm,
  IosInfoRow,
  IosLabel,
  IosLinkRow,
  IosPage,
  IosRule,
  IosSection,
  IosSelectRow,
  c,
} from "./ui";
import serverIcon from "../../../assets/icons/server.svg";
import chartIcon from "../../../assets/icons/chart.svg";

export function IosSettingsPage(props: {
  onOpenMachines: () => void;
  onOpenUsage: () => void;
}) {
  const build = appInfo();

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
                  width: 28,
                  height: 28,
                  borderRadius: 7,
                  backgroundColor: c().accentTint,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon src={serverIcon} size={16} tint={c().accent} />
              </View>
            }
            action={props.onOpenMachines}
          />
        </IosSection>

        <IosSection title={t("settings.interfaceSection")}>
          <IosSelectRow
            testID="mobile-settings-theme"
            title={t("settings.theme.row")}
            value={themeAppearance()}
            items={THEME_APPEARANCES.map((o) => ({ value: o, title: t(`settings.theme.${o}`) }))}
            onChange={(next) => {
              if (next === "system" || next === "light" || next === "dark") {
                setThemeAppearance(next);
              }
            }}
          />
          <IosRule />
          <IosSelectRow
            testID="mobile-settings-text-scale"
            title={t("settings.textScale.row")}
            value={appTextScale()}
            items={TEXT_SCALE_CHOICES.map((choice) => ({
              value: choice,
              title: t(`settings.textScale.${choice}`),
            }))}
            onChange={(next) => {
              if (next === "system" || next === "small" || next === "default" || next === "large") {
                setAppTextScale(next);
              }
            }}
          />
          <IosRule />
          <IosSelectRow
            testID="mobile-settings-language"
            title={t("settings.language.row")}
            value={appLanguage()}
            items={LANGUAGE_CHOICES.map((choice) => ({
              value: choice,
              title: choice === "system" ? t("settings.language.system") : (languageName(choice) ?? choice),
            }))}
            onChange={(next) => {
              if (next === "system" || next === "en" || next === "zh" || next === "ja") {
                setAppLanguage(next);
              }
            }}
          />
        </IosSection>

        <IosSection title={t("settings.general")}>
          <IosLinkRow
            testID="mobile-settings-usage"
            title={t("usageStats.title")}
            subtitle={t("usageStats.settingsSubtitle")}
            leading={
              <View
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 7,
                  backgroundColor: c().accentTint,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon src={chartIcon} size={16} tint={c().accent} />
              </View>
            }
            action={props.onOpenUsage}
          />
        </IosSection>

        <IosSection title={t("settings.about")}>
          <View
            style={{
              paddingHorizontal: 16,
              paddingVertical: 14,
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
            }}
          >
            <Image src={nexoIcon} style={{ width: 42, height: 42, borderRadius: 10 }} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <IosLabel size={17} weight={600} lines={1}>
                {t("app.name")}
              </IosLabel>
              <IosLabel size={13} tone="muted" lines={1}>
                {`v${manifest.version} (${manifest.build})`}
              </IosLabel>
            </View>
            <View
              style={{
                flexShrink: 0,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: withAlpha(build.development ? palette.development : palette.release, 0.4),
                backgroundColor: withAlpha(build.development ? palette.development : palette.release, 0.14),
                paddingHorizontal: 9,
                paddingVertical: 3,
              }}
            >
              <Text
                style={{
                  fontFamily: "system-ui",
                  fontSize: 11,
                  fontWeight: "600",
                  color: build.development ? palette.development : palette.release,
                }}
              >
                {build.development ? t("settings.development") : t("settings.release")}
              </Text>
            </View>
          </View>
          <IosRule />
          <IosInfoRow title={t("settings.version")} value={`${manifest.version} (${manifest.build})`} mono />
          <IosRule />
          <IosInfoRow title={t("settings.applicationId")} value={manifest.id} mono />
        </IosSection>
      </IosForm>
    </IosPage>
  );
}
