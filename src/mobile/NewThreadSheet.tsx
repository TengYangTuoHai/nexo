/**
 * Starting a thread from the phone: pick an existing project, or browse and
 * register a new folder on any connected machine.
 */

import { View, Text, Scroll, signal } from "nsh";
import { Button, Input } from "nsh/base";
import { t } from "nsh/i18n";
import { commandsForEnvironment, environmentSessions } from "../environments";
import { activeThreadId } from "../threads";
import {
  environmentLabel,
  projectActionBusy,
  projectActionError,
  projectGroups,
  registerSidebarProject,
  startNewThread,
} from "../appModel";
import { projectMark } from "../projectIdentity";
import { palette } from "../theme";
import { Icon } from "../ui";
import { ButtonText, ChoiceRow, Form, Label, Rule, Section, SheetScreen, c } from "./components";
import chevronRightIcon from "../../assets/icons/chevron-right.svg";
import folderIcon from "../../assets/icons/folder.svg";
import folderPlusIcon from "../../assets/icons/folder-plus.svg";

type Route = "projects" | "pick-env" | "browse";

export function NewThreadSheet(props: { close: () => void; onDraftStarted: () => void }) {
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
    <SheetScreen
      testID="new-thread-sheet"
      title={title()}
      left={route() === "projects" ? null : <ButtonText title={t("mobile.back")} action={back} testID="new-thread-back" />}
      right={(close) =>
        route() === "browse" ? (
          <ButtonText
            title={t("common.add")}
            disabled={projectActionBusy() || browsePath().trim() === ""}
            action={() => void registerCurrentPath()}
            testID="mobile-add-project-confirm"
          />
        ) : (
          <ButtonText title={t("mobile.done")} action={close} />
        )
      }
      close={props.close}
      onBack={route() === "projects" ? undefined : back}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      {route() === "pick-env" ? (
        <Form>
          <Section title={t("dialogs.addProject.environments")}>
            <Each of={liveEnvironments()} key={(session) => session.id}>
              {(session, index) => (
                <View>
                  {index() === 0 ? null : <Rule />}
                  <ChoiceRow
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
          </Section>
        </Form>
      ) : route() === "browse" ? (
        <View style={{ flex: 1, minHeight: 0 }}>
          <View style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 10, gap: 8 }}>
            <Label size={12} tone="muted">
              {t("dialogs.addProject.browseTitle", { environment: environmentLabel(targetEnv()) })}
            </Label>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Input
                testID="mobile-add-project-path"
                value={browsePath()}
                placeholder={t("dialogs.addProject.pathPlaceholder")}
                autoCorrect={false}
                autoCapitalize="none"
                onChange={(event) => browsePath.set(event.value)}
                onSubmit={() => void loadDirectory(targetEnv(), browsePath())}
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 40,
                  paddingHorizontal: 12,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: c().border,
                  backgroundColor: c().card,
                  color: c().text,
                  fontFamily: "ui-monospace",
                  fontSize: 13,
                }}
              />
            </View>
          </View>
          <Form>
            {browseError() !== "" || projectActionError() !== "" ? (
              <View style={{ paddingHorizontal: 16 }}>
                <Label size={13} tone="failed" lines={4}>
                  {browseError() || projectActionError()}
                </Label>
              </View>
            ) : null}
            <Section>
              {parentOf(browsePath()) !== null ? (
                <View>
                  <Button
                    accessibilityLabel={t("dialogs.addProject.parentFolder")}
                    onPress={() => void loadDirectory(targetEnv(), parentOf(browsePath()) ?? "")}
                    activeStyle={{ opacity: 0.5 }}
                    style={{ minHeight: 46, paddingHorizontal: 16, justifyContent: "center" }}
                  >
                    <Label size={15} tone="accent">{t("dialogs.addProject.parentFolder")}</Label>
                  </Button>
                  {entries().length > 0 ? <Rule /> : null}
                </View>
              ) : null}
              {browseBusy() ? (
                <View style={{ padding: 16 }}>
                  <Label size={14} tone="muted">{t("dialogs.addProject.loadingFolders")}</Label>
                </View>
              ) : entries().length === 0 ? (
                <View style={{ padding: 16 }}>
                  <Label size={14} tone="muted">{t("dialogs.addProject.noMatchingFolders")}</Label>
                </View>
              ) : (
                <Each of={entries()} key={(name) => name}>
                  {(name, index) => (
                    <View>
                      {index() === 0 ? null : <Rule />}
                      <Button
                        accessibilityLabel={name()}
                        onPress={() => void loadDirectory(targetEnv(), joinPath(browsePath(), name()))}
                        activeStyle={{ opacity: 0.5 }}
                        style={{ minHeight: 48, paddingHorizontal: 16, justifyContent: "center" }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                          <Icon src={folderIcon} size={16} tint={c().muted} style={{ flexShrink: 0 }} />
                          <Text style={{ flex: 1, minWidth: 0, color: c().text, fontSize: 15, numberOfLines: 1 }}>
                            {name()}
                          </Text>
                          <Icon src={chevronRightIcon} size={15} tint={c().dim} />
                        </View>
                      </Button>
                    </View>
                  )}
                </Each>
              )}
            </Section>
            <View style={{ paddingHorizontal: 16 }}>
              <ButtonText
                title={projectActionBusy() ? t("dialogs.addProject.adding") : t("dialogs.addProject.submit")}
                primary
                disabled={projectActionBusy() || browsePath().trim() === ""}
                action={() => void registerCurrentPath()}
              />
            </View>
          </Form>
        </View>
      ) : (
        <Scroll style={{ flex: 1, minHeight: 0 }}>
          <View style={{ padding: 16, gap: 12 }}>
            {groups().length === 0 ? (
              <View style={{ paddingTop: 24, gap: 8 }}>
                <Text style={{ color: c().text, fontSize: 17, fontWeight: "500" }}>{t("mobile.noProjectsYet")}</Text>
                <Text style={{ color: c().muted, fontSize: 13, lineHeight: 19 }}>
                  {t("mobile.noProjectsBody")}
                </Text>
              </View>
            ) : null}
            <Each of={groups()} key={(group) => group.id}>
              {(group) => {
                const mark = () => projectMark(group().label);
                const environment = () => environmentSessions().find((session) => session.id === group().representative.environmentId);
                const ready = () => environment()?.status === "live";
                const showEnv = () => environmentSessions().length > 1;
                return (
                  <Button
                    testID={`new-thread-project-${group().id}`}
                    accessibilityLabel={group().label}
                    disabled={projectActionBusy() || !ready()}
                    onPress={() => {
                      startNewThread(group().representative.id);
                      props.onDraftStarted();
                    }}
                    activeStyle={{ opacity: 0.5 }}
                    style={{
                      width: "100%",
                      minHeight: 58,
                      paddingHorizontal: 14,
                      justifyContent: "center",
                      borderRadius: 14,
                      borderWidth: 1,
                      borderColor: c().border,
                      backgroundColor: c().card,
                      opacity: projectActionBusy() || !ready() ? 0.5 : 1,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, width: "100%" }}>
                      <View style={{ width: 30, height: 30, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: mark().tint }}>
                        <Text style={{ color: mark().color, fontSize: 12, fontWeight: "700", fontFamily: "ui-monospace" }}>{mark().monogram}</Text>
                      </View>
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text style={{ color: c().text, fontSize: 16, fontWeight: "500", numberOfLines: 1 }}>{group().label}</Text>
                        <Text style={{ color: c().muted, fontSize: 12, numberOfLines: 1 }}>
                          {showEnv()
                            ? `${environmentLabel(group().representative.environmentId)} · ${group().representative.path}`
                            : group().representative.path}
                        </Text>
                      </View>
                      <Icon src={chevronRightIcon} size={15} tint={c().dim} />
                    </View>
                  </Button>
                );
              }}
            </Each>
            {liveEnvironments().length > 0 ? (
              <Button
                testID="mobile-add-project"
                accessibilityLabel={t("sidebar.addProject")}
                disabled={projectActionBusy()}
                onPress={beginAddProject}
                activeStyle={{ opacity: 0.5 }}
                style={{
                  minHeight: 48,
                  paddingHorizontal: 14,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: c().border,
                  backgroundColor: palette.muted,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                }}
              >
                <Icon src={folderPlusIcon} size={16} tint={c().accent} />
                <Text style={{ color: c().accent, fontSize: 15, fontWeight: "500" }}>
                  {t("sidebar.addProject")}
                </Text>
              </Button>
            ) : null}
            {projectActionError() !== "" ? (
              <Text style={{ color: c().failed, fontSize: 13 }}>{projectActionError()}</Text>
            ) : null}
          </View>
        </Scroll>
      )}
    </SheetScreen>
  );
}
