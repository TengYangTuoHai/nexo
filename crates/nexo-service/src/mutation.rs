//! The service's projection commit boundary. No subprocess or network waits are
//! allowed inside it. SQLite remains authoritative; candidates become visible
//! in memory only after durable admission and commit.

use crate::{Service, ServiceError};
use nexo_core::bridge::Record;
use nexo_core::projection::Projector;
use nexo_proto::events::EventBody;
use nexo_store::Append;

impl Service {
    pub(crate) fn mutate(
        &self,
        thread_id: &str,
        at_ms: i64,
        command_id: Option<&str>,
        source: Option<&Record>,
        update: impl FnOnce(&mut Projector) -> Result<Vec<EventBody>, ServiceError>,
    ) -> Result<bool, ServiceError> {
        // Holding this boundary through the bounded database operation prevents
        // folds, local commands and sweeps from committing out of projection
        // order. Callers release it before touching Pi or waiting for a checkout.
        let mut published = self.projector_lock();
        let mut candidate = published.stage(thread_id);
        let bodies = update(&mut candidate)?;
        let changed = !bodies.is_empty();
        if changed || source.is_some() {
            let mut append = Append::new(thread_id, at_ms, bodies);
            append.command_id = command_id.map(str::to_owned);
            if let Some(record) = source {
                append = append.from_pi(&record.epoch, record.epoch_seq);
            }
            append.counters = candidate.counters(thread_id);
            if self.store.append(append)?.duplicate {
                return Ok(false);
            }
        }
        published.commit(candidate);
        Ok(changed)
    }
}
