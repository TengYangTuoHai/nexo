/**
 * Android Material 3 Machines, LAN Pairing, SSH Editor & Jump Host pages.
 *
 * Every screen here is a real navigation-stack page with Material 3 outlined
 * text fields, tonal sections, native predictive back, single clear primary
 * actions, and no duplicate scanning rows or double headers.
 */

import { Text, View, signal } from "nsh";
import { t } from "nsh/i18n";
import { AppSettings } from "nsh/mobile";
import { ScanArea, ScannerView } from "nsh-scanner";
import {
  environmentBusy,
  environmentError,
  environmentSessions,
  lanError,
  lanScanning,
  remoteEnvironment,
  scanLan,
} from "../../environments";
import type { DiscoveredLanHost, RemoteEnvironment } from "../../environments";
import type { PairLink } from "../../pairLink";
import { sshKeys } from "../../sshKeys";
import { m3, palette } from "../../theme";
import { Icon, WorkingSpinner } from "../../ui";
import {
  applyScannedPairBarcode,
  canPair,
  canSaveMachine,
  chosenMachineKeyLabel,
  editingEnvironment,
  editingMachine,
  editingSession,
  forgetHostKeyNow,
  httpMachineAddress,
  httpMachineTitle,
  jumpHostCandidates,
  jumpHostName,
  lanHostSubtitle,
  machineAuth,
  machineFormTitle,
  machineHost,
  machineName,
  machinePassword,
  machinePasswordPlaceholder,
  machinePort,
  machineUser,
  machineVia,
  missingMachineKeyHint,
  nearbyHosts,
  openSession,
  pairCode,
  pairHost,
  pairName,
  pairNow,
  pairPageTitle,
  pairPort,
  pairRelayUrl,
  reconnectMachine,
  removeMachine,
  saveMachineNow,
  scannerErrorMessage,
  sessionSubtitle,
  statusOf,
} from "../shared/machinesModel";
import {
  M3Banner,
  M3Button,
  M3ChoiceItem,
  M3Divider,
  M3IconButton,
  M3InfoRow,
  M3ListItem,
  M3Page,
  M3ScrollForm,
  M3Section,
  M3SegmentedButton,
  M3Text,
  M3TextField,
} from "./ui";
import lockIcon from "../../../assets/icons/lock.svg";
import qrCodeIcon from "../../../assets/icons/qr-code.svg";
import refreshIcon from "../../../assets/icons/refresh.svg";
import serverIcon from "../../../assets/icons/server.svg";

export function AndroidMachinesPage(props: {
  onBack: () => void;
  onAddSsh: () => void;
  onEditSsh: (row: RemoteEnvironment) => void;
  onOpenHttp: (target: string) => void;
  onPair: (found: DiscoveredLanHost | null) => void;
  onOpenKeys: () => void;
}) {
  return (
    <M3Page testID="machines-page" title={t("mobile.machines")} onBack={props.onBack}>
      <M3ScrollForm>
        {environmentError() !== null ? (
          <M3Banner tone="error" message={environmentError() ?? ""} />
        ) : null}

        <M3Section title={t("mobile.machines")} footer={t("mobile.machinesSheet.machinesFooter")}>
          {environmentSessions().length === 0 ? (
            <View style={{ padding: 16 }}>
              <M3Text color={m3.onSurfaceVariant}>{t("mobile.machinesSheet.noMachinesYet")}</M3Text>
            </View>
          ) : (
            <Each of={environmentSessions()} key={(session) => session.id}>
              {(session, index) => {
                const subtitle = () => sessionSubtitle(session());
                const statusColor = () => {
                  if (session().status === "live") return palette.success;
                  if (session().status === "down") return m3.error;
                  return m3.onSurfaceVariant;
                };
                return (
                  <View>
                    {index() === 0 ? null : <M3Divider />}
                    <M3ListItem
                      testID={`machine-row-${index()}`}
                      headline={session().label}
                      supportingText={subtitle() === "" ? undefined : subtitle()}
                      leading={
                        <View
                          style={{
                            width: 40,
                            height: 40,
                            borderRadius: 12,
                            backgroundColor: m3.surfaceContainerHigh,
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <Icon src={serverIcon} size={20} tint={m3.onSurfaceVariant} />
                        </View>
                      }
                      trailing={
                        <Text
                          style={{
                            color: statusColor(),
                            fontSize: 12,
                            fontWeight: "600",
                            maxWidth: 120,
                            textAlign: "right",
                            numberOfLines: 2,
                          }}
                        >
                          {statusOf(session())}
                        </Text>
                      }
                      onPress={() => openSession(session(), props)}
                    />
                  </View>
                );
              }}
            </Each>
          )}
        </M3Section>

        <M3Section
          title={t("mobile.machinesSheet.nearbyLan")}
          footer={t("mobile.machinesSheet.nearbyFooter")}
          action={
            <M3IconButton
              testID="scan-lan"
              label={lanScanning() ? t("mobile.machinesSheet.scanning") : t("mobile.machinesSheet.scanAgain")}
              icon={refreshIcon}
              size={18}
              disabled={lanScanning()}
              onPress={() => void scanLan()}
            />
          }
        >
          {lanScanning() && nearbyHosts().length === 0 ? (
            <View style={{ padding: 16, flexDirection: "row", alignItems: "center", gap: 12 }}>
              <WorkingSpinner size={16} tint={m3.primary} />
              <M3Text color={m3.onSurfaceVariant}>{t("mobile.machinesSheet.scanningLan")}</M3Text>
            </View>
          ) : nearbyHosts().length === 0 ? (
            <View style={{ padding: 16 }}>
              <M3Text color={m3.onSurfaceVariant}>{t("mobile.machinesSheet.noNearbyHosts")}</M3Text>
            </View>
          ) : (
            <Each of={nearbyHosts()} key={(item) => item.environmentId}>
              {(item, index) => (
                <View>
                  {index() === 0 ? null : <M3Divider />}
                  <M3ListItem
                    testID={`lan-host-${index()}`}
                    headline={item().name}
                    supportingText={lanHostSubtitle(item())}
                    trailing={
                      <View
                        style={{
                          paddingHorizontal: 12,
                          height: 30,
                          borderRadius: 15,
                          backgroundColor: m3.primaryContainer,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Text style={{ color: m3.onPrimaryContainer, fontSize: 12, fontWeight: "600" }}>
                          {t("mobile.pair")}
                        </Text>
                      </View>
                    }
                    onPress={() => props.onPair(item())}
                  />
                </View>
              )}
            </Each>
          )}
          <M3Divider />
          <M3ListItem
            testID="pair-manual"
            headline={t("mobile.machinesSheet.connectWithAddress")}
            onPress={() => props.onPair(null)}
          />
        </M3Section>

        {lanError() !== null ? <M3Banner tone="error" message={lanError() ?? ""} /> : null}

        <M3Section title={t("mobile.machinesSheet.keysSection")} footer={t("mobile.machinesSheet.keysFooter")}>
          <M3ListItem
            testID="open-ssh-keys"
            headline={t("mobile.machinesSheet.sshKeys")}
            leading={<Icon src={lockIcon} size={20} tint={m3.onSurfaceVariant} />}
            trailing={
              <M3Text color={m3.onSurfaceVariant} weight="600">
                {`${sshKeys().length}`}
              </M3Text>
            }
            onPress={props.onOpenKeys}
          />
        </M3Section>

        <M3Button
          testID="add-machine"
          title={t("mobile.machinesSheet.addSshMachine")}
          variant="filled"
          fullWidth
          onPress={props.onAddSsh}
        />
      </M3ScrollForm>
    </M3Page>
  );
}

export function AndroidPairHostPage(props: { onBack: () => void; onPaired: () => void; onScan: () => void }) {
  const submit = () => void pairNow(props.onPaired);

  return (
    <M3Page testID="pair-host-page" title={pairPageTitle()} onBack={props.onBack}>
      <M3ScrollForm>
        {lanError() !== null ? <M3Banner tone="error" message={lanError() ?? ""} /> : null}

        <M3Section title={t("mobile.machinesSheet.scanTitle")}>
          <M3ListItem
            testID="pair-scan"
            headline={t("mobile.machinesSheet.scanCode")}
            supportingText={t("mobile.machinesSheet.scanHint")}
            leading={<Icon src={qrCodeIcon} size={22} tint={m3.primary} />}
            onPress={props.onScan}
          />
        </M3Section>

        <M3Section title={t("mobile.machinesSheet.relaySection")} footer={t("mobile.machinesSheet.relayFooter")}>
          <View style={{ padding: 16 }}>
            <M3TextField
              testID="pair-relay"
              label={t("mobile.machinesSheet.relayUrl")}
              placeholder={t("mobile.machinesSheet.relayUrlPlaceholder")}
              value={pairRelayUrl()}
              onChange={pairRelayUrl.set}
              mono
            />
          </View>
        </M3Section>

        <M3Section title={t("mobile.machinesSheet.hostSection")} footer={t("mobile.machinesSheet.hostFooter")}>
          <View style={{ padding: 16, gap: 14 }}>
            <M3TextField
              testID="pair-name"
              label={t("mobile.machinesSheet.name")}
              placeholder={t("mobile.machinesSheet.namePlaceholder")}
              value={pairName()}
              onChange={pairName.set}
            />
            <View style={{ flexDirection: "row", gap: 12 }}>
              <M3TextField
                testID="pair-host"
                label={t("mobile.machinesSheet.host")}
                placeholder={t("mobile.machinesSheet.hostPlaceholder")}
                value={pairHost()}
                onChange={pairHost.set}
                mono
                style={{ flex: 1, minWidth: 0 }}
              />
              <M3TextField
                testID="pair-port"
                label={t("mobile.machinesSheet.port")}
                placeholder={t("mobile.machinesSheet.pairPortPlaceholder")}
                value={pairPort()}
                onChange={pairPort.set}
                number
                mono
                style={{ width: 112 }}
              />
            </View>
          </View>
        </M3Section>

        <M3Section title={t("mobile.machinesSheet.pairingCodeSection")}>
          <View style={{ padding: 16 }}>
            <M3TextField
              testID="pair-code"
              label={
                pairRelayUrl().trim() !== ""
                  ? t("mobile.machinesSheet.connectCode")
                  : t("mobile.machinesSheet.code")
              }
              placeholder={
                pairRelayUrl().trim() !== ""
                  ? t("mobile.machinesSheet.connectCodePlaceholder")
                  : t("mobile.machinesSheet.codePlaceholder")
              }
              value={pairCode()}
              onChange={pairCode.set}
              number={pairRelayUrl().trim() === ""}
              mono
              onSubmit={() => {
                if (canPair()) submit();
              }}
            />
          </View>
        </M3Section>

        <M3Button
          testID="pair-submit"
          title={environmentBusy() !== null ? t("mobile.machinesSheet.pairing") : t("mobile.machinesSheet.pairHost")}
          variant="filled"
          fullWidth
          disabled={!canPair()}
          onPress={submit}
        />
      </M3ScrollForm>
    </M3Page>
  );
}

/** The camera, for the QR code `nexo-daemon pair` prints. */
export function AndroidPairScanPage(props: { onScanned: (link: PairLink) => void; onBack: () => void }) {
  const error = signal<string | null>(null);
  const hint = signal<string | null>(null);
  const canOpenSettings = signal(false);
  void AppSettings.available().then(canOpenSettings.set);

  return (
    <M3Page testID="pair-scan-page" title={t("mobile.machinesSheet.scanTitle")} onBack={props.onBack}>
      <View style={{ flex: 1, minHeight: 0, backgroundColor: palette.mediaOverlayHover }}>
        <ScannerView
          class="flex-1 items-center justify-center"
          formats={["qr_code"]}
          accessibilityLabel={t("mobile.machinesSheet.scanTitle")}
          onScan={({ codes }) =>
            applyScannedPairBarcode(codes, props.onScanned, () => hint.set(t("mobile.machinesSheet.scanInvalid")))
          }
          onError={({ code }) => error.set(code)}
          onReady={() => error.set(null)}
        >
          <ScanArea class="aspect-square w-[72%] max-w-[420px]" maskStyle={{ backgroundColor: palette.scrim }}>
            <View
              style={{
                width: "100%",
                height: "100%",
                borderWidth: 2,
                borderColor: palette.mediaOverlayForeground,
                borderRadius: 18,
                pointerEvents: "none",
              }}
            />
          </ScanArea>
          <View style={{ position: "absolute", top: 16, left: 16, right: 16, alignItems: "center", pointerEvents: "none" }}>
            <View
              style={{
                backgroundColor: palette.mediaOverlay,
                borderRadius: 16,
                paddingHorizontal: 14,
                paddingVertical: 8,
              }}
            >
              <M3Text color={palette.mediaOverlayForeground} style={{ textAlign: "center", lineHeight: 19 }}>
                {hint() ?? t("mobile.machinesSheet.scanHint")}
              </M3Text>
            </View>
          </View>
          {error() !== null ? (
            <View
              style={{
                position: "absolute",
                left: 16,
                right: 16,
                bottom: 24,
                gap: 12,
                backgroundColor: palette.mediaOverlay,
                borderRadius: 16,
                padding: 16,
              }}
            >
              <M3Text color={palette.mediaOverlayForeground} style={{ fontSize: 15, lineHeight: 20 }}>
                {scannerErrorMessage(error())}
              </M3Text>
              {error() === "EACCES" && canOpenSettings() ? (
                <M3Button
                  testID="pair-scan-settings"
                  title={t("mobile.machinesSheet.openSettings")}
                  variant="filled"
                  fullWidth
                  onPress={() => void AppSettings.open().catch(() => {})}
                />
              ) : null}
            </View>
          ) : null}
        </ScannerView>
      </View>
    </M3Page>
  );
}

export function AndroidHttpMachinePage(props: { onBack: () => void; onRemoved: () => void }) {
  const row = () => remoteEnvironment(editingMachine() ?? "");
  const session = () => editingSession();
  const isRelay = () => row()?.transport === "relay";

  return (
    <M3Page testID="http-machine-page" title={httpMachineTitle()} onBack={props.onBack}>
      <M3ScrollForm>
        <M3Section
          title={isRelay() ? t("mobile.machinesSheet.relayHost") : t("mobile.machinesSheet.lanHost")}
          footer={isRelay() ? t("mobile.machinesSheet.relayDetailFooter") : t("mobile.machinesSheet.lanDetailFooter")}
        >
          <M3InfoRow label={t("mobile.machinesSheet.name")} value={row()?.name || editingMachine() || "—"} />
          <M3Divider />
          <M3InfoRow
            label={isRelay() ? t("mobile.machinesSheet.relayUrl") : t("mobile.machinesSheet.host")}
            value={httpMachineAddress(row())}
            mono
          />
          {session() !== null ? (
            <View>
              <M3Divider />
              <M3InfoRow label={t("header.status")} value={statusOf(session()!)} />
            </View>
          ) : null}
        </M3Section>

        <View style={{ gap: 12 }}>
          <M3Button
            title={t("mobile.machinesSheet.reconnect")}
            variant="tonal"
            fullWidth
            disabled={environmentBusy() !== null}
            onPress={reconnectMachine}
          />
          <M3Button
            title={t("mobile.machinesSheet.removeMachine")}
            variant="danger"
            fullWidth
            disabled={environmentBusy() !== null}
            onPress={() => void removeMachine(props.onRemoved, row()?.name || editingMachine() || "")}
          />
        </View>
      </M3ScrollForm>
    </M3Page>
  );
}

export function AndroidMachineFormPage(props: {
  onBack: () => void;
  onSaved: () => void;
  onPickKey: () => void;
  onPickJump: () => void;
}) {
  const row = () => editingEnvironment();

  return (
    <M3Page
      testID="machine-form-page"
      title={machineFormTitle()}
      onBack={props.onBack}
      actions={
        <View style={{ paddingRight: 8 }}>
          <M3Button
            testID="save-machine"
            title={t("mobile.save")}
            variant="filled"
            compact
            disabled={!canSaveMachine()}
            onPress={() => saveMachineNow(props.onSaved)}
          />
        </View>
      }
    >
      <M3ScrollForm>
        {environmentError() !== null ? (
          <M3Banner tone="error" message={environmentError() ?? ""} />
        ) : null}

        <M3Section title={t("mobile.machinesSheet.machine")}>
          <View style={{ padding: 16, gap: 14 }}>
            <M3TextField
              testID="environment-name"
              label={t("mobile.machinesSheet.name")}
              placeholder={t("mobile.machinesSheet.machineNamePlaceholder")}
              value={machineName()}
              onChange={machineName.set}
            />
            <M3TextField
              testID="environment-host"
              label={t("mobile.machinesSheet.host")}
              placeholder={t("mobile.machinesSheet.machineHostPlaceholder")}
              value={machineHost()}
              onChange={machineHost.set}
              mono
            />
            <View style={{ flexDirection: "row", gap: 12 }}>
              <M3TextField
                testID="environment-user"
                label={t("mobile.machinesSheet.user")}
                placeholder={t("mobile.machinesSheet.userPlaceholder")}
                value={machineUser()}
                onChange={machineUser.set}
                mono
                style={{ flex: 1, minWidth: 0 }}
              />
              <M3TextField
                testID="environment-port"
                label={t("mobile.machinesSheet.port")}
                placeholder={t("mobile.machinesSheet.portPlaceholder")}
                value={machinePort()}
                onChange={machinePort.set}
                number
                mono
                style={{ width: 96 }}
              />
            </View>
          </View>
        </M3Section>

        <M3Section title={t("mobile.machinesSheet.signIn")}>
          <View style={{ padding: 16, gap: 14 }}>
            <M3SegmentedButton
              options={[
                [t("mobile.machinesSheet.password"), "password"],
                [t("mobile.machinesSheet.privateKey"), "key"],
              ] as const}
              value={machineAuth()}
              onChange={(value) => machineAuth.set(value)}
            />
            {machineAuth() === "password" ? (
              <M3TextField
                testID="environment-password"
                label={t("mobile.machinesSheet.password")}
                placeholder={machinePasswordPlaceholder()}
                value={machinePassword()}
                onChange={machinePassword.set}
                secret
              />
            ) : (
              <View style={{ gap: 8 }}>
                <M3ListItem
                  testID="pick-key"
                  headline={t("mobile.machinesSheet.key")}
                  supportingText={chosenMachineKeyLabel()}
                  onPress={props.onPickKey}
                  style={{ borderRadius: 12, backgroundColor: m3.surfaceContainerHigh }}
                />
                {missingMachineKeyHint() !== null ? (
                  <M3Text size={12} color={m3.onSurfaceVariant} style={{ paddingHorizontal: 4 }}>
                    {missingMachineKeyHint() ?? ""}
                  </M3Text>
                ) : null}
              </View>
            )}
          </View>
        </M3Section>

        <M3Section title={t("mobile.machinesSheet.jumpHost")} footer={t("mobile.machinesSheet.jumpHostFooter")}>
          <M3ListItem
            testID="pick-jump"
            headline={t("mobile.machinesSheet.jumpHost")}
            supportingText={jumpHostName()}
            onPress={props.onPickJump}
          />
        </M3Section>

        {editingMachine() !== null && (row()?.hostKey ?? "") !== "" ? (
          <M3Section title={t("mobile.machinesSheet.hostKey")} footer={t("mobile.machinesSheet.hostKeyFooter")}>
            <View style={{ padding: 16, gap: 12 }}>
              <M3Text size={12} mono color={m3.onSurfaceVariant} lines={3}>
                {row()?.hostKey ?? ""}
              </M3Text>
              <M3Button title={t("mobile.machinesSheet.forgetKey")} variant="danger" onPress={forgetHostKeyNow} />
            </View>
          </M3Section>
        ) : null}

        {editingMachine() !== null ? (
          <View style={{ gap: 12 }}>
            <M3Button
              title={t("mobile.machinesSheet.reconnect")}
              variant="tonal"
              fullWidth
              disabled={environmentBusy() !== null}
              onPress={reconnectMachine}
            />
            <M3Button
              title={t("mobile.machinesSheet.removeMachine")}
              variant="danger"
              fullWidth
              disabled={environmentBusy() !== null}
              onPress={() => void removeMachine(props.onSaved)}
            />
          </View>
        ) : null}
      </M3ScrollForm>
    </M3Page>
  );
}

export function AndroidPickJumpPage(props: { onBack: () => void }) {
  return (
    <M3Page testID="pick-jump-page" title={t("mobile.machinesSheet.jumpHost")} onBack={props.onBack}>
      <M3ScrollForm>
        <M3Section footer={t("mobile.machinesSheet.directFooter")}>
          <M3ChoiceItem
            headline={t("mobile.machinesSheet.noJumpHost")}
            selected={machineVia() === ""}
            onPress={() => {
              machineVia.set("");
              props.onBack();
            }}
          />
        </M3Section>

        <M3Section title={t("mobile.machines")}>
          {jumpHostCandidates().length === 0 ? (
            <View style={{ padding: 16 }}>
              <M3Text color={m3.onSurfaceVariant}>{t("mobile.machinesSheet.noOtherMachines")}</M3Text>
            </View>
          ) : (
            <Each of={jumpHostCandidates()} key={(row) => row.target}>
              {(row, index) => (
                <View>
                  {index() === 0 ? null : <M3Divider />}
                  <M3ChoiceItem
                    headline={row().name || row().target}
                    supportingText={row().host ?? undefined}
                    selected={machineVia() === row().target}
                    onPress={() => {
                      machineVia.set(row().target);
                      props.onBack();
                    }}
                  />
                </View>
              )}
            </Each>
          )}
        </M3Section>
      </M3ScrollForm>
    </M3Page>
  );
}
