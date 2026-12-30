/** Presentation of the sidebar's project scope picker, placed against the filter
 * control. Starting a session in a project is a palette of its own
 * (`src/newThreadDialog.tsx`), not a second mode of this panel. */
import { computed, effect, keymap, Overlay, Scroll, signal, Text, View } from "nsh";
import { Icon, tip } from "./ui";
import type { ViewRef } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { palette } from "./theme";
import { EASE, MOTION, duration } from "./motion";
import type { ProjectGroup } from "./projectGrouping";
import { LOCAL_ENVIRONMENT } from "./environments";
import serverIcon from "../assets/icons/server.svg";
import checkIcon from "../assets/icons/check.svg";
import squareIcon from "../assets/icons/square.svg";
import xIcon from "../assets/icons/x.svg";

export function SidebarProjectPanel(props: {
  anchor: ViewRef | null;
  groups: () => ProjectGroup[];
  environmentLabel: (id: string) => string;
  scope: () => string[];
  busy: () => boolean;
  error: () => string;
  onSelect: (id: string | null, multiple: boolean) => void;
  onAddProject: () => void;
  onClose: () => void;
  closing?: () => boolean;
}) {
  const query = signal("");
  const highlighted = signal(0);
  const composing = signal(false);
  const rows = computed(() => {
    const needle = query().trim().toLowerCase();
    const items: Array<{ id: string | null; testId: string; label: string; path: string; remoteLabels: string[] }> =
      props.groups().flatMap((group) => {
        const match = group.members.find((project) =>
          `${group.label} ${project.label} ${project.path} ${props.environmentLabel(project.environmentId)}`.toLowerCase().includes(needle),
        );
        return match ? [{
          id: group.id, testId: group.representative.id, label: group.label, path: match.path,
          remoteLabels: [...new Set(group.members.filter((member) => member.environmentId !== LOCAL_ENVIRONMENT).map((member) => props.environmentLabel(member.environmentId)))],
        }] : [];
      });
    const allLabel = t("dialogs.projectPanel.all");
    if (allLabel.toLowerCase().includes(needle) || "all projects".includes(needle)) {
      items.unshift({ id: null, testId: "all", label: allLabel, path: "", remoteLabels: [] });
    }
    return items;
  });
  const pick = (multiple: boolean) => {
    if (props.busy() || composing()) return;
    const row = rows()[Math.min(highlighted(), rows().length - 1)];
    if (row) props.onSelect(row.id, multiple);
  };
  effect(() => {
    if (composing() || props.closing?.() === true) return;
    const count = rows().length;
    return keymap.bind({
      up: () => highlighted.set(Math.max(0, highlighted() - 1)),
      down: () => highlighted.set(Math.min(count - 1, highlighted() + 1)),
      "shift+enter": () => pick(true),
    }, { when: "always" });
  });
  return (
    <Overlay
      anchor={props.anchor}
      placement="bottom"
      align="end"
      offset={8}
      margin={12}
      closing={props.closing?.() ?? false}
      onPressOutside={props.onClose}
      testID="sidebar-project-panel"
      style={{
        width: 330,
        maxWidth: "100%",
        borderRadius: 12,
        borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.popover,
        overflow: "hidden",
        opacity: props.closing?.() === true ? 0 : 1,
        transform: props.closing?.() === true ? "scale(0.98)" : "scale(1)",
        transitionProperty: "opacity, transform",
        transitionDuration: duration(MOTION.instant),
        transitionTimingFunction: EASE.out,
      }}
    >
      <View style={{ padding: 14, gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ color: palette.foreground, fontSize: 14, fontWeight: "600" }}>{t("dialogs.projectPanel.filter")}</Text>
          <View testID="sidebar-panel-close" accessibilityLabel={t("dialogs.projectPanel.close")} onPress={props.onClose} style={{ paddingHorizontal: 6, paddingVertical: 3 }}>
            <Icon src={xIcon} size={15} tint={palette.mutedForeground} />
          </View>
        </View>
        <Input
          testID="sidebar-project-query"
          accessibilityLabel={t("dialogs.projectPanel.search")}
          autoFocus
          autoCorrect={false}
          value={query()}
          onChange={(event) => { query.set(event.value); highlighted.set(0); }}
          onCompositionChange={(event) => composing.set(event.composing)}
          onSubmit={() => pick(false)}
          submitBehavior="submit"
          placeholder={t("dialogs.projectPanel.searchPlaceholder")}
          style={{ height: 36, paddingHorizontal: 10, color: palette.foreground, backgroundColor: palette.muted, borderRadius: 6, fontSize: 13 }}
        />
      </View>
      <Scroll style={{ maxHeight: 300 }}>
        <Each of={rows()} key={(row) => row.id ?? "all"}>
          {(row, index) => (
            <View
              testID={`sidebar-project-${row().testId}`}
              accessibilityLabel={row().label}
              disabled={props.busy()}
              onMouseEnter={() => highlighted.set(index())}
              onPress={(event) => props.onSelect(row().id, event.modifiers.shift)}
              hoverStyle={{ backgroundColor: palette.accent }}
              style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: highlighted() === index() ? palette.accent : "transparent" }}
            >
              <View style={{ width: 16 }}>
                <If
                  when={row().id === null ? props.scope().length === 0 : props.scope().includes(row().id!)}
                  else={<Icon src={squareIcon} size={14} tint={palette.primary} />}
                >
                  <Icon src={checkIcon} size={14} tint={palette.primary} />
                </If>
              </View>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ color: palette.foreground, fontSize: 13, numberOfLines: 1 }}>{row().label}</Text>
                <If when={row().path !== ""}>
                  <Text tooltip={tip(row().path)} style={{ color: palette.mutedForeground, fontSize: 11, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>{row().remoteLabels.length > 0 ? `${row().remoteLabels.join(", ")} · ${row().path}` : row().path}</Text>
                </If>
              </View>
              <If when={row().remoteLabels.length > 0}>
                <Icon src={serverIcon} size={14} tint={palette.iconMuted} accessibilityLabel={t("sidebar.onEnvironment", { environment: row().remoteLabels.join(", ") })} tooltip={row().remoteLabels.join(", ")} />
              </If>
            </View>
          )}
        </Each>
        <If when={rows().length === 0}>
          <Text style={{ color: palette.mutedForeground, fontSize: 13, padding: 14 }}>{t("dialogs.projectPanel.noMatching")}</Text>
        </If>
      </Scroll>
      <View style={{ borderTopWidth: 1, borderTopColor: palette.border, padding: 12, gap: 10 }}>
        <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{t("dialogs.projectPanel.multiSelect")}</Text>
        <View testID="sidebar-picker-add-project" onPress={props.onAddProject}>
          <Text style={{ color: palette.updateForeground, fontSize: 13 }}>{t("dialogs.projectPanel.add")}</Text>
        </View>
        <If when={props.error() !== ""}>
          <Text testID="sidebar-project-error" style={{ color: palette.errorForeground, fontSize: 12, lineHeight: 18, numberOfLines: 5 }}>{props.error()}</Text>
        </If>
      </View>
    </Overlay>
  );
}
