/**
 * Mobile project filter sheet for narrowing the thread list to one or more
 * projects.
 */

import { View } from "nsh";
import { t } from "nsh/i18n";
import {
  environmentLabel,
  projectGroups,
  projectScope,
  selectSidebarProject,
  selectedGroups,
} from "../appModel";
import { ButtonText, ChoiceRow, Form, Rule, Section, SheetScreen } from "./components";

export function ProjectFilterSheet(props: { close: () => void }) {
  const chosenIds = () => selectedGroups().map((group) => group.id);
  return (
    <SheetScreen
      testID="project-filter-sheet"
      title={t("dialogs.projectPanel.filter")}
      right={(close) => <ButtonText title={t("mobile.done")} action={close} />}
      close={props.close}
      detents={["medium", "large"]}
      defaultDetent="medium"
    >
      <Form>
        <Section>
          <ChoiceRow
            testID="project-filter-all"
            title={t("dialogs.projectPanel.all")}
            selected={projectScope().length === 0}
            onPress={() => {
              projectScope.set([]);
              props.close();
            }}
          />
          <Each of={projectGroups()} key={(group) => group.id}>
            {(group) => (
              <View>
                <Rule />
                <ChoiceRow
                  testID={`project-filter-${group().id}`}
                  title={group().label}
                  detail={environmentLabel(group().representative.environmentId)}
                  selected={chosenIds().includes(group().id)}
                  onPress={() => {
                    selectSidebarProject(group().id, false);
                    props.close();
                  }}
                />
              </View>
            )}
          </Each>
        </Section>
      </Form>
    </SheetScreen>
  );
}
