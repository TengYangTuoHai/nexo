//! The shape of a relay server URL, shared by the daemon that dials out to the
//! relay and the phone that reaches a host through it.
//!
//! A relay URL is the base a phone and a host both use: `https://relay.example.com`
//! or, behind a path-routed edition, `https://example.com/nexo`. The parser is
//! deliberately strict so a URL saved by one side means the same thing on the
//! other: no query, no fragment, no userinfo, an explicit host, and an optional
//! port. Trailing slashes are dropped so joining paths never doubles one.

/// One parsed relay base URL.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RelayEndpoint {
    /// `http` or `https`, lower-case.
    pub scheme: String,
    /// Host with no surrounding brackets. An IPv6 literal keeps its colons.
    pub host: String,
    /// Port with the scheme's default applied.
    pub port: u16,
    /// Path prefix without a trailing slash; empty for a relay at the root.
    pub base_path: String,
}

impl RelayEndpoint {
    /// The base URL without a trailing slash: `https://host[:port][/prefix]`.
    #[must_use]
    pub fn base_url(&self) -> String {
        format!("{}://{}{}", self.scheme, self.authority(), self.base_path)
    }

    /// `host[:port]`, with the port omitted when it is the scheme's default.
    #[must_use]
    pub fn authority(&self) -> String {
        let default = if self.scheme == "https" { 443 } else { 80 };
        let host = if self.host.contains(':') {
            format!("[{}]", self.host)
        } else {
            self.host.clone()
        };
        if self.port == default {
            host
        } else {
            format!("{host}:{}", self.port)
        }
    }

    /// The same authority including the port when non-default (what an HTTP
    /// client sends in `Host`).
    #[must_use]
    pub fn host_header(&self) -> String {
        self.authority()
    }

    /// WebSocket scheme matching the HTTP one.
    #[must_use]
    pub fn ws_scheme(&self) -> &'static str {
        if self.scheme == "https" { "wss" } else { "ws" }
    }

    /// The base for WebSocket URLs, using the matching WS scheme.
    #[must_use]
    pub fn ws_base(&self) -> String {
        format!("{}://{}{}", self.ws_scheme(), self.authority(), self.base_path)
    }

    /// The host as a TLS server name would see it (IPv6 without brackets).
    #[must_use]
    pub fn tls_name(&self) -> &str {
        &self.host
    }
}

/// Parses and normalizes one relay base URL.
pub fn parse_relay_url(raw: &str) -> Result<RelayEndpoint, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("relay URL is empty".to_owned());
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("relay URL contains whitespace or control characters".to_owned());
    }
    let (scheme_raw, rest) = trimmed
        .split_once("://")
        .ok_or_else(|| "relay URL needs http:// or https://".to_owned())?;
    let scheme = scheme_raw.to_ascii_lowercase();
    let default_port = match scheme.as_str() {
        "http" => 80u16,
        "https" => 443u16,
        _ => return Err("relay URL needs http:// or https://".to_owned()),
    };
    if rest.contains('?') || rest.contains('#') {
        return Err("relay URL must not carry a query or fragment".to_owned());
    }
    if rest.contains('@') {
        return Err("relay URL must not carry credentials".to_owned());
    }
    let (authority, raw_path) = match rest.find('/') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, ""),
    };
    if authority.is_empty() {
        return Err("relay URL has no host".to_owned());
    }
    let (host, port) = split_authority(authority, default_port)?;
    if host.is_empty() {
        return Err("relay URL has no host".to_owned());
    }
    if !host.contains(':') {
        let valid = host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.' || c == '_');
        if !valid {
            return Err("relay URL host has characters that are not allowed".to_owned());
        }
    }
    let mut base_path = raw_path.trim_end_matches('/').to_owned();
    if !base_path.is_empty() {
        if !base_path.starts_with('/') {
            base_path.insert(0, '/');
        }
        if base_path.contains("//") {
            return Err("relay URL path has an empty segment".to_owned());
        }
        if !base_path
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.' | '~'))
        {
            return Err("relay URL path has characters that are not allowed".to_owned());
        }
    }
    Ok(RelayEndpoint {
        scheme,
        host,
        port,
        base_path,
    })
}

fn split_authority(authority: &str, default_port: u16) -> Result<(String, u16), String> {
    if let Some(rest) = authority.strip_prefix('[') {
        let (host, after) = rest
            .split_once(']')
            .ok_or_else(|| "relay URL has an unterminated IPv6 address".to_owned())?;
        if host.is_empty() || host.parse::<std::net::Ipv6Addr>().is_err() {
            return Err("relay URL has an invalid IPv6 address".to_owned());
        }
        let port = match after.strip_prefix(':') {
            Some(text) => parse_port(text)?,
            None if after.is_empty() => default_port,
            None => return Err("relay URL has an invalid port".to_owned()),
        };
        return Ok((host.to_owned(), port));
    }
    match authority.rsplit_once(':') {
        Some((host, port)) => {
            if host.contains(':') {
                return Err("relay URL has an invalid host".to_owned());
            }
            Ok((host.to_owned(), parse_port(port)?))
        }
        None => Ok((authority.to_owned(), default_port)),
    }
}

fn parse_port(text: &str) -> Result<u16, String> {
    if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
        return Err("relay URL has an invalid port".to_owned());
    }
    let port: u16 = text
        .parse()
        .map_err(|_| "relay URL port is out of range".to_owned())?;
    if port == 0 {
        return Err("relay URL port must not be zero".to_owned());
    }
    Ok(port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bare_hosts_get_their_scheme_defaults() {
        let https = parse_relay_url("https://relay.example.com/").expect("https");
        assert_eq!(https.scheme, "https");
        assert_eq!(https.host, "relay.example.com");
        assert_eq!(https.port, 443);
        assert_eq!(https.base_path, "");
        assert_eq!(https.base_url(), "https://relay.example.com");
        assert_eq!(https.ws_base(), "wss://relay.example.com");

        let http = parse_relay_url(" http://192.168.1.5:8787/nexo/ ").expect("http");
        assert_eq!(http.port, 8787);
        assert_eq!(http.base_path, "/nexo");
        assert_eq!(http.authority(), "192.168.1.5:8787");
        assert_eq!(http.ws_base(), "ws://192.168.1.5:8787/nexo");
    }

    #[test]
    fn ipv6_and_explicit_ports_round_trip() {
        let endpoint = parse_relay_url("https://[fd00::1]:40443").expect("ipv6");
        assert_eq!(endpoint.host, "fd00::1");
        assert_eq!(endpoint.port, 40443);
        assert_eq!(endpoint.authority(), "[fd00::1]:40443");
    }

    #[test]
    fn malformed_urls_are_refused() {
        for raw in [
            "",
            "relay.example.com",
            "ftp://relay.example.com",
            "https://",
            "https://user:pw@relay.example.com",
            "https://relay.example.com?x=1",
            "https://relay.example.com#frag",
            "https://relay.example.com:99999",
            "https://relay.example.com:0",
            "https://relay.example.com/a b",
            "https://[fd00::1",
        ] {
            assert!(parse_relay_url(raw).is_err(), "{raw}");
        }
    }
}
