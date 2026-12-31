//! Generic per-key pool for resident agent host processes.
//!
//! Both Codex and DeepSeek Harness share one host process across sessions rather
//! than spawning one per thread. This module owns the state machine that orders
//! starts and stops for each key:
//!
//! * **One boot per key.** A caller that arrives while a boot is in flight waits
//!   on the slot instead of starting a rival process over the same state store.
//! * **Panic-safe start.** If a boot returns an error or unwinds, the slot is
//!   vacated and waiters are woken so the next caller can try again.
//! * **Strong or weak retention.** Codex keeps its resident host until shutdown
//!   or exit; DeepSeek Harness holds it weakly and marks the slot `Stopping`
//!   while the last lease tears down so a replacement never races the exit.

use std::collections::HashMap;
use std::hash::Hash;
use std::sync::{Arc, Condvar, Mutex, Weak};

enum SlotState<H> {
    /// Nothing is running and nothing is starting.
    Vacant,
    /// A caller is booting the host right now; everybody else waits.
    Starting,
    /// A host is serving and owned by the pool until shutdown or death.
    RunningStrong(Arc<H>),
    /// A host is serving and held weakly; it stops when the last lease drops.
    RunningWeak(Weak<H>),
    /// The last lease is dropping and tearing down the process; starts wait.
    Stopping,
}

/// One key's serialized start/stop state inside a [`HostPool`].
pub(crate) struct PoolSlot<H> {
    state: Mutex<SlotState<H>>,
    /// Signalled on every transition so waiters re-read the state it covers.
    changed: Condvar,
}

impl<H> Default for PoolSlot<H> {
    fn default() -> Self {
        Self {
            state: Mutex::new(SlotState::Vacant),
            changed: Condvar::new(),
        }
    }
}

/// Guards a slot in [`SlotState::Stopping`] until host teardown finishes.
pub(crate) struct StopGuard<'a, H> {
    slot: &'a PoolSlot<H>,
}

impl<H> Drop for StopGuard<'_, H> {
    fn drop(&mut self) {
        let mut state = self.slot.state.lock().unwrap_or_else(|p| p.into_inner());
        if matches!(*state, SlotState::Stopping) {
            *state = SlotState::Vacant;
        }
        self.slot.changed.notify_all();
    }
}

impl<H> PoolSlot<H> {
    /// Vacates the slot when its strongly retained host is no longer alive, so
    /// the next caller boots a replacement instead of receiving the corpse.
    pub(crate) fn vacate_if_dead(&self, is_alive: impl FnOnce(&H) -> bool) {
        let mut dead: Option<Arc<H>> = None;
        {
            let mut state = self.state.lock().expect("host slot");
            if let SlotState::RunningStrong(host) = &*state
                && !is_alive(host)
            {
                if let SlotState::RunningStrong(old) =
                    std::mem::replace(&mut *state, SlotState::Vacant)
                {
                    dead = Some(old);
                }
                self.changed.notify_all();
            }
        }
        // Drop the replaced host outside `self.state` so its `Drop` impl can
        // stop subprocesses or touch the slot without blocking or deadlocking.
        drop(dead);
    }

    /// Marks the slot `Stopping` if `this` is still its weakly retained host.
    /// The returned guard vacates the slot and wakes waiters on drop.
    pub(crate) fn begin_stop(&self, this: *const H) -> Option<StopGuard<'_, H>> {
        let mut state = self.state.lock().expect("host slot");
        let resident = matches!(
            &*state,
            SlotState::RunningWeak(running) if std::ptr::eq(running.as_ptr(), this)
        );
        if resident {
            *state = SlotState::Stopping;
            Some(StopGuard { slot: self })
        } else {
            None
        }
    }
}

#[derive(Clone, Copy)]
enum Retention {
    Strong,
    Weak,
}

/// Per-key pool of resident hosts with serialized starts and panic-safe cleanup.
pub(crate) struct HostPool<K, H> {
    retention: Retention,
    slots: Mutex<HashMap<K, Arc<PoolSlot<H>>>>,
}

impl<K, H> HostPool<K, H> {
    /// Creates a pool that keeps running hosts alive until drained or vacated.
    pub(crate) fn strong() -> Self {
        Self {
            retention: Retention::Strong,
            slots: Mutex::new(HashMap::new()),
        }
    }

    /// Creates a pool that holds running hosts weakly and serializes teardown.
    pub(crate) fn weak() -> Self {
        Self {
            retention: Retention::Weak,
            slots: Mutex::new(HashMap::new()),
        }
    }

    fn slot(&self, key: K) -> Arc<PoolSlot<H>>
    where
        K: Eq + Hash,
    {
        let mut slots = self.slots.lock().expect("host pool");
        Arc::clone(slots.entry(key).or_default())
    }

    /// Returns the live host for `key`, waiting for an in-flight start or stop
    /// and booting a replacement when the slot is vacant or its host died.
    ///
    /// `attach` runs once right after a successful `start`, before the slot
    /// becomes visible to waiters, so the host can retain a `Weak<PoolSlot<H>>`.
    pub(crate) fn acquire_with(
        &self,
        key: K,
        is_alive: impl Fn(&H) -> bool,
        start: impl FnOnce() -> Result<Arc<H>, String>,
        attach: impl FnOnce(&H, Weak<PoolSlot<H>>),
    ) -> Result<Arc<H>, String>
    where
        K: Eq + Hash,
    {
        self.acquire_status_with(key, is_alive, start, attach)
            .map(|(host, _)| host)
    }

    /// Same as [`Self::acquire_with`], also returning whether an already-running
    /// host was reused (`true`) rather than booted by this call (`false`).
    pub(crate) fn acquire_status_with(
        &self,
        key: K,
        is_alive: impl Fn(&H) -> bool,
        start: impl FnOnce() -> Result<Arc<H>, String>,
        attach: impl FnOnce(&H, Weak<PoolSlot<H>>),
    ) -> Result<(Arc<H>, bool), String>
    where
        K: Eq + Hash,
    {
        let slot = self.slot(key);
        let mut dead_host: Option<Arc<H>> = None;
        loop {
            let mut state = slot.state.lock().expect("host slot");
            match &*state {
                SlotState::RunningStrong(host) if is_alive(host) => {
                    return Ok((Arc::clone(host), true));
                }
                SlotState::RunningStrong(_) => {
                    if let SlotState::RunningStrong(old) =
                        std::mem::replace(&mut *state, SlotState::Starting)
                    {
                        dead_host = Some(old);
                    }
                    break;
                }
                SlotState::RunningWeak(running) => match running.upgrade() {
                    Some(host) if is_alive(&host) => return Ok((host, true)),
                    // Its last lease is letting go right now, so its stop is
                    // about to vacate the slot: starting here would race teardown.
                    None => {
                        drop(slot.changed.wait(state).expect("host slot"));
                        continue;
                    }
                    Some(dead) => {
                        *state = SlotState::Starting;
                        // Keep `dead` alive until `state` unlocks: if this upgrade
                        // became the last strong reference, its `Drop` calls
                        // `slot.begin_stop()` which locks `slot.state`.
                        dead_host = Some(dead);
                        break;
                    }
                },
                SlotState::Vacant => {
                    *state = SlotState::Starting;
                    break;
                }
                SlotState::Starting | SlotState::Stopping => {
                    drop(slot.changed.wait(state).expect("host slot"));
                }
            }
        }
        drop(dead_host);

        struct StartingGuard<'a, H> {
            slot: &'a PoolSlot<H>,
            armed: bool,
        }
        impl<H> Drop for StartingGuard<'_, H> {
            fn drop(&mut self) {
                if self.armed {
                    let mut state = self.slot.state.lock().unwrap_or_else(|p| p.into_inner());
                    if matches!(*state, SlotState::Starting) {
                        *state = SlotState::Vacant;
                    }
                    self.slot.changed.notify_all();
                }
            }
        }

        let mut guard = StartingGuard {
            slot: &slot,
            armed: true,
        };
        let started = start();
        let mut state = slot.state.lock().unwrap_or_else(|p| p.into_inner());
        match started {
            Ok(host) => {
                attach(&host, Arc::downgrade(&slot));
                *state = match self.retention {
                    Retention::Strong => SlotState::RunningStrong(Arc::clone(&host)),
                    Retention::Weak => SlotState::RunningWeak(Arc::downgrade(&host)),
                };
                guard.armed = false;
                slot.changed.notify_all();
                Ok((host, false))
            }
            // A boot that failed is nobody's host: the next caller tries again
            // rather than inheriting this one's refusal.
            Err(problem) => {
                *state = SlotState::Vacant;
                guard.armed = false;
                slot.changed.notify_all();
                Err(problem)
            }
        }
    }

    /// Removes every strongly retained running host from its slot and returns
    /// them so the caller can shut them down outside any pool lock.
    pub(crate) fn drain_all(&self) -> Vec<Arc<H>> {
        let slots: Vec<Arc<PoolSlot<H>>> = {
            let slots = self.slots.lock().expect("host pool");
            slots.values().cloned().collect()
        };
        let mut hosts = Vec::new();
        for slot in slots {
            let host = {
                let mut state = slot.state.lock().expect("host slot");
                match std::mem::replace(&mut *state, SlotState::Vacant) {
                    SlotState::RunningStrong(host) => Some(host),
                    other => {
                        *state = other;
                        None
                    }
                }
            };
            slot.changed.notify_all();
            if let Some(host) = host {
                hosts.push(host);
            }
        }
        hosts
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::Duration;

    struct FakeHost {
        id: usize,
        alive: AtomicBool,
        slot: Mutex<Option<Weak<PoolSlot<FakeHost>>>>,
    }

    impl FakeHost {
        fn new(id: usize) -> Arc<Self> {
            Arc::new(Self {
                id,
                alive: AtomicBool::new(true),
                slot: Mutex::new(None),
            })
        }

        fn is_alive(&self) -> bool {
            self.alive.load(Ordering::SeqCst)
        }

        fn attach(&self, slot: Weak<PoolSlot<FakeHost>>) {
            *self.slot.lock().expect("slot") = Some(slot);
        }
    }

    #[test]
    fn a_panicking_boot_releases_the_slot_for_the_next_caller() {
        for pool in [HostPool::<&str, FakeHost>::strong(), HostPool::weak()] {
            let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                pool.acquire_with("k", FakeHost::is_alive, || panic!("boom"), FakeHost::attach)
            }));
            assert!(panicked.is_err());

            let retried = pool.acquire_with(
                "k",
                FakeHost::is_alive,
                || Err("second boot ran".to_owned()),
                FakeHost::attach,
            );
            assert_eq!(retried.err().as_deref(), Some("second boot ran"));
        }
    }

    #[test]
    fn a_dead_strong_host_is_replaced_and_drain_all_vacates_slots() {
        let pool = HostPool::<&str, FakeHost>::strong();
        let first = pool
            .acquire_with("k", FakeHost::is_alive, || Ok(FakeHost::new(1)), FakeHost::attach)
            .expect("first");
        let same = pool
            .acquire_with("k", FakeHost::is_alive, || Ok(FakeHost::new(2)), FakeHost::attach)
            .expect("same");
        assert_eq!(same.id, 1);

        first.alive.store(false, Ordering::SeqCst);
        let slot = first.slot.lock().expect("slot").as_ref().and_then(Weak::upgrade).expect("slot");
        slot.vacate_if_dead(FakeHost::is_alive);

        let second = pool
            .acquire_with("k", FakeHost::is_alive, || Ok(FakeHost::new(3)), FakeHost::attach)
            .expect("second");
        assert_eq!(second.id, 3);

        let drained = pool.drain_all();
        assert_eq!(drained.len(), 1);
        assert_eq!(drained[0].id, 3);
        assert!(pool.drain_all().is_empty());
    }

    #[test]
    fn acquire_status_reports_whether_the_host_was_reused() {
        let pool = HostPool::<&str, FakeHost>::strong();
        let (first, reused_first) = pool
            .acquire_status_with("k", FakeHost::is_alive, || Ok(FakeHost::new(1)), FakeHost::attach)
            .expect("first");
        assert!(!reused_first);
        let (second, reused_second) = pool
            .acquire_status_with("k", FakeHost::is_alive, || Ok(FakeHost::new(2)), FakeHost::attach)
            .expect("second");
        assert!(reused_second);
        assert_eq!(first.id, second.id);
    }

    #[test]
    fn a_boot_in_flight_is_shared_rather_than_repeated() {
        let pool = Arc::new(HostPool::<&str, FakeHost>::strong());
        let starts = Arc::new(AtomicUsize::new(0));
        let (release, released) = std::sync::mpsc::channel::<()>();
        let released = Arc::new(Mutex::new(released));

        let booting = {
            let (pool, starts, released) = (Arc::clone(&pool), Arc::clone(&starts), Arc::clone(&released));
            std::thread::spawn(move || {
                pool.acquire_with(
                    "k",
                    FakeHost::is_alive,
                    move || {
                        starts.fetch_add(1, Ordering::SeqCst);
                        let _ = released.lock().expect("release").recv();
                        Ok(FakeHost::new(1))
                    },
                    FakeHost::attach,
                )
            })
        };
        let mut waited = 0;
        while starts.load(Ordering::SeqCst) == 0 && waited < 200 {
            std::thread::sleep(Duration::from_millis(10));
            waited += 1;
        }
        assert_eq!(starts.load(Ordering::SeqCst), 1);

        let waiting = {
            let (pool, starts) = (Arc::clone(&pool), Arc::clone(&starts));
            std::thread::spawn(move || {
                pool.acquire_with(
                    "k",
                    FakeHost::is_alive,
                    move || {
                        starts.fetch_add(1, Ordering::SeqCst);
                        Ok(FakeHost::new(2))
                    },
                    FakeHost::attach,
                )
            })
        };
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(starts.load(Ordering::SeqCst), 1);

        release.send(()).expect("release");
        assert_eq!(booting.join().expect("boot").expect("host").id, 1);
        assert_eq!(waiting.join().expect("wait").expect("host").id, 1);
    }

    #[test]
    fn weak_stop_guard_blocks_replacement_until_dropped() {
        let pool = Arc::new(HostPool::<&str, FakeHost>::weak());
        let host = pool
            .acquire_with("k", FakeHost::is_alive, || Ok(FakeHost::new(1)), FakeHost::attach)
            .expect("host");
        let slot = host.slot.lock().expect("slot").as_ref().and_then(Weak::upgrade).expect("slot");
        let stop = slot.begin_stop(Arc::as_ptr(&host)).expect("resident");

        let started = Arc::new(AtomicBool::new(false));
        let waiter = {
            let (pool, started) = (Arc::clone(&pool), Arc::clone(&started));
            std::thread::spawn(move || {
                pool.acquire_with(
                    "k",
                    FakeHost::is_alive,
                    move || {
                        started.store(true, Ordering::SeqCst);
                        Ok(FakeHost::new(2))
                    },
                    FakeHost::attach,
                )
            })
        };
        std::thread::sleep(Duration::from_millis(100));
        assert!(!started.load(Ordering::SeqCst), "replacement raced teardown");

        drop(stop);
        let replacement = waiter.join().expect("waiter").expect("replacement");
        assert_eq!(replacement.id, 2);
    }

    #[test]
    fn replacing_a_dead_weak_host_whose_drop_calls_begin_stop_does_not_deadlock() {
        struct DropStopsHost {
            id: usize,
            alive: AtomicBool,
            slot: Mutex<Option<Weak<PoolSlot<Self>>>>,
        }

        impl Drop for DropStopsHost {
            fn drop(&mut self) {
                if let Some(slot) = self.slot.get_mut().ok().and_then(|s| s.as_ref()?.upgrade()) {
                    let _guard = slot.begin_stop(self as *const Self);
                }
            }
        }

        let pool = HostPool::<&str, DropStopsHost>::weak();
        let first = pool
            .acquire_with(
                "k",
                |h| h.alive.load(Ordering::SeqCst),
                || {
                    Ok(Arc::new(DropStopsHost {
                        id: 1,
                        alive: AtomicBool::new(true),
                        slot: Mutex::new(None),
                    }))
                },
                |h, slot| *h.slot.lock().expect("slot") = Some(slot),
            )
            .expect("first");
        first.alive.store(false, Ordering::SeqCst);

        // Hold a second reference across the dead check, then drop `first` inside
        // `is_alive` so the temporary `Arc` upgraded inside `acquire_with` becomes
        // the final strong reference to `first`.
        let extra = Mutex::new(Some(first));
        let second = pool
            .acquire_with(
                "k",
                |h| {
                    extra.lock().expect("extra").take();
                    h.alive.load(Ordering::SeqCst)
                },
                || {
                    Ok(Arc::new(DropStopsHost {
                        id: 2,
                        alive: AtomicBool::new(true),
                        slot: Mutex::new(None),
                    }))
                },
                |h, slot| *h.slot.lock().expect("slot") = Some(slot),
            )
            .expect("replacement");
        assert_eq!(second.id, 2);
    }
}
