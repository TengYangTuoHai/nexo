import { mount, signal, View } from "nsh";
import { NewThreadDialog } from "../src/newThreadDialog";
import { groupProjects } from "../src/projectGrouping";

function Probe() {
  const identified = signal(false);
  setTimeout(() => identified.set(true), 2500);
  const projects = [
    { id: "a", daemonId: "a", environmentId: "local", path: "/work/a", label: "Alpha" },
    { id: "b", daemonId: "b", environmentId: "local", path: "/work/b", label: "Beta" },
  ];
  return <View><NewThreadDialog
    environments={() => [{ id: "local", label: "This Mac", ready: true }]}
    groups={() => groupProjects(projects, () => identified() ? "example.com/team/shared" : null)}
    currentProjectId={() => "a"} currentAgent={() => "pi"}
    sessions={() => []} sessionsProblem={() => null} onAgent={() => {}}
    busy={() => false} error={() => ""}
    onChoose={() => {}} onClose={() => {}}
  /></View>;
}
mount(Probe);
