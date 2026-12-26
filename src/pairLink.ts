/**
 * The pairing links a host prints: `nexo://pair?host=…&port=…&code=…` for a LAN
 * host, and `nexo://pair?relay=<relayUrl>&code=<connectCode>` for a host reached
 * through a relay tunnel.
 *
 * The system hands a link to the app as untrusted input, so only the exact shapes
 * the daemon writes are accepted. A link fills the form; it never pairs by itself.
 */

export type LanPairLink = {
  kind: "lan";
  host: string;
  port: number;
  code: string;
};

export type RelayPairLink = {
  kind: "relay";
  url: string;
  code: string;
};

export type PairLink = LanPairLink | RelayPairLink;

export function parsePairLink(url: string): PairLink | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== "nexo:" ||
    parsed.host !== "pair" ||
    (parsed.pathname !== "" && parsed.pathname !== "/")
  ) {
    return null;
  }
  const relay = parsed.searchParams.get("relay");
  if (relay !== null) {
    const relayUrl = relay.trim().replace(/\/+$/, "");
    let endpoint: URL;
    try {
      endpoint = new URL(relayUrl);
    } catch {
      return null;
    }
    if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") return null;
    if (endpoint.username !== "" || endpoint.password !== "" || endpoint.search !== "" || endpoint.hash !== "") {
      return null;
    }
    if (endpoint.hostname === "") return null;
    const code = (parsed.searchParams.get("code") ?? "").trim();
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(code)) return null;
    return { kind: "relay", url: relayUrl, code };
  }
  const host = (parsed.searchParams.get("host") ?? "").trim();
  const port = Number(parsed.searchParams.get("port") ?? "");
  const code = (parsed.searchParams.get("code") ?? "").trim();
  if (host === "" || host.length > 253 || !/^[A-Za-z0-9.-]+$/.test(host)) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!/^\d{6}$/.test(code)) return null;
  return { kind: "lan", host, port, code };
}
