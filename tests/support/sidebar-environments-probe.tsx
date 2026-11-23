import { mount, signal, Text, View } from "nsh";
import { SidebarProjectPanel } from "../../src/sidebarProjectPanel";
import { groupProjects } from "../../src/projectGrouping";

function Probe() {
  const selected = signal("");
  return <View>
    <Text testID="sidebar-environment-selected">{selected()}</Text>
    <SidebarProjectPanel
      anchor={null}
      groups={() => groupProjects([
        { id: "local-project", daemonId: "local-project", label: "App", path: "/work/app", environmentId: "local" },
        { id: "remote-project", daemonId: "remote-project", label: "App", path: "/srv/app", environmentId: "server-a" },
        { id: "other-project", daemonId: "other-project", label: "App", path: "/work/app", environmentId: "server-b" },
      ], (id) => id === "other-project" ? null : "github.com/team/app")}
      environmentLabel={(id) => id === "local" ? "This Mac" : id === "server-a" ? "Build server" : "Test server"}
      scope={() => []} busy={() => false} error={() => ""}
      onSelect={(id) => selected.set(id ?? "all")} onAddProject={() => {}} onClose={() => {}}
    />
  </View>;
}
mount(Probe);
