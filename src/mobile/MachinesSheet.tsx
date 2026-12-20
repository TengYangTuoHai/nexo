/**
 * The machines this phone controls: the only way it reaches a daemon.
 *
 * A phone has no ssh config and no agent, so a machine is an account — host,
 * port, user, one secret — saved in the app's own storage, optionally reached
 * through another saved machine (`ProxyJump`). The connection is an SSH client
 * inside the app, so what it reaches on the other side is the same daemon a
 * desktop window talks to.
 *
 * One sheet holds all of it: the list, a machine's editor, the keys it signs in
 * with, and the choosers for a key and a jump host. Its header is the same
 * header throughout — the title, the way back, the Save button — and the body
 * changes under it, because a navigation stack inside a dialog has no back
 * affordance of its own. Every rule about what may be saved lives in
 * `nexo-core`; this file only asks.
 */

import { View, signal } from "nsh";
import type { JSX } from "nsh";
import { Button } from "nsh/base";
import {
  beginEnvironments,
  clearLanError,
  discoveredLanHosts,
  environmentBusy,
  environmentError,
  environmentSessions,
  forgetHostKey,
  lanError,
  lanScanning,
  pairLanHost,
  remoteEnvironment,
  remoteEnvironmentList,
  removeEnvironment,
  retryEnvironment,
  saveEnvironment,
  scanLan,
} from "../environments";
import type { DiscoveredLanHost, EnvironmentSession, RemoteEnvironment } from "../environments";
import { clearKeysError, refreshKeys, sshKey, sshKeyName, sshKeys } from "../sshKeys";
import {
  ButtonText,
  ChoiceRow,
  Field,
  Form,
  Label,
  LinkRow,
  Row,
  SheetScreen,
  Rule,
  Section,
  Segments,
  c,
} from "./components";
import {
  AddKeyForm,
  KeyDetail,
  KeysList,
  beginNewKey,
  canSaveNewKey,
  openKeyDetail,
  saveNewKey,
  selectedKeyId,
} from "./KeysSheet";

/** Which body the sheet shows. */
type Route = "machines" | "machine" | "http-machine" | "pair" | "keys" | "key" | "add-key" | "pick-key" | "pick-jump";

const route = signal<Route>("machines");
/** Where the add-key form came from, so its Save returns there. */
const addKeyFrom = signal<Route>("keys");

/** The machine being edited, `null` for a new one. */
const editing = signal<string | null>(null);
const name = signal("");
const host = signal("");
const port = signal("22");
const user = signal("");
const auth = signal<"password" | "key">("password");
const password = signal("");
const keyId = signal("");
const via = signal("");
/** Whether the machine being edited already had a credential the editor may keep. */
const savedPassword = signal(false);
const savedKey = signal(false);
/** LAN HTTP pairing draft. */
const pairName = signal("");
const pairHost = signal("");
const pairPort = signal("");
const pairCode = signal("");
const pairFromDiscovery = signal(false);

/** Opens the sheet with what this device currently has saved. */
export function beginMachines(): void {
  route.set("machines");
  clearLanError();
  beginEnvironments();
  refreshKeys();
  void scanLan();
}

function beginPair(found: DiscoveredLanHost | null): void {
  clearLanError();
  pairCode.set("");
  if (found === null) {
    pairName.set("");
    pairHost.set("");
    pairPort.set("");
    pairFromDiscovery.set(false);
  } else {
    pairName.set(found.name);
    pairHost.set(found.host);
    pairPort.set(String(found.port));
    pairFromDiscovery.set(true);
  }
  route.set("pair");
}

function beginMachine(row: RemoteEnvironment | null): void {
  clearKeysError();
  if (row === null) {
    editing.set(null);
    name.set("");
    host.set("");
    port.set("22");
    user.set("");
    auth.set("password");
    password.set("");
    keyId.set("");
    via.set("");
    savedPassword.set(false);
    savedKey.set(false);
  } else {
    editing.set(row.target);
    name.set(row.name);
    host.set(row.host ?? "");
    port.set(String(row.port ?? 22));
    user.set(row.user ?? "");
    auth.set(row.keyId !== "" || row.hasInlineKey ? "key" : "password");
    password.set("");
    keyId.set(row.keyId);
    via.set(row.via);
    savedPassword.set(row.hasPassword);
    savedKey.set(row.hasInlineKey);
  }
  route.set("machine");
}

/** The key the picker chose. */
function chooseKey(id: string): void {
  keyId.set(id);
  auth.set("key");
  savedKey.set(false);
}

/** The jump host the picker chose, empty for a direct connection. */
function chooseJump(target: string): void {
  via.set(target);
  route.set("machine");
}

function back(): void {
  switch (route()) {
    case "machine":
    case "http-machine":
    case "pair":
    case "keys":
      route.set("machines");
      break;
    case "key":
      route.set("keys");
      break;
    case "add-key":
      route.set(addKeyFrom());
      break;
    case "pick-key":
    case "pick-jump":
      route.set("machine");
      break;
    default:
      break;
  }
}

/** What a machine's row says about its link. */
function statusOf(session: EnvironmentSession): string {
  if (session.status === "live") return "Connected";
  if (session.status === "connecting") return session.stage === "" ? "Connecting…" : stageText(session.stage);
  if (session.status === "down") return session.error === "" ? "Not connected" : session.error;
  return "Off";
}

/** What the connection is doing before the daemon answers. */
function stageText(stage: EnvironmentSession["stage"]): string {
  switch (stage) {
    case "connecting":
      return "Connecting to machine…";
    case "checking":
      return "Checking daemon…";
    case "downloading":
      return "Downloading daemon…";
    case "installing":
      return "Installing daemon…";
    case "starting":
      return "Starting daemon…";
    case "forwarding":
      return "Opening SSH forward…";
    default:
      return "Connecting…";
  }
}

/** What a machine is reached through, when it is not direct. */
function jumpLabel(target: string): string {
  if (target === "") return "";
  return `via ${remoteEnvironment(target)?.name || target}`;
}

/** The sheet's title, which follows what the body is about. */
function titleOf(): string {
  switch (route()) {
    case "machine":
      return editing() === null ? "New machine" : name() || editing() || "Machine";
    case "http-machine":
      return remoteEnvironment(editing() ?? "")?.name || editing() || "LAN host";
    case "pair":
      return pairFromDiscovery() ? pairName() || "Pair host" : "Connect over LAN";
    case "keys":
      return "SSH keys";
    case "key":
      return sshKey(selectedKeyId())?.name ?? "Key";
    case "add-key":
      return "Add a key";
    case "pick-key":
      return "Key";
    case "pick-jump":
      return "Jump host";
    default:
      return "Machines";
  }
}

/** Saves the editor's fields and says whether the machine was kept. */
function saveMachineNow(): boolean {
  const number = Number(port().trim() === "" ? "22" : port().trim());
  saveEnvironment(editing(), {
    name: name().trim(),
    host: host().trim(),
    port: number,
    user: user().trim(),
    password: auth() === "password" ? password() : "",
    privateKey: "",
    passphrase: "",
    keyId: auth() === "key" ? keyId() : "",
    via: via(),
  });
  return environmentError() === null;
}

function openAddKey(from: Route): void {
  addKeyFrom.set(from);
  beginNewKey();
  route.set("add-key");
}

/** Saves the add-key form, then goes back to where it was opened from — or to the
 * machine that was waiting for the key. */
function saveKeyNow(): void {
  const id = saveNewKey();
  if (id === null) return;
  if (addKeyFrom() === "pick-key") {
    chooseKey(id);
    route.set("machine");
    return;
  }
  route.set("keys");
}

/** The machines that sign in with the key the detail form shows. */
function usedBy(): string[] {
  const id = selectedKeyId();
  if (id === null) return [];
  return remoteEnvironmentList()
    .filter((row) => row.keyId === id)
    .map((row) => row.name || row.target);
}

function canPair(): boolean {
  if (pairHost().trim() === "" || pairCode().trim() === "") return false;
  const portNum = Number(pairPort().trim());
  if (!Number.isFinite(portNum) || portNum <= 0 || portNum > 65535) return false;
  return environmentBusy() === null;
}

async function pairNow(): Promise<void> {
  const portNum = Number(pairPort().trim());
  const ok = await pairLanHost(pairHost(), portNum, pairCode(), pairName());
  if (ok) route.set("machines");
}

export function MachinesSheet(props: { close: () => void }) {
  // The body is chosen here, in the sheet's own render: a child component would
  // keep the screen it was first mounted with.
  const body = (): JSX.Element => {
    switch (route()) {
      case "machine":
        return <MachineForm />;
      case "http-machine":
        return <HttpMachineDetail />;
      case "pair":
        return <PairForm />;
      case "keys":
        return (
          <KeysList
            onOpen={(id) => {
              openKeyDetail(id);
              route.set("key");
            }}
            onAdd={() => openAddKey("keys")}
          />
        );
      case "key":
        return <KeyDetail usedBy={usedBy()} onRemoved={() => route.set("keys")} />;
      case "add-key":
        return (
          <AddKeyForm
            onSaved={(id) => {
              if (addKeyFrom() === "pick-key") {
                chooseKey(id);
                route.set("machine");
              } else {
                route.set("keys");
              }
            }}
          />
        );
      case "pick-key":
        return (
          <KeysList
            pick={{
              current: keyId(),
              onPick: (id) => {
                chooseKey(id);
                route.set("machine");
              },
            }}
            onOpen={(id) => {
              openKeyDetail(id);
              route.set("key");
            }}
            onAdd={() => openAddKey("pick-key")}
          />
        );
      case "pick-jump":
        return <JumpList />;
      default:
        return <MachinesList />;
    }
  };
  const right = (close: () => void): JSX.Element | null => {
    switch (route()) {
      case "machines":
        return <ButtonText title="Done" action={close} />;
      case "keys":
        return <ButtonText title="Done" action={() => route.set("machines")} />;
      case "machine":
        return (
          <ButtonText
            title="Save"
            disabled={!canSaveMachine()}
            action={() => {
              if (saveMachineNow()) route.set("machines");
            }}
            testID="save-machine"
          />
        );
      case "add-key":
        return (
          <ButtonText title="Save" disabled={!canSaveNewKey()} action={saveKeyNow} testID="save-key" />
        );
      case "pair":
        return (
          <ButtonText
            title="Pair"
            disabled={!canPair()}
            action={() => void pairNow()}
            testID="confirm-pair"
          />
        );
      default:
        return null;
    }
  };
  return (
    <SheetScreen
      title={titleOf()}
      left={route() === "machines" ? undefined : <ButtonText title="Back" action={back} testID="sheet-back" />}
      right={right}
      close={props.close}
      onBack={route() === "machines" ? undefined : back}
      testID="machines-sheet"
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      {body()}
    </SheetScreen>
  );
}

/** One machine: what it is called, how it is reached, and how its link is doing. */
function MachineRow(props: { session: EnvironmentSession; index: number; onPress: () => void }) {
  const subtitle = () => {
    const row = remoteEnvironment(props.session.id);
    if (row?.transport === "http") {
      return `LAN · ${row.host ?? ""}:${row.port ?? ""}`;
    }
    return jumpLabel(row?.via ?? "");
  };
  const tone = () => {
    const status = props.session.status;
    if (status === "live") return "accent" as const;
    if (status === "down") return "failed" as const;
    return "muted" as const;
  };
  return (
    <Button
      testID={`machine-row-${props.index}`}
      accessibilityLabel={props.session.label}
      onPress={props.onPress}
      activeStyle={{ opacity: 0.5 }}
      style={{ minHeight: 56, paddingHorizontal: 16, justifyContent: "center" }}
    >
      <Row>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Label size={16} lines={1}>
            {props.session.label}
          </Label>
          {subtitle() === "" ? null : (
            <Label size={12} tone="muted" lines={1}>
              {subtitle()}
            </Label>
          )}
        </View>
        <Label size={13} tone={tone()} lines={2} style={{ flexShrink: 1, textAlign: "right" }}>
          {statusOf(props.session)}
        </Label>
      </Row>
    </Button>
  );
}

/** The machines list, with LAN auto-discovery and the way to SSH machines and keys. */
function MachinesList() {
  const open = (session: EnvironmentSession) => {
    const row = remoteEnvironment(session.id);
    if (row?.transport === "http") {
      editing.set(row.target);
      route.set("http-machine");
      return;
    }
    beginMachine(row);
  };
  const nearby = () =>
    discoveredLanHosts().filter(
      (host) => !remoteEnvironmentList().some((row) => row.target === `http:${host.environmentId}`),
    );
  return (
    <Form>
      <Section
        title="Machines"
        footer="Connect directly to a paired LAN host over HTTP, or add a machine over SSH."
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
                <MachineRow session={session()} index={index()} onPress={() => open(session())} />
              </View>
            )}
          </Each>
        )}
      </Section>

      <Section
        title="Nearby (LAN)"
        footer="Turn on LAN access in desktop Settings → Environments and generate a pairing code to connect without SSH."
      >
        {lanScanning() && nearby().length === 0 ? (
          <View style={{ padding: 16 }}>
            <Label tone="muted" size={14}>
              Scanning local network…
            </Label>
          </View>
        ) : nearby().length === 0 ? (
          <View style={{ padding: 16 }}>
            <Label tone="muted" size={14}>
              No nearby Nexo hosts found.
            </Label>
          </View>
        ) : (
          <Each of={nearby()} key={(host) => host.environmentId}>
            {(host, index) => (
              <View>
                {index() === 0 ? null : <Rule />}
                <Button
                  testID={`lan-host-${index()}`}
                  accessibilityLabel={host().name}
                  onPress={() => beginPair(host())}
                  activeStyle={{ opacity: 0.5 }}
                  style={{ minHeight: 56, paddingHorizontal: 16, justifyContent: "center" }}
                >
                  <Row>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Label size={16} lines={1}>
                        {host().name}
                      </Label>
                      <Label size={12} tone="muted" lines={1}>
                        {`${host().host}:${host().port}${host().version ? ` · v${host().version}` : ""}`}
                      </Label>
                    </View>
                    <Label size={13} tone="accent">
                      Pair
                    </Label>
                  </Row>
                </Button>
              </View>
            )}
          </Each>
        )}
        <Rule />
        <LinkRow
          title={lanScanning() ? "Scanning…" : "Scan again"}
          value=""
          action={() => void scanLan()}
          testID="scan-lan"
        />
        <Rule />
        <LinkRow
          title="Connect with address"
          value=""
          action={() => beginPair(null)}
          testID="pair-manual"
        />
      </Section>

      {lanError() !== null ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Label tone="failed" size={13} lines={4}>
            {lanError() ?? ""}
          </Label>
        </View>
      ) : null}

      <Section title="Keys" footer="A key signs in to every machine it is chosen on; its text never leaves this device.">
        <LinkRow title="SSH keys" value={`${sshKeys().length}`} action={() => route.set("keys")} />
      </Section>

      {environmentError() !== null ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Label tone="failed" size={13} lines={4}>
            {environmentError() ?? ""}
          </Label>
        </View>
      ) : null}

      <View style={{ paddingHorizontal: 16 }}>
        <ButtonText
          title="Add SSH machine"
          primary
          action={() => beginMachine(null)}
          testID="add-machine"
        />
      </View>

      <View style={{ height: 24 }} />
    </Form>
  );
}

/** Pairing form for a discovered or manually entered LAN HTTP host. */
function PairForm() {
  return (
    <Form>
      <Section
        title="Host"
        footer="Plain HTTP connection on the local network. The pairing code is valid once for 5 minutes."
      >
        <Field title="Name" placeholder="MacBook (optional)" value={pairName()} onChange={pairName.set} testID="pair-name" />
        <Rule />
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Field title="Host" placeholder="192.168.1.20" value={pairHost()} onChange={pairHost.set} testID="pair-host" />
          </View>
          <View style={{ width: 1, height: 24, backgroundColor: c().separator }} />
          <View style={{ width: 148 }}>
            <Field title="Port" placeholder="port" value={pairPort()} onChange={pairPort.set} testID="pair-port" number />
          </View>
        </View>
      </Section>

      <Section title="Pairing code">
        <Field
          title="Code"
          placeholder="6-digit code"
          value={pairCode()}
          onChange={pairCode.set}
          testID="pair-code"
          number
        />
      </Section>

      {lanError() !== null ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Label tone="failed" size={13} lines={4}>
            {lanError() ?? ""}
          </Label>
        </View>
      ) : null}

      <View style={{ paddingHorizontal: 16 }}>
        <ButtonText
          title={environmentBusy() !== null ? "Pairing…" : "Pair host"}
          primary
          disabled={!canPair()}
          action={() => void pairNow()}
          testID="pair-submit"
        />
      </View>

      <View style={{ height: 24 }} />
    </Form>
  );
}

/** Detail view for a saved paired LAN HTTP host. */
function HttpMachineDetail() {
  const row = () => remoteEnvironment(editing() ?? "");
  const session = () => environmentSessions().find((s) => s.id === editing()) ?? null;
  const reconnect = () => {
    const target = editing();
    if (target !== null) void retryEnvironment(target);
  };
  const remove = () => {
    const target = editing();
    if (target === null) return;
    removeEnvironment(target);
    if (environmentError() === null) route.set("machines");
  };
  return (
    <Form>
      <Section
        title="LAN host"
        footer="Connected directly over plain HTTP using a revocable device token."
      >
        <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 4 }}>
          <Label size={16}>{row()?.name || editing() || "LAN host"}</Label>
          <Label size={13} tone="muted" mono>
            {`${row()?.host ?? ""}:${row()?.port ?? ""}`}
          </Label>
          {session() === null ? null : (
            <Label size={13} tone={session()?.status === "live" ? "accent" : session()?.status === "down" ? "failed" : "muted"} lines={3}>
              {statusOf(session()!)}
            </Label>
          )}
        </View>
      </Section>

      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <ButtonText title="Reconnect" action={reconnect} disabled={environmentBusy() !== null} />
        <ButtonText title="Remove machine" danger action={remove} disabled={environmentBusy() !== null} />
      </View>

      <View style={{ height: 24 }} />
    </Form>
  );
}

/** Whether the editor's fields make a machine that could connect. */
function canSaveMachine(): boolean {
  if (host().trim() === "" || user().trim() === "") return false;
  const number = Number(port().trim() === "" ? "22" : port().trim());
  if (!Number.isFinite(number) || number <= 0 || number > 65535) return false;
  if (environmentBusy() !== null) return false;
  if (auth() === "password") {
    return password() !== "" || (editing() !== null && savedPassword());
  }
  return keyId() !== "" || (editing() !== null && savedKey());
}

function MachineForm() {
  const reconnect = () => {
    const target = editing();
    if (target !== null) void retryEnvironment(target);
  };
  const forget = () => {
    const target = editing();
    if (target !== null) forgetHostKey(target);
  };
  const remove = () => {
    const target = editing();
    if (target === null) return;
    removeEnvironment(target);
    if (environmentError() === null) route.set("machines");
  };
  const chosenKey = () => {
    if (keyId() !== "") return sshKeyName(keyId());
    if (editing() !== null && savedKey()) return "Saved with this machine";
    return "Choose a key";
  };
  const jumpName = () => (via() === "" ? "Direct" : remoteEnvironment(via())?.name || via());
  const row = () => (editing() === null ? null : remoteEnvironment(editing() ?? ""));
  return (
    <Form>
      <Section title="Machine">
        <Field title="Name" placeholder="studio (optional)" value={name()} onChange={name.set} testID="environment-name" />
        <Rule />
        <Field title="Host" placeholder="mac.local or 192.168.1.20" value={host()} onChange={host.set} testID="environment-host" />
        <Rule />
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Field title="User" placeholder="user name" value={user()} onChange={user.set} testID="environment-user" />
          </View>
          <View style={{ width: 1, height: 24, backgroundColor: c().separator }} />
          <View style={{ width: 128 }}>
            <Field title="Port" placeholder="22" value={port()} onChange={port.set} testID="environment-port" number />
          </View>
        </View>
      </Section>

      <Section title="Sign in">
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
          <Field
            title="Password"
            placeholder={
              editing() !== null && savedPassword() ? "Saved — leave blank to keep it" : "the machine's password"
            }
            value={password()}
            onChange={password.set}
            testID="environment-password"
            secret
          />
        ) : (
          <View>
            <LinkRow title="Key" value={chosenKey()} action={() => route.set("pick-key")} testID="pick-key" />
            {keyId() === "" && !(editing() !== null && savedKey()) ? (
              <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
                <Label size={12} tone="muted" lines={3}>
                  {sshKeys().length === 0
                    ? "No keys yet: add one in SSH keys, then pick it here."
                    : "Pick a key from the list."}
                </Label>
              </View>
            ) : null}
          </View>
        )}
      </Section>

      <Section
        title="Jump host"
        footer="Reach this machine through another saved machine, as ssh -J does. Both machines authenticate, and both host keys are pinned."
      >
        <LinkRow title="Jump host" value={jumpName()} action={() => route.set("pick-jump")} testID="pick-jump" />
      </Section>

      {editing() !== null && (row()?.hostKey ?? "") !== "" ? (
        <Section
          title="Host key"
          footer="A machine that presents a different key later is refused. Forget it if you reinstalled the machine and trust the new one."
        >
          <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 10 }}>
            <Label size={11} mono lines={3}>
              {row()?.hostKey ?? ""}
            </Label>
            <ButtonText title="Forget this key" danger action={forget} />
          </View>
        </Section>
      ) : null}

      {environmentError() !== null ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Label tone="failed" size={13} lines={5}>
            {environmentError() ?? ""}
          </Label>
        </View>
      ) : null}

      {editing() === null ? null : (
        <View style={{ paddingHorizontal: 16, gap: 12 }}>
          <ButtonText title="Reconnect" action={reconnect} disabled={environmentBusy() !== null} />
          <ButtonText title="Remove machine" danger action={remove} disabled={environmentBusy() !== null} />
        </View>
      )}

      <View style={{ height: 24 }} />
    </Form>
  );
}

/** The machines a jump host may be, with "Direct" first. */
function JumpList() {
  const others = () => environmentSessions().filter((session) => session.id !== editing());
  return (
    <Form>
      <Section footer="Direct reaches the machine through this device's own network, with no other machine in the way.">
        <ChoiceRow
          title="Direct"
          detail="No jump host"
          selected={via() === ""}
          onPress={() => chooseJump("")}
        />
      </Section>

      <Section title="Machines">
        {others().length === 0 ? (
          <View style={{ padding: 16 }}>
            <Label tone="muted" size={14}>
              No other machines yet.
            </Label>
          </View>
        ) : (
          <Each of={others()} key={(session) => session.id}>
            {(session) => (
              <ChoiceRow
                title={session().label}
                detail={remoteEnvironment(session().id)?.host ?? ""}
                selected={via() === session().id}
                onPress={() => chooseJump(session().id)}
              />
            )}
          </Each>
        )}
      </Section>

      <View style={{ height: 24 }} />
    </Form>
  );
}
