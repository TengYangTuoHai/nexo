//! Sequence numbers that cannot lie to JavaScript.
//!
//! A `seq` is the only number the protocol uses to order and resume a stream, and
//! it crosses into a JavaScript runtime. Past `2^53 - 1` a JSON integer is no
//! longer representable there: `9007199254740993` arrives as `9007199254740992`,
//! silently, and a client resuming from a cursor it misread would skip events
//! without ever knowing. So the bound is enforced on the way out of Rust and on
//! the way into TypeScript, and nothing converts a raw `u64` to a JS number in
//! between.

use crate::MAX_SAFE_SEQ;
use serde::de::{Visitor, Error as DeError};
use serde::{Deserialize, Deserializer, Serialize, Serializer, ser};
use std::fmt;

/// A protocol sequence number: a non-negative integer at most [`MAX_SAFE_SEQ`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, ts_rs::TS)]
#[ts(type = "number")]
pub struct Seq(u64);

impl Seq {
    /// The position of an entity that has not been written to a log yet. The store
    /// replaces it as it appends the event that carries the entity.
    pub const ZERO: Seq = Seq(0);

    /// The largest value a `Seq` can hold.
    pub const MAX: Seq = Seq(MAX_SAFE_SEQ);

    /// Builds a sequence number, refusing anything JavaScript would misread.
    pub fn new(value: u64) -> Result<Self, SeqOutOfRange> {
        if value > MAX_SAFE_SEQ {
            return Err(SeqOutOfRange { value });
        }
        Ok(Seq(value))
    }

    /// The next number in the stream, refusing to run past the safe range.
    pub fn next(self) -> Result<Self, SeqOutOfRange> {
        self.0
            .checked_add(1)
            .map_or(Err(SeqOutOfRange { value: u64::MAX }), Self::new)
    }

    /// The value, already known to be safe.
    pub fn get(self) -> u64 {
        self.0
    }

    #[cfg(test)]
    pub(crate) fn from_unchecked(value: u64) -> Self {
        Seq(value)
    }
}

impl fmt::Display for Seq {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

impl From<Seq> for u64 {
    fn from(seq: Seq) -> u64 {
        seq.0
    }
}

impl TryFrom<u64> for Seq {
    type Error = SeqOutOfRange;

    fn try_from(value: u64) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

/// A sequence number too large to carry across JSON and JavaScript.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SeqOutOfRange {
    pub value: u64,
}

impl fmt::Display for SeqOutOfRange {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "sequence number {} is past the JSON-safe range (max {MAX_SAFE_SEQ})",
            self.value
        )
    }
}

impl std::error::Error for SeqOutOfRange {}

impl Serialize for Seq {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if self.0 > MAX_SAFE_SEQ {
            return Err(ser::Error::custom(format!(
                "sequence number {} is past the JSON-safe range (max {MAX_SAFE_SEQ})",
                self.0
            )));
        }
        serializer.serialize_u64(self.0)
    }
}

impl<'de> Deserialize<'de> for Seq {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct SeqVisitor;

        impl Visitor<'_> for SeqVisitor {
            type Value = Seq;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, "a non-negative integer up to {MAX_SAFE_SEQ}")
            }

            fn visit_u64<E: DeError>(self, value: u64) -> Result<Seq, E> {
                Seq::new(value).map_err(|error| E::custom(error.to_string()))
            }

            fn visit_i64<E: DeError>(self, value: i64) -> Result<Seq, E> {
                u64::try_from(value)
                    .map_err(|_| E::custom("a sequence number cannot be negative"))
                    .and_then(|value| Seq::new(value).map_err(|error| E::custom(error.to_string())))
            }

            fn visit_f64<E: DeError>(self, value: f64) -> Result<Seq, E> {
                if value.fract() != 0.0 {
                    return Err(E::custom("a sequence number must be a whole number"));
                }
                if value < 0.0 || value > MAX_SAFE_SEQ as f64 {
                    return Err(E::custom(format!(
                        "a sequence number must stay within 0…{MAX_SAFE_SEQ}"
                    )));
                }
                Ok(Seq(value as u64))
            }

        }

        deserializer.deserialize_any(SeqVisitor)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode(value: Seq) -> String {
        serde_json::to_string(&value).unwrap()
    }

    #[test]
    fn the_top_of_the_safe_range_round_trips() {
        let top = Seq::new(MAX_SAFE_SEQ).unwrap();
        assert_eq!(encode(top), MAX_SAFE_SEQ.to_string());
        assert_eq!(serde_json::from_str::<Seq>(&encode(top)).unwrap(), top);
    }

    #[test]
    fn building_past_the_range_is_refused() {
        assert_eq!(
            Seq::new(MAX_SAFE_SEQ + 1).unwrap_err(),
            SeqOutOfRange {
                value: MAX_SAFE_SEQ + 1
            }
        );
        assert_eq!(Seq::MAX.next().unwrap_err().value, MAX_SAFE_SEQ + 1);
    }

    #[test]
    fn encoding_past_the_range_fails_rather_than_rounding() {
        // Only a value built without the check can get here; the encoder still
        // refuses, so a bug elsewhere cannot ship a number JavaScript misreads.
        let broken = Seq::from_unchecked(u64::MAX);
        let error = serde_json::to_string(&broken).unwrap_err().to_string();
        assert!(error.contains("JSON-safe"), "{error}");
    }

    #[test]
    fn a_number_that_is_not_a_whole_non_negative_integer_is_rejected() {
        for text in [
            (MAX_SAFE_SEQ + 1).to_string(),
            "-1".to_owned(),
            "1.5".to_owned(),
            "1e300".to_owned(),
            r#""12""#.to_owned(),
            "null".to_owned(),
        ] {
            assert!(
                serde_json::from_str::<Seq>(&text).is_err(),
                "accepted {text} as a Seq"
            );
        }
    }

    #[test]
    fn a_string_is_refused_even_when_it_looks_like_a_number() {
        // Being lenient here would let a client that stringifies sequences work
        // today and break the day the encoder is fixed.
        assert!(serde_json::from_str::<Seq>(r#""42""#).is_err());
    }
}
