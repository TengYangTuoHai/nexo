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
}
