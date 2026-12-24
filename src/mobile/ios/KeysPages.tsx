/**
 * Native iOS / iPadOS SSH Keys pages (list/picker, detail, add).
 *
 * Fully localized with `mobile.keys.*`, pushed onto the native UIKit
 * `<NavStack>` with system back navigation and swipe-back, and using a single
 * Save action in the navigation bar on the Add Key form.
 */

import { cleanup, View } from "nsh";
import type { HeaderItem } from "nsh";
import { t } from "nsh/i18n";
import { keysBusy, keysError, sshKeys } from "../../sshKeys";
import {
  beginNewKey,
  canSaveNewKey,
  chooseNewKeyFile,
  clearCopiedTimer,
  copySelectedPublicKey,
  keyNameDraft,
  keySource,
  keySubtitle,
  newKeyFileError,
  newKeyFileName,
  newKeyName,
  newKeyPassphrase,
  newKeyPicking,
  newKeyRevealed,
  newKeyText,
  openKeyDetail,
  publicKeyCopied,
  rememberSelectedKeyName,
  removeSelectedKey,
  saveNewKey,
  selectedKey,
  selectedKeyUsedBy,
} from "../shared/keysModel";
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

export { openKeyDetail as openIosKeyDetail, beginNewKey as beginIosNewKey };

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
                    detail={keySubtitle(key())}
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
  const key = selectedKey;
  const usedBy = selectedKeyUsedBy;

  cleanup(() => {
    clearCopiedTimer();
  });

  const copy = () => copySelectedPublicKey(() => hapticNotification("success"));
  const remove = () => removeSelectedKey(props.onRemoved);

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
            value={keyNameDraft()}
            onChange={keyNameDraft.set}
            onSubmit={rememberSelectedKeyName}
            onBlur={rememberSelectedKeyName}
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
              title={publicKeyCopied() ? t("mobile.keys.copied") : t("mobile.keys.copyPublicKey")}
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
  const save = () => saveNewKey(props.onSaved, () => hapticNotification("success"));

  const iosRightItems = (): HeaderItem[] => [
    {
      key: "save-key",
      label: t("mobile.save"),
      disabled: !canSaveNewKey(),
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
          disabled={!canSaveNewKey()}
          action={save}
        />
      }
    >
      <IosForm>
        {keysError() !== null ? <IosBanner message={keysError() ?? ""} /> : null}

        <IosSection title={t("mobile.keys.name")}>
          <IosField
            placeholder={t("mobile.keys.namePlaceholder")}
            value={newKeyName()}
            onChange={newKeyName.set}
            testID="key-name-field"
          />
          <IosRule />
          <View style={{ padding: 10 }}>
            <IosSegments
              options={[
                [t("mobile.keys.paste"), "paste"],
                [t("mobile.keys.file"), "file"],
              ] as const}
              value={keySource()}
              change={(value) => keySource.set(value)}
            />
          </View>
        </IosSection>

        {keySource() === "paste" ? (
          <IosSection title={t("mobile.keys.privateKey")} footer={t("mobile.keys.privateKeyFooter")}>
            <IosField
              placeholder={t("mobile.keys.privateKeyPlaceholder")}
              value={newKeyText()}
              onChange={newKeyText.set}
              testID="key-text"
              multiline
              mono
            />
          </IosSection>
        ) : (
          <IosSection title={t("mobile.keys.keyFile")} footer={t("mobile.keys.keyFileFooter")}>
            <View style={{ padding: 12, gap: 10 }}>
              <IosButton
                title={newKeyFileName() ?? t("mobile.keys.chooseFile")}
                tonal
                fullWidth
                disabled={newKeyPicking()}
                action={() => void chooseNewKeyFile()}
              />
              {newKeyText().trim() !== "" ? (
                <View style={{ gap: 8 }}>
                  <IosButton
                    title={newKeyRevealed() ? t("mobile.keys.hideContents") : t("mobile.keys.showContents")}
                    action={() => newKeyRevealed.set(!newKeyRevealed())}
                  />
                  {newKeyRevealed() ? (
                    <IosLabel size={10} mono lines={10} tone="muted">
                      {newKeyText()}
                    </IosLabel>
                  ) : null}
                </View>
              ) : null}
              {newKeyFileError() !== null ? <IosBanner message={newKeyFileError() ?? ""} /> : null}
            </View>
          </IosSection>
        )}

        <IosSection title={t("mobile.keys.passphrase")} footer={t("mobile.keys.passphraseFooter")}>
          <IosField
            title={t("mobile.keys.passphrase")}
            placeholder={t("mobile.keys.passphrasePlaceholder")}
            value={newKeyPassphrase()}
            onChange={newKeyPassphrase.set}
            testID="key-passphrase"
            secret
          />
        </IosSection>
      </IosForm>
    </IosPage>
  );
}
