//! The link and terminal code `nexo-daemon pair` prints.
//!
//! The link is the app's own scheme (`nsh.json` `schemes`), so the phone's camera
//! opens Nexo on the pairing form with the address, port and code filled in. The
//! daemon never navigates anything: the form still shows the values and the person
//! presses Pair, so a link is untrusted input like any other.

use qrcodegen::{QrCode, QrCodeEcc};
use serde_json::Value;

/// The first address a phone can reach, as `nexo://pair?host=…&port=…&code=…`.
///
/// The status lists addresses in reachability order, so its first one is the one
/// the code uses. A machine with no reachable address has no link and no code.
#[must_use]
pub fn link(status: &Value) -> Option<String> {
    let address = status.get("addresses")?.as_array()?.first()?.as_str()?;
    let host = address.rsplit_once(':')?.0;
    let port = status.get("port")?.as_u64()?;
    let code = status
        .get("activePairingCode")?
        .get("code")?
        .as_str()?;
    if host.is_empty() || port == 0 || code.is_empty() {
        return None;
    }
    Some(format!("nexo://pair?host={host}&port={port}&code={code}"))
}

/// The relay pairing link: `nexo://pair?relay=<server>&code=<connectCode>`.
///
/// The phone stores the relay base URL and the connect code, then reaches this
/// host at `<relay>/c/<code>/…`. The relay server itself sees only the code in
/// the path (it hashes it to find this host), so the link is shown only to the
/// person pairing their own phone.
#[must_use]
pub fn relay_link(server_url: &str, connect_code: &str) -> Option<String> {
    let server_url = server_url.trim();
    let connect_code = connect_code.trim();
    if server_url.is_empty() || connect_code.is_empty() {
        return None;
    }
    Some(format!(
        "nexo://pair?relay={}&code={}",
        encode_query(server_url),
        encode_query(connect_code)
    ))
}

/// Percent-encodes one query value with only RFC 3986 unreserved characters left;
/// `URLSearchParams` on the phone decodes it back to the exact URL.
fn encode_query(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// The link as a terminal QR code: two modules per character via half blocks, with
/// a two-module quiet zone.
#[must_use]
pub fn terminal_qr(value: &str) -> Option<String> {
    let code = QrCode::encode_text(value, QrCodeEcc::Medium).ok()?;
    let size = code.size();
    const BORDER: i32 = 2;
    let mut rows = Vec::new();
    let mut y = -BORDER;
    while y < size + BORDER {
        let mut row = String::new();
        for x in -BORDER..(size + BORDER) {
            row.push(match (code.get_module(x, y), code.get_module(x, y + 1)) {
                (true, true) => '█',
                (true, false) => '▀',
                (false, true) => '▄',
                (false, false) => ' ',
            });
        }
        rows.push(row);
        y += 2;
    }
    Some(rows.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn status(addresses: Value, port: u64, code: &str) -> Value {
        json!({
            "addresses": addresses,
            "port": port,
            "activePairingCode": { "code": code },
        })
    }

    #[test]
    fn the_link_uses_the_first_reachable_address_and_the_active_code() {
        let status = status(json!(["192.168.1.20:60682", "10.0.0.5:60682"]), 60682, "483920");
        assert_eq!(
            link(&status).as_deref(),
            Some("nexo://pair?host=192.168.1.20&port=60682&code=483920")
        );
    }

    #[test]
    fn a_machine_without_an_address_or_code_has_no_link() {
        assert!(link(&status(json!([]), 60682, "483920")).is_none());
        assert!(link(&status(json!(["192.168.1.20:60682"]), 0, "483920")).is_none());
        assert!(link(&status(json!(["192.168.1.20:60682"]), 60682, "")).is_none());
    }

    #[test]
    fn the_terminal_code_is_a_block_drawing_with_a_quiet_zone() {
        let qr = terminal_qr("nexo://pair?host=192.168.1.20&port=60682&code=483920")
            .expect("a link short enough for a QR code");
        let width = qr.lines().next().expect("a first row").chars().count();
        assert!(width > 4);
        assert!(qr.lines().all(|line| line.chars().count() == width));
        assert!(qr.chars().any(|character| matches!(character, '█' | '▀' | '▄')));
        assert!(qr.lines().all(|line| {
            line.chars()
                .all(|character| matches!(character, '█' | '▀' | '▄' | ' '))
        }));
    }

    #[test]
    fn relay_link_round_trips_a_url_and_connect_code() {
        let link = relay_link("https://relay.example.com:40443", "abc_DEF-123").expect("link");
        assert_eq!(
            link,
            "nexo://pair?relay=https%3A%2F%2Frelay.example.com%3A40443&code=abc_DEF-123"
        );
        assert!(relay_link("", "abc").is_none());
        assert!(relay_link("https://relay.example.com", "") .is_none());
    }
}
