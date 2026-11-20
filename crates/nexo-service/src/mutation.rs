//! The service's projection commit boundary. No subprocess or network waits are
//! allowed inside it. SQLite remains authoritative; candidates become visible
//! in memory only after durable admission and commit.

use crate::{Service, ServiceError};
use nexo_core::bridge::Record;
use nexo_core::projection::{MessageDelta, Projector};
use nexo_proto::events::EventBody;
use nexo_store::Append;

impl Service {
    pub(crate) fn ingest_stream(
        &self,
        thread_id: &str,
        epoch: String,
        batch: Vec<(u64, MessageDelta)>,
    ) -> Result<(), ServiceError> {
        let mut published = self.projector_lock();
        let sequences = batch.iter().map(|(sequence, _)| *sequence).collect();
        let unseen = self.store.unseen_sources(epoch.clone(), sequences)?;
        if unseen.is_empty() {
            return Ok(());
        }
        let mut candidate = published.stage(thread_id);
        let bodies = if self.admits_record(&candidate, thread_id, &epoch) {
            candidate.apply_message_deltas(
                thread_id,
                batch.into_iter().filter_map(|(sequence, delta)| {
                    unseen.binary_search(&sequence).is_ok().then_some(delta)
                }),
            )
        } else {
            Vec::new()
        };
        let mut append = Append::new(thread_id, self.now(), bodies).from_stream(epoch, unseen);
        append.counters = candidate.counters(thread_id);
        if !self.store.append(append)?.duplicate {
            published.commit(candidate);
        }
        Ok(())
    }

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
