//! Agent catalogs, work modes, harness host/credentials/sessions, and Pi program configuration.

use super::parse::{agent_field, thread_of};
use crate::Service;
use crate::error::ServiceError;
use nexo_core::bridge::BridgeConfig;
use nexo_proto::entities::{AgentKind, WorkModeOption, work_mode_for_agent};
use nexo_proto::envelope::Request;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};

type CatalogProbeKey = (&'static str, PathBuf, PathBuf);

struct PendingCatalogProbe {
    result: Mutex<Option<Value>>,
    done: Condvar,
}

/// Coalesces simultaneously in-flight live catalog probes for the same agent,
/// executable, and checkout while keeping sequential reads fresh.
#[derive(Default)]
pub(crate) struct CatalogProbes {
    in_flight: Mutex<HashMap<CatalogProbeKey, Arc<PendingCatalogProbe>>>,
}

impl CatalogProbes {
    fn run(&self, key: CatalogProbeKey, probe: impl FnOnce() -> Value) -> Value {
        let (entry, is_leader) = {
            let mut map = self.in_flight.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(existing) = map.get(&key) {
                (Arc::clone(existing), false)
            } else {
                let fresh = Arc::new(PendingCatalogProbe {
                    result: Mutex::new(None),
                    done: Condvar::new(),
                });
                map.insert(key.clone(), Arc::clone(&fresh));
                (fresh, true)
            }
        };

        if !is_leader {
            let mut guard = entry.result.lock().unwrap_or_else(|p| p.into_inner());
            while guard.is_none() {
                guard = entry.done.wait(guard).unwrap_or_else(|p| p.into_inner());
            }
            return guard.clone().expect("leader stored a catalog answer");
        }

        struct LeaderGuard<'a> {
            probes: &'a CatalogProbes,
            key: CatalogProbeKey,
            entry: Arc<PendingCatalogProbe>,
            completed: bool,
        }
        impl Drop for LeaderGuard<'_> {
            fn drop(&mut self) {
                self.probes
                    .in_flight
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .remove(&self.key);
                if !self.completed {
                    let mut guard = self.entry.result.lock().unwrap_or_else(|p| p.into_inner());
                    if guard.is_none() {
                        *guard = Some(json!({
                            "models": Vec::<Value>::new(),
                            "problem": "the catalog probe stopped unexpectedly",
                        }));
                    }
                    self.entry.done.notify_all();
                }
            }
        }

        let mut guard = LeaderGuard {
            probes: self,
            key,
            entry: Arc::clone(&entry),
            completed: false,
        };
        let answer = probe();
        // Remove before waking waiters so an immediate retry starts a fresh probe.
        self.in_flight
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&guard.key);
        {
            let mut result = entry.result.lock().unwrap_or_else(|p| p.into_inner());
            *result = Some(answer.clone());
            guard.completed = true;
            entry.done.notify_all();
        }
        answer
    }
}

impl Service {
    /// Names (or clears) the Pi program the daemon starts.
    ///
    /// A path that is not an executable file is refused here rather than
    /// remembered: a setting that cannot work only surfaces later as "Pi will not
    /// start", far from the field that caused it. An empty value clears the
    /// setting, which means "find `pi` on the PATH" — the same as never having set
    /// it. The interpreter a named `pi` needs is *not* checked here: the login-shell
    /// PATH probe may not have run yet, and refusing a real program because the
    /// probe is pending would be the daemon lying about the user's own file.
    pub(super) fn environment_set_pi_program(
        &self,
        request: &Request,
    ) -> Result<Value, ServiceError> {
        let named = match request.payload.get("program") {
            None | Some(Value::Null) => None,
            Some(value) => Some(value.as_str().ok_or_else(|| {
                ServiceError::BadRequest("program has to be a path, or null to clear it".to_owned())
            })?),
        };
        let trimmed = named.unwrap_or_default().trim();
        if !trimmed.is_empty() && !nexo_core::env::is_executable(Path::new(trimmed)) {
            return Err(ServiceError::BadRequest(format!(
                "there is no executable file at {trimmed}"
            )));
        }
        let setting = (!trimmed.is_empty()).then(|| trimmed.to_owned());
        self.store.set_pi_program(setting.as_deref())?;

        // The runtime manager's environment is the mirror of that row, not a second
        // answer: it decides what the *next* process execs, and a setting that only
        // reached the store would sit unused until the daemon restarted. Processes
        // already running keep the program they started with — replacing a Pi under
        // a thread that is mid-turn is not what "change the setting" means.
        let mut environment = self.environment();
        environment.set_configured_pi(setting.as_deref());
        self.set_environment(environment);

        let program = self.pi_program()?;
        Ok(serde_json::to_value(program).expect("a Pi program is JSON"))
    }

    /// Updates one adapted agent's enabled flag and/or configured binary path.
    ///
    /// Both fields are optional so a client can toggle an agent without touching
    /// its path, or save/clear a path without changing its enabled flag. Validation
    /// runs before any write so a refused path never leaves half the change behind.
    pub(super) fn environment_set_agent(
        &self,
        request: &Request,
    ) -> Result<Value, ServiceError> {
        let raw_agent = request
            .payload
            .get("agent")
            .and_then(Value::as_str)
            .ok_or_else(|| ServiceError::BadRequest("agent is required".to_owned()))?;
        let agent = AgentKind::from_stored(raw_agent)
            .ok_or_else(|| ServiceError::BadRequest(format!("unknown agent {raw_agent}")))?;

        let enabled = match request.payload.get("enabled") {
            None => None,
            Some(value) => Some(value.as_bool().ok_or_else(|| {
                ServiceError::BadRequest("enabled must be a boolean".to_owned())
            })?),
        };

        let binary_update = match request.payload.get("binaryPath") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(value) => {
                let text = value.as_str().ok_or_else(|| {
                    ServiceError::BadRequest(
                        "binaryPath has to be a path, or null to clear it".to_owned(),
                    )
                })?;
                let trimmed = text.trim();
                if !trimmed.is_empty() && !nexo_core::env::is_executable(Path::new(trimmed)) {
                    return Err(ServiceError::BadRequest(format!(
                        "there is no executable file at {trimmed}"
                    )));
                }
                Some((!trimmed.is_empty()).then(|| trimmed.to_owned()))
            }
        };

        if enabled.is_none() && binary_update.is_none() {
            return Err(ServiceError::BadRequest(
                "setAgent requires enabled or binaryPath".to_owned(),
            ));
        }

        if let Some(next_binary) = binary_update {
            self.store.set_agent_binary(agent, next_binary.as_deref())?;
            self.update_environment(|environment| {
                environment.set_configured_binary(agent, next_binary.as_deref());
            });
        }

        if let Some(next_enabled) = enabled {
            self.store.set_agent_enabled(agent, next_enabled)?;
        }

        let settings = self.agent_settings()?;
        Ok(serde_json::to_value(settings).expect("agent settings are JSON"))
    }

    /// What a thread's agent offers as work modes right now.
    ///
    /// Pi's three are this app's own vocabulary — it enforces none of them. An
    /// agent that defines its own presets answers for itself, and its answer can
    /// only come from a live process: the catalog lives in the agent, not in this
    /// build. A thread with no live process answers with the agent's shipped list
    /// until the agent starts, which is what the picker shows before anything has
    /// run.
    pub(crate) fn work_modes_for(
        &self,
        agent: &AgentKind,
        thread_id: &str,
    ) -> Result<Vec<WorkModeOption>, ServiceError> {
        // Pi and omp define no live catalog to ask: Pi's three are this app's
        // vocabulary and it enforces none of them, and omp's approval modes are its
        // own fixed set that the daemon applies at the next start.
        let fallback = match agent {
            AgentKind::Pi => return Ok(WorkModeOption::pi_catalog()),
            AgentKind::Omp => return Ok(WorkModeOption::omp_catalog()),
            AgentKind::Dsh => WorkModeOption::dsh_catalog(),
            AgentKind::Codex => WorkModeOption::codex_catalog(),
            AgentKind::Claude => WorkModeOption::claude_catalog(),
            AgentKind::Ei => return Ok(WorkModeOption::pi_catalog()),
            AgentKind::Agy => WorkModeOption::agy_catalog(),
        };
        match self.live_runtime(thread_id) {
            Some(handle) => {
                let modes = handle.work_modes();
                // An agent that composes no permission service answers nothing;
                // the shipped list is what such a thread can be given.
                Ok(if modes.is_empty() { fallback } else { modes })
            }
            None => Ok(fallback),
        }
    }

    /// Ends an agent runtime whose approval/bypass flag is read only at process
    /// start, so the mode being written is the mode its next process starts with.
    ///
    /// omp reads `tools.approvalMode` when its process starts, and Antigravity
    /// reads `--dangerously-skip-permissions` when `agy acp` starts. Neither can
    /// toggle that launch flag on a running process. Retiring it while it is doing
    /// nothing is a decision the fold already knows how to read — the same one the
    /// capacity reclaim makes — and the thread resumes its session on its next
    /// command. A thread with work in flight is refused instead: killing a turn to
    /// change a mode would lose words the person can still see.
    pub(super) fn retire_for_approval_mode(
        &self,
        agent: AgentKind,
        thread_id: &str,
        mode: &str,
    ) -> Result<(), ServiceError> {
        if self.live_runtime(thread_id).is_none() {
            return Ok(());
        }
        if self.has_work_in_flight(thread_id) {
            let reason = match agent {
                AgentKind::Omp => "omp reads its approval mode when its process starts",
                AgentKind::Agy => {
                    "Antigravity reads its bypass permission flag when its process starts"
                }
                _ => "this agent reads its approval mode when its process starts",
            };
            return Err(ServiceError::BadRequest(format!(
                "{reason}, and this thread is in the middle of a turn; wait for it to settle, \
                 then choose {mode}"
            )));
        }
        self.close_runtime(thread_id);
        Ok(())
    }

    /// Where this environment's harness host is, or why there is none.
    pub(super) fn harness_host(&self) -> Result<nexo_core::dshweb::host::HostConfig, ServiceError> {
        let environment = self.environment();
        let launch = environment
            .resolve_agent(AgentKind::Dsh)
            .map_err(|error| ServiceError::BadRequest(error.to_string()))?;
        Ok(nexo_core::dshweb::host::HostConfig {
            program: launch.program,
            path: launch.path,
        })
    }

    fn harness_credentials(&self) -> Result<Vec<Value>, String> {
        let config = self.harness_host().map_err(|error| error.to_string())?;
        nexo_core::dshweb::credentials(&config)
    }

    pub(super) fn query_harness_credentials(&self) -> Result<Value, ServiceError> {
        /* The host's own settings name the providers and the references
         * they read; the host's credential store says which are set.
         * Values never come back, so this is a state read, not a secret. */
        match self.harness_credentials() {
            Ok(credentials) => Ok(json!({ "data": { "credentials": credentials } })),
            Err(problem) => Ok(json!({
                "data": { "credentials": Vec::<Value>::new(), "problem": problem },
            })),
        }
    }

    pub(super) fn query_available_agent_presets(
        &self,
        request: &Request,
    ) -> Result<Value, ServiceError> {
        self.guard_preparation(request)?;
        /* With a thread, the answer is its session's: what the host
         * recorded, and what it can build. Without one — a composer whose
         * thread does not exist yet — it is the host's own roster, asked
         * the same way a session asks when it opens. */
        if let Some(thread_id) = request.payload.get("threadId").and_then(Value::as_str) {
            let answer = self.ask_pi(thread_id, json!({ "type": "available_agent_presets" }))?;
            return Ok(json!({ "threadId": thread_id, "data": answer.get("data") }));
        }
        let config = self.harness_host()?;
        let data = nexo_core::dshweb::presets(&config).unwrap_or_else(|problem| {
            json!({ "presets": Vec::<Value>::new(), "selected": Value::Null, "problem": problem })
        });
        Ok(json!({ "data": data }))
    }

    pub(super) fn query_available_sessions(&self) -> Result<Value, ServiceError> {
        /* Host-wide, so it asks the harness host this environment would
         * start rather than any one thread: the conversations live in the
         * host's own store. A machine with no harness answers with none
         * rather than an error, because "no sessions yet" is the truth. */
        let environment = self.environment();
        let config = match environment.resolve_agent(AgentKind::Dsh) {
            Ok(launch) => nexo_core::dshweb::host::HostConfig {
                program: launch.program,
                path: launch.path,
            },
            Err(error) => {
                return Ok(json!({
                    "data": { "sessions": Vec::<Value>::new(), "problem": error.to_string() },
                }));
            }
        };
        match nexo_core::dshweb::list_sessions(&config) {
            Ok(sessions) => Ok(json!({ "data": { "sessions": sessions } })),
            Err(problem) => Ok(json!({
                "data": { "sessions": Vec::<Value>::new(), "problem": problem },
            })),
        }
    }

    pub(super) fn query_available_commands(
        &self,
        request: &Request,
    ) -> Result<Value, ServiceError> {
        let thread_id = thread_of(&request.payload)?;
        self.store
            .thread(&thread_id)?
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
        /* Both agents answer for themselves, from their own transport: Pi
         * pushes its list once its process is up, a harness host names its
         * own. A thread with no process yet has nothing to offer, and
         * starting one to list commands is not what a composer asks for. */
        let commands = match self.live_runtime(&thread_id) {
            Some(handle) => handle
                .commands()
                .into_iter()
                .map(|command| {
                    json!({
                        "name": command.name,
                        "description": command.description,
                        "source": command.source,
                    })
                })
                .collect::<Vec<Value>>(),
            None => Vec::new(),
        };
        Ok(json!({ "threadId": thread_id, "data": { "commands": commands } }))
    }

    pub(super) fn query_available_work_modes(
        &self,
        request: &Request,
    ) -> Result<Value, ServiceError> {
        if let Some(thread_id) = request.payload.get("threadId").and_then(Value::as_str) {
            let shell = self
                .store
                .thread(thread_id)?
                .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
            let modes = self.work_modes_for(&shell.agent, thread_id)?;
            Ok(json!({
                "threadId": thread_id,
                "data": { "modes": modes, "current": shell.work_mode },
            }))
        } else {
            let agent = agent_field(&request.payload)?;
            let modes = self.work_modes_for(&agent, "")?;
            Ok(json!({ "data": { "modes": modes } }))
        }
    }

    /// What one agent offers without a thread: the models a composer shows before
    /// its first prompt, and, for an agent that composes sessions, the compositions
    /// a draft could be built from.
    ///
    /// A missing or unwell agent is not a failed read — the picker still has the
    /// other agents' rows — so the answer carries the models it has and a
    /// `problem` naming what it could not get, the same shape a host that cannot be
    /// started already answers `pi.availableSessions` with. `workspace` is the
    /// checkout the prompt would run in; Pi and Claude Code are asked there because
    /// that is where a thread of theirs would start, and the daemon's own directory
    /// is the answer for a draft that has no project yet.
    ///
    /// The harness answers `presets` as well, in the shape its own
    /// `pi.availableAgentPresets` report uses. Routes and compositions are one read
    /// of one host, and a draft chooses both in the same place: asking twice would
    /// take a second lease on the same answer.
    ///
    /// `cache_only` is the other half of that: the same answer, from the catalog the
    /// last live read kept (`catalog_cache`), without starting anything. Every agent
    /// has one — a Pi probe is a process too — so a picker opens with rows whichever
    /// agent it is about, and an empty cache is what "nothing is known yet" means. An
    /// agent added later needs only its live read here; the file, the cache-only
    /// answer and the picker are already the same for all of them.
    pub(crate) fn catalog_without_thread(
        &self,
        agent: AgentKind,
        workspace: Option<&str>,
        cache_only: bool,
    ) -> Value {
        if !self.store.agent_enabled(agent).unwrap_or(true) {
            return json!({
                "models": Vec::<Value>::new(),
                "problem": format!("agent {} is disabled in settings", agent.as_str()),
            });
        }
        let environment = self.environment();
        let launch = match environment.resolve_agent(agent) {
            Ok(launch) => launch,
            Err(error) => {
                return json!({ "models": Vec::<Value>::new(), "problem": error.to_string() });
            }
        };
        let kept_at = self.catalog_cache_path(agent);
        if cache_only {
            return match nexo_core::catalog_cache::read(&kept_at, &launch.program) {
                Some(kept) => catalog_answer(&kept),
                None => json!({ "models": Vec::<Value>::new() }),
            };
        }
        let cwd = workspace
            .filter(|path| !path.is_empty())
            .map(PathBuf::from)
            .or_else(|| std::env::current_dir().ok().filter(|path| path.is_dir()))
            .unwrap_or_else(|| PathBuf::from("/"));
        let probe_cwd = match agent {
            AgentKind::Dsh | AgentKind::Codex => PathBuf::new(),
            _ => cwd.clone(),
        };
        let key = (agent.as_str(), launch.program.clone(), probe_cwd);
        self.catalog_probes.run(key, || {
            let live = match agent {
                AgentKind::Pi | AgentKind::Omp => {
                    nexo_core::catalog::rpc_models(&launch.program, &launch.path, &cwd).map(
                        |models| nexo_core::catalog_cache::Catalog {
                            models,
                            presets: None,
                        },
                    )
                }
                AgentKind::Ei => {
                    let settings = std::env::temp_dir().join(format!(
                        "nexo-ei-catalog-{}-{}.json",
                        std::process::id(),
                        uuid::Uuid::new_v4()
                    ));
                    let result = nexo_core::catalog::rpc_models_config(BridgeConfig {
                        program: launch.program.clone(),
                        path: launch.path.clone(),
                        cwd: cwd.clone(),
                        args: vec!["--rpc".to_owned(), "--no-session".to_owned()],
                        extra_env: vec![(
                            "EI_SETTINGS_FILE".to_owned(),
                            settings.to_string_lossy().into_owned(),
                        )],
                        translate: nexo_core::bridge::passthrough,
                    })
                    .map(|models| nexo_core::catalog_cache::Catalog {
                        models,
                        presets: None,
                    });
                    let _ = std::fs::remove_file(settings);
                    result
                }
                AgentKind::Dsh => {
                    nexo_core::dshweb::offer(&nexo_core::dshweb::host::HostConfig {
                        program: launch.program.clone(),
                        path: launch.path.clone(),
                    })
                    .map(|offer| nexo_core::catalog_cache::Catalog {
                        models: offer.models,
                        presets: Some(offer.presets),
                    })
                }
                AgentKind::Codex => {
                    nexo_core::codex::offer(&nexo_core::codex::host::HostConfig {
                        program: launch.program.clone(),
                        path: launch.path.clone(),
                    })
                    .map(|models| nexo_core::catalog_cache::Catalog {
                        models,
                        presets: None,
                    })
                }
                AgentKind::Claude => nexo_core::claude::models(&nexo_core::claude::ClaudeConfig {
                    program: launch.program.clone(),
                    path: launch.path.clone(),
                    cwd: cwd.clone(),
                    work_mode: work_mode_for_agent(AgentKind::Claude),
                    resume_session: None,
                    // A catalog read must leave no session behind.
                    persist_session: false,
                })
                .map(|models| nexo_core::catalog_cache::Catalog {
                    models,
                    presets: None,
                }),
                AgentKind::Agy => nexo_core::agy::models(&nexo_core::agy::AgyConfig {
                    program: launch.program.clone(),
                    path: launch.path.clone(),
                    cwd: cwd.clone(),
                    work_mode: work_mode_for_agent(AgentKind::Agy),
                    resume_session: None,
                })
                .map(|models| nexo_core::catalog_cache::Catalog {
                    models,
                    presets: None,
                }),
            };
            match live {
                Ok(catalog) => {
                    // The next picker may open when the agent is gone: what it said is
                    // worth keeping, and a read that answered nothing is not.
                    nexo_core::catalog_cache::keep(&kept_at, &launch.program, &catalog);
                    catalog_answer(&catalog)
                }
                Err(problem) => json!({ "models": Vec::<Value>::new(), "problem": problem }),
            }
        })
    }

    /// Where this daemon keeps what an agent last offered. Beside the store, so a
    /// state directory is the unit that owns it: switching environments switches the
    /// cache with the threads it describes.
    fn catalog_cache_path(&self, agent: AgentKind) -> PathBuf {
        self.store
            .path()
            .with_file_name(format!("agent-catalog-{}.json", agent.as_str()))
    }
}

/// A draft's catalog answer: the rows, and the compositions when the agent has any.
fn catalog_answer(catalog: &nexo_core::catalog_cache::Catalog) -> Value {
    let mut answer = json!({ "models": catalog.models });
    if let Some(presets) = catalog.presets.clone() {
        answer["presets"] = presets;
    }
    answer
}
