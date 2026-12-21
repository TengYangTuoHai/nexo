/**
 * Android Material 3 New Thread bottom sheet: choose an existing project or
 * browse & register a folder on a connected machine.
 */

import { Text, View, signal } from "nsh";
import { t } from "nsh/i18n";
import { commandsForEnvironment, environmentSessions } from "../../environments";
import { activeThreadId } from "../../threads";
import {
  environmentLabel,
  projectActionBusy,
  projectActionError,
  projectGroups,
  registerSidebarProject,
  startNewThread,
} from "../../appModel";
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

type Route = "projects" | "pick-env" | "browse";

export function AndroidNewThreadSheet(props: { close: () => void; onDraftStarted: () => void }) {
  const route = signal<Route>("projects");
  const targetEnv = signal("");
  const browsePath = signal("");
  const entries = signal<string[]>([]);
  const browseBusy = signal(false);
  const browseError = signal("");

  const liveEnvironments = () => environmentSessions().filter((session) => session.status === "live");
  const groups = () => projectGroups();

  const parentOf = (path: string): string | null => {
    const trimmed = path.replace(/\/+$/, "");
    if (trimmed === "" || trimmed === "/") return null;
    const slash = trimmed.lastIndexOf("/");
    if (slash <= 0) return "/";
    return trimmed.slice(0, slash);
  };

  const joinPath = (dir: string, name: string): string => {
    if (dir === "" || dir === "/") return `/${name}`;
    return `${dir.replace(/\/+$/, "")}/${name}`;
  };

  const loadDirectory = async (envId: string, path = "") => {
    const daemon = commandsForEnvironment(envId);
    if (daemon === null) {
      browseError.set(t("environment.isDisconnected"));
      return;
    }
    browseBusy.set(true);
    browseError.set("");
    try {
      const answer = await daemon.browseProjects(path);
      browsePath.set(answer.path);
      entries.set(answer.entries);
    } catch (error: unknown) {
      browseError.set(error instanceof Error ? error.message : String(error));
    } finally {
      browseBusy.set(false);
    }
  };

  const beginAddProject = () => {
    const live = liveEnvironments();
    if (live.length === 0) return;
    if (live.length === 1) {
      targetEnv.set(live[0].id);
      route.set("browse");
      void loadDirectory(live[0].id);
      return;
    }
    route.set("pick-env");
  };

  const registerCurrentPath = async () => {
    const envId = targetEnv();
    const path = browsePath().trim();
    if (envId === "" || path === "") return;
    await registerSidebarProject(envId, path);
    if (projectActionError() === "") {
      if (activeThreadId() === null) props.onDraftStarted();
      else props.close();
    }
  };

  const back = () => {
    if (route() === "browse") {
      if (liveEnvironments().length > 1) route.set("pick-env");
      else route.set("projects");
      return;
    }
    route.set("projects");
  };

  const title = () => {
    if (route() === "pick-env") return t("dialogs.addProject.environments");
    if (route() === "browse") return t("dialogs.addProject.title");
    return t("sidebar.newThread");
  };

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
                    onPress={() => {
                      targetEnv.set(session().id);
                      route.set("browse");
                      void loadDirectory(session().id);
                    }}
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
                  const environment = () =>
                    environmentSessions().find((session) => session.id === group().representative.environmentId);
                  const ready = () => environment()?.status === "live";
                  const showEnv = () => environmentSessions().length > 1;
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
                        disabled={projectActionBusy() || !ready()}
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
