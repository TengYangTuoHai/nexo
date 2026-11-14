import { mount, signal, Text, View } from "nsh";
import { NewThreadDialog } from "../src/newThreadDialog";
import { groupProjects } from "../src/projectGrouping";

function Probe() {
  const selected = signal("");
  return <View>
    <Text testID="new-thread-selection">{selected()}</Text>
    <NewThreadDialog
      groups={() => groupProjects([
        { id: "local-project", daemonId: "local-project", label: "Alpha", path: "/local/alpha", environmentId: "local" },
        { id: "local-copy", daemonId: "local-copy", label: "Alternate", path: "/local/other", environmentId: "local" },
        { id: "remote-project", daemonId: "remote-project", label: "Beta", path: "/remote/beta", environmentId: "remote" },
      ], () => "example.com/team/group")}
      environments={() => [
        { id: "local", label: "This Mac", ready: true },
        { id: "remote", label: "Build server", ready: true },
        { id: "empty", label: "Empty server", ready: true },
        { id: "offline", label: "Offline server", ready: false },
      ]}
      currentProjectId={() => "local-project"}
      currentAgent={() => "pi"}
      sessions={() => [{ sessionId: "sess-1", title: "A stored conversation", cwd: "/work/a", updatedAtMs: null }]}
      sessionsProblem={() => null}
      onAgent={() => {}}
      busy={() => false} error={() => ""}
      onChoose={(id, agent, sessionId) => selected.set(`${id}:${agent}${sessionId === undefined ? "" : `:${sessionId}`}`)} onClose={() => {}}
    />
  </View>;
}
mount(Probe);
