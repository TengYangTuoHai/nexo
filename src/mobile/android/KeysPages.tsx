/**
 * Android Material 3 SSH Keys pages (list/picker, detail, add).
 *
 * Fully localized and styled as native Material 3 pages rather than sub-views
 * inside a bottom sheet.
 */

import { cleanup, View } from "nsh";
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

export { openKeyDetail as openAndroidKeyDetail, beginNewKey as beginAndroidNewKey };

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
                    supportingText={keySubtitle(key())}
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
  const key = selectedKey;
  const usedBy = selectedKeyUsedBy;

  cleanup(() => {
    clearCopiedTimer();
  });

  const copy = () => copySelectedPublicKey();
  const remove = () => removeSelectedKey(props.onRemoved);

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
              value={keyNameDraft()}
              onChange={keyNameDraft.set}
              onSubmit={rememberSelectedKeyName}
              onBlur={rememberSelectedKeyName}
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
              title={publicKeyCopied() ? t("mobile.keys.copied") : t("mobile.keys.copyPublicKey")}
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
  const save = () => saveNewKey(props.onSaved);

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
            disabled={!canSaveNewKey()}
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
              value={newKeyName()}
              onChange={newKeyName.set}
            />
            <M3SegmentedButton
              options={[
                [t("mobile.keys.paste"), "paste"],
                [t("mobile.keys.file"), "file"],
              ] as const}
              value={keySource()}
              onChange={(value) => keySource.set(value)}
            />
          </View>
        </M3Section>

        {keySource() === "paste" ? (
          <M3Section title={t("mobile.keys.privateKey")} footer={t("mobile.keys.privateKeyFooter")}>
            <View style={{ padding: 16 }}>
              <M3TextField
                testID="key-text"
                label={t("mobile.keys.privateKey")}
                placeholder={t("mobile.keys.privateKeyPlaceholder")}
                value={newKeyText()}
                onChange={newKeyText.set}
                multiline
                mono
              />
            </View>
          </M3Section>
        ) : (
          <M3Section title={t("mobile.keys.keyFile")} footer={t("mobile.keys.keyFileFooter")}>
            <View style={{ padding: 16, gap: 12 }}>
              <M3Button
                title={newKeyFileName() ?? t("mobile.keys.chooseFile")}
                variant="tonal"
                fullWidth
                disabled={newKeyPicking()}
                onPress={() => void chooseNewKeyFile()}
              />
              {newKeyText().trim() !== "" ? (
                <View style={{ gap: 8 }}>
                  <M3Button
                    title={newKeyRevealed() ? t("mobile.keys.hideContents") : t("mobile.keys.showContents")}
                    variant="outlined"
                    onPress={() => newKeyRevealed.set(!newKeyRevealed())}
                  />
                  {newKeyRevealed() ? (
                    <M3Text size={11} mono color={m3.onSurfaceVariant} lines={10}>
                      {newKeyText()}
                    </M3Text>
                  ) : null}
                </View>
              ) : null}
              {newKeyFileError() !== null ? <M3Banner tone="error" message={newKeyFileError() ?? ""} /> : null}
            </View>
          </M3Section>
        )}

        <M3Section title={t("mobile.keys.passphrase")} footer={t("mobile.keys.passphraseFooter")}>
          <View style={{ padding: 16 }}>
            <M3TextField
              testID="key-passphrase"
              label={t("mobile.keys.passphrase")}
              placeholder={t("mobile.keys.passphrasePlaceholder")}
              value={newKeyPassphrase()}
              onChange={newKeyPassphrase.set}
              secret
            />
          </View>
        </M3Section>
      </M3ScrollForm>
    </M3Page>
  );
}
