/**
 * Mobile settings sheet: appearance, language, text size, machines shortcut and
 * build info.
 */

import { View, signal } from "nsh";
import { t } from "nsh/i18n";
import { appLanguage, LANGUAGE_CHOICES, languageName, setAppLanguage } from "../i18n";
import { appTextScale, setAppTextScale, TEXT_SCALE_CHOICES } from "../textScale";
import { setThemeAppearance, themeAppearance } from "../theme";
import { environmentSessions } from "../environments";
import manifest from "../../nsh.json";
import {
  ButtonText,
  ChoiceRow,
  Form,
  InfoRow,
  LinkRow,
  Rule,
  Section,
  Segments,
  SheetScreen,
} from "./components";

type SettingsPage = "root" | "language";

export function SettingsSheet(props: { close: () => void; onOpenMachines: () => void }) {
  const page = signal<SettingsPage>("root");
  const currentLanguageLabel = () => {
    const lang = appLanguage();
    return lang === "system" ? t("settings.language.system") : (languageName(lang) ?? lang);
  };

  return (
    <SheetScreen
      testID="mobile-settings-sheet"
      title={page() === "language" ? t("settings.language.row") : t("settings.title")}
      left={page() === "language" ? <ButtonText title={t("mobile.back")} action={() => page.set("root")} /> : null}
      right={(close) => <ButtonText title={t("mobile.done")} action={close} />}
      close={props.close}
      onBack={page() === "language" ? () => page.set("root") : undefined}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      {page() === "language" ? (
        <Form>
          <Section title={t("settings.language.section")} footer={t("settings.language.description")}>
            <Each of={LANGUAGE_CHOICES} key={(choice) => choice}>
              {(choice, index) => (
                <View>
                  {index() === 0 ? null : <Rule />}
                  <ChoiceRow
                    testID={`mobile-language-${choice()}`}
                    title={choice() === "system" ? t("settings.language.system") : (languageName(choice()) ?? choice())}
                    selected={appLanguage() === choice()}
                    onPress={() => {
                      setAppLanguage(choice());
                      page.set("root");
                    }}
                  />
                </View>
              )}
            </Each>
          </Section>
        </Form>
      ) : (
        <Form>
          <Section title={t("settings.appearance")} footer={t("settings.theme.description")}>
            <View style={{ padding: 10 }}>
              <Segments
                options={[
                  [t("settings.theme.system"), "system"],
                  [t("settings.theme.light"), "light"],
                  [t("settings.theme.dark"), "dark"],
                ] as const}
                value={themeAppearance()}
                change={(next) => setThemeAppearance(next)}
              />
            </View>
          </Section>

          <Section title={t("settings.textScale.row")} footer={t("settings.textScale.description")}>
            <View style={{ padding: 10 }}>
              <Segments
                options={TEXT_SCALE_CHOICES.map((choice) => [t(`settings.textScale.${choice}`), choice] as const)}
                value={appTextScale()}
                change={(next) => setAppTextScale(next)}
              />
            </View>
          </Section>

          <Section title={t("settings.general")}>
            <LinkRow
              testID="mobile-settings-language"
              title={t("settings.language.row")}
              value={currentLanguageLabel()}
              action={() => page.set("language")}
            />
            <Rule />
            <LinkRow
              testID="mobile-settings-machines"
              title={t("mobile.machines")}
              value={`${environmentSessions().length}`}
              action={() => {
                props.close();
                props.onOpenMachines();
              }}
            />
          </Section>

          <Section title={t("settings.about")}>
            <InfoRow title={t("settings.version")} value={`${manifest.version} (${manifest.build})`} mono />
            <Rule />
            <InfoRow title={t("settings.applicationId")} value={manifest.id} mono />
          </Section>
        </Form>
      )}
    </SheetScreen>
  );
}
