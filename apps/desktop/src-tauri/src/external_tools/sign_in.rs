//! The program's own login, run in the background: no window, empty stdin, output never kept. The
//! program opens the default browser and keeps the login itself; ChemDraft only starts, watches and
//! stops it, and never sees a credential, code or sign-in address.
use super::{
    catalog::{SignInAccount, ToolId},
    probe::ProbeCache,
    run::{self, KillReason, OutputSink, RunExtras, RunStatus, ToolRun},
    terminal::{SignInLaunch, SignInMethod},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex, MutexGuard, TryLockError,
    },
    thread,
    time::{Duration, Instant},
};

pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// How long quitting waits for sign-ins, all of them together. Linux gets half a second to forward
/// SIGINT through a wrapper; the others are killed outright.
const QUIT_WAIT: Duration = Duration::from_secs(1);
/// How many withdrawn request tokens are remembered for starts that have not arrived yet.
const WITHDRAWN_TOKENS: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SignInState {
    Waiting,
    Done,
    Failed,
    Cancelled,
    TimedOut,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignInPoll {
    pub state: SignInState,
    /// One of the sentences below, never the program's own text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}
impl SignInPoll {
    fn new(state: SignInState, detail: Option<&str>) -> Self {
        Self {
            state,
            detail: detail.map(str::to_owned),
        }
    }
}

/// What the webview asks of `external_tool_sign_in`; the one command carries all three actions.
#[derive(Debug, Clone, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SignInRequest {
    Start {
        plugin_id: String,
        #[serde(default)]
        terminal: bool,
        #[serde(default)]
        account: SignInAccount,
        /// Chosen by the caller before it asks, and named again by its cancel without an id.
        #[serde(default)]
        request_token: Option<String>,
    },
    Poll {
        plugin_id: String,
        sign_in_id: String,
    },
    /// Without an id: every sign-in the plugin has for the program, and the start `request_token`
    /// names never starts, even one that reaches ChemDraft after this cancel.
    Cancel {
        plugin_id: String,
        #[serde(default)]
        sign_in_id: Option<String>,
        #[serde(default)]
        request_token: Option<String>,
    },
}
#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum SignInReply {
    Launch(SignInLaunch),
    State(SignInPoll),
}

pub const COULD_NOT_START: &str = "ChemDraft could not start the sign-in.";
pub const PORT_IN_USE: &str =
    "The sign-in could not start because its local port is in use. Close any other sign-in and try again.";
pub const ENDED_SIGNED_OUT: &str = "The sign-in ended without signing in.";
pub const TIMED_OUT: &str = "The sign-in was stopped after 10 minutes.";
pub const NOT_CONFIRMED: &str =
    "The sign-in ended, but ChemDraft could not confirm it. Choose \"Check again\".";
pub const REPLACED: &str = "A newer sign-in replaced this one.";
pub const NOT_STOPPED: &str = "The earlier sign-in did not stop. Try again.";
pub const UNKNOWN: &str = "Unknown sign-in.";
pub const NOT_OWNER: &str = "This sign-in belongs to another plugin.";
pub const WITHDRAWN: &str =
    "The sign-in was not started: its plugin was closed or lost its permission.";
pub const SHUTTING_DOWN: &str = "External tools are shutting down.";

/// Decides "done" once the program has ended well: a fresh status check, which also refreshes the
/// cached status. `Ok(true)` means signed in.
pub type Verify = Box<dyn FnOnce() -> Result<bool, String> + Send>;

#[derive(Default)]
struct Outcome {
    result: Mutex<Option<(SignInPoll, Instant)>>,
    changed: Condvar,
}
impl Outcome {
    fn current(&self) -> SignInPoll {
        self.result
            .lock()
            .unwrap()
            .as_ref()
            .map(|(poll, _)| poll.clone())
            .unwrap_or_else(|| SignInPoll::new(SignInState::Waiting, None))
    }
    fn set(&self, poll: SignInPoll) {
        *self.result.lock().unwrap() = Some((poll, Instant::now()));
        self.changed.notify_all();
    }
    fn wait(&self, limit: Duration) {
        let result = self.result.lock().unwrap();
        let _ = self
            .changed
            .wait_timeout_while(result, limit, |r| r.is_none())
            .unwrap();
    }
    fn finished_before(&self, age: Duration) -> bool {
        self.result
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|(_, at)| at.elapsed() >= age)
    }
}

struct Entry {
    id: String,
    tool: ToolId,
    plugin_id: String,
    run: Arc<ToolRun>,
    outcome: Arc<Outcome>,
    replaced: Arc<AtomicBool>,
}
#[derive(Default)]
struct Table {
    entries: Vec<Entry>,
    /// How often ChemDraft itself took a plugin's sign-ins for a program: consent cleared or
    /// refused, or the plugin gone.
    withdrawals: HashMap<(String, ToolId), u64>,
    /// Starts the caller withdrew by token, by plugin and program; one is forgotten once the start
    /// it names has been refused.
    withdrawn_tokens: VecDeque<(String, ToolId, String)>,
}

/// Taken when a sign-in is asked for and shown again when its program is started. In between, a
/// withdrawal makes it worthless, and a withdrawal of its token does so at any time.
pub(super) struct Ticket {
    pub(super) tool: ToolId,
    plugin_id: String,
    withdrawals: u64,
    token: Option<String>,
}

/// At most one live sign-in per program. Admission is checked before and after the spawn, and the
/// table is free during it, so a withdrawal or quit either stops the start or finds it to end.
/// Nothing here is held while a status check runs.
#[derive(Default)]
pub struct SignIns {
    table: Mutex<Table>,
    starting: Mutex<()>,
    closing: Arc<AtomicBool>,
    /// Set by the first of the several shutdown calls one quit makes, which share it.
    quit_deadline: Mutex<Option<Instant>>,
}
impl SignIns {
    pub(super) fn ticket(&self, tool: ToolId, plugin_id: &str, token: Option<&str>) -> Ticket {
        let table = self.table.lock().unwrap();
        Ticket {
            tool,
            plugin_id: plugin_id.to_owned(),
            withdrawals: withdrawals(&table, tool, plugin_id),
            token: token.map(str::to_owned),
        }
    }

    /// The table, held, if the ticket is still good and ChemDraft is not quitting.
    fn admit(&self, ticket: &Ticket) -> Result<MutexGuard<'_, Table>, String> {
        let mut table = self.table.lock().unwrap();
        if self.closing.load(Ordering::SeqCst) {
            return Err(SHUTTING_DOWN.into());
        }
        let named = ticket.token.as_ref().and_then(|token| {
            table
                .withdrawn_tokens
                .iter()
                .position(|(plugin_id, tool, t)| {
                    *plugin_id == ticket.plugin_id && *tool == ticket.tool && t == token
                })
        });
        if let Some(index) = named {
            table.withdrawn_tokens.remove(index);
            return Err(WITHDRAWN.into());
        }
        if withdrawals(&table, ticket.tool, &ticket.plugin_id) != ticket.withdrawals {
            return Err(WITHDRAWN.into());
        }
        Ok(table)
    }

    /// Ends `tool`'s live sign-in and waits until its process is gone (Codex listens on a fixed
    /// local port), then holds other starts until the guard drops.
    pub(super) fn begin(&self, ticket: &Ticket) -> Result<MutexGuard<'_, ()>, String> {
        let guard = self.starting.lock().unwrap();
        // A sign-in that may not start does not end the one before it either.
        drop(self.admit(ticket)?);
        let tool = ticket.tool;
        if !self.stop(|e| e.tool == tool, KillReason::Cancelled, true) {
            return Err(NOT_STOPPED.into());
        }
        Ok(guard)
    }

    /// Starts a sign-in after [`Self::begin`]. `spawn` starts the program with the extras given,
    /// which keep its output out of every buffer and log. Its start and its end both make every
    /// earlier status check in `probes` old.
    pub(super) fn launch(
        &self,
        ticket: &Ticket,
        probes: &Arc<ProbeCache>,
        spawn: impl FnOnce(RunExtras) -> Result<Arc<ToolRun>, String>,
        verify: Verify,
    ) -> Result<SignInLaunch, String> {
        let tool = ticket.tool;
        let port_in_use = Arc::new(AtomicBool::new(false));
        let sink: OutputSink = {
            let port_in_use = port_in_use.clone();
            Arc::new(move |line: &[u8]| {
                if reports_port_in_use(line) {
                    port_in_use.store(true, Ordering::SeqCst);
                }
            })
        };
        let extras = RunExtras {
            output_sink: Some(sink),
            sign_in: true,
            ..RunExtras::default()
        };
        let id = super::nonce();
        let outcome = Arc::new(Outcome::default());
        let replaced = Arc::new(AtomicBool::new(false));
        drop(self.admit(ticket)?);
        // Do not hold the table through an ETXTBSY retry: quitting must be able to mark itself.
        let run = spawn(extras).map_err(|_| COULD_NOT_START.to_owned())?;
        let mut table = match self.admit(ticket) {
            Ok(table) => table,
            Err(_) if self.closing.load(Ordering::SeqCst) => self.table.lock().unwrap(),
            Err(error) => {
                run.kill_now(KillReason::PluginUnregistered);
                return Err(error);
            }
        };
        prune(&mut table.entries);
        table.entries.push(Entry {
            id: id.clone(),
            tool,
            plugin_id: ticket.plugin_id.clone(),
            run: run.clone(),
            outcome: outcome.clone(),
            replaced: replaced.clone(),
        });
        // A start admitted after quitting began has no grace: its process must not outlive the exit.
        if self.closing.load(Ordering::SeqCst) {
            run.kill_now(KillReason::AppExit);
        }
        drop(table);
        probes.invalidate(tool);
        let closing = self.closing.clone();
        let probes = probes.clone();
        thread::spawn(move || {
            while !run.wait_finished(Duration::from_secs(60)) {}
            // Before `verify`, whose own check is then the first that counts.
            probes.invalidate(tool);
            outcome.set(settle(
                run.status(),
                &replaced,
                &port_in_use,
                &closing,
                verify,
            ));
        });
        Ok(SignInLaunch {
            launched: true,
            method: SignInMethod::Browser,
            sign_in_id: Some(id),
            detail: None,
        })
    }

    /// Opens the terminal fallback after [`Self::begin`], under the same conditions as
    /// [`Self::launch`]. The window is the user's from then on: one the system opens only after
    /// ChemDraft has quit stays open, as there is nothing left to close it.
    pub(super) fn launch_terminal(
        &self,
        ticket: &Ticket,
        probes: &ProbeCache,
        open: impl FnOnce() -> Result<SignInLaunch, String>,
    ) -> Result<SignInLaunch, String> {
        let table = self.admit(ticket)?;
        let launch = open()?;
        drop(table);
        probes.invalidate(ticket.tool);
        Ok(launch)
    }

    /// Answers at once; never waits for the program.
    pub fn poll(&self, tool: ToolId, plugin_id: &str, id: &str) -> Result<SignInPoll, String> {
        Ok(self.owned(tool, plugin_id, id)?.1.current())
    }

    /// Stops the sign-in and waits briefly for it to be gone. A sign-in that has already ended
    /// keeps its result.
    pub fn cancel(&self, tool: ToolId, plugin_id: &str, id: &str) -> Result<SignInPoll, String> {
        let (run, outcome) = self.owned(tool, plugin_id, id)?;
        run.cancel(KillReason::Cancelled);
        if run.wait_finished(run::supervision_limit(Duration::from_secs(5))) {
            outcome.wait(Duration::from_secs(1));
        }
        Ok(outcome.current())
    }

    /// For a plugin cleared or refused the tool: ends its sign-ins, and one still starting never
    /// starts. Does not wait.
    pub(super) fn cancel_plugin(&self, plugin_id: &str, tool: Option<ToolId>, reason: KillReason) {
        let mut table = self.table.lock().unwrap();
        for refused in [ToolId::Claude, ToolId::Codex] {
            if tool.is_none_or(|tool| tool == refused) {
                *table
                    .withdrawals
                    .entry((plugin_id.to_owned(), refused))
                    .or_default() += 1;
            }
        }
        end_plugin(&table, plugin_id, tool, reason);
    }

    /// Before the program is installed, updated or removed.
    pub(super) fn stop_tool(&self, tool: ToolId) -> Result<(), String> {
        if self.stop(|e| e.tool == tool, KillReason::Cancelled, false) {
            Ok(())
        } else {
            Err(NOT_STOPPED.into())
        }
    }

    /// The plugin is going away, as its cancel without an id: ends its sign-ins for `tool`, and
    /// the start `token` names never starts, whether it arrives before this or after.
    pub(super) fn withdraw(
        &self,
        tool: ToolId,
        plugin_id: &str,
        token: Option<&str>,
    ) -> SignInPoll {
        let mut table = self.table.lock().unwrap();
        if let Some(token) = token {
            if table.withdrawn_tokens.len() >= WITHDRAWN_TOKENS {
                table.withdrawn_tokens.pop_front();
            }
            let named = (plugin_id.to_owned(), tool, token.to_owned());
            table.withdrawn_tokens.push_back(named);
        }
        end_plugin(
            &table,
            plugin_id,
            Some(tool),
            KillReason::PluginUnregistered,
        );
        SignInPoll::new(SignInState::Cancelled, None)
    }

    /// Quitting: refuses every new sign-in and ends all live ones; they have nothing to save.
    /// [`Quitting::wait`] then waits for them.
    pub(super) fn quit(&self) -> Quitting {
        self.closing.store(true, Ordering::SeqCst);
        let deadline = *self
            .quit_deadline
            .lock()
            .unwrap()
            .get_or_insert_with(|| Instant::now() + QUIT_WAIT);
        // A start that races with this quit is admitted again after spawning and killed outright.
        let table = loop {
            match self.table.try_lock() {
                Ok(table) => break Some(table),
                Err(TryLockError::Poisoned(error)) => break Some(error.into_inner()),
                Err(TryLockError::WouldBlock) if Instant::now() >= deadline => break None,
                Err(TryLockError::WouldBlock) => thread::sleep(Duration::from_millis(5)),
            }
        };
        let live: Vec<_> = table
            .iter()
            .flat_map(|table| &table.entries)
            .filter(|e| e.run.status().is_running())
            .map(|e| e.run.clone())
            .collect();
        for run in &live {
            run.quit_sign_in();
        }
        Quitting { live, deadline }
    }

    fn owned(
        &self,
        tool: ToolId,
        plugin_id: &str,
        id: &str,
    ) -> Result<(Arc<ToolRun>, Arc<Outcome>), String> {
        let table = self.table.lock().unwrap();
        let entry = table
            .entries
            .iter()
            .find(|e| e.id == id && e.tool == tool)
            .ok_or(UNKNOWN)?;
        if entry.plugin_id != plugin_id {
            return Err(NOT_OWNER.into());
        }
        Ok((entry.run.clone(), entry.outcome.clone()))
    }

    /// Cancels every matching live sign-in and waits for each process to be gone.
    fn stop(&self, matches: impl Fn(&Entry) -> bool, reason: KillReason, replaced: bool) -> bool {
        let live: Vec<_> = self
            .table
            .lock()
            .unwrap()
            .entries
            .iter()
            .filter(|e| matches(e) && e.run.status().is_running())
            .map(|e| {
                if replaced {
                    e.replaced.store(true, Ordering::SeqCst);
                }
                e.run.clone()
            })
            .collect();
        for run in &live {
            run.cancel(reason);
        }
        live.iter()
            .all(|run| run.wait_finished(run::supervision_limit(Duration::from_secs(5))))
    }

    /// Whether a start is between [`Self::begin`] and its end.
    #[cfg(test)]
    pub(super) fn is_starting(&self) -> bool {
        self.starting.try_lock().is_err()
    }

    #[cfg(test)]
    pub(super) fn run_of(&self, id: &str) -> Arc<ToolRun> {
        let table = self.table.lock().unwrap();
        table
            .entries
            .iter()
            .find(|e| e.id == id)
            .unwrap()
            .run
            .clone()
    }
}

/// The sign-ins a quit ended.
pub(super) struct Quitting {
    live: Vec<Arc<ToolRun>>,
    deadline: Instant,
}
impl Quitting {
    /// Waits for all of them together, until `QUIT_WAIT` after the quit began.
    pub(super) fn wait(self) {
        for run in self.live {
            run.wait_finished(self.deadline.saturating_duration_since(Instant::now()));
        }
    }
}

fn end_plugin(table: &Table, plugin_id: &str, tool: Option<ToolId>, reason: KillReason) {
    for e in &table.entries {
        if e.plugin_id == plugin_id && tool.is_none_or(|tool| e.tool == tool) {
            e.run.cancel(reason);
        }
    }
}

fn withdrawals(table: &Table, tool: ToolId, plugin_id: &str) -> u64 {
    table
        .withdrawals
        .get(&(plugin_id.to_owned(), tool))
        .copied()
        .unwrap_or_default()
}

/// Keeps finished sign-ins for ten minutes, and at most sixteen in all.
fn prune(entries: &mut Vec<Entry>) {
    entries.retain(|e| !e.outcome.finished_before(Duration::from_secs(10 * 60)));
    while entries.len() >= 16 {
        let Some(index) = entries
            .iter()
            .position(|e| e.outcome.result.lock().unwrap().is_some())
        else {
            break;
        };
        entries.remove(index);
    }
}

fn settle(
    status: RunStatus,
    replaced: &AtomicBool,
    port_in_use: &AtomicBool,
    closing: &AtomicBool,
    verify: Verify,
) -> SignInPoll {
    use SignInState::*;
    match status {
        RunStatus::Killed {
            reason: KillReason::Timeout,
        } => SignInPoll::new(TimedOut, Some(TIMED_OUT)),
        RunStatus::Killed { .. } => SignInPoll::new(
            Cancelled,
            replaced.load(Ordering::SeqCst).then_some(REPLACED),
        ),
        _ if closing.load(Ordering::SeqCst) => SignInPoll::new(Cancelled, None),
        RunStatus::Exited { code: Some(0), .. } => match verify() {
            Ok(true) => SignInPoll::new(Done, None),
            Ok(false) => SignInPoll::new(Failed, Some(ENDED_SIGNED_OUT)),
            Err(_) => SignInPoll::new(Failed, Some(NOT_CONFIRMED)),
        },
        RunStatus::Exited { .. } if port_in_use.load(Ordering::SeqCst) => {
            SignInPoll::new(Failed, Some(PORT_IN_USE))
        }
        RunStatus::Exited { .. } => SignInPoll::new(Failed, Some(ENDED_SIGNED_OUT)),
        RunStatus::Failed { .. } | RunStatus::Running => {
            SignInPoll::new(Failed, Some(COULD_NOT_START))
        }
    }
}

/// Reads a line only to classify it; nothing of it is kept.
fn reports_port_in_use(line: &[u8]) -> bool {
    let line = String::from_utf8_lossy(line).to_ascii_lowercase();
    line.contains("address already in use")
        || line.contains("eaddrinuse")
        || (line.contains("port") && line.contains("in use"))
}
