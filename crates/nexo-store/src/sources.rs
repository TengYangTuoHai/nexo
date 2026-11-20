use rusqlite::{params, Connection, OptionalExtension};

use crate::{Store, StoreError};

const OVERLAPS: &str = "SELECT COALESCE((
    SELECT last_seq >= ?2 FROM source_ranges
    WHERE epoch = ?1 AND first_seq <= ?3 ORDER BY first_seq DESC LIMIT 1
), 0)";

fn overlaps(
    connection: &Connection,
    epoch: &str,
    first: i64,
    last: i64,
) -> Result<bool, StoreError> {
    Ok(connection
        .prepare_cached(OVERLAPS)?
        .query_row(params![epoch, first, last], |row| row.get(0))?)
}

#[cfg(test)]
pub fn contains(connection: &Connection, epoch: &str, sequence: i64) -> Result<bool, StoreError> {
    overlaps(connection, epoch, sequence, sequence)
}

pub fn claim(
    connection: &Connection,
    epoch: &str,
    earlier: &[u64],
    latest: u64,
) -> Result<bool, StoreError> {
    if earlier.is_empty() {
        let sequence = sequence(latest)?;
        if overlaps(connection, epoch, sequence, sequence)? {
            return Ok(false);
        }
        record(connection, epoch, sequence, sequence)?;
        return Ok(true);
    }
    let mut first = sequence(earlier[0])?;
    let mut last = first;
    for value in earlier.iter().skip(1).copied().chain([latest]) {
        let next = sequence(value)?;
        if next <= last {
            return Err(StoreError::Corrupt("unordered source batch".to_owned()));
        }
        if last.checked_add(1) != Some(next) {
            claim_range(connection, epoch, first, last)?;
            first = next;
        }
        last = next;
    }
    claim_range(connection, epoch, first, last)?;
    Ok(true)
}

fn claim_range(
    connection: &Connection,
    epoch: &str,
    first: i64,
    last: i64,
) -> Result<(), StoreError> {
    if overlaps(connection, epoch, first, last)? {
        return Err(StoreError::Corrupt(
            "source batch overlapped a committed record".to_owned(),
        ));
    }
    record(connection, epoch, first, last)
}

pub fn record(
    connection: &Connection,
    epoch: &str,
    first: i64,
    last: i64,
) -> Result<(), StoreError> {
    let previous: Option<i64> = connection
        .prepare_cached(
            "SELECT first_seq FROM source_ranges WHERE epoch = ?1 AND first_seq <= ?2
             ORDER BY first_seq DESC LIMIT 1",
        )?
        .query_row(params![epoch, first], |row| row.get(0))
        .optional()?;
    let following: Option<i64> = connection
        .prepare_cached(
            "DELETE FROM source_ranges WHERE epoch = ?1 AND first_seq = ?2 RETURNING last_seq",
        )?
        .query_row(params![epoch, last.saturating_add(1)], |row| row.get(0))
        .optional()?;
    let last = following.unwrap_or(last);
    if let Some(previous) = previous {
        let extended = connection
            .prepare_cached(
                "UPDATE source_ranges SET last_seq = ?4
                 WHERE epoch = ?1 AND first_seq = ?2 AND last_seq = ?3",
            )?
            .execute(params![epoch, previous, first - 1, last])?;
        if extended != 0 {
            return Ok(());
        }
    }
    connection
        .prepare_cached(
            "INSERT INTO source_ranges(epoch, first_seq, last_seq) VALUES(?1, ?2, ?3)",
        )?
        .execute(params![epoch, first, last])?;
    Ok(())
}

pub fn sequence(value: u64) -> Result<i64, StoreError> {
    i64::try_from(value).map_err(|_| StoreError::Corrupt("source sequence overflow".to_owned()))
}

impl Store {
    /// Filters a stream batch in ascending source sequence order before
    /// projection. Append checks the claims again when it commits the draft.
    pub fn unseen_sources(
        &self,
        epoch: String,
        sequences: Vec<u64>,
    ) -> Result<Vec<u64>, StoreError> {
        self.worker.call(move |connection| {
            let Some((&first, &last)) = sequences.first().zip(sequences.last()) else {
                return Ok(Vec::new());
            };
            let mut statement = connection.prepare_cached(
                "SELECT first_seq, last_seq FROM source_ranges
                 WHERE epoch = ?1 AND first_seq <= ?3 AND first_seq >= COALESCE((
                    SELECT first_seq FROM source_ranges WHERE epoch = ?1 AND first_seq <= ?2
                    ORDER BY first_seq DESC LIMIT 1
                 ), ?2) ORDER BY first_seq",
            )?;
            let mut rows = statement.query(params![epoch, sequence(first)?, sequence(last)?])?;
            let mut range = next_range(&mut rows)?;
            let mut unseen = Vec::with_capacity(sequences.len());
            for value in sequences {
                let position = sequence(value)?;
                while range.is_some_and(|(_, end)| end < position) {
                    range = next_range(&mut rows)?;
                }
                if range.is_none_or(|(start, _)| position < start) {
                    unseen.push(value);
                }
            }
            Ok(unseen)
        })
    }
}

fn next_range(rows: &mut rusqlite::Rows<'_>) -> Result<Option<(i64, i64)>, StoreError> {
    match rows.next()? {
        Some(row) => Ok(Some((row.get(0)?, row.get(1)?))),
        None => Ok(None),
    }
}
