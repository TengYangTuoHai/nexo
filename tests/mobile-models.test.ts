/** Pure checks for shared mobile model-picker and machine-detail rules. */
import { expect, test } from "nsh/test";
import { t } from "nsh/i18n";
import type { EnvironmentSession, RemoteEnvironment } from "../src/environments";
import { httpMachineAddress, statusOf } from "../src/mobile/shared/machinesModel";
import { createModelPickerModel } from "../src/mobile/shared/modelPickerModel";
import {
  clearCatalogFetching,
  noteAvailableModels,
  setCatalogFetching,
  type CatalogModel,
} from "../src/modelCatalog";

const PI_MODEL: CatalogModel = {
  agent: "pi",
  provider: "pi",
  id: "pi-fast",
  name: "Pi Fast",
  levels: ["low", "high"],
};
const DSH_MODEL: CatalogModel = {
  agent: "dsh",
  provider: "magpie",
  id: "flash",
  name: "DeepSeek Flash",
  levels: ["low", "high", "max"],
};

test("routeInViewIsCurrent stays true for existing threads and follows the visible rail for drafts", () => {
  noteAvailableModels("pi", { models: [PI_MODEL] });
  noteAvailableModels("dsh", { models: [DSH_MODEL] });

  const threadPicker = createModelPickerModel({
    agent: "pi",
    hasThread: true,
    current: PI_MODEL,
    onPickModel: () => {},
    onPickLevel: () => {},
  });
  expect(threadPicker.routeInViewIsCurrent()).toBe(true);

  const draftPicker = createModelPickerModel({
    agent: "pi",
    hasThread: false,
    current: PI_MODEL,
    onPickModel: () => {},
    onPickLevel: () => {},
  });
  expect(draftPicker.routeInViewIsCurrent()).toBe(true);
  draftPicker.rail.set("dsh");
  expect(draftPicker.routeInViewIsCurrent()).toBe(false);
});

test("statusOf reports reconnecting instead of falling through to Off", () => {
  const base: EnvironmentSession = {
    id: "relay:env-1",
    target: "relay:env-1",
    label: "Studio",
    status: "reconnecting",
    error: "",
    workingDirectory: "",
    implicitProject: false,
    stage: "",
    commands: null,
  };
  expect(statusOf(base)).toBe(t("environment.reconnecting"));
  expect(statusOf({ ...base, error: "retrying in 2000 ms" })).toBe("retrying in 2000 ms");
});

test("httpMachineAddress hides default TLS/HTTP ports for relay hosts and keeps LAN ports", () => {
  const base: RemoteEnvironment = {
    target: "relay:env-1",
    transport: "relay",
    forward: "idle",
    endpoint: "",
    name: "Studio",
    keyId: "",
    via: "",
    hasPassword: false,
    hasInlineKey: false,
    hostKey: "",
    host: "relay.example.com",
    port: 443,
  };
  expect(httpMachineAddress(base)).toBe("relay.example.com");
  expect(httpMachineAddress({ ...base, port: 80 })).toBe("relay.example.com");
  expect(httpMachineAddress({ ...base, port: 40443 })).toBe("relay.example.com:40443");
  expect(httpMachineAddress({ ...base, target: "http:env-1", transport: "http", host: "192.168.1.20", port: 60682 })).toBe(
    "192.168.1.20:60682",
  );
});

test("mobile picker reports loading per rail and retries unloaded agents on rail switch", () => {
  clearCatalogFetching();
  noteAvailableModels("pi", { models: [], problem: "pi unavailable" });
  setCatalogFetching("agy", true);

  const inspected: string[] = [];
  const picker = createModelPickerModel({
    agent: "pi",
    hasThread: false,
    current: null,
    onPickModel: () => {},
    onPickLevel: () => {},
    onInspectAgent: (agent) => inspected.push(agent),
  });

  /* Another agent (`agy`) still fetching must not hide `pi`'s finished problem. */
  expect(picker.railFetching()).toBe(false);
  expect(picker.emptyMessage()).toBe("pi unavailable");

  picker.selectRail("agy");
  expect(inspected).toEqual(["agy"]);
  expect(picker.railFetching()).toBe(true);
  expect(picker.emptyMessage()).toBe(t("mobile.loadingModels"));

  picker.selectRail("favorites");
  expect(inspected).toEqual(["agy"]);
  clearCatalogFetching();
});
