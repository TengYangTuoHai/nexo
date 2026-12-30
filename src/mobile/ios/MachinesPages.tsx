/**
 * Native iOS / iPadOS Machines, LAN Pairing, SSH Machine Editor & Jump Host pages.
 *
 * Every screen is pushed onto the native UIKit `<NavStack>` with system back
 * navigation and swipe-back gestures. Forms have a single primary action in the
 * navigation bar (no duplicate bottom submit buttons), Nearby (LAN) puts the
 * scan trigger in the section header to avoid duplicate scanning rows, and all
 * copy uses the trilingual `mobile.machinesSheet.*` / `mobile.keys.*` keys.
 */

import { Text, View, signal } from "nsh";
import type { HeaderItem } from "nsh";
import { Button } from "nsh/base";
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
import { palette } from "../../theme";
import { Icon, WorkingSpinner } from "../../ui";
import {
  applyScannedPairBarcode,
  beginMachineEdit,
  beginMachines,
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
  IosBanner,
  IosButton,
  IosChoiceRow,
  IosField,
  IosForm,
  IosInfoRow,
  IosLabel,
  IosLinkRow,
  IosPage,
  IosRule,
  IosSection,
  IosSegments,
  c,
  hapticNotification,
} from "./ui";
import lockIcon from "../../../assets/icons/lock.svg";
import qrCodeIcon from "../../../assets/icons/qr-code.svg";
import refreshIcon from "../../../assets/icons/refresh.svg";
import serverIcon from "../../../assets/icons/server.svg";

export { beginMachines as beginIosMachines, beginMachineEdit as beginIosMachineEdit };

export function IosMachinesPage(props: {
  onAddSsh: () => void;
  onEditSsh: (row: RemoteEnvironment) => void;
  onOpenHttp: (target: string) => void;
  onPair: (found: DiscoveredLanHost | null) => void;
  onOpenKeys: () => void;
}) {
  return (
    <IosPage
      testID="machines-page"
      title={t("mobile.machines")}
      backTitle={t("mobile.machines")}
    >
      <IosForm>
        {environmentError() !== null ? <IosBanner message={environmentError() ?? ""} /> : null}

        <IosSection title={t("mobile.machines")} footer={t("mobile.machinesSheet.machinesFooter")}>
          {environmentSessions().length === 0 ? (
            <View style={{ padding: 16 }}>
              <IosLabel tone="muted" size={14}>
                {t("mobile.machinesSheet.noMachinesYet")}
              </IosLabel>
            </View>
          ) : (
            <Each of={environmentSessions()} key={(session) => session.id}>
              {(session, index) => {
                const subtitle = () => sessionSubtitle(session());
                const statusTone = (): "accent" | "failed" | "muted" => {
                  if (session().status === "live") return "accent";
                  if (session().status === "down") return "failed";
                  return "muted";
                };
                return (
                  <View>
                    {index() === 0 ? null : <IosRule />}
                    <IosLinkRow
                      testID={`machine-row-${index()}`}
                      title={session().label}
                      subtitle={subtitle() === "" ? undefined : subtitle()}
                      value={statusOf(session())}
                      valueTone={statusTone()}
                      leading={<Icon src={serverIcon} size={18} tint={c().muted} style={{ flexShrink: 0 }} />}
                      action={() => openSession(session(), props)}
                    />
                  </View>
                );
              }}
            </Each>
          )}
        </IosSection>

        <IosSection
          title={t("mobile.machinesSheet.nearbyLan")}
          footer={t("mobile.machinesSheet.nearbyFooter")}
          action={
            <Button
              testID="scan-lan"
              accessibilityLabel={lanScanning() ? t("mobile.machinesSheet.scanning") : t("mobile.machinesSheet.scanAgain")}
              disabled={lanScanning()}
              onPress={() => void scanLan()}
              activeStyle={{ opacity: 0.45 }}
              style={{
                minHeight: 44,
                minWidth: 44,
                paddingHorizontal: 8,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "flex-end",
                gap: 6,
                opacity: lanScanning() ? 0.55 : 1,
              }}
            >
              {lanScanning() ? (
                <WorkingSpinner size={13} tint={c().accent} />
              ) : (
                <Icon src={refreshIcon} size={14} tint={c().accent} />
              )}
              <Text style={{ color: c().accent, fontSize: 13, fontWeight: "500" }}>
                {t("mobile.machinesSheet.scanAgain")}
              </Text>
            </Button>
          }
        >
          {lanScanning() && nearbyHosts().length === 0 ? (
            <View style={{ padding: 16, flexDirection: "row", alignItems: "center", gap: 10 }}>
              <WorkingSpinner size={14} tint={c().accent} />
              <IosLabel tone="muted" size={14}>
                {t("mobile.machinesSheet.scanningLan")}
              </IosLabel>
            </View>
          ) : nearbyHosts().length === 0 ? (
            <View style={{ padding: 16 }}>
              <IosLabel tone="muted" size={14}>
                {t("mobile.machinesSheet.noNearbyHosts")}
              </IosLabel>
            </View>
          ) : (
            <Each of={nearbyHosts()} key={(item) => item.environmentId}>
              {(item, index) => (
                <View>
                  {index() === 0 ? null : <IosRule />}
                  <IosLinkRow
                    testID={`lan-host-${index()}`}
                    title={item().name}
                    subtitle={lanHostSubtitle(item())}
                    value={t("mobile.pair")}
                    valueTone="accent"
                    action={() => props.onPair(item())}
                  />
                </View>
              )}
            </Each>
          )}
          <IosRule />
          <IosLinkRow
            testID="pair-manual"
            title={t("mobile.machinesSheet.connectWithAddress")}
            action={() => props.onPair(null)}
          />
        </IosSection>

        {lanError() !== null ? <IosBanner message={lanError() ?? ""} /> : null}

        <IosSection title={t("mobile.machinesSheet.keysSection")} footer={t("mobile.machinesSheet.keysFooter")}>
          <IosLinkRow
            testID="open-ssh-keys"
            title={t("mobile.machinesSheet.sshKeys")}
            value={`${sshKeys().length}`}
            leading={<Icon src={lockIcon} size={18} tint={c().muted} style={{ flexShrink: 0 }} />}
            action={props.onOpenKeys}
          />
        </IosSection>

        <IosButton
          testID="add-machine"
          title={t("mobile.machinesSheet.addSshMachine")}
          primary
          fullWidth
          action={props.onAddSsh}
        />
      </IosForm>
    </IosPage>
  );
}

export function IosPairHostPage(props: { onPaired: () => void; onScan: () => void }) {
  const submit = () => void pairNow(props.onPaired, () => hapticNotification("success"));

  const iosRightItems = (): HeaderItem[] => [
    {
      key: "pair-submit",
      label: environmentBusy() !== null ? t("mobile.machinesSheet.pairing") : t("mobile.pair"),
      disabled: !canPair(),
      onPress: submit,
    },
  ];

  return (
    <IosPage
      testID="pair-host-page"
      title={pairPageTitle()}
      iosRightItems={iosRightItems()}
      right={
        <IosButton
          testID="pair-submit"
          title={environmentBusy() !== null ? t("mobile.machinesSheet.pairing") : t("mobile.pair")}
          disabled={!canPair()}
          action={submit}
        />
      }
    >
      <IosForm>
        {lanError() !== null ? <IosBanner message={lanError() ?? ""} /> : null}

        <IosSection title={t("mobile.machinesSheet.scanTitle")}>
          <IosLinkRow
            testID="pair-scan"
            title={t("mobile.machinesSheet.scanCode")}
            subtitle={t("mobile.machinesSheet.scanHint")}
            leading={<Icon src={qrCodeIcon} size={18} tint={c().accent} style={{ flexShrink: 0 }} />}
            action={props.onScan}
          />
        </IosSection>

        <IosSection title={t("mobile.machinesSheet.relaySection")} footer={t("mobile.machinesSheet.relayFooter")}>
          <IosField
            title={t("mobile.machinesSheet.relayUrl")}
            placeholder={t("mobile.machinesSheet.relayUrlPlaceholder")}
            value={pairRelayUrl()}
            onChange={pairRelayUrl.set}
            testID="pair-relay"
            mono
          />
        </IosSection>

        <IosSection title={t("mobile.machinesSheet.hostSection")} footer={t("mobile.machinesSheet.hostFooter")}>
          <IosField
            title={t("mobile.machinesSheet.name")}
            placeholder={t("mobile.machinesSheet.namePlaceholder")}
            value={pairName()}
            onChange={pairName.set}
            testID="pair-name"
          />
          <IosRule />
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <IosField
                title={t("mobile.machinesSheet.host")}
                placeholder={t("mobile.machinesSheet.hostPlaceholder")}
                value={pairHost()}
                onChange={pairHost.set}
                testID="pair-host"
                mono
              />
            </View>
            <View style={{ width: 1, height: 24, backgroundColor: c().separator }} />
            <View style={{ width: 136 }}>
              <IosField
                title={t("mobile.machinesSheet.port")}
                placeholder={t("mobile.machinesSheet.pairPortPlaceholder")}
                value={pairPort()}
                onChange={pairPort.set}
                testID="pair-port"
                number
                mono
              />
            </View>
          </View>
        </IosSection>

        <IosSection title={t("mobile.machinesSheet.pairingCodeSection")}>
          <IosField
            title={pairRelayUrl().trim() !== "" ? t("mobile.machinesSheet.connectCode") : t("mobile.machinesSheet.code")}
            placeholder={
              pairRelayUrl().trim() !== ""
                ? t("mobile.machinesSheet.connectCodePlaceholder")
                : t("mobile.machinesSheet.codePlaceholder")
            }
            value={pairCode()}
            onChange={pairCode.set}
            testID="pair-code"
            number={pairRelayUrl().trim() === ""}
            mono
            onSubmit={() => {
              if (canPair()) submit();
            }}
          />
        </IosSection>
      </IosForm>
    </IosPage>
  );
}

/** The camera, for the QR code `nexo-daemon pair` prints. */
export function IosPairScanPage(props: { onScanned: (link: PairLink) => void }) {
  const error = signal<string | null>(null);
  const hint = signal<string | null>(null);
  const canOpenSettings = signal(false);
  void AppSettings.available().then(canOpenSettings.set);

  return (
    <IosPage
      testID="pair-scan-page"
      title={t("mobile.machinesSheet.scanTitle")}
      backTitle={t("mobile.machinesSheet.pairHost")}
      backgroundColor={palette.mediaOverlayHover}
    >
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
            <Text style={{ color: palette.mediaOverlayForeground, fontSize: 14, lineHeight: 19, textAlign: "center" }}>
              {hint() ?? t("mobile.machinesSheet.scanHint")}
            </Text>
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
            <Text style={{ color: palette.mediaOverlayForeground, fontSize: 15, lineHeight: 20 }}>
              {scannerErrorMessage(error())}
            </Text>
            {error() === "EACCES" && canOpenSettings() ? (
              <IosButton
                testID="pair-scan-settings"
                title={t("mobile.machinesSheet.openSettings")}
                primary
                fullWidth
                action={() => void AppSettings.open().catch(() => {})}
              />
            ) : null}
          </View>
        ) : null}
      </ScannerView>
    </IosPage>
  );
}

export function IosHttpMachinePage(props: { onRemoved: () => void }) {
  const row = () => remoteEnvironment(editingMachine() ?? "");
  const session = () => editingSession();
  const isRelay = () => row()?.transport === "relay";

  return (
    <IosPage testID="http-machine-page" title={httpMachineTitle()}>
      <IosForm>
        <IosSection
          title={isRelay() ? t("mobile.machinesSheet.relayHost") : t("mobile.machinesSheet.lanHost")}
          footer={isRelay() ? t("mobile.machinesSheet.relayDetailFooter") : t("mobile.machinesSheet.lanDetailFooter")}
        >
          <IosInfoRow title={t("mobile.machinesSheet.name")} value={row()?.name || editingMachine() || "—"} />
          <IosRule />
          <IosInfoRow
            title={isRelay() ? t("mobile.machinesSheet.relayUrl") : t("mobile.machinesSheet.host")}
            value={httpMachineAddress(row())}
            mono
          />
          {session() !== null ? (
            <View>
              <IosRule />
              <IosInfoRow title={t("header.status")} value={statusOf(session()!)} />
            </View>
          ) : null}
        </IosSection>

        <View style={{ gap: 12 }}>
          <IosButton
            title={t("mobile.machinesSheet.reconnect")}
            tonal
            fullWidth
            disabled={environmentBusy() !== null}
            action={reconnectMachine}
          />
          <IosButton
            title={t("mobile.machinesSheet.removeMachine")}
            danger
            fullWidth
            disabled={environmentBusy() !== null}
            action={() => void removeMachine(props.onRemoved, row()?.name || editingMachine() || "")}
          />
        </View>
      </IosForm>
    </IosPage>
  );
}

export function IosMachineFormPage(props: {
  onSaved: () => void;
  onPickKey: () => void;
  onPickJump: () => void;
}) {
  const row = () => editingEnvironment();
  const handleSave = () => {
    saveMachineNow(props.onSaved, () => hapticNotification("success"));
  };

  const iosRightItems = (): HeaderItem[] => [
    {
      key: "save-machine",
      label: t("mobile.save"),
      disabled: !canSaveMachine(),
      onPress: handleSave,
    },
  ];

  return (
    <IosPage
      testID="machine-form-page"
      title={machineFormTitle()}
      iosRightItems={iosRightItems()}
      right={
        <IosButton
          testID="save-machine"
          title={t("mobile.save")}
          disabled={!canSaveMachine()}
          action={handleSave}
        />
      }
    >
      <IosForm>
        {environmentError() !== null ? <IosBanner message={environmentError() ?? ""} /> : null}

        <IosSection title={t("mobile.machinesSheet.machine")}>
          <IosField
            title={t("mobile.machinesSheet.name")}
            placeholder={t("mobile.machinesSheet.machineNamePlaceholder")}
            value={machineName()}
            onChange={machineName.set}
            testID="environment-name"
          />
          <IosRule />
          <IosField
            title={t("mobile.machinesSheet.host")}
            placeholder={t("mobile.machinesSheet.machineHostPlaceholder")}
            value={machineHost()}
            onChange={machineHost.set}
            testID="environment-host"
            mono
          />
          <IosRule />
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <IosField
                title={t("mobile.machinesSheet.user")}
                placeholder={t("mobile.machinesSheet.userPlaceholder")}
                value={machineUser()}
                onChange={machineUser.set}
                testID="environment-user"
                mono
              />
            </View>
            <View style={{ width: 1, height: 24, backgroundColor: c().separator }} />
            <View style={{ width: 124 }}>
              <IosField
                title={t("mobile.machinesSheet.port")}
                placeholder={t("mobile.machinesSheet.portPlaceholder")}
                value={machinePort()}
                onChange={machinePort.set}
                testID="environment-port"
                number
                mono
              />
            </View>
          </View>
        </IosSection>

        <IosSection title={t("mobile.machinesSheet.signIn")}>
          <View style={{ padding: 10 }}>
            <IosSegments
              options={[
                [t("mobile.machinesSheet.password"), "password"],
                [t("mobile.machinesSheet.privateKey"), "key"],
              ] as const}
              value={machineAuth()}
              change={(value) => machineAuth.set(value)}
            />
          </View>
          <IosRule />
          {machineAuth() === "password" ? (
            <IosField
              title={t("mobile.machinesSheet.password")}
              placeholder={machinePasswordPlaceholder()}
              value={machinePassword()}
              onChange={machinePassword.set}
              testID="environment-password"
              secret
            />
          ) : (
            <View>
              <IosLinkRow
                testID="pick-key"
                title={t("mobile.machinesSheet.key")}
                value={chosenMachineKeyLabel()}
                action={props.onPickKey}
              />
              {missingMachineKeyHint() !== null ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
                  <IosLabel size={12} tone="muted" lines={3}>
                    {missingMachineKeyHint() ?? ""}
                  </IosLabel>
                </View>
              ) : null}
            </View>
          )}
        </IosSection>

        <IosSection title={t("mobile.machinesSheet.jumpHost")} footer={t("mobile.machinesSheet.jumpHostFooter")}>
          <IosLinkRow
            testID="pick-jump"
            title={t("mobile.machinesSheet.jumpHost")}
            value={jumpHostName()}
            action={props.onPickJump}
          />
        </IosSection>

        {editingMachine() !== null && (row()?.hostKey ?? "") !== "" ? (
          <IosSection title={t("mobile.machinesSheet.hostKey")} footer={t("mobile.machinesSheet.hostKeyFooter")}>
            <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 10 }}>
              <IosLabel size={11} mono lines={3} tone="muted">
                {row()?.hostKey ?? ""}
              </IosLabel>
              <IosButton title={t("mobile.machinesSheet.forgetKey")} danger action={forgetHostKeyNow} />
            </View>
          </IosSection>
        ) : null}

        {editingMachine() !== null ? (
          <View style={{ gap: 12 }}>
            <IosButton
              title={t("mobile.machinesSheet.reconnect")}
              tonal
              fullWidth
              disabled={environmentBusy() !== null}
              action={reconnectMachine}
            />
            <IosButton
              title={t("mobile.machinesSheet.removeMachine")}
              danger
              fullWidth
              disabled={environmentBusy() !== null}
              action={() => void removeMachine(props.onSaved)}
            />
          </View>
        ) : null}
      </IosForm>
    </IosPage>
  );
}

export function IosPickJumpPage(props: { onBack: () => void }) {
  return (
    <IosPage testID="pick-jump-page" title={t("mobile.machinesSheet.jumpHost")}>
      <IosForm>
        <IosSection footer={t("mobile.machinesSheet.directFooter")}>
          <IosChoiceRow
            title={t("mobile.machinesSheet.direct")}
            detail={t("mobile.machinesSheet.noJumpHost")}
            selected={machineVia() === ""}
            onPress={() => {
              machineVia.set("");
              props.onBack();
            }}
          />
        </IosSection>

        <IosSection title={t("mobile.machines")}>
          {jumpHostCandidates().length === 0 ? (
            <View style={{ padding: 16 }}>
              <IosLabel tone="muted" size={14}>
                {t("mobile.machinesSheet.noOtherMachines")}
              </IosLabel>
            </View>
          ) : (
            <Each of={jumpHostCandidates()} key={(row) => row.target}>
              {(row, index) => (
                <View>
                  {index() === 0 ? null : <IosRule />}
                  <IosChoiceRow
                    title={row().name || row().target}
                    detail={row().host ?? undefined}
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
        </IosSection>
      </IosForm>
    </IosPage>
  );
}
