/** T3's add-project source palette. The window asks the system for a local folder. */
import { Image, signal, Text, View, windowSize } from "nsh";
import { Command, Dialog } from "nsh/base";
import type { CommandRef } from "nsh/base";
import folderPlusIcon from "../assets/icons/folder-plus.svg";
import gitBranchIcon from "../assets/icons/git-branch.svg";
import searchIcon from "../assets/icons/search.svg";

const sources = [
  { id: "local", label: "Local folder", description: "Browse a folder on disk", keywords: ["local", "folder", "directory", "browse"], disabled: false },
  { id: "url", label: "Git URL", description: "Clone from a remote URL", keywords: ["git", "clone", "remote", "repository"], disabled: true },
  { id: "github", label: "GitHub repository", description: "Clone a GitHub repository", keywords: ["github", "clone", "repository"], disabled: true },
  { id: "gitlab", label: "GitLab repository", description: "Clone a GitLab repository", keywords: ["gitlab", "clone", "repository"], disabled: true },
];

export function AddProjectDialog(props: {
  busy: () => boolean;
  error: () => string;
  onChooseFolder: () => void;
  onClose: () => void;
}) {
  let sourceCommand: CommandRef | null = null;
  const query = signal("");
  return (
    <Dialog
      testID="sidebar-add-project-dialog"
      animation="none"
      onOpen={() => { sourceCommand?.focus(); sourceCommand?.highlight("local"); }}
      closeOnEscape={!props.busy()}
      closeOnBackdropPress={!props.busy()}
      onOpenChange={(event) => { if (!event.open) props.onClose(); }}
      backdropTestID="sidebar-add-project-backdrop"
      backdropStyle={{ backgroundColor: "#00000080" }}
      style={{ position: "absolute", top: Math.max(60, windowSize().height * 0.1), alignSelf: "center", width: 560, maxWidth: "94%", maxHeight: "80%", borderRadius: 16, borderWidth: 1, borderColor: "#343438", backgroundColor: "#171719", overflow: "hidden" }}
    >
      <Command
        testID="sidebar-add-project-sources"
        ref={(ref) => { sourceCommand = ref; }}
        accessibilityLabel="Add project"
        searchAccessibilityLabel="Search project sources"
        autoFocus
        query={query()}
        onQueryChange={(event) => query.set(event.query)}
        placeholder="Add project…"
        items={sources.map((source) => ({ ...source, group: "Sources", disabled: source.disabled || props.busy() }))}
        onSelect={(event) => { if (event.id === "local" && !props.busy()) props.onChooseFolder(); }}
        onCancel={() => { if (!props.busy()) props.onClose(); }}
        searchBarStyle={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 10, gap: 10, borderBottomWidth: 1, borderBottomColor: "#2a2a2e" }}
        searchStyle={{ height: 34, color: "#eeeeef", fontSize: 15, backgroundColor: "transparent" }}
        searchPrefix={<Image src={searchIcon} style={{ width: 17, height: 17, tintColor: "#96969f" }} />}
        listStyle={{ maxHeight: 320, padding: 8 }}
        groupStyle={{ paddingHorizontal: 10, paddingVertical: 8, color: "#85858e", fontSize: 11 }}
        itemClass="group rounded-lg focus:bg-[#29292d] hover:bg-[#29292d] disabled:opacity-45"
        itemStyle={{ paddingHorizontal: 10, paddingVertical: 12 }}
        renderItem={(item) => (
          <View testID={`sidebar-add-source-${item.id}`} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <Image src={item.id === "local" ? folderPlusIcon : gitBranchIcon} style={{ width: 18, height: 18, tintColor: "#b5b5be" }} />
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: "#e9e9ed", fontSize: 14 }}>{item.label}</Text>
              <Text style={{ color: "#8c8c96", fontSize: 12 }}>{sources.find((source) => source.id === item.id)?.description ?? ""}</Text>
            </View>
            <If when={item.id !== "local"}>
              <Text tooltip="Repository cloning is not available in Nexo yet." style={{ color: "#9999a2", fontSize: 11 }}>Unavailable</Text>
            </If>
          </View>
        )}
        empty={<Text style={{ padding: 20, color: "#9999a2", fontSize: 13 }}>No matching sources.</Text>}
      />
      <If when={props.busy()}>
        <Text testID="sidebar-project-progress" style={{ paddingHorizontal: 18, paddingVertical: 10, color: "#a4bbec", fontSize: 12 }}>Opening project…</Text>
      </If>
      <If when={props.error() !== ""}>
        <Text testID="sidebar-project-error" style={{ padding: 18, color: "#f0b0a8", fontSize: 12, lineHeight: 18, numberOfLines: 5 }}>{props.error()}</Text>
      </If>
      <View style={{ flexDirection: "row", gap: 18, paddingHorizontal: 18, paddingVertical: 12, borderTopWidth: 1, borderTopColor: "#2a2a2e" }}>
        <Text style={{ color: "#85858e", fontSize: 11 }}>↑ ↓ Navigate</Text>
        <Text style={{ color: "#85858e", fontSize: 11 }}>↵ Select</Text>
        <Text style={{ color: "#85858e", fontSize: 11 }}>{query() ? "Esc Clear search" : "Esc Close"}</Text>
      </View>
    </Dialog>
  );
}
