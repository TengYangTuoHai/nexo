/**
 * The keys this device signs in with.
 *
 * A key is added once — pasted, or read from the file it sits in — named, and
 * then chosen by name wherever a machine needs one. Its detail form shows the
 * public half to copy into a machine's `authorized_keys`; the private text never
 * leaves the native side.
 *
 * These are the sheet's contents, not its pages: the machines sheet owns one
 * header (its title, the way back, the Save button) and swaps the body under it,
 * because a stack nested in a dialog has no back affordance of its own.
 */

import { Clipboard, Picker, View, signal } from "nsh";
import {
  ButtonText,
  ChoiceRow,
  Field,
  Form,
  Label,
  Rule,
  Section,
  Segments,
} from "./components";
import {
  clearKeysError,
  deleteKey,
  keysBusy,
  keysError,
  renameKey,
  saveKey,
  sshKey,
  sshKeys,
} from "../sshKeys";
import type { SshKey } from "../sshKeys";

/** The key a detail form is about. */
const selected = signal<string | null>(null);
const nameDraft = signal("");
const confirming = signal(false);
const copied = signal(false);

/** The add form's own fields, reset when it opens. */
const source = signal<"paste" | "file">("paste");
const keyName = signal("");
const keyText = signal("");
const keyPassphrase = signal("");
const keyFileName = signal<string | null>(null);
const fileError = signal<string | null>(null);
const revealed = signal(false);
const picking = signal(false);

/** The key a detail form shows, for the machine list's "used by". */
export function selectedKeyId(): string | null {
  return selected();
}

/** Opens a key's detail form and fills its name field. */
export function openKeyDetail(id: string): void {
  const key = sshKey(id);
  selected.set(id);
  nameDraft.set(key?.name ?? "");
  confirming.set(false);
  copied.set(false);
  clearKeysError();
}

/** Clears the add form, so a second key does not start with the first one's text. */
export function beginNewKey(): void {
  source.set("paste");
  keyName.set("");
  keyText.set("");
  keyPassphrase.set("");
  keyFileName.set(null);
  fileError.set(null);
  revealed.set(false);
  clearKeysError();
}

/** Whether the add form has something to save. */
export function canSaveNewKey(): boolean {
  return keyText().trim() !== "" && keysBusy() === null;
}

/** Saves what the add form holds. The header's Save and the button in the form
 * both come here; the caller decides where to go when an id comes back. */
export function saveNewKey(): string | null {
  return saveKey({ name: keyName(), privateKey: keyText(), passphrase: keyPassphrase() });
}

/** One line under a key's name: its type, then enough fingerprint to tell it
 * apart from a namesake. */
function subtitle(key: SshKey): string {
  const print = key.fingerprint.length > 18 ? `${key.fingerprint.slice(0, 18)}…` : key.fingerprint;
  return [key.type, print].filter((part) => part !== "").join(" · ");
}

/** Every key, or the same list as a chooser. */
export function KeysList(props: {
  pick?: { current: string | null; onPick: (id: string) => void };
  onOpen: (id: string) => void;
  onAdd: () => void;
}) {
  return (
    <Form>
      <Section
        title="Keys"
        footer="A key opens every machine it is chosen on. Its text stays on this device; the public half is what goes into a machine's authorized_keys."
      >
        {sshKeys().length === 0 ? (
          <View style={{ padding: 16 }}>
            <Label tone="muted" size={14}>
              No keys yet.
            </Label>
          </View>
        ) : (
          <Each of={sshKeys()} key={(key) => key.id}>
            {(key) => (
              <View>
                <ChoiceRow
                  title={key().name}
                  detail={subtitle(key())}
                  selected={props.pick !== undefined && props.pick.current === key().id}
                  onPress={() => {
                    if (props.pick !== undefined) props.pick.onPick(key().id);
                    else props.onOpen(key().id);
                  }}
                />
              </View>
            )}
          </Each>
        )}
      </Section>

      {keysError() !== null ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Label tone="failed" size={13} lines={4}>
            {keysError() ?? ""}
          </Label>
        </View>
      ) : null}

      <View style={{ paddingHorizontal: 16 }}>
        <ButtonText title="Add a key" primary disabled={keysBusy() !== null} action={props.onAdd} testID="add-key" />
      </View>

      <View style={{ height: 24 }} />
    </Form>
  );
}

/** One key: its name, what it is, the line to copy, and the machines that use it. */
export function KeyDetail(props: { usedBy: string[]; onRemoved: () => void }) {
  const key = () => sshKey(selected());
  const remember = () => {
    const id = selected();
    if (id !== null) renameKey(id, nameDraft());
  };
  const copy = () => {
    const publicKey = key()?.publicKey ?? "";
    if (publicKey === "") return;
    void Clipboard.writeText(publicKey).then((result) => {
      /* Only a write the platform took shows the feedback; a refused one must
       * leave the row as it is. */
      if (result === "failed") return;
      copied.set(true);
      setTimeout(() => copied.set(false), 1800);
    });
  };
  const remove = () => {
    const id = selected();
    if (id === null) return;
    if (deleteKey(id)) {
      confirming.set(false);
      props.onRemoved();
    }
  };
  return (
    <Form>
      <Section title="Name">
        <Field
          placeholder="studio"
          value={nameDraft()}
          onChange={nameDraft.set}
          onSubmit={remember}
          onBlur={remember}
          testID="key-name"
        />
      </Section>

      <Section title="Key">
        <LabeledValue title="Type" value={key()?.type ?? ""} />
        <Rule />
        <LabeledValue title="Fingerprint" value={key()?.fingerprint ?? ""} mono />
        <Rule />
        <LabeledValue title="Added" value={new Date(key()?.addedAtMs ?? 0).toLocaleDateString()} />
      </Section>

      <Section
        title="Public half"
        footer="Put this line into the machine's authorized_keys when the key is not there yet."
      >
        <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 10 }}>
          <Label size={11} mono lines={6}>
            {key()?.publicKey ?? ""}
          </Label>
          <ButtonText
            title={copied() ? "Copied" : "Copy public key"}
            action={copy}
            disabled={(key()?.publicKey ?? "") === ""}
          />
        </View>
      </Section>

      {props.usedBy.length > 0 ? (
        <Section
          title="Used by"
          footer="A key that signs in to a machine cannot be removed; give that machine another key first."
        >
          <Each of={props.usedBy} key={(label) => label}>
            {(label) => (
              <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
                <Label size={16}>{label()}</Label>
              </View>
            )}
          </Each>
        </Section>
      ) : null}

      {keysError() !== null ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Label tone="failed" size={13} lines={4}>
            {keysError() ?? ""}
          </Label>
        </View>
      ) : null}

      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        {confirming() ? (
          <View style={{ gap: 8 }}>
            <Label size={13} tone="muted">
              The key leaves this device. Machines that sign in with it need another one.
            </Label>
            <ButtonText title="Remove the key" danger action={remove} />
            <ButtonText title="Keep it" action={() => confirming.set(false)} />
          </View>
        ) : (
          <ButtonText
            title="Remove key"
            danger
            disabled={props.usedBy.length > 0}
            action={() => {
              clearKeysError();
              confirming.set(true);
            }}
          />
        )}
      </View>

      <View style={{ height: 24 }} />
    </Form>
  );
}

/** Adding a key: one form for both ways in, with the switch at the top. */
export function AddKeyForm(props: { onSaved: (id: string) => void }) {
  const chooseFile = async () => {
    picking.set(true);
    fileError.set(null);
    try {
      const picked = await Picker.pickFiles({ multiple: false });
      const file = picked[0]?.file;
      if (file === undefined) return;
      if (file === null) {
        fileError.set(picked[0].name + " is too large to read");
        return;
      }
      const text = await file.text();
      keyText.set(text);
      keyFileName.set(file.name);
      if (keyName().trim() === "") keyName.set(file.name);
    } catch (failure: unknown) {
      fileError.set(failure instanceof Error ? failure.message : String(failure));
    } finally {
      picking.set(false);
    }
  };
  const save = () => {
    const id = saveNewKey();
    if (id !== null) props.onSaved(id);
  };
  return (
    <Form>
      <Section title="Name">
        <Field
          placeholder="work laptop"
          value={keyName()}
          onChange={keyName.set}
          testID="key-name-field"
        />
      </Section>

      <Section>
        <View style={{ padding: 10 }}>
          <Segments
            options={[
              ["Paste", "paste"],
              ["File", "file"],
            ] as const}
            value={source()}
            change={(value) => source.set(value)}
          />
        </View>
      </Section>

      {source() === "paste" ? (
        <Section
          title="Private key"
          footer="ED25519 and ECDSA keys work. The key goes into this device's own storage and leaves it only to sign in."
        >
          <Field
            placeholder="Paste an OpenSSH private key"
            value={keyText()}
            onChange={keyText.set}
            testID="key-text"
            multiline
            mono
          />
        </Section>
      ) : (
        <Section
          title="Key file"
          footer="Any text file with a private key in it: an id_ed25519, a .pem, an export from another app."
        >
          <ButtonText
            title={keyFileName() ?? "Choose a key file…"}
            disabled={picking()}
            action={() => void chooseFile()}
          />
          {keyText().trim() !== "" ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 8 }}>
              <ButtonText
                title={revealed() ? "Hide the contents" : "Show the contents"}
                action={() => revealed.set(!revealed())}
              />
              {revealed() ? (
                <View style={{ paddingVertical: 8 }}>
                  <Label size={10} mono lines={10}>
                    {keyText()}
                  </Label>
                </View>
              ) : null}
            </View>
          ) : null}
          {fileError() !== null ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
              <Label tone="failed" size={13}>
                {fileError() ?? ""}
              </Label>
            </View>
          ) : null}
        </Section>
      )}

      <Section title="Passphrase" footer="Only for a key that has one; leave it empty otherwise.">
        <Field
          title="Passphrase"
          placeholder="optional"
          value={keyPassphrase()}
          onChange={keyPassphrase.set}
          testID="key-passphrase"
          secret
        />
      </Section>

      {keysError() !== null ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Label tone="failed" size={13} lines={4}>
            {keysError() ?? ""}
          </Label>
        </View>
      ) : null}

      <View style={{ paddingHorizontal: 16 }}>
        <ButtonText
          title="Save the key"
          primary
          disabled={!canSaveNewKey()}
          action={save}
          testID="save-key-body"
        />
      </View>

      <View style={{ height: 24 }} />
    </Form>
  );
}

/** A labelled value, right-aligned like the system's grouped rows. */
function LabeledValue(props: { title: string; value: string; mono?: boolean }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: 48,
        paddingHorizontal: 16,
        gap: 12,
      }}
    >
      <Label>{props.title}</Label>
      <View style={{ flex: 1 }} />
      <Label
        mono={props.mono}
        size={13}
        tone="muted"
        lines={2}
        style={{ flexShrink: 1, textAlign: "right" }}
      >
        {props.value}
      </Label>
    </View>
  );
}
