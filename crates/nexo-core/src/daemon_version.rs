//! Comparing the daemon that answers with the one this build carries.
//!
//! The version is the daemon's whole protocol identity: a daemon of another version
//! answers requests it has never heard of, and the refusal arrives far from its cause.
//! Both ends of this app need the same rule — the local daemon that ships beside the
//! window, and the one on a machine reached over SSH — so it lives here instead of in
//! either of them.

/// Whether `found` is an older protocol identity than `wanted`.
///
/// A version this build cannot read counts as older, and so does a daemon that names
/// none at all: guessing "compatible enough" is what fails later, in the middle of a
/// prompt, instead of here where it can be reported.
pub(crate) fn is_older(found: &str, wanted: &str) -> bool {
    match (semver::Version::parse(found), semver::Version::parse(wanted)) {
        (Ok(found), Ok(wanted)) => found < wanted,
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::is_older;

    #[test]
    fn an_older_release_is_older_and_a_newer_one_is_not() {
        assert!(is_older("0.1.0", "0.1.1"));
        assert!(is_older("0.1.9", "0.2.0"));
        assert!(is_older("0.9.0", "1.0.0"));
        assert!(!is_older("0.1.1", "0.1.1"));
        assert!(!is_older("0.1.2", "0.1.1"));
        assert!(!is_older("1.0.0", "0.9.0"));
    }

    #[test]
    fn a_version_this_build_cannot_read_counts_as_older() {
        assert!(is_older("", "0.1.1"));
        assert!(is_older("next", "0.1.1"));
        assert!(is_older("0.1", "0.1.1"));
    }
}
