/**
 * Android Material 3 SSH Keys pages (list/picker, detail, add).
 *
 * Fully localized and styled as native Material 3 pages rather than sub-views
 * inside a bottom sheet.
 */

import { cleanup, Clipboard, Picker, View, signal } from "nsh";
import { AlertDialog } from "nsh/base";
import { t } from "nsh/i18n";
import {
  clearKeysError,
  deleteKey,
  keysBusy,
  keysError,
  renameKey,
  saveKey,
  sshKey,
  sshKeys,
} from "../../sshKeys";
import type { SshKey } from "../../sshKeys";
import { remoteEnvironmentList } from "../../environments";
import { m3 } from "../../theme";
import {
  M3Banner,
  M3Button,
  M3ChoiceItem,
  M3Divider,
  M3InfoRow,
  M3ListItem,
  M3Page,
  M3ScrollForm,
  M3Section,
  M3SegmentedButton,
  M3Text,
  M3TextField,
} from "./ui";

const selected = signal<string | null>(null);
const nameDraft = signal("");
const copied = signal(false);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

function clearCopiedTimer(): void {
  if (copiedTimer !== null) {
    clearTimeout(copiedTimer);
    copiedTimer = null;
  }
}

const source = signal<"paste" | "file">("paste");
const keyName = signal("");
const keyText = signal("");
const keyPassphrase = signal("");
const keyFileName = signal<string | null>(null);
const fileError = signal<string | null>(null);
const revealed = signal(false);
const picking = signal(false);

export function openAndroidKeyDetail(id: string): void {
  const key = sshKey(id);
  selected.set(id);
  nameDraft.set(key?.name ?? "");
  clearCopiedTimer();
  copied.set(false);
  clearKeysError();
}

export function beginAndroidNewKey(): void {
  source.set("paste");
  keyName.set("");
  keyText.set("");
  keyPassphrase.set("");
  keyFileName.set(null);
  fileError.set(null);
  revealed.set(false);
  clearKeysError();
}

function subtitle(key: SshKey): string {
  const print = key.fingerprint.length > 18 ? `${key.fingerprint.slice(0, 18)}…` : key.fingerprint;
  return [key.type, print].filter((part) => part !== "").join(" · ");
}

export function AndroidKeysPage(props: {
  pick?: { current: string | null; onPick: (id: string) => void };
  onBack: () => void;
  onOpenDetail: (id: string) => void;
  onAdd: () => void;
}) {
  return (
    <M3Page
      testID="keys-page"
      title={props.pick ? t("mobile.machinesSheet.key") : t("mobile.keys.title")}
      onBack={props.onBack}
    >
      <M3ScrollForm>
        {keysError() !== null ? <M3Banner tone="error" message={keysError() ?? ""} /> : null}

        <M3Section title={t("mobile.keys.title")} footer={t("mobile.machinesSheet.keysFooter")}>
          {sshKeys().length === 0 ? (
            <View style={{ padding: 16 }}>
              <M3Text color={m3.onSurfaceVariant}>{t("mobile.keys.noKeysYet")}</M3Text>
            </View>
          ) : (
            <Each of={sshKeys()} key={(key) => key.id}>
              {(key, index) => (
                <View>
                  {index() === 0 ? null : <M3Divider />}
                  <M3ChoiceItem
                    headline={key().name}
                    supportingText={subtitle(key())}
                    selected={props.pick !== undefined && props.pick.current === key().id}
                    onPress={() => {
                      if (props.pick !== undefined) props.pick.onPick(key().id);
                      else props.onOpenDetail(key().id);
                    }}
                  />
                </View>
              )}
            </Each>
          )}
        </M3Section>

        <M3Button
          testID="add-key"
          title={t("mobile.keys.addKey")}
          variant="filled"
          fullWidth
          disabled={keysBusy() !== null}
          onPress={props.onAdd}
        />
      </M3ScrollForm>
    </M3Page>
  );
}

export function AndroidKeyDetailPage(props: { onBack: () => void; onRemoved: () => void }) {
  const key = () => sshKey(selected());
  const usedBy = () => {
    const id = selected();
    if (id === null) return [];
    return remoteEnvironmentList()
      .filter((row) => row.keyId === id)
      .map((row) => row.name || row.target);
  };

  const remember = () => {
    const id = selected();
    if (id !== null) renameKey(id, nameDraft());
  };

  cleanup(() => {
    clearCopiedTimer();
  });

  const copy = () => {
    const publicKey = key()?.publicKey ?? "";
    if (publicKey === "") return;
    void Clipboard.writeText(publicKey).then((result) => {
      if (result === "failed") return;
      clearCopiedTimer();
      copied.set(true);
      copiedTimer = setTimeout(() => {
        copiedTimer = null;
        copied.set(false);
      }, 1800);
    });
  };

  const remove = async () => {
    const id = selected();
    if (id === null) return;
    const confirm = await AlertDialog.show({
      title: t("mobile.keys.removeKeyTitle"),
      description: t("mobile.keys.removeKeyBody"),
      actions: [
        { label: t("common.cancel"), role: "cancel", id: "cancel" },
        { label: t("mobile.keys.removeKey"), role: "destructive", id: "remove" },
      ],
    });
    if (confirm.action !== "remove") return;
    if (deleteKey(id)) props.onRemoved();
  };

  return (
    <M3Page
      testID="key-detail-page"
      title={key()?.name ?? t("mobile.machinesSheet.key")}
      onBack={props.onBack}
    >
      <M3ScrollForm>
        {keysError() !== null ? <M3Banner tone="error" message={keysError() ?? ""} /> : null}

        <M3Section title={t("mobile.keys.name")}>
          <View style={{ padding: 16 }}>
            <M3TextField
              testID="key-name"
              label={t("mobile.keys.name")}
              placeholder={t("mobile.keys.namePlaceholder")}
              value={nameDraft()}
              onChange={nameDraft.set}
              onSubmit={remember}
              onBlur={remember}
            />
          </View>
        </M3Section>

        <M3Section title={t("mobile.machinesSheet.key")}>
          <M3InfoRow label={t("mobile.keys.type")} value={key()?.type ?? "—"} />
          <M3Divider />
          <M3InfoRow label={t("mobile.keys.fingerprint")} value={key()?.fingerprint ?? "—"} mono />
          <M3Divider />
          <M3InfoRow label={t("mobile.keys.added")} value={new Date(key()?.addedAtMs ?? 0).toLocaleDateString()} />
        </M3Section>

        <M3Section title={t("mobile.keys.publicHalf")} footer={t("mobile.keys.publicHalfFooter")}>
          <View style={{ padding: 16, gap: 12 }}>
            <M3Text size={12} mono color={m3.onSurfaceVariant} lines={6}>
              {key()?.publicKey ?? ""}
            </M3Text>
            <M3Button
              title={copied() ? t("mobile.keys.copied") : t("mobile.keys.copyPublicKey")}
              variant="tonal"
              disabled={(key()?.publicKey ?? "") === ""}
              onPress={copy}
            />
          </View>
        </M3Section>

        {usedBy().length > 0 ? (
          <M3Section title={t("mobile.keys.usedBy")} footer={t("mobile.keys.usedByFooter")}>
            <Each of={usedBy()} key={(label) => label}>
              {(label, index) => (
                <View>
                  {index() === 0 ? null : <M3Divider />}
                  <M3ListItem headline={label()} />
                </View>
              )}
            </Each>
          </M3Section>
        ) : null}

        <M3Button
          title={t("mobile.keys.removeKey")}
          variant="danger"
          fullWidth
          disabled={usedBy().length > 0}
          onPress={() => void remove()}
        />
      </M3ScrollForm>
    </M3Page>
  );
}

export function AndroidAddKeyPage(props: { onBack: () => void; onSaved: (id: string) => void }) {
  const canSave = () => keyText().trim() !== "" && keysBusy() === null;

  const chooseFile = async () => {
    picking.set(true);
    fileError.set(null);
    try {
      const picked = await Picker.pickFiles({ multiple: false });
      const file = picked[0]?.file;
      if (file === undefined) return;
      if (file === null) {
        fileError.set(t("mobile.keys.fileTooLarge", { name: picked[0].name }));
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
    const id = saveKey({ name: keyName(), privateKey: keyText(), passphrase: keyPassphrase() });
    if (id !== null) props.onSaved(id);
  };

  return (
    <M3Page
      testID="add-key-page"
      title={t("mobile.keys.addKey")}
      onBack={props.onBack}
      actions={
        <View style={{ paddingRight: 8 }}>
          <M3Button
            testID="save-key"
            title={t("mobile.save")}
            variant="filled"
            compact
            disabled={!canSave()}
            onPress={save}
          />
        </View>
      }
    >
      <M3ScrollForm>
        {keysError() !== null ? <M3Banner tone="error" message={keysError() ?? ""} /> : null}

        <M3Section title={t("mobile.keys.name")}>
          <View style={{ padding: 16, gap: 14 }}>
            <M3TextField
              testID="key-name-field"
              label={t("mobile.keys.name")}
              placeholder={t("mobile.keys.namePlaceholder")}
              value={keyName()}
              onChange={keyName.set}
            />
            <M3SegmentedButton
              options={[
                [t("mobile.keys.paste"), "paste"],
                [t("mobile.keys.file"), "file"],
              ] as const}
              value={source()}
              onChange={(value) => source.set(value)}
            />
          </View>
        </M3Section>

        {source() === "paste" ? (
          <M3Section title={t("mobile.keys.privateKey")} footer={t("mobile.keys.privateKeyFooter")}>
            <View style={{ padding: 16 }}>
              <M3TextField
                testID="key-text"
                label={t("mobile.keys.privateKey")}
                placeholder={t("mobile.keys.privateKeyPlaceholder")}
                value={keyText()}
                onChange={keyText.set}
                multiline
                mono
              />
            </View>
          </M3Section>
        ) : (
          <M3Section title={t("mobile.keys.keyFile")} footer={t("mobile.keys.keyFileFooter")}>
            <View style={{ padding: 16, gap: 12 }}>
              <M3Button
                title={keyFileName() ?? t("mobile.keys.chooseFile")}
                variant="tonal"
                fullWidth
                disabled={picking()}
                onPress={() => void chooseFile()}
              />
              {keyText().trim() !== "" ? (
                <View style={{ gap: 8 }}>
                  <M3Button
                    title={revealed() ? t("mobile.keys.hideContents") : t("mobile.keys.showContents")}
                    variant="outlined"
                    onPress={() => revealed.set(!revealed())}
                  />
                  {revealed() ? (
                    <M3Text size={11} mono color={m3.onSurfaceVariant} lines={10}>
                      {keyText()}
                    </M3Text>
                  ) : null}
                </View>
              ) : null}
              {fileError() !== null ? <M3Banner tone="error" message={fileError() ?? ""} /> : null}
            </View>
          </M3Section>
        )}

        <M3Section title={t("mobile.keys.passphrase")} footer={t("mobile.keys.passphraseFooter")}>
          <View style={{ padding: 16 }}>
            <M3TextField
              testID="key-passphrase"
              label={t("mobile.keys.passphrase")}
              placeholder={t("mobile.keys.passphrasePlaceholder")}
              value={keyPassphrase()}
              onChange={keyPassphrase.set}
              secret
            />
          </View>
        </M3Section>
      </M3ScrollForm>
    </M3Page>
  );
}
