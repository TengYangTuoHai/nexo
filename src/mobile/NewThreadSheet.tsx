/**
 * Starting a thread from the phone: pick the project it belongs to.
 *
 * A thread's environment follows its project, so this list is the projects of
 * every connected machine. A project is registered by a desktop window (the path
 * is chosen on the machine that has it); a phone picks among them.
 */

import { View, Text, Scroll } from "nsh";
import { Button } from "nsh/base";
import { environmentSessions } from "../environments";
import { projectActionBusy, projectActionError, projectGroups, startNewThread } from "../appModel";
import { projectMark } from "../projectIdentity";
import { c } from "./components";
import { Icon } from "../ui";
import chevronRightIcon from "../../assets/icons/chevron-right.svg";

export function NewThreadSheet(props: { close: () => void }) {
  const groups = () => projectGroups();
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ padding: 16, gap: 12 }}>
          {groups().length === 0 ? (
            <View style={{ paddingTop: 24, gap: 8 }}>
              <Text style={{ color: c().text, fontSize: 17, fontWeight: "500" }}>No projects yet</Text>
              <Text style={{ color: c().muted, fontSize: 13, lineHeight: 19 }}>
                A project is a folder on one of your machines. Add one from the desktop app, and it shows up here.
              </Text>
            </View>
          ) : null}
          <Each of={groups()} key={(group) => group.id}>
            {(group) => {
              const mark = () => projectMark(group().label);
              const environment = () => environmentSessions().find((session) => session.id === group().representative.environmentId);
              const ready = () => environment()?.status === "live";
              return (
                <Button
                  accessibilityLabel={group().label}
                  disabled={projectActionBusy() || !ready()}
                  onPress={() => {
                    startNewThread(group().representative.id);
                    props.close();
                  }}
                  activeStyle={{ opacity: 0.5 }}
                  style={{
                    width: "100%",
                    minHeight: 58,
                    paddingHorizontal: 14,
                    justifyContent: "center",
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: c().border,
                    backgroundColor: c().card,
                    opacity: projectActionBusy() || !ready() ? 0.5 : 1,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 12, width: "100%" }}>
                    <View style={{ width: 30, height: 30, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: mark().tint }}>
                      <Text style={{ color: mark().color, fontSize: 12, fontWeight: "700", fontFamily: "ui-monospace" }}>{mark().monogram}</Text>
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ color: c().text, fontSize: 16, fontWeight: "500", numberOfLines: 1 }}>{group().label}</Text>
                      <Text style={{ color: c().muted, fontSize: 12, numberOfLines: 1 }}>{group().representative.path}</Text>
                    </View>
                    <Icon src={chevronRightIcon} size={15} tint={c().dim} />
                  </View>
                </Button>
              );
            }}
          </Each>
          {projectActionError() !== "" ? (
            <Text style={{ color: c().failed, fontSize: 13 }}>{projectActionError()}</Text>
          ) : null}
        </View>
      </Scroll>
    </View>
  );
}
