//! T7's performance acceptance: the same daemon, the same sockets, measured.
//!
//! These are `#[ignore]`d because they are slow and because a green suite should
//! not depend on how loaded the machine is. They run on demand:
//!
//! ```text
//! cargo test -p nexo-daemon --test bench -- --ignored --nocapture
//! ```
//!
//! What they measure is the pipeline a real window uses — Pi's records, the
//! projector, the store's writer thread, the hub, the coalescer, one WebSocket —
//! not a stand-in for it. The numbers are printed, not asserted, with two
//! exceptions: the bounds the design promises (a bounded queue, a reported
//! saturation, a resume that does not silently fall back) are asserted, because a
//! benchmark that only prints can quietly stop measuring the thing it was written
//! for.
//!
//! Two facts the plan asks about are settled here rather than assumed:
//!
//! * **DB batch strategy.** `Service::fold` commits one transaction per Pi record.
//!   `Store::append_all` exists and is measured against it, so the cost of that
//!   choice is a number rather than an opinion.
//! * **Backpressure.** A Pi that outruns the fold hits the bridge's bounded record
//!   channel, and the runtime is stopped rather than buffered. That is the design,
//!   so the bench measures where the line is and that crossing it is *reported*.

#[path = "harness/mod.rs"]
mod harness;

use harness::{Harness, START, expect, message, request, shell, wall_ms};
use nexo_core::testkit::Scratch;
use nexo_proto::envelope::ServerFrame;
use nexo_proto::events::EventBody;
use nexo_proto::methods::Method;
use nexo_proto::subscribe::Scope;
use nexo_proto::{MAX_PENDING_UPDATES, RESUME_MAX_GAP};
use nexo_store::{Append, Store, StoreOptions};
use serde_json::json;
use std::path::Path;
use std::time::{Duration, Instant};

/// Deltas per streamed answer, and the width of each one.
///
/// A width of 8 characters is what a model's token-ish chunk looks like; the
/// count is the thing the plan names (1000 and 10000 events), so the pair is a
/// fixture parameter and not a guess about a model.
const WIDTH: usize = 8;

/* ------------------------------------------------------------------ report ---- */

/// Percentiles over one run's samples, in milliseconds.
struct Stats {
    label: String,
    n: usize,
    p50: f64,
    p95: f64,
    max: f64,
    mean: f64,
}

impl Stats {
    fn new(label: &str, mut samples: Vec<f64>) -> Stats {
        if samples.is_empty() {
            return Stats {
                label: label.to_owned(),
                n: 0,
                p50: 0.0,
                p95: 0.0,
                max: 0.0,
                mean: 0.0,
            };
        }
        samples.sort_by(f64::total_cmp);
        let at = |q: f64| samples[((samples.len() as f64 * q) as usize).min(samples.len() - 1)];
        let sum: f64 = samples.iter().sum();
        Stats {
            label: label.to_owned(),
            n: samples.len(),
            p50: at(0.50),
            p95: at(0.95),
            max: *samples.last().expect("non-empty"),
            mean: sum / samples.len() as f64,
        }
    }

    fn print(&self) {
        println!(
            "  {:<34} n={:<6} p50={:>8.2}ms p95={:>8.2}ms max={:>8.2}ms mean={:>8.2}ms",
            self.label, self.n, self.p50, self.p95, self.max, self.mean
        );
    }
}

fn rate(count: usize, elapsed: Duration) -> f64 {
    count as f64 / elapsed.as_secs_f64()
}

/// Peak resident size of this process, in MiB. The daemon runs in-process, so this
/// is the daemon's footprint plus the fixtures the bench gave it. macOS reports
/// bytes from `getrusage`; Linux would report kilobytes.
#[must_use]
fn peak_rss_mib() -> f64 {
    #[cfg(unix)]
    {
        // Safety: an all-zero `rusage` is a valid value for this struct, and the
        // pointer handed to the kernel is ours.
        let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
        unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) };
        let bytes = if cfg!(target_os = "macos") {
            usage.ru_maxrss
        } else {
            usage.ru_maxrss * 1024
        };
        bytes as f64 / (1024.0 * 1024.0)
    }
    #[cfg(not(unix))]
    {
        0.0
    }
}

fn db_bytes(state_dir: &Path) -> u64 {
    ["store.db", "store.db-wal"]
        .iter()
        .map(|name| {
            std::fs::metadata(state_dir.join(name))
                .map(|m| m.len())
                .unwrap_or(0)
        })
        .sum()
}

/// Asks the fake Pi for a streamed answer of `deltas` chunks, `WIDTH` characters
/// each. One `text_delta` record becomes one `MessageUpsert` event, so `deltas` is
/// the event count the run is aiming at.
fn stream(workspace: &Path, deltas: usize) {
    std::fs::write(workspace.join(".stream"), format!("{deltas} {WIDTH}\n")).expect(".stream");
}

fn now_ms() -> i64 {
    wall_ms()
}

/// What one client saw, counted as frames arrive rather than at the end.
///
/// A benchmark that waits for a response by reading frames has to keep the frames
/// it read past. Discarding them is what makes a busy run look quiet.
#[derive(Default)]
struct Tally {
    events: usize,
    settled: usize,
    interrupted: usize,
    resync: usize,
    seen: Vec<u64>,
    latencies: Vec<f64>,
}

impl Tally {
    /// Records one frame; true when it was the answer to a request.
    fn add(&mut self, frame: &ServerFrame) -> bool {
        match frame {
            ServerFrame::Update { update } => {
                for event in &update.events {
                    self.events += 1;
                    self.seen.push(event.seq.get());
                    self.latencies.push((now_ms() - event.at_ms) as f64);
                    if let EventBody::ThreadUpsert { thread } = &event.body {
                        match thread.status {
                            nexo_proto::entities::ThreadStatus::Completed => self.settled += 1,
                            nexo_proto::entities::ThreadStatus::Interrupted
                            | nexo_proto::entities::ThreadStatus::Failed => self.interrupted += 1,
                            _ => {}
                        }
                    }
                }
                false
            }
            ServerFrame::ResyncRequired { .. } => {
                self.resync += 1;
                false
            }
            ServerFrame::Response { .. } => true,
            _ => false,
        }
    }

    fn turns_ended(&self) -> usize {
        self.settled + self.interrupted
    }
}

/* ------------------------------------------------------- streamed transcript ---- */

/// One streamed answer, end to end, through a real daemon and a real socket.
///
/// Reports the two latencies that matter and are not the same thing: how long a
/// commit took to reach this client (`at_ms` is stamped at commit), and how long
/// after the prompt each frame landed. Neither includes rendering — a benchmark
/// that claimed to include it would be measuring the GUI, not the daemon.
fn stream_run(deltas: usize) {
    let harness = Harness::new(&format!("bench-stream-{deltas}"));
    let mut client = harness.client();

    let created = request(
        &mut client,
        "c-create",
        Method::ThreadsCreate,
        json!({"title": "stream", "workspace": harness.workspace}),
    );
    assert!(created.ok, "{created:?}");
    let thread_id = created.data.expect("data")["threadId"]
        .as_str()
        .expect("threadId")
        .to_owned();

    client.subscribe(
        "s-1",
        Scope::Thread {
            thread_id: thread_id.clone(),
        },
        None,
    );
    expect(&mut client, &|frame| {
        matches!(frame, ServerFrame::Synchronized { .. })
    });

    stream(&harness.workspace, deltas);
    let first_seq = harness.store().newest_seq().expect("newest").get();

    let started = Instant::now();
    let sent = request(
        &mut client,
        "c-send",
        Method::PiSend,
        json!({"threadId": thread_id, "text": "stream"}),
    );
    assert!(sent.ok, "{sent:?}");
    let prompt_ack = started.elapsed();

    let mut commit_latency: Vec<f64> = Vec::new();
    let mut from_prompt: Vec<f64> = Vec::new();
    let mut frames = 0usize;
    let mut bytes = 0usize;
    let mut resync = false;
    let mut settled = false;
    let mut interrupted = false;
    let mut first_payload = 0usize;
    let mut last_payload = 0usize;
    let deadline = Instant::now() + Duration::from_secs(120);
    while Instant::now() < deadline && !settled && !interrupted {
        let Some(frame) = client.read() else { continue };
        let arrived = started.elapsed();
        match &frame {
            ServerFrame::Update { update } => {
                frames += 1;
                for event in &update.events {
                    let payload = serde_json::to_string(event).map(|t| t.len()).unwrap_or(0);
                    if first_payload == 0 {
                        first_payload = payload;
                    }
                    last_payload = payload;
                    bytes += payload;
                    commit_latency.push((now_ms() - event.at_ms) as f64);
                    from_prompt.push(arrived.as_secs_f64() * 1000.0);
                    if let EventBody::ThreadUpsert { thread } = &event.body {
                        match thread.status {
                            nexo_proto::entities::ThreadStatus::Completed => settled = true,
                            // The turn ended without finishing. That is a result to
                            // report, not a reason to keep reading until a timeout.
                            nexo_proto::entities::ThreadStatus::Interrupted
                            | nexo_proto::entities::ThreadStatus::Failed => interrupted = true,
                            _ => {}
                        }
                    }
                }
            }
            ServerFrame::ResyncRequired { .. } => resync = true,
            _ => {}
        }
    }
    let elapsed = started.elapsed();
    let committed = harness.store().newest_seq().expect("newest").get() - first_seq;
    let subscriptions = harness.daemon.hub.subscription_count();
    // Why an unfinished run stopped being one. The bridge's record channel is
    // bounded, so a Pi that writes faster than the fold commits does not pile up
    // records — the runtime is stopped and the reason is a row a client can read.
    let runtime = harness
        .store()
        .runtime(&thread_id)
        .expect("the runtime row")
        .unwrap_or_else(|| panic!("no runtime row for {thread_id}"));

    println!("stream: {deltas} deltas requested, {WIDTH} characters each");
    let outcome = if settled {
        "settled"
    } else if interrupted {
        "interrupted"
    } else {
        "unfinished at the deadline"
    };
    println!("  prompt ack {prompt_ack:?}; run {outcome} in {elapsed:?}");
    println!(
        "  committed events {committed}; frames received {frames} ({bytes} bytes of event payload); coalesced {}%",
        if committed == 0 {
            0
        } else {
            100usize.saturating_sub(frames.saturating_mul(100) / committed as usize)
        }
    );
    println!(
        "  events/s {:.0}, received payload/s {:.1} MiB/s",
        rate(committed as usize, elapsed),
        bytes as f64 / elapsed.as_secs_f64() / (1024.0 * 1024.0)
    );
    // An event carries the whole entity, so a streamed row's event grows with the
    // row. That is the design's cost, and it is quadratic in the length of one
    // answer: printing the first and last frame sizes is what makes it visible
    // rather than a suspicion.
    println!("  received update first {first_payload} bytes -> last {last_payload} bytes");
    Stats::new("event timestamp -> client", commit_latency).print();
    Stats::new("prompt -> frame", from_prompt).print();
    println!("  resync required: {resync}; subscriptions still open: {subscriptions}");
    println!(
        "  runtime state {:?}; last error: {}",
        runtime.state,
        runtime.last_error.as_deref().unwrap_or("none")
    );
    println!(
        "  store {} bytes; peak RSS {:.1} MiB",
        db_bytes(harness.state_dir()),
        peak_rss_mib()
    );

    // The bound the design promises: a client that keeps up is never told to
    // resync, whatever the volume.
    assert!(
        !resync,
        "a client reading promptly must not be asked to resync"
    );
    harness.shutdown();
}

#[test]
#[ignore]
fn bench_a_streamed_transcript_at_1000_and_10000_events() {
    for deltas in [1_000usize, 10_000] {
        stream_run(deltas);
    }
}

/// The same run at four sizes, so the shape of the curve is visible.
///
/// Two samples cannot show whether something is linear or quadratic; this exists
/// because "1000 events is fine" and "10000 events is fine" are not, on their own,
/// evidence about the relationship between them.
#[test]
#[ignore]
fn bench_how_a_streamed_transcript_scales() {
    for deltas in [250usize, 500, 1_000, 2_000] {
        stream_run(deltas);
    }
}

/* ------------------------------------------------------------- DB batching ---- */

/// The cost of the fold's choice to commit per record, against the batch API the
/// store already has. Same rows, same projections, same file.
#[test]
#[ignore]
fn bench_the_store_per_record_versus_batched() {
    const ROWS: usize = 5_000;

    for batch in [1usize, 10, 100, 500] {
        let scratch = Scratch::new(&format!("bench-db-{batch}"));
        let store = Store::open(&StoreOptions {
            state_dir: scratch.path(),
            daemon_version: "bench",
        })
        .expect("open the store");
        store
            .append(Append::new(
                "t-1",
                START,
                vec![EventBody::ThreadUpsert {
                    thread: Box::new(shell("t-1", "one")),
                }],
            ))
            .expect("open the thread row");

        let started = Instant::now();
        let mut appended = 0usize;
        for group in 0..(ROWS / batch) {
            let batches: Vec<Append> = (0..batch)
                .map(|index| {
                    let number = group * batch + index + 1;
                    Append::new(
                        "t-1",
                        START + number as i64,
                        vec![EventBody::MessageUpsert {
                            message: message("t-1", &format!("t-1-m{number}"), number),
                        }],
                    )
                })
                .collect();
            if batch == 1 {
                for one in batches {
                    store.append(one).expect("append");
                    appended += 1;
                }
            } else {
                appended += store.append_all(batches).expect("append_all").len();
            }
        }
        let elapsed = started.elapsed();
        println!(
            "store: {appended} events in {batch} append(s) per transaction -> {:>8.0} events/s, {} bytes",
            rate(appended, elapsed),
            db_bytes(scratch.path())
        );
    }
}

/* ------------------------------------------------------------- long thread ---- */

/// A thread with more history than one page holds, read the way a window reads it.
#[test]
#[ignore]
fn bench_a_long_thread_read_page_by_page() {
    const ROWS: usize = 2_000;
    let harness = Harness::new("bench-pages");
    harness.open_thread("t-1");

    let started = Instant::now();
    harness.append_messages("t-1", ROWS);
    println!(
        "pages: {ROWS} rows written in {:?} ({:.0} events/s)",
        started.elapsed(),
        rate(ROWS, started.elapsed())
    );

    let mut client = harness.client();
    let mut cursor: Option<String> = None;
    let mut latencies: Vec<f64> = Vec::new();
    let mut store_only: Vec<f64> = Vec::new();
    let mut bytes = 0usize;
    let mut pages = 0usize;
    let mut rows = 0usize;
    loop {
        // The same page read straight from the store, so the socket, the request
        // thread and the JSON are visible as a cost rather than folded into one
        // number that looks like a database problem.
        let started = Instant::now();
        let direct = harness
            .store()
            .transcript_page(
                "t-1",
                nexo_proto::pages::PageRequest {
                    cursor: cursor.clone(),
                    limit: Some(200),
                    max_bytes: Some(6_000_000),
                },
            )
            .expect("a page");
        store_only.push(started.elapsed().as_secs_f64() * 1000.0);

        let payload = json!({
            "threadId": "t-1",
            "cursor": cursor,
            "limit": 200,
            "maxBytes": 6_000_000,
        });
        let started = Instant::now();
        let page = request(
            &mut client,
            &format!("c-page{pages}"),
            Method::ThreadsMessages,
            payload,
        );
        latencies.push(started.elapsed().as_secs_f64() * 1000.0);
        assert!(page.ok, "{page:?}");
        let data = page.data.expect("a page");
        let batch = data["messages"].as_array().expect("messages").len();
        rows += batch;
        pages += 1;
        bytes += serde_json::to_string(&data).map(|t| t.len()).unwrap_or(0);
        cursor = data["nextCursor"].as_str().map(str::to_owned);
        assert_eq!(
            direct.next_cursor, cursor,
            "the socket must hand back the page the store produced"
        );
        if cursor.is_none() {
            break;
        }
    }
    println!(
        "pages: {pages} pages, {rows} rows, {} bytes of page payload",
        bytes
    );
    Stats::new("threads.messages page", latencies).print();
    Stats::new("  same page from the store", store_only).print();
    harness.shutdown();
}

/* ----------------------------------------------------------- many threads ---- */

/// Every runtime the daemon allows at once, each streaming.
///
/// `MAX_CONCURRENT_RUNTIMES` is the ceiling, so this is the widest the daemon can
/// actually be: more threads than this and the extra ones are refused, which is a
/// behaviour test, not a load test.
#[test]
#[ignore]
fn bench_every_allowed_thread_streaming_at_once() {
    const THREADS: usize = 16;
    const DELTAS: usize = 200;
    let harness = Harness::new("bench-threads");

    let mut client = harness.client();
    let mut ids: Vec<String> = Vec::new();
    for index in 0..THREADS {
        let workspace = harness.scratch.path().join(format!("checkout-{index}"));
        std::fs::create_dir_all(&workspace).expect("checkout");
        let created = request(
            &mut client,
            &format!("c-create{index}"),
            Method::ThreadsCreate,
            json!({"title": format!("thread {index}"), "workspace": workspace}),
        );
        assert!(created.ok, "{created:?}");
        let thread_id = created.data.expect("data")["threadId"]
            .as_str()
            .expect("threadId")
            .to_owned();
        stream(&workspace, DELTAS);
        ids.push(thread_id);
    }

    // One window watching every thread, which is what a real sidebar is: one shell
    // subscription, not one per thread (a connection holds at most eight). It has
    // to be open before the prompts go out — subscribing afterwards would watch a
    // run that already happened and report an empty stream as if it were a result.
    client.subscribe("s-all", Scope::Shell { project_id: None }, None);
    expect(&mut client, &|frame| {
        matches!(frame, ServerFrame::Synchronized { .. })
    });

    let first_seq = harness.store().newest_seq().expect("newest").get();
    let mut send_latencies: Vec<f64> = Vec::new();
    let mut tally = Tally::default();
    // The run starts when the first prompt goes out, not when the last one is
    // answered: measuring from after the sends hides sixteen round trips inside a
    // number that then looks like throughput.
    let run_started = Instant::now();

    for (index, thread_id) in ids.iter().enumerate() {
        let started = Instant::now();
        client.request(
            &format!("c-send{index}"),
            Method::PiSend,
            json!({"threadId": thread_id, "text": "stream"}),
        );
        // A prompt's answer and that turn's first events can be in flight
        // together, so waiting for the answer still has to count whatever arrives
        // with it. Skipping past an event to find the response, and throwing it
        // away, is how a benchmark reports nine frames for a run of thousands.
        let deadline = Instant::now() + Duration::from_secs(30);
        while Instant::now() < deadline {
            if let Some(frame) = client.read() {
                let answered = tally.add(&frame);
                if let ServerFrame::Response { response } = &frame {
                    assert!(response.ok, "{response:?}");
                }
                if answered {
                    break;
                }
            }
        }
        send_latencies.push(started.elapsed().as_secs_f64() * 1000.0);
    }

    // The run is over when the store stops advancing, not when a timer says so: a
    // fixed deadline measures the deadline.
    let started = Instant::now();
    let deadline = started + Duration::from_secs(240);
    let mut quiet = Instant::now();
    while Instant::now() < deadline && tally.turns_ended() < THREADS {
        client.set_timeout(Duration::from_millis(500));
        match client.read() {
            Some(frame) => {
                // A window watching sixteen threads at once can fall behind, and
                // being told so is the designed outcome. Counting it is the point:
                // a run that "finished" because the client stopped being told is
                // not a throughput result.
                if matches!(frame, ServerFrame::Update { .. }) {
                    quiet = Instant::now();
                }
                tally.add(&frame);
            }
            None => {
                if quiet.elapsed() > Duration::from_secs(5) {
                    break;
                }
            }
        }
    }
    let elapsed = run_started.elapsed();
    let committed = harness.store().newest_seq().expect("newest").get() - first_seq;
    println!(
        "threads: {THREADS} runtimes x {DELTAS} deltas -> {committed} committed events in {elapsed:?} ({:.0} events/s aggregate)",
        rate(committed as usize, elapsed)
    );
    println!(
        "  {}/{} turns completed, {} ended otherwise; client saw {} frames, resync required {} time(s)",
        tally.settled, THREADS, tally.interrupted, tally.events, tally.resync
    );
    Stats::new("event timestamp -> client", tally.latencies).print();
    Stats::new("pi.send acknowledged", send_latencies).print();
    println!(
        "  seqs seen {} .. {} against a store at {}; subscription still open: {}",
        tally.seen.first().copied().unwrap_or(0),
        tally.seen.last().copied().unwrap_or(0),
        harness.store().newest_seq().expect("newest").get(),
        harness.daemon.hub.subscription_count(),
    );
    // Is the socket still there, or did the daemon hang up? A "quiet" stream that
    // is really a closed one is a different failure, and only a request can tell.
    let alive = request(&mut client, "c-alive", Method::EnvironmentPing, json!({}));
    println!("  socket still serving: {}", alive.ok);
    println!("  peak RSS {:.1} MiB", peak_rss_mib());
    harness.shutdown();
}

/* ------------------------------------------------------------ round trip ---- */

/// The cheapest thing the socket can be asked to do, so the transport's own floor
/// is a number rather than an assumption.
#[test]
#[ignore]
fn bench_a_request_round_trip() {
    let harness = Harness::new("bench-roundtrip");
    let mut client = harness.client();

    let mut latencies: Vec<f64> = Vec::new();
    for attempt in 0..40 {
        let started = Instant::now();
        let pong = request(
            &mut client,
            &format!("c-ping{attempt}"),
            Method::EnvironmentPing,
            json!({}),
        );
        latencies.push(started.elapsed().as_secs_f64() * 1000.0);
        assert!(pong.ok, "{pong:?}");
    }
    println!("round trip: environment.ping over a live socket");
    Stats::new("request -> response", latencies).print();
    harness.shutdown();
}

/* -------------------------------------------------------------- slow window ---- */

/// A window that stops reading, next to one that does not.
///
/// The assertion is the one T5 was graded on and is repeated here under load: the
/// slow client is told, the fast one is not, and the daemon keeps serving.
#[test]
#[ignore]
fn bench_a_slow_window_is_dropped_without_hurting_the_other() {
    let harness = Harness::new("bench-slow");
    harness.open_thread("t-1");

    let mut slow = harness.client();
    slow.subscribe(
        "s-slow",
        Scope::Thread {
            thread_id: "t-1".to_owned(),
        },
        None,
    );
    expect(&mut slow, &|frame| {
        matches!(frame, ServerFrame::Synchronized { .. })
    });

    let mut fast = harness.client();
    fast.subscribe(
        "s-fast",
        Scope::Thread {
            thread_id: "t-1".to_owned(),
        },
        None,
    );
    expect(&mut fast, &|frame| {
        matches!(frame, ServerFrame::Synchronized { .. })
    });

    // Enough to overflow a queue while `slow` is not reading.
    let rows = MAX_PENDING_UPDATES * 6;
    let fast_reader = std::thread::spawn(move || {
        fast.set_timeout(Duration::from_secs(5));
        let mut latencies = Vec::new();
        while latencies.len() < rows {
            match fast.read() {
                Some(ServerFrame::Update { update }) => {
                    for event in update.events {
                        latencies.push((now_ms() - event.at_ms) as f64);
                    }
                }
                other => panic!("the reading window lost its stream: {other:?}"),
            }
        }
        (fast, latencies)
    });
    let started = Instant::now();
    harness.append_messages_live("t-1", rows);
    let wrote = started.elapsed();
    let (mut fast, latencies) = fast_reader.join().expect("fast window reader");
    let received = latencies.len();
    println!(
        "slow window: {rows} commits in {wrote:?} ({:.0} events/s); fast client received {received}",
        rate(rows, wrote)
    );
    Stats::new("fast client event age", latencies).print();

    let told_at = Instant::now();
    let told = slow.until(&|frame| matches!(frame, ServerFrame::ResyncRequired { .. }));
    println!(
        "  slow client told to resync: {} (queue bound {MAX_PENDING_UPDATES})",
        told_at.elapsed().as_millis()
    );
    let pong = request(&mut fast, "c-ping", Method::EnvironmentPing, json!({}));
    assert!(pong.ok, "the daemon is still serving: {pong:?}");
    assert!(told.is_some(), "the window that fell behind is told");
    assert_eq!(
        received, rows,
        "the reading window receives every distinct row"
    );
    harness.shutdown();
}

/* --------------------------------------------------------------- reconnect ---- */

/// Reconnect cost at the resume boundary, measured at the protocol layer.
///
/// This is *not* "the GUI reconnects in under 100 ms": the GUI backs off from 250 ms
/// and then renders. What is measured here is the round trip that a resume adds —
/// replay then `synchronized`, without a snapshot — with its payload size, so the two claims can
/// be told apart instead of conflated.
#[test]
#[ignore]
fn bench_a_reconnect_at_the_resume_boundary() {
    let harness = Harness::new("bench-resume");
    harness.open_thread("t-1");

    for gap in [1usize, 100, 1_000] {
        assert!(
            (gap as u64) <= RESUME_MAX_GAP,
            "a gap over the resume limit is a different test"
        );
        // Move the store forward so there is a gap of exactly `gap` to replay.
        harness.append_range("t-1", 1, gap);
        let through = harness.store().newest_seq().expect("newest").get();
        let cursor = through - gap as u64;

        let mut latencies: Vec<f64> = Vec::new();
        let mut bytes = 0usize;
        let mut resumed = 0usize;
        for attempt in 0..10 {
            bytes = 0;
            let mut joiner = harness.client();
            let started = Instant::now();
            joiner.subscribe(
                "s-1",
                Scope::Thread {
                    thread_id: "t-1".to_owned(),
                },
                Some(cursor),
            );
            let mut saw_snapshot = false;
            let mut saw_replay = false;
            let mut saw_synchronized = false;
            let mut told = false;
            while Instant::now() < started + Duration::from_secs(10) {
                match joiner.read() {
                    Some(ServerFrame::Snapshot { snapshot }) => {
                        saw_snapshot = true;
                        bytes = serde_json::to_string(&snapshot)
                            .map(|t| t.len())
                            .unwrap_or(0);
                    }
                    Some(ServerFrame::Replay { replay }) => {
                        saw_replay = true;
                        bytes += serde_json::to_string(&replay).map(|t| t.len()).unwrap_or(0);
                    }
                    Some(ServerFrame::Synchronized { .. }) => {
                        saw_synchronized = true;
                        break;
                    }
                    Some(ServerFrame::ResyncRequired { .. }) => {
                        told = true;
                        break;
                    }
                    Some(_) => {}
                    None => break,
                }
            }
            latencies.push(started.elapsed().as_secs_f64() * 1000.0);
            assert!(!saw_snapshot, "resume sent a snapshot on attempt {attempt}");
            assert!(saw_replay && !told, "resume failed on attempt {attempt}");
            if !told {
                assert!(saw_synchronized, "no synchronized on attempt {attempt}");
                resumed += 1;
            }
        }
        println!(
            "resume: gap {gap} (cursor {cursor} of {through}) -> {resumed}/10 resumed, last payload {bytes} bytes"
        );
        Stats::new("subscribe -> synchronized", latencies).print();
    }
    harness.shutdown();
}

/* ------------------------------------------------------------- real Pi ---- */

/// What starting a real Pi costs, as distinct from what folding its records costs.
///
/// No model turn is asked for: `get_state` is the handshake the daemon performs
/// before it will send a prompt, and it is the part whose cost the user actually
/// waits for when a thread opens. Running a turn would bill the user and depend on
/// the network, so it is out of scope here.
#[test]
#[ignore]
fn bench_a_real_pi_starts_and_confirms_its_session() {
    let Some(program) = real_pi() else {
        println!("real Pi: not found (set NEXO_REAL_PI to a Pi executable to run this)");
        return;
    };
    println!("real Pi: {program}");

    for attempt in 0..3 {
        let harness = Harness::with_config("bench-real-pi", |config| {
            config.pi_binary = Some(program.clone());
        });
        let mut client = harness.client();
        let started = Instant::now();
        let created = request(
            &mut client,
            "c-create",
            Method::ThreadsCreate,
            json!({"title": "real", "workspace": harness.workspace}),
        );
        let opened = started.elapsed();
        assert!(created.ok, "{created:?}");
        let thread_id = created.data.expect("data")["threadId"]
            .as_str()
            .expect("threadId")
            .to_owned();

        let started = Instant::now();
        let refreshed = request(
            &mut client,
            "c-refresh",
            Method::PiRefreshState,
            json!({"threadId": thread_id}),
        );
        let round_trip = started.elapsed();
        assert!(refreshed.ok, "{refreshed:?}");
        println!(
            "  attempt {attempt}: thread+runtime {opened:?}, get_state round trip {round_trip:?}"
        );
        harness.shutdown();
    }
    println!("  peak RSS {:.1} MiB", peak_rss_mib());
}

/// The Pi the user has installed, if there is one. Deliberately opt-in: a benchmark
/// that quietly depends on a developer's machine is a benchmark that fails
/// somewhere else.
fn real_pi() -> Option<String> {
    if let Ok(named) = std::env::var("NEXO_REAL_PI")
        && !named.trim().is_empty()
    {
        return Some(named);
    }
    let home = std::env::var("HOME").ok()?;
    [
        format!("{home}/.local/bin/pi"),
        format!("{home}/.pi/agent/bin/pi"),
    ]
    .into_iter()
    .find(|candidate| {
        use std::os::unix::fs::PermissionsExt;
        std::fs::File::open(candidate)
            .and_then(|file| file.metadata())
            .is_ok_and(|meta| meta.permissions().mode() & 0o111 != 0)
    })
}
