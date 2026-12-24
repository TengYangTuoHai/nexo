/**
 * Android Material 3 New Thread bottom sheet: choose an existing project or
 * browse & register a folder on a connected machine.
 */

import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  environmentLabel,
  projectActionBusy,
  projectActionError,
  startNewThread,
} from "../../appModel";
import { createNewThreadBrowse, joinPath, parentOf } from "../shared/newThreadBrowse";
import { projectMark } from "../../projectIdentity";
import { m3 } from "../../theme";
import { Icon } from "../../ui";
import {
  M3Banner,
  M3Button,
  M3ChoiceItem,
  M3Divider,
  M3EmptyState,
  M3ListItem,
  M3ScrollForm,
  M3Section,
  M3Sheet,
  M3Text,
  M3TextField,
} from "./ui";
import folderIcon from "../../../assets/icons/folder.svg";
import folderPlusIcon from "../../../assets/icons/folder-plus.svg";

export function AndroidNewThreadSheet(props: { close: () => void; onDraftStarted: () => void }) {
  const {
    route,
    targetEnv,
    browsePath,
    entries,
    browseBusy,
    browseError,
    liveEnvironments,
    groups,
    loadDirectory,
    selectEnvironment,
    beginAddProject,
    registerCurrentPath,
    back,
    title,
  } = createNewThreadBrowse(props);

  return (
    <M3Sheet
      testID="new-thread-sheet"
      title={title()}
      onBack={route() === "projects" ? undefined : back}
      close={props.close}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      <View style={{ flex: 1, minHeight: 0 }}>
        {route() === "pick-env" ? (
        <M3ScrollForm>
          <M3Section title={t("dialogs.addProject.environments")}>
            <Each of={liveEnvironments()} key={(session) => session.id}>
              {(session, index) => (
                <View>
                  {index() === 0 ? null : <M3Divider />}
                  <M3ChoiceItem
                    headline={session().label}
                    onPress={() => selectEnvironment(session().id)}
                  />
                </View>
              )}
            </Each>
          </M3Section>
        </M3ScrollForm>
      ) : route() === "browse" ? (
        <M3ScrollForm>
          {browseError() !== "" || projectActionError() !== "" ? (
            <M3Banner tone="error" message={browseError() || projectActionError()} />
          ) : null}

          <M3Section title={t("dialogs.addProject.browseTitle", { environment: environmentLabel(targetEnv()) })}>
            <View style={{ padding: 16 }}>
              <M3TextField
                testID="mobile-add-project-path"
                label={t("dialogs.addProject.pathPlaceholder")}
                placeholder={t("dialogs.addProject.pathPlaceholder")}
                value={browsePath()}
                onChange={browsePath.set}
                onSubmit={() => void loadDirectory(targetEnv(), browsePath())}
                mono
              />
            </View>
          </M3Section>

          <M3Section>
            {parentOf(browsePath()) !== null ? (
              <View>
                <M3ListItem
                  headline={t("dialogs.addProject.parentFolder")}
                  leading={<Icon src={folderIcon} size={20} tint={m3.primary} />}
                  onPress={() => void loadDirectory(targetEnv(), parentOf(browsePath()) ?? "")}
                />
                {entries().length > 0 ? <M3Divider /> : null}
              </View>
            ) : null}
            {browseBusy() ? (
              <View style={{ padding: 16 }}>
                <M3Text color={m3.onSurfaceVariant}>{t("dialogs.addProject.loadingFolders")}</M3Text>
              </View>
            ) : entries().length === 0 ? (
              <View style={{ padding: 16 }}>
                <M3Text color={m3.onSurfaceVariant}>{t("dialogs.addProject.noMatchingFolders")}</M3Text>
              </View>
            ) : (
              <Each of={entries()} key={(name) => name}>
                {(name, index) => (
                  <View>
                    {index() === 0 ? null : <M3Divider />}
                    <M3ListItem
                      headline={name()}
                      leading={<Icon src={folderIcon} size={20} tint={m3.onSurfaceVariant} />}
                      onPress={() => void loadDirectory(targetEnv(), joinPath(browsePath(), name()))}
                    />
                  </View>
                )}
              </Each>
            )}
          </M3Section>

          <M3Button
            testID="mobile-add-project-confirm"
            title={projectActionBusy() ? t("dialogs.addProject.adding") : t("dialogs.addProject.submit")}
            variant="filled"
            fullWidth
            disabled={projectActionBusy() || browsePath().trim() === ""}
            onPress={() => void registerCurrentPath()}
          />
        </M3ScrollForm>
      ) : (
        <M3ScrollForm>
          {projectActionError() !== "" ? <M3Banner tone="error" message={projectActionError()} /> : null}

          {groups().length === 0 ? (
            <M3EmptyState
              icon={folderIcon}
              title={t("mobile.noProjectsYet")}
              body={t("mobile.noProjectsBody")}
            />
          ) : (
            <M3Section>
              <Each of={groups()} key={(group) => group.id}>
                {(group, index) => {
                  const mark = () => projectMark(group().label);
                  const showEnv = () => liveEnvironments().length > 1;
                  return (
                    <View>
                      {index() === 0 ? null : <M3Divider />}
                      <M3ListItem
                        testID={`new-thread-project-${group().id}`}
                        headline={group().label}
                        supportingText={
                          showEnv()
                            ? `${environmentLabel(group().representative.environmentId)} · ${group().representative.path}`
                            : group().representative.path
                        }
                        disabled={projectActionBusy()}
                        leading={
                          <View
                            style={{
                              width: 40,
                              height: 40,
                              borderRadius: 12,
                              alignItems: "center",
                              justifyContent: "center",
                              backgroundColor: mark().tint,
                            }}
                          >
                            <Text
                              style={{
                                color: mark().color,
                                fontSize: 13,
                                fontWeight: "700",
                                fontFamily: "ui-monospace",
                              }}
                            >
                              {mark().monogram}
                            </Text>
                          </View>
                        }
                        onPress={() => {
                          startNewThread(group().representative.id);
                          props.onDraftStarted();
                        }}
                      />
                    </View>
                  );
                }}
              </Each>
            </M3Section>
          )}

          {liveEnvironments().length > 0 ? (
            <M3Button
              testID="mobile-add-project"
              title={t("sidebar.addProject")}
              icon={folderPlusIcon}
              variant="tonal"
              fullWidth
              disabled={projectActionBusy()}
              onPress={beginAddProject}
            />
          ) : null}
        </M3ScrollForm>
      )}
      </View>
    </M3Sheet>
  );
}
