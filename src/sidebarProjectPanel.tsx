/** Presentation for the sidebar's project scope and new-thread pickers. */
import { computed, effect, keymap, Overlay, Scroll, signal, Text, View } from "nsh";
import type { ViewRef } from "nsh";
import { Input } from "nsh/base";
import type { Project } from "./protocol";
import { matchingProjects } from "./sidebar";

export type SidebarPanelMode = "filter" | "new";

export function SidebarProjectPanel(props: {
  anchor: ViewRef | null;
  mode: SidebarPanelMode;
  projects: () => Project[];
  scope: () => string[];
  busy: () => boolean;
  error: () => string;
  onSelect: (id: string | null, multiple: boolean) => void;
  onAddProject: () => void;
  onClose: () => void;
}) {
  const query = signal("");
  const highlighted = signal(0);
  const composing = signal(false);
  const rows = computed(() => {
    const projects = matchingProjects(props.projects(), query());
    const items: Array<{ id: string | null; label: string; path: string }> = projects.map((project) => ({
      id: project.id, label: project.label, path: project.path,
    }));
    if (props.mode === "filter" && "all projects".includes(query().trim().toLowerCase())) {
      items.unshift({ id: null, label: "All projects", path: "" });
    }
    return items;
  });
  const pick = (multiple = false) => {
    if (props.busy() || composing()) return;
    const row = rows()[Math.min(highlighted(), rows().length - 1)];
    if (row) props.onSelect(row.id, multiple);
  };
  effect(() => {
    if (composing()) return;
    const count = rows().length;
    return keymap.bind({
      up: () => highlighted.set(Math.max(0, highlighted() - 1)),
      down: () => highlighted.set(Math.min(count - 1, highlighted() + 1)),
      "shift+enter": () => pick(props.mode === "filter"),
    }, { when: "always" });
  });
  return (
    <Overlay
      anchor={props.anchor}
      placement="bottom"
      align="end"
      offset={8}
      margin={12}
      onPressOutside={props.onClose}
      testID="sidebar-project-panel"
      style={{ width: 330, maxWidth: "100%", borderRadius: 12, borderWidth: 1, borderColor: "#303034", backgroundColor: "#141416", overflow: "hidden" }}
    >
      <View style={{ padding: 14, gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ color: "#eeeeef", fontSize: 14, fontWeight: "600" }}>
            {props.mode === "filter" ? "Filter by project" : "New thread in…"}
          </Text>
          <View testID="sidebar-panel-close" accessibilityLabel="Close project picker" onPress={props.onClose} style={{ paddingHorizontal: 6, paddingVertical: 3 }}>
            <Text style={{ color: "#99999f", fontSize: 15 }}>×</Text>
          </View>
        </View>
        <Input
          testID="sidebar-project-query"
          accessibilityLabel="Search projects"
          autoFocus
          value={query()}
          onChange={(event) => { query.set(event.value); highlighted.set(0); }}
          onCompositionChange={(event) => composing.set(event.composing)}
          onSubmit={() => pick()}
          submitBehavior="submit"
          placeholder="Search projects…"
          style={{ height: 36, paddingHorizontal: 10, color: "#eeeeef", backgroundColor: "#202023", borderRadius: 6, fontSize: 13 }}
        />
      </View>
      <Scroll style={{ maxHeight: 300 }}>
        <Each of={rows()} key={(row) => row.id ?? "all"}>
          {(row, index) => (
            <View
              testID={`sidebar-project-${row().id ?? "all"}`}
              accessibilityLabel={row().label}
              disabled={props.busy()}
              onMouseEnter={() => highlighted.set(index())}
              onPress={(event) => props.onSelect(row().id, props.mode === "filter" && event.modifiers.shift)}
              hoverStyle={{ backgroundColor: "#242427" }}
              style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: highlighted() === index() ? "#202023" : "transparent" }}
            >
              <Text style={{ width: 16, color: "#8caff5", fontSize: 14 }}>
                {props.mode === "filter" && (row().id === null ? props.scope().length === 0 : props.scope().includes(row().id!)) ? "✓" : "▱"}
              </Text>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ color: "#e4e4e7", fontSize: 13, numberOfLines: 1 }}>{row().label}</Text>
                <If when={row().path !== ""}>
                  <Text tooltip={row().path} style={{ color: "#81818a", fontSize: 11, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>{row().path}</Text>
                </If>
              </View>
            </View>
          )}
        </Each>
        <If when={rows().length === 0}>
          <Text style={{ color: "#92929b", fontSize: 13, padding: 14 }}>No matching projects.</Text>
        </If>
      </Scroll>
      <View style={{ borderTopWidth: 1, borderTopColor: "#29292d", padding: 12, gap: 10 }}>
        <If when={props.mode === "filter"}>
          <Text style={{ color: "#81818a", fontSize: 11 }}>Shift+click or Shift+Return to select multiple.</Text>
        </If>
        <View testID="sidebar-picker-add-project" onPress={props.onAddProject}>
          <Text style={{ color: "#a4bbec", fontSize: 13 }}>＋ Add project…</Text>
        </View>
      </View>
      <If when={props.busy() && props.mode === "new"}>
        <Text style={{ color: "#a4bbec", fontSize: 12, padding: 14 }}>Creating thread…</Text>
      </If>
      <If when={props.error() !== ""}>
        <Text testID="sidebar-project-error" style={{ color: "#f0b0a8", fontSize: 12, lineHeight: 18, numberOfLines: 5, padding: 14 }}>{props.error()}</Text>
      </If>
    </Overlay>
  );
}
