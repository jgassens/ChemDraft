//! The program's own login, run in the background: no window, empty stdin, output never kept. The
//! program opens the default browser and keeps the login itself; ChemDraft only starts, watches and
//! stops it, and never sees a credential, code or sign-in address.
use super::{
    catalog::{SignInAccount, ToolId},
    run::{self, KillReason, OutputSink, RunExtras, RunStatus, ToolRun},
    terminal::{SignInLaunch, SignInMethod},
};
use serde::{Deserialize, Serialize};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex, MutexGuard,
    },
    thread,
    time::{Duration, Instant},
};

pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(10 * 60);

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
    },
    Poll {
        plugin_id: String,
        sign_in_id: String,
    },
    Cancel {
        plugin_id: String,
        sign_in_id: String,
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
    "The sign-in ended, but ChemDraft could not confirm it. Check the status again.";
pub const REPLACED: &str = "A newer sign-in replaced this one.";
pub const NOT_STOPPED: &str = "The earlier sign-in did not stop. Try again.";
pub const UNKNOWN: &str = "Unknown sign-in.";
pub const NOT_OWNER: &str = "This sign-in belongs to another plugin.";
const SHUTTING_DOWN: &str = "External tools are shutting down.";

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
    shutting_down: bool,
}

/// At most one live sign-in per program. Nothing here is held while a status check or a run starts.
#[derive(Default)]
pub struct SignIns {
    table: Mutex<Table>,
    starting: Mutex<()>,
    closing: Arc<AtomicBool>,
}
impl SignIns {
    /// Ends `tool`'s live sign-in and waits until its process is gone (Codex listens on a fixed
    /// local port), then holds other starts until the guard drops.
    pub(super) fn begin(&self, tool: ToolId) -> Result<MutexGuard<'_, ()>, String> {
        let guard = self.starting.lock().unwrap();
        if !self.stop(|e| e.tool == tool, KillReason::Cancelled, true) {
            return Err(NOT_STOPPED.into());
        }
        Ok(guard)
    }

    /// Starts a sign-in after [`Self::begin`]. `spawn` starts the program with the extras given,
    /// which keep its output out of every buffer and log.
    pub(super) fn launch(
        &self,
        tool: ToolId,
        plugin_id: &str,
        spawn: impl FnOnce(RunExtras) -> Result<Arc<ToolRun>, String>,
        verify: Verify,
    ) -> Result<SignInLaunch, String> {
        if self.closing.load(Ordering::SeqCst) {
            return Err(SHUTTING_DOWN.into());
        }
        let port_in_use = Arc::new(AtomicBool::new(false));
        let sink: OutputSink = {
            let port_in_use = port_in_use.clone();
            Arc::new(move |line: &[u8]| {
                if reports_port_in_use(line) {
                    port_in_use.store(true, Ordering::SeqCst);
                }
            })
        };
        let run = spawn(RunExtras {
            output_sink: Some(sink),
            release_descendants: true,
            ..RunExtras::default()
        })
        .map_err(|_| COULD_NOT_START.to_owned())?;
        let id = super::nonce();
        let outcome = Arc::new(Outcome::default());
        let replaced = Arc::new(AtomicBool::new(false));
        {
            let mut table = self.table.lock().unwrap();
            if table.shutting_down {
                drop(table);
                run.cancel(KillReason::AppExit);
                run.wait_finished(run::supervision_limit(Duration::from_secs(5)));
                return Err(SHUTTING_DOWN.into());
            }
            prune(&mut table.entries);
            table.entries.push(Entry {
                id: id.clone(),
                tool,
                plugin_id: plugin_id.to_owned(),
                run: run.clone(),
                outcome: outcome.clone(),
                replaced: replaced.clone(),
            });
        }
        let closing = self.closing.clone();
        thread::spawn(move || {
            while !run.wait_finished(Duration::from_secs(60)) {}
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

    /// For a plugin unloaded, cleared or refused the tool; does not wait.
    pub(super) fn cancel_plugin(&self, plugin_id: &str, tool: Option<ToolId>, reason: KillReason) {
        for e in &self.table.lock().unwrap().entries {
            if e.plugin_id == plugin_id && tool.is_none_or(|tool| e.tool == tool) {
                e.run.cancel(reason);
            }
        }
    }

    /// Before the program is installed, updated or removed.
    pub(super) fn stop_tool(&self, tool: ToolId) -> Result<(), String> {
        if self.stop(|e| e.tool == tool, KillReason::Cancelled, false) {
            Ok(())
        } else {
            Err(NOT_STOPPED.into())
        }
    }

    pub(super) fn shutdown(&self) {
        self.closing.store(true, Ordering::SeqCst);
        self.table.lock().unwrap().shutting_down = true;
        self.stop(|_| true, KillReason::AppExit, false);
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
