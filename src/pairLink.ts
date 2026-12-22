/**
 * The pairing link `nexo-daemon pair` prints: `nexo://pair?host=…&port=…&code=…`.
 *
 * The system hands a link to the app as untrusted input, so only the exact shape
 * the daemon writes is accepted. A link fills the form; it never pairs by itself.
 */

export type PairLink = {
  host: string;
  port: number;
  code: string;
};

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
  const host = (parsed.searchParams.get("host") ?? "").trim();
  const port = Number(parsed.searchParams.get("port") ?? "");
  const code = (parsed.searchParams.get("code") ?? "").trim();
  if (host === "" || host.length > 253 || !/^[A-Za-z0-9.-]+$/.test(host)) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!/^\d{6}$/.test(code)) return null;
  return { host, port, code };
}
