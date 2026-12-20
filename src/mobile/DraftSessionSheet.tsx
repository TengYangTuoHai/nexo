/**
 * Mobile sheet for picking a stored harness conversation to continue on a draft.
 */

import { View, signal } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import type { HostSession } from "../appModel";
import { Icon } from "../ui";
import { ButtonText, ChoiceRow, Form, Label, Rule, Section, SheetScreen, c } from "./components";
import searchIcon from "../../assets/icons/search.svg";

export function DraftSessionSheet(props: {
  sessions: () => HostSession[];
  problem: () => string | null;
  current: () => string | null;
  onChoose: (sessionId: string | null) => void;
  onClose: () => void;
}) {
  const query = signal("");
  const filtered = () => {
    const q = query().trim().toLowerCase();
    const list = props.sessions();
    if (q === "") return list;
    return list.filter(
      (session) =>
        session.title.toLowerCase().includes(q) ||
        session.cwd.toLowerCase().includes(q) ||
        session.sessionId.toLowerCase().includes(q),
    );
  };
  return (
    <SheetScreen
      testID="draft-session-dialog"
      title={t("sessions.startOn")}
      right={(close) => <ButtonText title={t("mobile.done")} action={close} />}
      close={props.onClose}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      <View style={{ flex: 1, minHeight: 0 }}>
        <View style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              height: 38,
              borderRadius: 10,
              paddingHorizontal: 10,
              backgroundColor: c().card,
              borderWidth: 1,
              borderColor: c().border,
            }}
          >
            <Icon src={searchIcon} size={16} tint={c().dim} />
            <Input
              testID="draft-session-search"
              value={query()}
              onChange={(event) => query.set(event.value)}
              placeholder={t("sessions.placeholder")}
              autoCorrect={false}
              style={{ flex: 1, height: 36, color: c().text, placeholderColor: c().dim, fontSize: 15, backgroundColor: "transparent", borderWidth: 0, padding: 0 }}
            />
          </View>
        </View>
        <Form>
          <Section title={t("sessions.group")}>
            <ChoiceRow
              testID="draft-session-fresh"
              title={t("sessions.fresh")}
              detail={t("sessions.freshSubtitle")}
              selected={props.current() === null}
              onPress={() => {
                props.onChoose(null);
                props.onClose();
              }}
            />
            <Each of={filtered()} key={(session) => session.sessionId}>
              {(session) => (
                <View>
                  <Rule />
                  <ChoiceRow
                    testID={`draft-session-${session().sessionId}`}
                    title={session().title}
                    detail={session().cwd}
                    selected={props.current() === session().sessionId}
                    onPress={() => {
                      props.onChoose(session().sessionId);
                      props.onClose();
                    }}
                  />
                </View>
              )}
            </Each>
          </Section>
          {props.problem() !== null ? (
            <View style={{ paddingHorizontal: 16 }}>
              <Label size={13} tone="failed" lines={4}>
                {props.problem() ?? ""}
              </Label>
            </View>
          ) : null}
        </Form>
      </View>
    </SheetScreen>
  );
}
