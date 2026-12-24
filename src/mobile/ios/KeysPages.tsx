/**
 * Native iOS / iPadOS SSH Keys pages (list/picker, detail, add).
 *
 * Fully localized with `mobile.keys.*`, pushed onto the native UIKit
 * `<NavStack>` with system back navigation and swipe-back, and using a single
 * Save action in the navigation bar on the Add Key form.
 */

import { cleanup, Clipboard, Picker, View, signal } from "nsh";
import type { HeaderItem } from "nsh";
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
import {
  IosBanner,
  IosButton,
  IosChoiceRow,
  IosField,
  IosForm,
  IosInfoRow,
  IosLabel,
  IosPage,
  IosRule,
  IosSection,
  IosSegments,
  hapticNotification,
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

export function openIosKeyDetail(id: string): void {
  const key = sshKey(id);
  selected.set(id);
  nameDraft.set(key?.name ?? "");
  clearCopiedTimer();
  copied.set(false);
  clearKeysError();
}

export function beginIosNewKey(): void {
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

export function IosKeysPage(props: {
  pick?: { current: string | null; onPick: (id: string) => void };
  onOpenDetail: (id: string) => void;
  onAdd: () => void;
}) {
  return (
    <IosPage
      testID="keys-page"
      title={props.pick ? t("mobile.machinesSheet.key") : t("mobile.keys.title")}
      backTitle={t("mobile.keys.title")}
    >
      <IosForm>
        {keysError() !== null ? <IosBanner message={keysError() ?? ""} /> : null}

        <IosSection title={t("mobile.keys.title")} footer={t("mobile.machinesSheet.keysFooter")}>
          {sshKeys().length === 0 ? (
            <View style={{ padding: 16 }}>
              <IosLabel tone="muted" size={14}>
                {t("mobile.keys.noKeysYet")}
              </IosLabel>
            </View>
          ) : (
            <Each of={sshKeys()} key={(key) => key.id}>
              {(key, index) => (
                <View>
                  {index() === 0 ? null : <IosRule />}
                  <IosChoiceRow
                    title={key().name}
                    detail={subtitle(key())}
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
        </IosSection>

        <IosButton
          testID="add-key"
          title={t("mobile.keys.addKey")}
          primary
          fullWidth
          disabled={keysBusy() !== null}
          action={props.onAdd}
        />
      </IosForm>
    </IosPage>
  );
}

export function IosKeyDetailPage(props: { onRemoved: () => void }) {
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
      hapticNotification("success");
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
    <IosPage
      testID="key-detail-page"
      title={key()?.name ?? t("mobile.machinesSheet.key")}
    >
      <IosForm>
        {keysError() !== null ? <IosBanner message={keysError() ?? ""} /> : null}

        <IosSection title={t("mobile.keys.name")}>
          <IosField
            placeholder={t("mobile.keys.namePlaceholder")}
            value={nameDraft()}
            onChange={nameDraft.set}
            onSubmit={remember}
            onBlur={remember}
            testID="key-name"
          />
        </IosSection>

        <IosSection title={t("mobile.machinesSheet.key")}>
          <IosInfoRow title={t("mobile.keys.type")} value={key()?.type ?? "—"} />
          <IosRule />
          <IosInfoRow title={t("mobile.keys.fingerprint")} value={key()?.fingerprint ?? "—"} mono />
          <IosRule />
          <IosInfoRow title={t("mobile.keys.added")} value={new Date(key()?.addedAtMs ?? 0).toLocaleDateString()} />
        </IosSection>

        <IosSection title={t("mobile.keys.publicHalf")} footer={t("mobile.keys.publicHalfFooter")}>
          <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 10 }}>
            <IosLabel size={11} mono lines={6} tone="muted">
              {key()?.publicKey ?? ""}
            </IosLabel>
            <IosButton
              title={copied() ? t("mobile.keys.copied") : t("mobile.keys.copyPublicKey")}
              tonal
              fullWidth
              disabled={(key()?.publicKey ?? "") === ""}
              action={copy}
            />
          </View>
        </IosSection>

        {usedBy().length > 0 ? (
          <IosSection title={t("mobile.keys.usedBy")} footer={t("mobile.keys.usedByFooter")}>
            <Each of={usedBy()} key={(label) => label}>
              {(label, index) => (
                <View>
                  {index() === 0 ? null : <IosRule />}
                  <View style={{ paddingHorizontal: 16, minHeight: 46, justifyContent: "center" }}>
                    <IosLabel size={16}>{label()}</IosLabel>
                  </View>
                </View>
              )}
            </Each>
          </IosSection>
        ) : null}

        <IosButton
          title={t("mobile.keys.removeKey")}
          danger
          fullWidth
          disabled={usedBy().length > 0}
          action={() => void remove()}
        />
      </IosForm>
    </IosPage>
  );
}

export function IosAddKeyPage(props: { onSaved: (id: string) => void }) {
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
    if (id !== null) {
      hapticNotification("success");
      props.onSaved(id);
    }
  };

  const iosRightItems = (): HeaderItem[] => [
    {
      key: "save-key",
      label: t("mobile.save"),
      disabled: !canSave(),
      onPress: save,
    },
  ];

  return (
    <IosPage
      testID="add-key-page"
      title={t("mobile.keys.addKey")}
      iosRightItems={iosRightItems()}
      right={
        <IosButton
          testID="save-key"
          title={t("mobile.save")}
          disabled={!canSave()}
          action={save}
        />
      }
    >
      <IosForm>
        {keysError() !== null ? <IosBanner message={keysError() ?? ""} /> : null}

        <IosSection title={t("mobile.keys.name")}>
          <IosField
            placeholder={t("mobile.keys.namePlaceholder")}
            value={keyName()}
            onChange={keyName.set}
            testID="key-name-field"
          />
          <IosRule />
          <View style={{ padding: 10 }}>
            <IosSegments
              options={[
                [t("mobile.keys.paste"), "paste"],
                [t("mobile.keys.file"), "file"],
              ] as const}
              value={source()}
              change={(value) => source.set(value)}
            />
          </View>
        </IosSection>

        {source() === "paste" ? (
          <IosSection title={t("mobile.keys.privateKey")} footer={t("mobile.keys.privateKeyFooter")}>
            <IosField
              placeholder={t("mobile.keys.privateKeyPlaceholder")}
              value={keyText()}
              onChange={keyText.set}
              testID="key-text"
              multiline
              mono
            />
          </IosSection>
        ) : (
          <IosSection title={t("mobile.keys.keyFile")} footer={t("mobile.keys.keyFileFooter")}>
            <View style={{ padding: 12, gap: 10 }}>
              <IosButton
                title={keyFileName() ?? t("mobile.keys.chooseFile")}
                tonal
                fullWidth
                disabled={picking()}
                action={() => void chooseFile()}
              />
              {keyText().trim() !== "" ? (
                <View style={{ gap: 8 }}>
                  <IosButton
                    title={revealed() ? t("mobile.keys.hideContents") : t("mobile.keys.showContents")}
                    action={() => revealed.set(!revealed())}
                  />
                  {revealed() ? (
                    <IosLabel size={10} mono lines={10} tone="muted">
                      {keyText()}
                    </IosLabel>
                  ) : null}
                </View>
              ) : null}
              {fileError() !== null ? <IosBanner message={fileError() ?? ""} /> : null}
            </View>
          </IosSection>
        )}

        <IosSection title={t("mobile.keys.passphrase")} footer={t("mobile.keys.passphraseFooter")}>
          <IosField
            title={t("mobile.keys.passphrase")}
            placeholder={t("mobile.keys.passphrasePlaceholder")}
            value={keyPassphrase()}
            onChange={keyPassphrase.set}
            testID="key-passphrase"
            secret
          />
        </IosSection>
      </IosForm>
    </IosPage>
  );
}
