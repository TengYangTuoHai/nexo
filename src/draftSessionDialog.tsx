/** The conversation a harness draft would start on.
 *
 * A harness host keeps every conversation its sessions ever ran, so a new harness
 * thread can continue one instead of beginning again. The choice belongs to the
 * draft: it is made where the draft's agent and model are (the composer), shown by
 * the control beside the workspace, and only the first prompt writes it down.
 *
 * This is not an agent choice. The agent is the model picker's, and this dialog is
 * only offered once the draft is a harness one. */

import { computed } from "nsh";
import folderIcon from "../assets/icons/folder.svg";
import squarePenIcon from "../assets/icons/square-pen.svg";
import { t } from "nsh/i18n";
import type { HostSession } from "./appModel";
import { PaletteDialog } from "./paletteDialog";
import type { PaletteRow } from "./paletteDialog";

export function DraftSessionDialog(props: {
  sessions: () => HostSession[];
  problem: () => string | null;
  /** The conversation the draft already chose, null for a new one. */
  current: () => string | null;
  onChoose: (sessionId: string | null) => void;
  onClose: () => void;
}) {
  const rows = computed<PaletteRow[]>(() => [
    {
      id: "fresh",
      icon: squarePenIcon,
      title: t("sessions.fresh"),
      subtitle: t("sessions.freshSubtitle"),
    },
    ...props.sessions().map((session) => ({
      id: session.sessionId,
      icon: folderIcon,
      title: session.title,
      subtitle: session.cwd,
      // What the row is searched by: its title and the directory it ran in.
      keywords: [session.sessionId.slice(0, 8)],
    })),
  ]);
  return <PaletteDialog
    testID="draft-session-dialog"
    backdropTestID="draft-session-backdrop"
    group={t("sessions.group")}
    placeholder={t("sessions.placeholder")}
    accessibilityLabel={t("sessions.startOn")}
    searchAccessibilityLabel={t("sessions.search")}
    prefixIcon={squarePenIcon}
    rows={rows}
    rowTestIDPrefix="draft-session-"
    emptyLabel={t("sessions.empty")}
    busy={() => false}
    busyLabel={t("common.creatingThread")}
    error={() => props.problem() ?? ""}
    highlight={props.current() ?? "fresh"}
    onSelect={(id) => props.onChoose(id === "fresh" ? null : id)}
    onClose={props.onClose}
  />;
}
