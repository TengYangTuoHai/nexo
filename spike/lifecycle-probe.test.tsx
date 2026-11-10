/**
 * T0 spike probe. It runs only against a throwaway state directory:
 *
 * ```text
 * NEXO_STATE_DIR=/tmp/nexo-t0-… NEXO_HELPER_PATH=…/spike/nexo-daemon/target/debug/nexo-daemon \
 *   nsh test spike/lifecycle-probe.test.tsx
 * ```
 *
 * Without that environment the whole block reports as skipped, so the app's own
 * `nsh test` run stays clean and nothing here can touch the real `~/.nexo`.
 */
import { describe, expect, test } from "nsh/test";
import { Bootstrap } from "nexo/native";

type Report = {
  ok: boolean;
  launched?: boolean;
  live?: boolean;
  code?: string;
  message?: string;
  stateDir?: string;
  elapsedMs?: number;
  daemon?: {
    pid?: number;
    endpoint?: string;
    storeId?: string;
    daemonVersion?: string;
    daemonInstanceId?: string;
    protocolVersion?: number;
  };
};

const bootstrap = new Bootstrap();
const paths = JSON.parse(bootstrap.paths()) as {
  stateDir: string;
  helper: string | null;
  helperCandidates: string[];
  currentExe: string | null;
};

/** A state directory outside this spike is the real one: skip rather than run. */
const configured = paths.stateDir.includes("nexo-t0") && paths.helper !== null;
const suite = configured ? describe : describe.skip;

suite("T0 daemon bootstrap", () => {
  test("ensure starts one daemon, and a second ensure reuses it", async () => {
    const first = JSON.parse(await bootstrap.ensure()) as Report;
    expect(first.ok).toBe(true);
    const second = JSON.parse(await bootstrap.ensure()) as Report;
    expect(second.ok).toBe(true);
    expect(second.launched).toBe(false);
    expect(second.daemon?.daemonInstanceId).toBe(first.daemon?.daemonInstanceId);
    expect(second.daemon?.protocolVersion).toBe(1);
    expect(second.daemon?.endpoint?.startsWith("127.0.0.1:")).toBe(true);
  });

  test("probe finds the running instance without starting one", () => {
    const live = JSON.parse(bootstrap.probe()) as Report;
    expect(live.ok).toBe(true);
    expect(live.live).toBe(true);
    expect((live.daemon?.pid ?? 0) > 0).toBe(true);
    expect((live.daemon?.storeId ?? "").startsWith("store-")).toBe(true);
  });
});
