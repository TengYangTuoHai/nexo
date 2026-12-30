/** Shared directory-browser and add-project state machine for the iOS and
 * Android New Thread sheets. */

import { signal } from "nsh";
import { t } from "nsh/i18n";
import { commandsForEnvironment } from "../../environments";
import { activeThreadId } from "../../threads";
import { projectActionError, registerSidebarProject } from "../../appModel";
import { mobileLiveSessions, mobileProjectGroups } from "../connected";

export type NewThreadRoute = "projects" | "pick-env" | "browse";

export function parentOf(path: string): string | null {
  const trimmed = path.replace(/\/+$/, "");
  if (trimmed === "" || trimmed === "/") return null;
  const slash = trimmed.lastIndexOf("/");
  if (slash <= 0) return "/";
  return trimmed.slice(0, slash);
}

export function joinPath(dir: string, name: string): string {
  if (dir === "" || dir === "/") return `/${name}`;
  return `${dir.replace(/\/+$/, "")}/${name}`;
}

export function createNewThreadBrowse(props: {
  close: () => void;
  onDraftStarted: () => void;
}) {
  const route = signal<NewThreadRoute>("projects");
  const targetEnv = signal("");
  const browsePath = signal("");
  const entries = signal<string[]>([]);
  const browseBusy = signal(false);
  const browseError = signal("");
  /* Monotonic token so a slow directory listing from a previous machine or
   * folder cannot overwrite the state after switching machines or going back. */
  let browseRequest = 0;

  const liveEnvironments = () => mobileLiveSessions();
  const groups = () => mobileProjectGroups();

  const loadDirectory = async (envId: string, path = "") => {
    const request = ++browseRequest;
    const daemon = commandsForEnvironment(envId);
    if (daemon === null) {
      browseBusy.set(false);
      browseError.set(t("environment.isDisconnected"));
      return;
    }
    browseBusy.set(true);
    browseError.set("");
    try {
      const answer = await daemon.browseProjects(path);
      if (request !== browseRequest) return;
      browsePath.set(answer.path);
      entries.set(answer.entries);
    } catch (error: unknown) {
      if (request !== browseRequest) return;
      browseError.set(error instanceof Error ? error.message : String(error));
    } finally {
      if (request === browseRequest) browseBusy.set(false);
    }
  };

  const selectEnvironment = (envId: string) => {
    targetEnv.set(envId);
    browsePath.set("");
    entries.set([]);
    browseError.set("");
    route.set("browse");
    void loadDirectory(envId);
  };

  const beginAddProject = () => {
    const live = liveEnvironments();
    if (live.length === 0) return;
    if (live.length === 1) {
      selectEnvironment(live[0].id);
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
    browseRequest += 1;
    browseBusy.set(false);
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

  return {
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
  };
}
