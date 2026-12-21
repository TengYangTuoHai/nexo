/**
 * Native iOS `pageSheet` for starting a new thread: pick an existing project,
 * or browse and register a folder on any connected machine.
 *
 * Keeps a single primary "Add" submit button in the sheet header on the browse
 * page (no duplicate bottom submit button).
 */

import { Text, View, signal } from "nsh";
import { Button, Input } from "nsh/base";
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
import { Icon, ProjectMark } from "../../ui";
import {
  IosBanner,
  IosButton,
  IosChoiceRow,
  IosEmptyState,
  IosForm,
  IosLabel,
  IosLinkRow,
  IosRule,
  IosSection,
  IosSheet,
  c,
} from "./ui";
import chevronRightIcon from "../../../assets/icons/chevron-right.svg";
import folderIcon from "../../../assets/icons/folder.svg";
import folderPlusIcon from "../../../assets/icons/folder-plus.svg";

type Route = "projects" | "pick-env" | "browse";

export function IosNewThreadSheet(props: { close: () => void; onDraftStarted: () => void }) {
  const route = signal<Route>("projects");
  const targetEnv = signal<string>("");
  const browsePath = signal<string>("");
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
    <IosSheet
      testID="new-thread-sheet"
      title={title()}
      left={route() === "projects" ? null : <IosButton title={t("mobile.back")} action={back} testID="new-thread-back" />}
      right={(close) =>
        route() === "browse" ? (
          <IosButton
            title={projectActionBusy() ? t("dialogs.addProject.adding") : t("common.add")}
            disabled={projectActionBusy() || browsePath().trim() === ""}
            action={() => void registerCurrentPath()}
            testID="mobile-add-project-confirm"
          />
        ) : (
          <IosButton title={t("mobile.done")} action={close} />
        )
      }
      close={props.close}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      <View style={{ flex: 1, minHeight: 0 }}>
        <If when={route() === "pick-env"}>
          <IosForm>
            <IosSection title={t("dialogs.addProject.environments")}>
              <Each of={liveEnvironments()} key={(session) => session.id}>
                {(session, index) => (
                  <View>
                    {index() === 0 ? null : <IosRule />}
                    <IosChoiceRow
                      title={session().label}
                      onPress={() => {
                        targetEnv.set(session().id);
                        route.set("browse");
                        void loadDirectory(session().id);
                      }}
                    />
                  </View>
                )}
              </Each>
            </IosSection>
          </IosForm>
        </If>

        <If when={route() === "browse"}>
          <View style={{ flex: 1, minHeight: 0 }}>
            <View style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 10, gap: 6 }}>
              <IosLabel size={12} tone="muted">
                {t("dialogs.addProject.browseTitle", { environment: environmentLabel(targetEnv()) })}
              </IosLabel>
              <Input
                testID="mobile-add-project-path"
                value={browsePath()}
                placeholder={t("dialogs.addProject.pathPlaceholder")}
                autoCorrect={false}
                autoCapitalize="none"
                onChange={(event) => browsePath.set(event.value)}
                onSubmit={() => void loadDirectory(targetEnv(), browsePath())}
                style={{
                  width: "100%",
                  minHeight: 44,
                  paddingHorizontal: 12,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: c().border,
                  backgroundColor: c().card,
                  color: c().text,
                  fontFamily: "ui-monospace",
                  fontSize: 13,
                }}
              />
            </View>
            <IosForm>
              {browseError() !== "" || projectActionError() !== "" ? (
                <IosBanner message={browseError() || projectActionError()} />
              ) : null}
              <IosSection>
                {parentOf(browsePath()) !== null ? (
                  <View>
                    <Button
                      accessibilityLabel={t("dialogs.addProject.parentFolder")}
                      onPress={() => void loadDirectory(targetEnv(), parentOf(browsePath()) ?? "")}
                      activeStyle={{ opacity: 0.5 }}
                      style={{ minHeight: 48, paddingHorizontal: 16, justifyContent: "center" }}
                    >
                      <IosLabel size={16} tone="accent">
                        {t("dialogs.addProject.parentFolder")}
                      </IosLabel>
                    </Button>
                    {entries().length > 0 ? <IosRule /> : null}
                  </View>
                ) : null}
                {browseBusy() ? (
                  <View style={{ padding: 16 }}>
                    <IosLabel size={14} tone="muted">
                      {t("dialogs.addProject.loadingFolders")}
                    </IosLabel>
                  </View>
                ) : entries().length === 0 ? (
                  <View style={{ padding: 16 }}>
                    <IosLabel size={14} tone="muted">
                      {t("dialogs.addProject.noMatchingFolders")}
                    </IosLabel>
                  </View>
                ) : (
                  <Each of={entries()} key={(name) => name}>
                    {(name, index) => (
                      <View>
                        {index() === 0 ? null : <IosRule />}
                        <Button
                          accessibilityLabel={name()}
                          onPress={() => void loadDirectory(targetEnv(), joinPath(browsePath(), name()))}
                          activeStyle={{ opacity: 0.5 }}
                          style={{ minHeight: 48, paddingHorizontal: 16, justifyContent: "center" }}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                            <Icon src={folderIcon} size={16} tint={c().muted} style={{ flexShrink: 0 }} />
                            <Text style={{ flex: 1, minWidth: 0, color: c().text, fontSize: 16, numberOfLines: 1 }}>
                              {name()}
                            </Text>
                            <Icon src={chevronRightIcon} size={14} tint={c().dim} />
                          </View>
                        </Button>
                      </View>
                    )}
                  </Each>
                )}
              </IosSection>
            </IosForm>
          </View>
        </If>

        <If when={route() === "projects"}>
          <IosForm>
            {projectActionError() !== "" ? <IosBanner message={projectActionError()} /> : null}

            {groups().length === 0 ? (
              <IosEmptyState
                icon={folderIcon}
                title={t("mobile.noProjectsYet")}
                body={t("mobile.noProjectsBody")}
              />
            ) : (
              <IosSection>
                <Each of={groups()} key={(group) => group.id}>
                  {(group, index) => {
                    const environment = () =>
                      environmentSessions().find((session) => session.id === group().representative.environmentId);
                    const ready = () => environment()?.status === "live";
                    const showEnv = () => environmentSessions().length > 1;
                    return (
                      <View>
                        {index() === 0 ? null : <IosRule />}
                        <IosLinkRow
                          testID={`new-thread-project-${group().id}`}
                          title={group().label}
                          subtitle={
                            showEnv()
                              ? `${environmentLabel(group().representative.environmentId)} · ${group().representative.path}`
                              : group().representative.path
                          }
                          disabled={projectActionBusy() || !ready()}
                          leading={<ProjectMark name={group().label} size={24} />}
                          action={() => {
                            startNewThread(group().representative.id);
                            props.onDraftStarted();
                          }}
                        />
                      </View>
                    );
                  }}
                </Each>
              </IosSection>
            )}

            {liveEnvironments().length > 0 ? (
              <Button
                testID="mobile-add-project"
                accessibilityLabel={t("sidebar.addProject")}
                disabled={projectActionBusy()}
                onPress={beginAddProject}
                activeStyle={{ opacity: 0.55 }}
                style={{
                  minHeight: 48,
                  paddingHorizontal: 16,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: c().border,
                  backgroundColor: c().card,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                  opacity: projectActionBusy() ? 0.45 : 1,
                }}
              >
                <Icon src={folderPlusIcon} size={17} tint={c().accent} />
                <Text style={{ color: c().accent, fontSize: 16, fontWeight: "600" }}>
                  {t("sidebar.addProject")}
                </Text>
              </Button>
            ) : null}
          </IosForm>
        </If>
      </View>
    </IosSheet>
  );
}
