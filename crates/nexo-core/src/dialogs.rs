//! The two words a decision dialog offers, shared by every agent that can ask.
//!
//! The labels are the daemon's, not an agent's: a transport turns an approval
//! request into a `select` dialog with these options, and turns the answer back
//! into whichever shape its agent accepts. Keeping the words in one place is what
//! lets the answer be recognised without knowing which agent asked.

/// The option that allows the action once.
pub const ALLOW_LABEL: &str = "Allow once";

/// The option that refuses it.
pub const DENY_LABEL: &str = "Deny";
