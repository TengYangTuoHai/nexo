/**
 * Full-screen native iOS / iPadOS navigation-stack pages for Message Search,
 * Workspace Changes, and Project Scripts.
 *
 * Passes `hideHeader` / `hideTitle` to the shared panels so UIKit's `<NavPage>`
 * is the single navigation header with zero double headers.
 */

import { View } from "nsh";
import { t } from "nsh/i18n";
import { closeFilePreview, fileBasename, filePreviewTarget } from "../../filePreview";
import { FilePreviewPanel } from "../../filePreviewPanel";
import { MessageSearchPanel } from "../../messageSearchPanel";
import { ProjectScriptsPanel } from "../../projectScriptsPanel";
import { WorkspaceChangesPanel } from "../../workspaceChangesPanel";
import { IosPage, c } from "./ui";

export function IosMessageSearchPage(props: { onBack: () => void }) {
  return (
    <IosPage
      testID="message-search-dialog"
      title={t("messageSearch.title")}
      backgroundColor={c().background}
    >
      <View style={{ flex: 1, minHeight: 0, backgroundColor: c().background }}>
        <MessageSearchPanel close={props.onBack} autofocus hideHeader />
      </View>
    </IosPage>
  );
}

export function IosWorkspaceChangesPage(props: { threadId: string }) {
  return (
    <IosPage
      testID="workspace-changes-page"
      title={t("changes.title")}
      backgroundColor={c().background}
    >
      <View style={{ flex: 1, minHeight: 0, backgroundColor: c().background }}>
        <WorkspaceChangesPanel threadId={props.threadId} hideTitle />
      </View>
    </IosPage>
  );
}

export function IosProjectScriptsPage(props: { threadId: string }) {
  return (
    <IosPage
      testID="project-scripts-page"
      title={t("scripts.title")}
      backgroundColor={c().background}
    >
      <View style={{ flex: 1, minHeight: 0, backgroundColor: c().background }}>
        <ProjectScriptsPanel threadId={props.threadId} hideHeader />
      </View>
    </IosPage>
  );
}

export function IosFilePreviewPage() {
  const title = () => {
    const target = filePreviewTarget();
    return target === null ? t("filePreview.title") : fileBasename(target.rawPath);
  };
  return (
    <IosPage
      testID="file-preview-page"
      title={title()}
      backgroundColor={c().background}
      onDismiss={closeFilePreview}
    >
      <View style={{ flex: 1, minHeight: 0, backgroundColor: c().background }}>
        <FilePreviewPanel hideHeader />
      </View>
    </IosPage>
  );
}
