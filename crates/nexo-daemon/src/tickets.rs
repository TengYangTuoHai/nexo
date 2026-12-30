//! One-time tickets for the WebSocket handshake.
//!
//! A WebSocket handshake cannot carry an `Authorization` header — no browser and
//! no browser-like client can — so the GUI gets a ticket over HTTP (where the
//! bearer token works) and puts it in the socket's query string. The ticket is
//! single-use and short-lived, so a URL that leaks into a log or a shell history
//! is worth nothing after one connection or thirty seconds.

use crate::instance::hex_random;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

struct Ticket {
    expires: Instant,
    /// The LAN client the ticket was issued to, `None` for a loopback ticket.
    /// Revoking a client or turning LAN off drops the tickets it owns while
    /// leaving local tickets alone.
    owner: Option<String>,
}

pub struct Tickets {
    ttl: Duration,
    open: Mutex<HashMap<String, Ticket>>,
}

impl Tickets {
    pub fn new(ttl: Duration) -> Self {
        Self {
            ttl,
            open: Mutex::new(HashMap::new()),
        }
    }

    /// Hands out a ticket. Issuing is also where expired ones are dropped, so a
    /// client that never connects does not leave entries behind.
    pub fn issue(&self) -> String {
        self.issue_owned(None)
    }

    /// Hands out a ticket owned by one paired LAN client, so revoking that client
    /// or turning LAN off invalidates it before it is redeemed.
    pub fn issue_for(&self, client_id: &str) -> String {
        self.issue_owned(Some(client_id.to_owned()))
    }

    fn issue_owned(&self, owner: Option<String>) -> String {
        let now = Instant::now();
        let mut open = self.open.lock().expect("tickets lock");
        open.retain(|_, ticket| ticket.expires > now);
        let ticket = hex_random(16);
        open.insert(
            ticket.clone(),
            Ticket {
                expires: now + self.ttl,
                owner,
            },
        );
        ticket
    }

    /// Redeems a ticket, returning the LAN client that owned it (`None` for a
    /// loopback ticket). A ticket is removed whether or not it was valid, so a
    /// replay of a used or expired ticket fails the same way as a made-up one.
    pub fn redeem(&self, ticket: &str) -> Option<Option<String>> {
        let now = Instant::now();
        let mut open = self.open.lock().expect("tickets lock");
        match open.remove(ticket) {
            Some(ticket) if ticket.expires > now => Some(ticket.owner),
            _ => None,
        }
    }

    /// Drops every outstanding LAN ticket issued to `client_id`.
    pub fn revoke_client(&self, client_id: &str) {
        let mut open = self.open.lock().expect("tickets lock");
        open.retain(|_, ticket| ticket.owner.as_deref() != Some(client_id));
    }

    /// Drops every outstanding LAN ticket; loopback and relay tickets stay valid.
    pub fn revoke_lan(&self) {
        let mut open = self.open.lock().expect("tickets lock");
        open.retain(|_, ticket| {
            ticket
                .owner
                .as_deref()
                .is_none_or(crate::relay::is_relay_owner)
        });
    }

    /// Drops every outstanding relay ticket, leaving loopback and LAN tickets alone.
    pub fn revoke_relay(&self) {
        let mut open = self.open.lock().expect("tickets lock");
        open.retain(|_, ticket| {
            !ticket
                .owner
                .as_deref()
                .is_some_and(crate::relay::is_relay_owner)
        });
    }

    #[must_use]
    pub fn outstanding(&self) -> usize {
        self.open.lock().expect("tickets lock").len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_ticket_works_once() {
        let tickets = Tickets::new(Duration::from_secs(30));
        let ticket = tickets.issue();
        assert_eq!(tickets.redeem(&ticket), Some(None));
        assert!(tickets.redeem(&ticket).is_none(), "a replayed ticket must not connect");
    }

    #[test]
    fn a_made_up_ticket_is_refused() {
        let tickets = Tickets::new(Duration::from_secs(30));
        assert!(tickets.redeem("ffffffffffffffffffffffffffffffff").is_none());
    }

    #[test]
    fn an_unused_ticket_expires() {
        let tickets = Tickets::new(Duration::from_millis(10));
        let ticket = tickets.issue();
        std::thread::sleep(Duration::from_millis(30));
        assert!(tickets.redeem(&ticket).is_none());
        assert_eq!(tickets.outstanding(), 0, "issuing prunes what was never used");
    }

    #[test]
    fn revoking_a_client_or_lan_drops_only_the_tickets_it_owns() {
        let tickets = Tickets::new(Duration::from_secs(30));
        let local = tickets.issue();
        let revoked = tickets.issue_for("client-a");
        let kept = tickets.issue_for("client-b");
        let lan_outstanding = tickets.issue_for("client-b");
        tickets.revoke_client("client-a");
        assert!(tickets.redeem(&revoked).is_none());
        assert_eq!(tickets.redeem(&kept), Some(Some("client-b".to_owned())));
        tickets.revoke_lan();
        assert!(tickets.redeem(&lan_outstanding).is_none());
        assert_eq!(tickets.redeem(&local), Some(None), "a loopback ticket is not a LAN ticket");
    }
}
