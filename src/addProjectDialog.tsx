/** Project selection is window-local; directory listings come from the chosen daemon. */
import { computed, effect, keymap, Scroll, signal, Text, View, windowSize } from "nsh";
import { Dialog, Input } from "nsh/base";
import { FileDialog, isAvailable as desktopAvailable } from "nsh/desktop";
import { t } from "nsh/i18n";
import { palette, withAlpha } from "./theme";
import folderPlusIcon from "../assets/icons/folder-plus.svg";
import folderIcon from "../assets/icons/folder.svg";
import chevronRightIcon from "../assets/icons/chevron-right.svg";
import { Icon } from "./ui";
import monitorIcon from "../assets/icons/monitor.svg";
import serverIcon from "../assets/icons/server.svg";
import { LOCAL_ENVIRONMENT } from "./environments";
import type { EnvironmentId } from "./threads";

export type AddProjectEnvironment = { id: EnvironmentId; label: string; ready: boolean };
type Listing = { path: string; entries: string[] };

export function AddProjectDialog(props: {
  environments: () => AddProjectEnvironment[];
  environment: () => EnvironmentId;
  onPickEnvironment: (id: EnvironmentId) => void;
  busy: () => boolean;
  error: () => string;
  onAdd: (path: string) => void;
  onBrowse: (environment: EnvironmentId, path: string) => Promise<Listing>;
  onClose: () => void;
}) {
  const available = () => props.environments().filter((entry) => entry.ready);
  const initial = available();
  const beganWithEnvironment = initial.length !== 1;
  const stage = signal<"environment" | "source" | "browse">(beganWithEnvironment ? "environment" : "source");
  if (initial.length === 1 && initial[0]!.id !== props.environment()) props.onPickEnvironment(initial[0]!.id);
  const path = signal("");
  const query = signal("");
  const matchingEnvironments = computed(() => {
    const search = query().trim().toLowerCase();
    return available().filter((entry) => `${entry.label} ${entry.id} ${entry.id === LOCAL_ENVIRONMENT ? t("environment.thisDevice") : ""}`.toLowerCase().includes(search));
  });
  const sourceMatches = () => `${t("dialogs.addProject.localFolder")} ${t("dialogs.addProject.browseFolder")}`.toLowerCase().includes(query().trim().toLowerCase());
  const nativePickerAvailable = () => desktopAvailable && props.environment() === LOCAL_ENVIRONMENT;
  const nativeSourceMatches = () => nativePickerAvailable()
    && `${t("dialogs.addProject.chooseFolder")} ${t("dialogs.addProject.chooseFolderDescription")}`.toLowerCase().includes(query().trim().toLowerCase());
  const sourceItems = computed(() => {
    const items: ("browse" | "native")[] = [];
    if (sourceMatches()) items.push("browse");
    if (nativeSourceMatches()) items.push("native");
    return items;
  });
  const picking = signal(false);
  const pickError = signal("");
  const listing = signal<Listing | null>(null);
  const loading = signal(false);
  const browseError = signal("");
  const highlighted = signal(0);
  const composing = signal(false);
  let generation = 0;
  let requested = "";
  const chosen = () => props.environments().find((entry) => entry.id === props.environment()) ?? null;
  const parentOf = (value: string) => {
    const trimmed = value.replace(/\/+$/, "");
    const index = trimmed.lastIndexOf("/");
    return index <= 0 ? "/" : trimmed.slice(0, index);
  };
  const join = (base: string, name: string) => `${base === "/" ? "" : base}/${name}`;
  const directoryFor = (value: string) => {
    const index = value.lastIndexOf("/");
    return index < 0 ? "" : index === 0 ? "/" : value.slice(0, index);
  };
  const filter = () => path().slice(path().lastIndexOf("/") + 1);
  const matches = computed(() => {
    const query = filter().toLowerCase();
    return (listing()?.entries ?? []).filter((name) =>
      (query.startsWith(".") || !name.startsWith(".")) && name.toLowerCase().startsWith(query));
  });
  // Limit mounted rows; typing a prefix can still reach every returned folder.
  const rows = computed(() => matches().slice(0, 200));
  const load = (environment: EnvironmentId, directory: string, replacePath: boolean) => {
    const ticket = ++generation;
    requested = directory;
    loading.set(true);
    browseError.set("");
    listing.set(null);
    highlighted.set(0);
    void props.onBrowse(environment, directory).then((answer) => {
      if (ticket !== generation) return;
      listing.set(answer);
      if (replacePath) path.set(answer.path === "/" ? "/" : `${answer.path}/`);
      loading.set(false);
    }).catch((error: unknown) => {
      if (ticket !== generation) return;
      browseError.set(error instanceof Error ? error.message : String(error));
      loading.set(false);
    });
  };
  effect(() => {
    if (stage() !== "browse") return;
    const environment = props.environment();
    path.set("");
    load(environment, "~", true);
    return () => { generation++; };
  });
  const chooseEnvironment = (id: EnvironmentId) => {
    if (props.busy() || !available().some((entry) => entry.id === id)) return;
    props.onPickEnvironment(id);
    query.set("");
    highlighted.set(0);
    stage.set("source");
  };
  const back = () => {
    if (props.busy() || picking()) return;
    highlighted.set(0);
    query.set("");
    pickError.set("");
    if (stage() === "browse") stage.set("source");
    else if (stage() === "source" && beganWithEnvironment) stage.set("environment");
    else props.onClose();
  };
  const chooseNativeFolder = async () => {
    if (props.busy() || picking() || !(chosen()?.ready ?? false)) return;
    picking.set(true);
    pickError.set("");
    try {
      const folder = await FileDialog.openFolder({
        title: t("dialogs.addProject.chooseFolder"),
        buttonLabel: t("dialogs.addProject.submit"),
      });
      if (folder !== null) props.onAdd(folder);
    } catch (error: unknown) {
      pickError.set(error instanceof Error ? error.message : String(error));
    } finally {
      picking.set(false);
    }
  };
  const navigate = (directory: string) => {
    path.set(directory === "/" ? "/" : `${directory}/`);
    load(props.environment(), directory, true);
  };
  const changePath = (value: string) => {
    path.set(value);
    highlighted.set(0);
    const directory = directoryFor(value);
    if (directory && directory !== requested && directory !== listing()?.path) load(props.environment(), directory, false);
  };
  const enter = (name: string) => {
    const base = listing()?.path;
    if (base && !props.busy()) navigate(join(base, name));
  };
  const selectedPath = () => {
    const base = listing()?.path;
    if (!base || loading() || browseError()) return "";
    const leaf = filter();
    if (!leaf) return base;
    return listing()?.entries.includes(leaf) ? join(base, leaf) : "";
  };
  const canAdd = () => selectedPath() !== "" && !props.busy() && (chosen()?.ready ?? false);
  effect(() => {
    if (composing()) return;
    const step = stage();
    const count = step === "environment" ? matchingEnvironments().length : step === "source" ? sourceItems().length : rows().length;
    return keymap.bind({
      up: () => highlighted.set(Math.max(0, highlighted() - 1)),
      down: () => highlighted.set(Math.min(Math.max(0, count - 1), highlighted() + 1)),
      ...(step === "environment" ? { enter: () => { const item = matchingEnvironments()[highlighted()]; if (item) chooseEnvironment(item.id); } } : {}),
      ...(step === "source" ? { enter: () => {
        const item = sourceItems()[highlighted()];
        if (!item || !(chosen()?.ready ?? false) || props.busy() || picking()) return;
        if (item === "native") {
          void chooseNativeFolder();
        } else {
          query.set("");
          stage.set("browse");
        }
      } } : {}),
    }, { when: "always" });
  });
  return (
    <Dialog testID="sidebar-add-project-dialog" animation="none" accessibilityLabel={t("dialogs.addProject.title")}
      onOpenChange={(event) => { if (!event.open) props.onClose(); }}
      backdropTestID="sidebar-add-project-backdrop" backdropStyle={{ backgroundColor: palette.scrim }}
      style={{ position: "absolute", top: Math.max(60, Math.round(windowSize().height * 0.1)), alignSelf: "center", width: 560, maxWidth: "94%", maxHeight: "80%", borderRadius: 16, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.popover, overflow: "hidden" }}>
      <View style={{ padding: 18, gap: 12 }}>
        <If when={stage() === "browse"}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Icon src={folderPlusIcon} size={18} tint={palette.iconMuted} />
            <Text style={{ color: palette.foreground, fontSize: 14, fontWeight: "600", flex: 1 }}>{t("dialogs.addProject.title")}</Text>
          </View>
        </If>
        <If when={stage() !== "browse"}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, borderBottomWidth: 1, borderBottomColor: palette.border, paddingBottom: 10 }}>
            <Icon src={folderPlusIcon} size={17} tint={palette.iconMuted} />
            <Input testID="add-project-search" accessibilityLabel={stage() === "environment" ? t("dialogs.addProject.searchEnvironments") : t("dialogs.addProject.searchSources")}
              autoFocus autoCorrect={false} value={query()} placeholder={t("dialogs.addProject.searchPlaceholder")} onChange={(event) => { query.set(event.value); highlighted.set(0); }}
              onCompositionChange={(event) => composing.set(event.composing)}
              style={{ height: 34, flex: 1, color: palette.foreground, fontSize: 15, backgroundColor: "transparent" }} />
          </View>
        </If>
        <If when={stage() !== "environment"}>
          <View testID="add-project-back" accessibilityLabel={t("dialogs.addProject.goBack")} onPress={back} style={{ paddingVertical: 2 }}><Text style={{ color: palette.updateForeground, fontSize: 13 }}>{t("common.back")}</Text></View>
        </If>
        <If when={stage() === "environment"}>
          <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{t("dialogs.addProject.environments")}</Text>
          <Scroll style={{ maxHeight: 300 }}>
          <Each of={matchingEnvironments()} key={(entry) => entry.id}>
            {(item, index) => <View testID={`add-project-environment-${item().id}`} accessibilityLabel={item().label}
              onMouseEnter={() => highlighted.set(index())} onPress={() => chooseEnvironment(item().id)}
              hoverStyle={{ backgroundColor: palette.accent }} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 10, paddingVertical: 10, borderRadius: 8, backgroundColor: highlighted() === index() ? palette.accent : "transparent" }}>
              <Icon testID={`add-project-environment-icon-${item().id}`} src={item().id === LOCAL_ENVIRONMENT ? monitorIcon : serverIcon} size={16} tint={palette.iconMuted} />
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ color: palette.foreground, fontSize: 14, numberOfLines: 1 }}>{item().label}</Text>
                <Text style={{ color: palette.mutedForeground, fontSize: 12, numberOfLines: 1 }}>{item().id === LOCAL_ENVIRONMENT ? t("environment.thisDevice") : item().id}</Text>
              </View>
            </View>}
          </Each>
          </Scroll>
          <If when={matchingEnvironments().length === 0}><Text style={{ color: palette.mutedForeground, fontSize: 13 }}>{available().length === 0 ? t("dialogs.addProject.noConnected") : t("dialogs.addProject.noMatchingEnvironments")}</Text></If>
        </If>
        <If when={stage() === "source"}>
          <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{t("dialogs.addProject.sources", { environment: chosen()?.label ?? props.environment() })}</Text>
          <If when={sourceMatches()}>
          <View testID="add-project-local-folder" accessibilityLabel={t("dialogs.addProject.localFolder")} disabled={!(chosen()?.ready ?? false) || picking()}
            onMouseEnter={() => highlighted.set(0)}
            onPress={chosen()?.ready && !picking() ? () => { query.set(""); stage.set("browse"); } : undefined} hoverStyle={{ backgroundColor: palette.accent }}
            style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 10, paddingVertical: 10, borderRadius: 8, backgroundColor: highlighted() === 0 ? palette.accent : "transparent", opacity: chosen()?.ready && !picking() ? 1 : 0.45 }}>
            <Icon src={folderPlusIcon} size={16} tint={palette.iconMuted} />
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: palette.foreground, fontSize: 14 }}>{t("dialogs.addProject.localFolder")}</Text>
              <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{chosen()?.ready ? t("dialogs.addProject.browseFolder") : t("dialogs.addProject.environmentDisconnected")}</Text>
            </View>
          </View>
          </If>
          <If when={nativeSourceMatches()}>
          <View testID="add-project-native-folder" accessibilityLabel={t("dialogs.addProject.chooseFolder")} disabled={!(chosen()?.ready ?? false) || picking()}
            onMouseEnter={() => highlighted.set(sourceItems().indexOf("native"))}
            onPress={chosen()?.ready && !picking() ? () => { void chooseNativeFolder(); } : undefined} hoverStyle={{ backgroundColor: palette.accent }}
            style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 10, paddingVertical: 10, borderRadius: 8, backgroundColor: highlighted() === sourceItems().indexOf("native") ? palette.accent : "transparent", opacity: chosen()?.ready && !picking() ? 1 : 0.45 }}>
            <Icon src={folderIcon} size={16} tint={palette.iconMuted} />
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: palette.foreground, fontSize: 14 }}>{t("dialogs.addProject.chooseFolder")}</Text>
              <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{chosen()?.ready ? t("dialogs.addProject.chooseFolderDescription") : t("dialogs.addProject.environmentDisconnected")}</Text>
            </View>
          </View>
          </If>
          <If when={sourceItems().length === 0}><Text style={{ color: palette.mutedForeground, fontSize: 13 }}>{t("dialogs.addProject.noMatchingSources")}</Text></If>
        </If>
        <If when={stage() === "browse"}>
        <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{t("dialogs.addProject.browseTitle", { environment: chosen()?.label ?? (props.environment() === LOCAL_ENVIRONMENT ? t("environment.thisMac") : props.environment()) })}</Text>
        <Input testID="add-project-path" accessibilityLabel={t("dialogs.addProject.pathPlaceholder")} autoFocus autoCorrect={false} value={path()}
          placeholder={t("dialogs.addProject.pathPlaceholder")} disabled={props.busy() || !(chosen()?.ready ?? false)}
          onChange={(event) => changePath(event.value)} onCompositionChange={(event) => composing.set(event.composing)}
          onSubmit={() => { const row = rows()[highlighted()]; if (row && !composing()) enter(row); }} submitBehavior="submit"
          style={{ height: 36, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.muted, color: palette.foreground, fontSize: 13 }} />
        </If>
      </View>
      <If when={stage() === "browse"}>
      <Scroll style={{ height: 250, maxHeight: 250, paddingHorizontal: 8 }}>
        <If when={listing() !== null && listing()?.path !== "/"}>
          <View testID="add-project-parent" onPress={() => { const base = listing()?.path; if (base) navigate(parentOf(base)); }} hoverStyle={{ backgroundColor: palette.accent }} style={{ paddingHorizontal: 12, paddingVertical: 9, borderRadius: 7 }}>
            <Text style={{ color: palette.updateForeground, fontSize: 13 }}>{t("dialogs.addProject.parentFolder")}</Text>
          </View>
        </If>
        <Each of={rows()} key={(name) => name}>
          {(item, index) => (
            <View testID={`add-project-folder-${item()}`} accessibilityLabel={t("dialogs.addProject.openFolder", { name: item() })} onMouseEnter={() => highlighted.set(index())}
              onPress={() => enter(item())} hoverStyle={{ backgroundColor: palette.accent }}
              style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 7, backgroundColor: highlighted() === index() ? palette.accent : "transparent" }}>
              <Icon src={folderIcon} size={14} tint={palette.updateForeground} />
              <Text style={{ flex: 1, color: palette.foreground, fontSize: 13, numberOfLines: 1 }}>{item()}</Text>
              <Icon src={chevronRightIcon} size={13} tint={palette.mutedForeground} />
            </View>
          )}
        </Each>
        <If when={loading()}><Text style={{ color: palette.mutedForeground, fontSize: 13, padding: 12 }}>{t("dialogs.addProject.loadingFolders")}</Text></If>
        <If when={!loading() && browseError() !== ""}>
          <Text testID="add-project-browse-error" style={{ color: palette.errorForeground, fontSize: 12, padding: 12 }}>{browseError()}</Text>
          <View testID="add-project-retry" onPress={() => load(props.environment(), requested, false)} style={{ paddingHorizontal: 12, paddingVertical: 8 }}><Text style={{ color: palette.updateForeground, fontSize: 12 }}>{t("common.retry")}</Text></View>
        </If>
        <If when={matches().length > rows().length}><Text style={{ color: palette.mutedForeground, fontSize: 12, padding: 12 }}>{t("dialogs.addProject.showingFolders", { count: 200 })}</Text></If>
        <If when={!loading() && browseError() === "" && rows().length === 0}><Text style={{ color: palette.mutedForeground, fontSize: 13, padding: 12 }}>{t("dialogs.addProject.noMatchingFolders")}</Text></If>
      </Scroll>
      </If>
      <View style={{ borderTopWidth: 1, borderTopColor: palette.border, padding: 16, gap: 10 }}>
        <If when={props.error() !== "" || pickError() !== ""}><Text testID="add-project-error" style={{ color: palette.errorForeground, fontSize: 12 }}>{pickError() || props.error()}</Text></If>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ flex: 1, color: palette.mutedForeground, fontSize: 11 }}>{stage() === "browse" ? `${t("common.navigate")}   ${t("common.openFolder")}` : `${t("common.navigate")}   ${t("common.select")}`}</Text>
          <DialogButton testID="add-project-cancel" label={t("common.cancel")} enabled={!props.busy()} onPress={props.onClose} />
          <If when={stage() === "browse"}><DialogButton testID="add-project-submit" label={props.busy() ? t("dialogs.addProject.adding") : t("dialogs.addProject.submit")} primary enabled={canAdd()} onPress={() => props.onAdd(selectedPath())} /></If>
        </View>
      </View>
    </Dialog>
  );
}

function DialogButton(props: { testID: string; label: string; primary?: boolean; enabled: boolean; onPress: () => void }) {
  return <View testID={props.testID} onPress={props.enabled ? props.onPress : undefined} disabled={!props.enabled}
    hoverStyle={props.enabled ? { backgroundColor: props.primary ? withAlpha(palette.primary, 0.9) : palette.accent } : undefined}
    style={{ height: 28, paddingHorizontal: 12, borderRadius: 8, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: props.primary ? palette.primary : palette.border, backgroundColor: props.primary ? palette.primary : "transparent", opacity: props.enabled ? 1 : 0.45 }}>
    <Text style={{ color: props.primary ? palette.primaryForeground : palette.foreground, fontSize: 13 }}>{props.label}</Text>
  </View>;
}
