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

pub struct Tickets {
    ttl: Duration,
    open: Mutex<HashMap<String, Instant>>,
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
        let now = Instant::now();
        let mut open = self.open.lock().expect("tickets lock");
        open.retain(|_, expiry| *expiry > now);
        let ticket = hex_random(16);
        open.insert(ticket.clone(), now + self.ttl);
        ticket
    }

    /// Redeems a ticket. A ticket is removed whether or not it was valid, so a
    /// replay of a used or expired ticket fails the same way as a made-up one.
    pub fn redeem(&self, ticket: &str) -> bool {
        let now = Instant::now();
        let mut open = self.open.lock().expect("tickets lock");
        match open.remove(ticket) {
            Some(expiry) => expiry > now,
            None => false,
        }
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
        assert!(tickets.redeem(&ticket));
        assert!(!tickets.redeem(&ticket), "a replayed ticket must not connect");
    }

    #[test]
    fn a_made_up_ticket_is_refused() {
        let tickets = Tickets::new(Duration::from_secs(30));
        assert!(!tickets.redeem("ffffffffffffffffffffffffffffffff"));
    }

    #[test]
    fn an_unused_ticket_expires() {
        let tickets = Tickets::new(Duration::from_millis(10));
        let ticket = tickets.issue();
        std::thread::sleep(Duration::from_millis(30));
        assert!(!tickets.redeem(&ticket));
        assert_eq!(tickets.outstanding(), 0, "issuing prunes what was never used");
    }
}
