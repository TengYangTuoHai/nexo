/**
 * The machines this phone controls: the only way it reaches a daemon.
 *
 * A phone has no ssh config and no agent, so a machine is an account — host, port,
 * user and one secret — saved in the app's own storage. The connection is an SSH
 * client inside the app (photo of the desktop's `ssh -L`), so what it reaches on
 * the other side is the same daemon a desktop window talks to.
 *
 * The list shows each machine's connection, its refusal in the daemon's own words,
 * and the way back: re-saving an account replaces it, keeping the host key it was
 * first trusted with.
 */

import { signal } from "nsh";
import { Button, Input } from "nsh/base";
import { View, Text, Scroll, safeAreaInsets } from "nsh";
import {
  addAccount,
  environmentBusy,
  environmentError,
  environmentSessions,
  removeEnvironment,
  retryEnvironment,
} from "../environments";
import type { EnvironmentSession } from "../environments";
import { ButtonText, Field, Form, Label, Rule, Section, Segments } from "./components";
import { c } from "./components";

type Auth = "password" | "key";

const host = signal("");
const port = signal("22");
const user = signal("");
const auth = signal<Auth>("password");
const password = signal("");
const privateKey = signal("");
const passphrase = signal("");
const editing = signal<string | null>(null);

function reset(): void {
  host.set("");
  port.set("22");
  user.set("");
  auth.set("password");
  password.set("");
  privateKey.set("");
  passphrase.set("");
  editing.set(null);
}

/** Fills the form from a saved machine, so a wrong password is one edit away. */
function edit(session: EnvironmentSession): void {
  const [accountUser, rest] = (session.target ?? "").split("@");
  const [accountHost, accountPort] = rest.split(":");
  host.set(accountHost ?? "");
  port.set(accountPort ?? "22");
  user.set(accountUser ?? "");
  auth.set("password");
  password.set("");
  privateKey.set("");
  passphrase.set("");
  editing.set(session.id);
}

function save(): void {
  const hostName = host().trim();
  const userName = user().trim();
  const portNumber = Number(port().trim() === "" ? "22" : port().trim());
  if (hostName === "" || userName === "" || !Number.isFinite(portNumber)) return;
  addAccount({
    host: hostName,
    port: portNumber,
    user: userName,
    password: auth() === "password" ? password() : "",
    privateKey: auth() === "key" ? privateKey() : "",
    passphrase: auth() === "key" ? passphrase() : "",
  });
  reset();
}

function statusOf(session: EnvironmentSession): string {
  if (session.status === "live") return "Connected";
  if (session.status === "connecting") return "Connecting…";
  if (session.status === "down") return session.error === "" ? "Not connected" : session.error;
  return "Off";
}

export function EnvironmentsSheet() {
  const insets = safeAreaInsets();
  const canSave = () =>
    host().trim() !== "" &&
    user().trim() !== "" &&
    (auth() === "password" ? password() !== "" : privateKey().trim() !== "") &&
    environmentBusy() === null;
  return (
    <Form>
      <Section
        title="Machines"
        footer="Nexo runs the work on these machines over SSH. This phone does not run an agent of its own."
      >
        {environmentSessions().length === 0 ? (
          <View style={{ padding: 16 }}>
            <Label tone="muted" size={14}>
              No machines yet.
            </Label>
          </View>
        ) : (
          <Each of={environmentSessions()} key={(session) => session.id}>
            {(session, index) => (
              <View>
                {index() === 0 ? null : <Rule />}
                <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 4 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ color: c().text, fontSize: 16, fontWeight: "500", flex: 1, numberOfLines: 1 }}>{session().label}</Text>
                    <Text style={{ color: session().status === "live" ? c().working : session().status === "down" ? c().failed : c().muted, fontSize: 12 }}>
                      {statusOf(session())}
                    </Text>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 14, paddingTop: 4 }}>
                    <Button accessibilityLabel={`Reconnect ${session().label}`} onPress={() => void retryEnvironment(session().id)} style={{ minHeight: 32, justifyContent: "center" }}>
                      <Text style={{ color: c().accent, fontSize: 13 }}>Reconnect</Text>
                    </Button>
                    <Button accessibilityLabel={`Change ${session().label}`} onPress={() => edit(session())} style={{ minHeight: 32, justifyContent: "center" }}>
                      <Text style={{ color: c().accent, fontSize: 13 }}>Credentials</Text>
                    </Button>
                    <View style={{ flex: 1 }} />
                    <Button accessibilityLabel={`Remove ${session().label}`} onPress={() => removeEnvironment(session().id)} style={{ minHeight: 32, justifyContent: "center" }}>
                      <Text style={{ color: c().failed, fontSize: 13 }}>Remove</Text>
                    </Button>
                  </View>
                </View>
              </View>
            )}
          </Each>
        )}
      </Section>

      <Section
        title={editing() === null ? "Add a machine" : "Update the machine"}
        footer="The password or key stays on this device. The first connection trusts the machine's host key and pins it."
      >
        <Field title="Host" placeholder="mac.local or 192.168.1.20" value={host()} onChange={host.set} testID="environment-host" />
        <Rule />
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Field title="User" placeholder="user name" value={user()} onChange={user.set} testID="environment-user" />
          </View>
          <View style={{ width: 1, height: 24, backgroundColor: c().separator }} />
          <View style={{ width: 96 }}>
            <Field title="Port" placeholder="22" value={port()} onChange={port.set} testID="environment-port" number />
          </View>
        </View>
        <Rule />
        <View style={{ padding: 10 }}>
          <Segments
            options={[
              ["Password", "password"],
              ["Private key", "key"],
            ] as const}
            value={auth()}
            change={(value) => auth.set(value)}
          />
        </View>
        {auth() === "password" ? (
          <Field title="Password" placeholder="the machine's password" value={password()} onChange={password.set} testID="environment-password" secret />
        ) : (
          <View>
            <Field
              placeholder="Paste an OpenSSH private key"
              value={privateKey()}
              onChange={privateKey.set}
              testID="environment-key"
              multiline
              mono
            />
            <Rule />
            <Field title="Passphrase" placeholder="optional" value={passphrase()} onChange={passphrase.set} testID="environment-passphrase" secret />
          </View>
        )}
      </Section>

      {environmentError() !== null ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Label tone="failed" size={13}>
            {environmentError() ?? ""}
          </Label>
        </View>
      ) : null}

      <View style={{ paddingHorizontal: 16 }}>
        <ButtonText title={environmentBusy() === null ? "Save and connect" : "Saving…"} primary disabled={!canSave()} action={save} />
      </View>

      <View style={{ height: Math.max(insets().bottom, 16) }} />
    </Form>
  );
}
