//! The method table. Names are wire format.
//!
//! A method name is namespaced so a client can route on the prefix, and the list
//! is a single source of truth: the daemon dispatches over it, the generated
//! TypeScript repeats it, and a test fails if the two drift.

use serde::{Deserialize, Deserializer, Serialize, Serializer, de};
use std::fmt;
use std::str::FromStr;

/// Every method protocol 1 accepts.
///
/// The wire name is the dotted one from [`Method::as_str`], spelled out once. A
/// derived `serde` rename would give a second spelling (`piSend`), and the two
/// would drift the first time a name changed — so the impls below go through
/// `as_str` and `FromStr`, which the dispatch and the generated TypeScript use.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Method {
    CommandsGet,
    /// Accepts a new turn, announces its durable message and preparing run, then
    /// prepares the workspace and agent before returning the final send outcome.
    ThreadsSubmit,
    PiSend,
    PiSteer,
    PiFollowUp,
    PiQueueSteer,
    PiClearQueue,
    PiAnswerDialog,
    PiAbort,
    PiNewSession,
    PiSwitchSession,
    PiSetSessionName,
    PiSetModel,
    /// The models an agent offers without a thread, for a composer whose thread does
    /// not exist yet. A harness answers the compositions it can build there too: both
    /// are one read of the host that would build the session, and both are chosen in
    /// the same place.
    ///
    /// `cacheOnly` answers from the catalog the daemon kept from the last live read,
    /// starting nothing, so a picker opens with rows before any agent is up; an empty
    /// answer means nothing has been read in this state directory yet.
    PiAvailableModels,
    PiSetThinkingLevel,
    PiAvailableThinkingLevels,
    /// The work modes this thread's agent offers right now, and the one it runs.
    /// The ids belong to the agent: Pi's are this app's vocabulary, a harness
    /// host's are its own permission presets.
    PiAvailableWorkModes,
    /// The compositions this thread's harness session can be built from, and the one
    /// it was. A preset is not a permission: it decides which tools the session has
    /// (`ptc` runs them through `run_code` programs). Host-wide when no thread is
    /// named, so a composer can offer it before the thread exists.
    PiAvailableAgentPresets,
    /// Composes this thread's harness session from one of those ids. Only a session
    /// that has not started its first turn can be recomposed; the host says so.
    PiSetAgentPreset,
    /// The slash commands this thread's agent offers. A command line is run by the
    /// agent's own runner; this is the list a composer offers before it is typed.
    PiAvailableCommands,
    /// Stops one of this thread's background jobs. A job is not a tool call: it
    /// outlives the call that started it and is addressed by its own id.
    PiKillJob,
    /// The conversations a harness host already holds, so a thread can resume one
    /// instead of starting over. Host-wide, not per thread: the store belongs to
    /// the host.
    PiAvailableSessions,
    /// The credentials this environment's harness host needs, with which are
    /// configured. Values never travel the other way.
    /// Branches the thread's conversation into a new thread, leaving this one as it
    /// is. A fork is a conversation the agent makes, so the new thread starts on the
    /// branch the agent returned.
    PiForkSession,
    /// The retained output of one background job, for a panel that wants more than
    /// the row's tail.
    PiJobOutput,
    /// Writes a line to a background job's stdin. A job that asked for input is
    /// still running and waiting; answering it is a durable action, not a read.
    PiJobInput,
    PiHarnessCredentials,
    /// Stores one credential in the host's own store.
    PiSetHarnessCredential,
    /// Removes one.
    PiClearHarnessCredential,
    PiRefreshState,
    PiGetMessages,
    ThreadsList,
    ThreadsCreate,
    ThreadsRename,
    ThreadsSettle,
    ThreadsUnsettle,
    /// Replaces a thread's whole queue, guarded by the revision it was written
    /// from. Pi has no RPC for one queued message, so this is the only shape a
    /// queue edit can have; the guard is what keeps two windows from overwriting
    /// each other.
    ThreadsReplaceQueue,
    ThreadsArchive,
    ThreadsUnarchive,
    /// Ends a thread for good. The row survives as a tombstone so the log that
    /// names it stays readable; see [`crate::entities::ThreadShell::deleted_at_ms`].
    ThreadsDelete,
    ThreadsPin,
    /// Sets how much this thread's agent may do without asking a person. The
    /// daemon enforces it where the agent asks; an agent that cannot ask ignores
    /// it, which is why the value is the row's and not a window's.
    ThreadsSetWorkMode,
    ThreadsMessages,
    /// The bytes behind one reference in a tool call's details. A transcript page
    /// names an image instead of carrying it, and a window asks for it when the row
    /// is on screen — so opening a thread costs its rows, not its screenshots.
    ThreadsImage,
    /// The bytes of one image file a reply named by path. A reply that points at a
    /// screenshot on this machine writes its path, which the window cannot read
    /// (local media is read under `capabilities.fs.read`, which this app does not
    /// ask for): the daemon reads it instead, and answers the same way it answers a
    /// tool call's reference.
    ThreadsImageFile,
    /// One file a Markdown link named, read by the daemon for in-app preview.
    /// Relative paths resolve against the thread's workspace, `~/` expands against
    /// the daemon's home directory, and the answer classifies the entry as text,
    /// image, binary or directory so desktop, remote and mobile clients share one
    /// read path.
    ThreadsReadFile,
    ThreadsSearchMessages,
    ThreadsSearchMessage,
    /// The token-usage history this daemon has recorded, optionally limited to a
    /// time range. A read: it changes nothing and is answered without a receipt.
    UsageList,
    /// Names the checkout a project is, so the daemon can start a thread's Pi
    /// process there. A thread row says which project it belongs to and which
    /// worktree of it it runs in; only the project says where the rest live.
    ProjectsRegister,
    ProjectsList,
    ProjectsBrowse,
    ProjectsRepository,
    ProjectsScripts,
    ProjectsSaveScripts,
    /// Deletes one project and every thread that runs in it. The checkout on disk
    /// is the user's, not the daemon's: nothing in this method or its cascade
    /// touches it.
    ProjectsDelete,
    WorkspaceProbe,
    WorkspaceBranches,
    WorkspaceChanges,
    /// The paths the thread's checkout carries: tracked, plus untracked ones
    /// `.gitignore` does not exclude. A composer offers them after an `@`, so the
    /// list is the checkout's rather than the agent's and needs no session.
    WorkspaceFiles,
    WorkspaceChangePatch,
    WorkspaceRunScript,
    WorkspaceDeliveryStatus,
    WorkspaceCommit,
    WorkspacePush,
    WorkspacePullRequest,
    WorkspaceCreateWorktree,
    WorkspaceRemoveWorktree,
    /// Points a thread at a checkout that already exists — one another thread
    /// made, or one the user made themselves. Creating a worktree is not the only
    /// way to want to work in one, and a client that could only create would have
    /// no way to say "use that one".
    WorkspaceAttachWorktree,
    TerminalList,
    TerminalOpen,
    TerminalRead,
    TerminalWrite,
    TerminalResize,
    TerminalClose,
    SubscribeShell,
    SubscribeThread,
    SubscribeCancel,
    EnvironmentInfo,
    EnvironmentPing,
    /// Reads which Pi program the daemon starts. The setting is the daemon's: a
    /// window that kept its own copy would be a second answer to the same question.
    EnvironmentPiProgram,
    /// Names (or clears) the Pi program the daemon starts. A path that is not an
    /// executable is refused rather than remembered, because a setting that cannot
    /// work only shows up later as a Pi that will not start.
    EnvironmentSetPiProgram,
    /// Reads every adapted agent's enabled state, configured binary path, and
    /// currently resolved executable on this daemon.
    EnvironmentAgents,
    /// Updates one adapted agent's enabled state and/or configured binary path.
    EnvironmentSetAgent,
}

/// The whole table, in the order it reads in the docs.
pub const METHODS: [Method; 83] = [
    Method::CommandsGet,
    Method::ThreadsSubmit,
    Method::PiSend,
    Method::PiSteer,
    Method::PiFollowUp,
    Method::PiQueueSteer,
    Method::PiClearQueue,
    Method::PiAnswerDialog,
    Method::PiAbort,
    Method::PiNewSession,
    Method::PiSwitchSession,
    Method::PiSetSessionName,
    Method::PiSetModel,
    Method::PiAvailableModels,
    Method::PiSetThinkingLevel,
    Method::PiAvailableThinkingLevels,
    Method::PiAvailableWorkModes,
    Method::PiAvailableAgentPresets,
    Method::PiSetAgentPreset,
    Method::PiAvailableCommands,
    Method::PiKillJob,
    Method::PiAvailableSessions,
    Method::PiForkSession,
    Method::PiJobOutput,
    Method::PiJobInput,
    Method::PiHarnessCredentials,
    Method::PiSetHarnessCredential,
    Method::PiClearHarnessCredential,
    Method::PiRefreshState,
    Method::PiGetMessages,
    Method::ThreadsList,
    Method::ThreadsCreate,
    Method::ThreadsRename,
    Method::ThreadsSettle,
    Method::ThreadsUnsettle,
    Method::ThreadsReplaceQueue,
    Method::ThreadsArchive,
    Method::ThreadsUnarchive,
    Method::ThreadsDelete,
    Method::ThreadsPin,
    Method::ThreadsSetWorkMode,
    Method::ThreadsMessages,
    Method::ThreadsImage,
    Method::ThreadsImageFile,
    Method::ThreadsReadFile,
    Method::ThreadsSearchMessages,
    Method::ThreadsSearchMessage,
    Method::UsageList,
    Method::ProjectsRegister,
    Method::ProjectsList,
    Method::ProjectsBrowse,
    Method::ProjectsRepository,
    Method::ProjectsScripts,
    Method::ProjectsSaveScripts,
    Method::ProjectsDelete,
    Method::WorkspaceProbe,
    Method::WorkspaceBranches,
    Method::WorkspaceChanges,
    Method::WorkspaceFiles,
    Method::WorkspaceChangePatch,
    Method::WorkspaceRunScript,
    Method::WorkspaceDeliveryStatus,
    Method::WorkspaceCommit,
    Method::WorkspacePush,
    Method::WorkspacePullRequest,
    Method::WorkspaceCreateWorktree,
    Method::WorkspaceRemoveWorktree,
    Method::WorkspaceAttachWorktree,
    Method::TerminalList,
    Method::TerminalOpen,
    Method::TerminalRead,
    Method::TerminalWrite,
    Method::TerminalResize,
    Method::TerminalClose,
    Method::SubscribeShell,
    Method::SubscribeThread,
    Method::SubscribeCancel,
    Method::EnvironmentInfo,
    Method::EnvironmentPing,
    Method::EnvironmentPiProgram,
    Method::EnvironmentSetPiProgram,
    Method::EnvironmentAgents,
    Method::EnvironmentSetAgent,
];

impl Method {
    /// The name on the wire.
    pub fn as_str(self) -> &'static str {
        match self {
            Method::CommandsGet => "commands.get",
            Method::ThreadsSubmit => "threads.submit",
            Method::PiSend => "pi.send",
            Method::PiSteer => "pi.steer",
            Method::PiFollowUp => "pi.followUp",
            Method::PiQueueSteer => "pi.queueSteer",
            Method::PiClearQueue => "pi.clearQueue",
            Method::PiAnswerDialog => "pi.answerDialog",
            Method::PiAbort => "pi.abort",
            Method::PiNewSession => "pi.newSession",
            Method::PiSwitchSession => "pi.switchSession",
            Method::PiSetSessionName => "pi.setSessionName",
            Method::PiSetModel => "pi.setModel",
            Method::PiAvailableModels => "pi.availableModels",
            Method::PiSetThinkingLevel => "pi.setThinkingLevel",
            Method::PiAvailableThinkingLevels => "pi.availableThinkingLevels",
            Method::PiAvailableWorkModes => "pi.availableWorkModes",
            Method::PiAvailableAgentPresets => "pi.availableAgentPresets",
            Method::PiSetAgentPreset => "pi.setAgentPreset",
            Method::PiAvailableCommands => "pi.availableCommands",
            Method::PiKillJob => "pi.killJob",
            Method::PiAvailableSessions => "pi.availableSessions",
            Method::PiForkSession => "pi.forkSession",
            Method::PiJobOutput => "pi.jobOutput",
            Method::PiJobInput => "pi.jobInput",
            Method::PiHarnessCredentials => "pi.harnessCredentials",
            Method::PiSetHarnessCredential => "pi.setHarnessCredential",
            Method::PiClearHarnessCredential => "pi.clearHarnessCredential",
            Method::PiRefreshState => "pi.refreshState",
            Method::PiGetMessages => "pi.getMessages",
            Method::ThreadsList => "threads.list",
            Method::ThreadsCreate => "threads.create",
            Method::ThreadsRename => "threads.rename",
            Method::ThreadsSettle => "threads.settle",
            Method::ThreadsUnsettle => "threads.unsettle",
            Method::ThreadsReplaceQueue => "threads.replaceQueue",
            Method::ThreadsArchive => "threads.archive",
            Method::ThreadsUnarchive => "threads.unarchive",
            Method::ThreadsDelete => "threads.delete",
            Method::ThreadsPin => "threads.pin",
            Method::ThreadsSetWorkMode => "threads.setWorkMode",
            Method::ThreadsMessages => "threads.messages",
            Method::ThreadsImage => "threads.image",
            Method::ThreadsImageFile => "threads.imageFile",
            Method::ThreadsReadFile => "threads.readFile",
            Method::ThreadsSearchMessages => "threads.searchMessages",
            Method::ThreadsSearchMessage => "threads.searchMessage",
            Method::UsageList => "usage.list",
            Method::ProjectsRegister => "projects.register",
            Method::ProjectsList => "projects.list",
            Method::ProjectsBrowse => "projects.browse",
            Method::ProjectsRepository => "projects.repository",
            Method::ProjectsScripts => "projects.scripts",
            Method::ProjectsSaveScripts => "projects.saveScripts",
            Method::ProjectsDelete => "projects.delete",
            Method::WorkspaceProbe => "workspace.probe",
            Method::WorkspaceBranches => "workspace.branches",
            Method::WorkspaceChanges => "workspace.changes",
            Method::WorkspaceFiles => "workspace.files",
            Method::WorkspaceChangePatch => "workspace.changePatch",
            Method::WorkspaceRunScript => "workspace.runScript",
            Method::WorkspaceDeliveryStatus => "workspace.deliveryStatus",
            Method::WorkspaceCommit => "workspace.commit",
            Method::WorkspacePush => "workspace.push",
            Method::WorkspacePullRequest => "workspace.pullRequest",
            Method::WorkspaceCreateWorktree => "workspace.createWorktree",
            Method::WorkspaceRemoveWorktree => "workspace.removeWorktree",
            Method::WorkspaceAttachWorktree => "workspace.attachWorktree",
            Method::TerminalList => "terminal.list",
            Method::TerminalOpen => "terminal.open",
            Method::TerminalRead => "terminal.read",
            Method::TerminalWrite => "terminal.write",
            Method::TerminalResize => "terminal.resize",
            Method::TerminalClose => "terminal.close",
            Method::SubscribeShell => "subscribe.shell",
            Method::SubscribeThread => "subscribe.thread",
            Method::SubscribeCancel => "subscribe.cancel",
            Method::EnvironmentInfo => "environment.info",
            Method::EnvironmentPing => "environment.ping",
            Method::EnvironmentPiProgram => "environment.piProgram",
            Method::EnvironmentSetPiProgram => "environment.setPiProgram",
            Method::EnvironmentAgents => "environment.agents",
            Method::EnvironmentSetAgent => "environment.setAgent",
        }
    }

    /// Whether the method is a durable action that needs a command receipt.
    pub fn is_action(self) -> bool {
        if self.is_terminal() {
            return false;
        }
        !matches!(
            self,
            Method::CommandsGet
                | Method::ThreadsList
                | Method::ThreadsMessages
                | Method::ThreadsImage
                | Method::ThreadsImageFile
                | Method::ThreadsReadFile
                | Method::ThreadsSearchMessages
                | Method::ThreadsSearchMessage
                | Method::UsageList
                | Method::PiAvailableModels
                | Method::PiAvailableThinkingLevels
                | Method::PiAvailableWorkModes
                | Method::PiAvailableAgentPresets
                | Method::PiAvailableCommands
                | Method::PiAvailableSessions
                | Method::PiHarnessCredentials
                | Method::PiJobOutput
                | Method::PiGetMessages
                | Method::ProjectsList
                | Method::ProjectsBrowse
                | Method::ProjectsRepository
                | Method::ProjectsScripts
                | Method::WorkspaceProbe
                | Method::WorkspaceBranches
                | Method::WorkspaceChanges
                | Method::WorkspaceFiles
                | Method::WorkspaceChangePatch
                | Method::WorkspaceDeliveryStatus
                | Method::WorkspacePullRequest
                | Method::EnvironmentInfo
                | Method::EnvironmentPing
                | Method::EnvironmentPiProgram
                | Method::EnvironmentAgents
                | Method::SubscribeShell
                | Method::SubscribeThread
                | Method::SubscribeCancel
        )
    }

    /// Terminal operations are scoped to live PTYs. Input is never persisted as
    /// a command receipt, and a disconnected client must never replay it.
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::TerminalList
                | Self::TerminalOpen
                | Self::TerminalRead
                | Self::TerminalWrite
                | Self::TerminalResize
                | Self::TerminalClose
        )
    }
}

impl fmt::Display for Method {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl Serialize for Method {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for Method {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let name = String::deserialize(deserializer)?;
        name.parse()
            .map_err(|error: UnknownMethodName| de::Error::custom(error.to_string()))
    }
}

impl FromStr for Method {
    type Err = UnknownMethodName;

    fn from_str(name: &str) -> Result<Self, Self::Err> {
        match name {
            "commands.get" => Ok(Method::CommandsGet),
            "threads.submit" => Ok(Method::ThreadsSubmit),
            "pi.send" => Ok(Method::PiSend),
            "pi.steer" => Ok(Method::PiSteer),
            "pi.followUp" => Ok(Method::PiFollowUp),
            "pi.queueSteer" => Ok(Method::PiQueueSteer),
            "pi.clearQueue" => Ok(Method::PiClearQueue),
            "pi.answerDialog" => Ok(Method::PiAnswerDialog),
            "pi.abort" => Ok(Method::PiAbort),
            "pi.newSession" => Ok(Method::PiNewSession),
            "pi.switchSession" => Ok(Method::PiSwitchSession),
            "pi.setSessionName" => Ok(Method::PiSetSessionName),
            "pi.setModel" => Ok(Method::PiSetModel),
            "pi.availableModels" => Ok(Method::PiAvailableModels),
            "pi.setThinkingLevel" => Ok(Method::PiSetThinkingLevel),
            "pi.availableThinkingLevels" => Ok(Method::PiAvailableThinkingLevels),
            "pi.availableWorkModes" => Ok(Method::PiAvailableWorkModes),
            "pi.availableAgentPresets" => Ok(Method::PiAvailableAgentPresets),
            "pi.setAgentPreset" => Ok(Method::PiSetAgentPreset),
            "pi.availableCommands" => Ok(Method::PiAvailableCommands),
            "pi.killJob" => Ok(Method::PiKillJob),
            "pi.availableSessions" => Ok(Method::PiAvailableSessions),
            "pi.forkSession" => Ok(Method::PiForkSession),
            "pi.jobOutput" => Ok(Method::PiJobOutput),
            "pi.jobInput" => Ok(Method::PiJobInput),
            "pi.harnessCredentials" => Ok(Method::PiHarnessCredentials),
            "pi.setHarnessCredential" => Ok(Method::PiSetHarnessCredential),
            "pi.clearHarnessCredential" => Ok(Method::PiClearHarnessCredential),
            "pi.refreshState" => Ok(Method::PiRefreshState),
            "pi.getMessages" => Ok(Method::PiGetMessages),
            "threads.list" => Ok(Method::ThreadsList),
            "threads.create" => Ok(Method::ThreadsCreate),
            "threads.rename" => Ok(Method::ThreadsRename),
            "threads.settle" => Ok(Method::ThreadsSettle),
            "threads.unsettle" => Ok(Method::ThreadsUnsettle),
            "threads.replaceQueue" => Ok(Method::ThreadsReplaceQueue),
            "threads.archive" => Ok(Method::ThreadsArchive),
            "threads.unarchive" => Ok(Method::ThreadsUnarchive),
            "threads.delete" => Ok(Method::ThreadsDelete),
            "threads.pin" => Ok(Method::ThreadsPin),
            "threads.setWorkMode" => Ok(Method::ThreadsSetWorkMode),
            "threads.messages" => Ok(Method::ThreadsMessages),
            "threads.image" => Ok(Method::ThreadsImage),
            "threads.imageFile" => Ok(Method::ThreadsImageFile),
            "threads.readFile" => Ok(Method::ThreadsReadFile),
            "threads.searchMessages" => Ok(Method::ThreadsSearchMessages),
            "threads.searchMessage" => Ok(Method::ThreadsSearchMessage),
            "usage.list" => Ok(Method::UsageList),
            "projects.register" => Ok(Method::ProjectsRegister),
            "projects.list" => Ok(Method::ProjectsList),
            "projects.browse" => Ok(Method::ProjectsBrowse),
            "projects.repository" => Ok(Method::ProjectsRepository),
            "projects.scripts" => Ok(Method::ProjectsScripts),
            "projects.saveScripts" => Ok(Method::ProjectsSaveScripts),
            "projects.delete" => Ok(Method::ProjectsDelete),
            "workspace.probe" => Ok(Method::WorkspaceProbe),
            "workspace.branches" => Ok(Method::WorkspaceBranches),
            "workspace.changes" => Ok(Method::WorkspaceChanges),
            "workspace.files" => Ok(Method::WorkspaceFiles),
            "workspace.changePatch" => Ok(Method::WorkspaceChangePatch),
            "workspace.runScript" => Ok(Method::WorkspaceRunScript),
            "workspace.deliveryStatus" => Ok(Method::WorkspaceDeliveryStatus),
            "workspace.commit" => Ok(Method::WorkspaceCommit),
            "workspace.push" => Ok(Method::WorkspacePush),
            "workspace.pullRequest" => Ok(Method::WorkspacePullRequest),
            "workspace.createWorktree" => Ok(Method::WorkspaceCreateWorktree),
            "workspace.removeWorktree" => Ok(Method::WorkspaceRemoveWorktree),
            "workspace.attachWorktree" => Ok(Method::WorkspaceAttachWorktree),
            "terminal.list" => Ok(Method::TerminalList),
            "terminal.open" => Ok(Method::TerminalOpen),
            "terminal.read" => Ok(Method::TerminalRead),
            "terminal.write" => Ok(Method::TerminalWrite),
            "terminal.resize" => Ok(Method::TerminalResize),
            "terminal.close" => Ok(Method::TerminalClose),
            "subscribe.shell" => Ok(Method::SubscribeShell),
            "subscribe.thread" => Ok(Method::SubscribeThread),
            "subscribe.cancel" => Ok(Method::SubscribeCancel),
            "environment.info" => Ok(Method::EnvironmentInfo),
            "environment.ping" => Ok(Method::EnvironmentPing),
            "environment.piProgram" => Ok(Method::EnvironmentPiProgram),
            "environment.setPiProgram" => Ok(Method::EnvironmentSetPiProgram),
            "environment.agents" => Ok(Method::EnvironmentAgents),
            "environment.setAgent" => Ok(Method::EnvironmentSetAgent),
            _ => Err(UnknownMethodName {
                name: name.to_owned(),
            }),
        }
    }
}

/// A method name this protocol version does not have.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnknownMethodName {
    pub name: String,
}

impl fmt::Display for UnknownMethodName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "no method named `{}` in protocol 1", self.name)
    }
}

/// The names, for the generated TypeScript and for a client that wants to check
/// support without a round trip.
pub fn method_names() -> Vec<&'static str> {
    METHODS.iter().map(|method| method.as_str()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_method_round_trips_through_its_wire_name() {
        for method in METHODS {
            let text = serde_json::to_string(&method).unwrap();
            assert_eq!(
                text,
                format!("\"{}\"", method.as_str()),
                "{method} did not serialize as its wire name"
            );
            assert_eq!(
                serde_json::from_str::<Method>(&text).unwrap(),
                method,
                "{method} did not round trip"
            );
            assert_eq!(Method::from_str(method.as_str()).unwrap(), method);
        }
    }

    #[test]
    fn the_table_has_no_duplicates_and_reads_by_namespace() {
        let names = method_names();
        let mut sorted = names.clone();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), names.len(), "a method name appears twice");
        assert_eq!(names.len(), METHODS.len());

        for name in &names {
            let (namespace, _) = name.split_once('.').unwrap_or_else(|| {
                panic!("method {name} is not namespaced");
            });
            assert!(
                matches!(
                    namespace,
                    "commands"
                        | "pi"
                        | "threads"
                        | "projects"
                        | "usage"
                        | "workspace"
                        | "terminal"
                        | "subscribe"
                        | "environment"
                ),
                "unexpected namespace in {name}"
            );
        }
    }

    #[test]
    fn an_unknown_name_is_refused_rather_than_guessed() {
        assert_eq!(
            Method::from_str("pi.sends").unwrap_err(),
            UnknownMethodName {
                name: "pi.sends".to_owned()
            }
        );
        // The old flat name must not silently map onto the new one.
        assert!(Method::from_str("send").is_err());
    }

    #[test]
    fn reads_are_replayable_and_writes_are_not() {
        assert!(!Method::ThreadsList.is_action());
        assert!(!Method::SubscribeThread.is_action());
        assert!(Method::PiSend.is_action());
        assert!(Method::WorkspaceCreateWorktree.is_action());
    }
}
