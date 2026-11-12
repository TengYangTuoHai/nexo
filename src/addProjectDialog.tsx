/** T3's add-project source palette, following `CommandPalette.buildAddProjectSourceGroups`.
 * The window asks the system for a local folder; the other sources wait for cloning. */
import type { ImageAsset } from "nsh";
import folderPlusIcon from "../assets/icons/folder-plus.svg";
import gitBranchIcon from "../assets/icons/git-branch.svg";
import { PaletteDialog } from "./paletteDialog";
import type { PaletteRow } from "./paletteDialog";

const sources = [
  { id: "local", label: "Local folder", description: "Browse a folder on disk", icon: folderPlusIcon, keywords: ["local", "folder", "directory", "browse"] },
  { id: "url", label: "Git URL", description: "Clone from a remote URL", icon: gitBranchIcon, keywords: ["git", "clone", "remote", "repository"] },
  { id: "github", label: "GitHub repository", description: "Clone a GitHub repository", icon: gitBranchIcon, keywords: ["github", "clone", "repository"] },
  { id: "gitlab", label: "GitLab repository", description: "Clone a GitLab repository", icon: gitBranchIcon, keywords: ["gitlab", "clone", "repository"] },
];

/** Only the local folder is a source Nexo can open today. */
const rows: PaletteRow[] = sources.map((source) => ({
  id: source.id,
  icon: source.icon as ImageAsset,
  title: source.label,
  subtitle: source.description,
  keywords: source.keywords,
  ...(source.id === "local" ? {} : { disabled: true, note: "Unavailable", noteTooltip: "Repository cloning is not available in Nexo yet." }),
}));

export function AddProjectDialog(props: {
  busy: () => boolean;
  error: () => string;
  onChooseFolder: () => void;
  onClose: () => void;
}) {
  return (
    <PaletteDialog
      testID="sidebar-add-project-dialog"
      backdropTestID="sidebar-add-project-backdrop"
      group="Sources"
      placeholder="Add project…"
      accessibilityLabel="Add project"
      searchAccessibilityLabel="Search project sources"
      prefixIcon={folderPlusIcon as ImageAsset}
      rows={rows}
      rowTestIDPrefix="sidebar-add-source-"
      emptyLabel="No matching sources."
      busy={props.busy}
      busyLabel="Opening project…"
      error={props.error}
      highlight="local"
      onSelect={(id) => { if (id === "local") props.onChooseFolder(); }}
      onClose={props.onClose}
    />
  );
}
