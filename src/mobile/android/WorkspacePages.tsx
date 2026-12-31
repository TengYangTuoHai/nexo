/**
 * Full-screen Android Material 3 pages for Workspace Changes, Project Scripts,
 * and Message Search.
 *
 * Hosting these panels in native navigation-stack pages (instead of nesting
 * their desktop headers inside bottom sheets) eliminates double headers and
 * gives diff viewing and search the full height of the screen.
 */

import { View } from "nsh";
import { t } from "nsh/i18n";
import { closeFilePreview, fileBasename, filePreviewTarget } from "../../filePreview";
import { FilePreviewPanel } from "../../filePreviewPanel";
import { MessageSearchPanel } from "../../messageSearchPanel";
import { ProjectScriptsPanel } from "../../projectScriptsPanel";
import { WorkspaceChangesPanel } from "../../workspaceChangesPanel";
import { m3 } from "../../theme";
import { M3Page } from "./ui";

export function AndroidMessageSearchPage(props: { onBack: () => void }) {
  return (
    <M3Page
      testID="message-search-dialog"
      title={t("messageSearch.title")}
      onBack={props.onBack}
      divider
    >
      <View style={{ flex: 1, minHeight: 0, backgroundColor: m3.surface }}>
        <MessageSearchPanel close={props.onBack} autofocus hideHeader />
      </View>
    </M3Page>
  );
}

export function AndroidWorkspaceChangesPage(props: { threadId: string; onBack: () => void }) {
  return (
    <M3Page
      testID="workspace-changes-page"
      title={t("changes.title")}
      onBack={props.onBack}
      divider
    >
      <View style={{ flex: 1, minHeight: 0, backgroundColor: m3.surface }}>
        <WorkspaceChangesPanel threadId={props.threadId} hideTitle />
      </View>
    </M3Page>
  );
}

export function AndroidProjectScriptsPage(props: { threadId: string; onBack: () => void }) {
  return (
    <M3Page
      testID="project-scripts-page"
      title={t("scripts.title")}
      onBack={props.onBack}
      divider
    >
      <View style={{ flex: 1, minHeight: 0, backgroundColor: m3.surface }}>
        <ProjectScriptsPanel threadId={props.threadId} hideHeader />
      </View>
    </M3Page>
  );
}

export function AndroidFilePreviewPage(props: { onBack: () => void }) {
  const title = () => {
    const target = filePreviewTarget();
    return target === null ? t("filePreview.title") : fileBasename(target.rawPath);
  };
  return (
    <M3Page
      testID="file-preview-page"
      title={title()}
      onBack={() => {
        closeFilePreview();
        props.onBack();
      }}
      onDismiss={closeFilePreview}
      divider
    >
      <View style={{ flex: 1, minHeight: 0, backgroundColor: m3.surface }}>
        <FilePreviewPanel hideHeader />
      </View>
    </M3Page>
  );
}
