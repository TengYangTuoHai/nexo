import { mount, signal, Text, View } from "nsh";
import { AddProjectDialog } from "../../src/addProjectDialog";

function Probe() {
  const environment = signal("local");
  const result = signal("");
  return <View>
    <Text testID="browser-selection">{result()}</Text>
    <AddProjectDialog
      environments={() => [{ id: "local", label: "Local", ready: true }, { id: "remote", label: "Remote", ready: true }]}
      environment={() => environment()}
      onPickEnvironment={(id) => environment.set(id)}
      busy={() => false} error={() => ""}
      onAdd={(path) => result.set(`${environment()}:${path}`)} onClose={() => {}}
      onBrowse={(id, path) => new Promise((resolve) => {
        const answer = id === "local"
          ? { path: "/local", entries: ["stale"] }
          : path === "~"
            ? { path: "/remote", entries: ["work", ".hidden"] }
            : { path: "/remote/work", entries: ["project"] };
        setTimeout(() => resolve(answer), id === "local" ? 300 : 1);
      })}
    />
  </View>;
}
mount(Probe);
