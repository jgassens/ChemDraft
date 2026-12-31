//! Owned child lifetime, bounded output and cursor-based polling. Only the supervisor reaps PIDs.
use super::{
    catalog::RenderedRun,
    codex_auth::{CodexAuth, CodexAuthCleanup},
    env::ParentEnv,
    probe::ProbePlatform,
};
use crate::{assistant_mcp::session::RunBinding, local_engine::platform, WithoutConsoleWindow};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

pub const MAX_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_LINES: usize = 20_000;
pub const MAX_LINE_BYTES: usize = 256 * 1024;
/// How long the end of a sign-in waits for output still held open by something it started.
const SIGN_IN_READER_WAIT: Duration = Duration::from_secs(1);
const INTERRUPT_GRACE: Duration = Duration::from_secs(2);
const LINUX_SIGN_IN_QUIT_GRACE: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum AppExitStop {
    InterruptThenKill,
    KillNow,
}

/// A committed Linux session end kills runs and probes at once, beside its document flush. An
/// ordinary quit keeps the usual two-second grace for runs and probes. Sign-ins are ended at once
/// on macOS and Windows whenever the app quits (`quit_sign_in`); a Linux sign-in gets 500 ms.
pub(super) fn app_exit_stop(linux_session_end: bool) -> AppExitStop {
    if linux_session_end {
        AppExitStop::KillNow
    } else {
        AppExitStop::InterruptThenKill
    }
}

fn interrupt_grace(platform: ProbePlatform, sign_in: bool, reason: KillReason) -> Duration {
    if platform == ProbePlatform::Linux && sign_in && reason == KillReason::AppExit {
        LINUX_SIGN_IN_QUIT_GRACE
    } else {
        INTERRUPT_GRACE
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KillReason {
    Cancelled,
    Timeout,
    AppExit,
    PluginUnregistered,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RunStatus {
    Running,
    Exited {
        code: Option<i32>,
        signal: Option<i32>,
        duration_ms: u64,
    },
    Killed {
        reason: KillReason,
    },
    Failed {
        message: String,
    },
}
impl RunStatus {
    pub fn is_running(&self) -> bool {
        matches!(self, Self::Running)
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OutputStream {
    Stdout,
    Stderr,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputLine {
    pub stream: OutputStream,
    pub seq: u64,
    pub text: String,
    pub truncated: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalToolRunPoll {
    pub lines: Vec<OutputLine>,
    pub next_cursor: u64,
    pub dropped_lines: u64,
    pub status: RunStatus,
}

pub(super) struct CapturedOutput {
    pub stdout: String,
    pub stderr: String,
    pub status: RunStatus,
}

pub(super) enum CaptureError {
    Cancelled,
    OutputLimit,
}

struct Buffer {
    lines: VecDeque<OutputLine>,
    bytes: usize,
    next: u64,
    dropped: u64,
    status: RunStatus,
    cancel: Option<KillReason>,
    /// Set by `kill_now`: no polite stop first, and nothing it printed is waited for.
    kill_now: bool,
    polled_finished_at: Option<Instant>,
    finished_at: Option<Instant>,
    captured_bytes: usize,
    output_limit_exceeded: bool,
    /// Standard output of a run started with `RunExtras::whole_stdout`, kept apart from `lines`.
    whole_stdout: Vec<u8>,
}
struct Shared {
    buffer: Mutex<Buffer>,
    changed: Condvar,
    output_limit: Option<usize>,
    whole_stdout: Option<usize>,
}
impl Shared {
    fn push(&self, stream: OutputStream, bytes: &[u8], truncated: bool) {
        let mut text = String::from_utf8_lossy(bytes).into_owned();
        // Lossy decoding may expand invalid bytes. Keep the byte bound on the stored string too.
        let mut limit = text.len().min(MAX_LINE_BYTES);
        while !text.is_char_boundary(limit) {
            limit -= 1;
        }
        let truncated = truncated || limit < text.len();
        text.truncate(limit);
        let mut b = self.buffer.lock().unwrap();
        let seq = b.next;
        b.next += 1;
        b.bytes += text.len();
        b.lines.push_back(OutputLine {
            stream,
            seq,
            text,
            truncated,
        });
        while b.lines.len() > MAX_LINES || b.bytes > MAX_BYTES {
            if let Some(line) = b.lines.pop_front() {
                b.bytes -= line.text.len();
                b.dropped += 1;
            }
        }
        self.changed.notify_all();
    }
}

pub struct ToolRun {
    pub pid: u32,
    pub cwd: PathBuf,
    pub started_at: String,
    linux_sign_in: bool,
    shared: Arc<Shared>,
}
/// Includes short-lived status probes, which are not entries in the plugin run table.
#[derive(Default)]
pub(super) struct CodexProcesses(Mutex<CodexProcessList>);
#[derive(Default)]
struct CodexProcessList {
    shutting_down: bool,
    runs: Vec<Arc<ToolRun>>,
}
impl CodexProcesses {
    pub(super) fn signal_shutdown(&self, stop: AppExitStop) {
        let runs = {
            let mut list = self.0.lock().unwrap();
            list.shutting_down = true;
            list.runs.clone()
        };
        for run in runs {
            match stop {
                AppExitStop::InterruptThenKill => run.cancel(KillReason::AppExit),
                AppExitStop::KillNow => run.kill_now(KillReason::AppExit),
            }
        }
    }
    pub(super) fn wait_shutdown(&self) {
        let runs = self.0.lock().unwrap().runs.clone();
        for run in runs {
            run.wait_finished(supervision_limit(Duration::from_secs(5)));
        }
    }
}
/// A host-side limit on waiting for a child (stop, probe, shutdown). Production uses `limit`
/// unchanged. Under `cfg(test)` it is raised to a one-minute hang guard so a loaded test host
/// never races it; no test relies on one of these limits expiring.
pub(super) fn supervision_limit(limit: Duration) -> Duration {
    if cfg!(test) {
        limit.max(Duration::from_secs(60))
    } else {
        limit
    }
}
/// How long one poll may wait for new output: the caller's `wait_ms`, capped at one second.
pub(super) fn poll_wait(wait_ms: u64) -> Duration {
    Duration::from_millis(wait_ms.min(1000))
}
// Keep credential and attachment file lifetime within the bound run, including failed spawns.
pub(super) struct RunConfigCleanup(pub(super) Vec<PathBuf>);
impl Drop for RunConfigCleanup {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = std::fs::remove_file(path);
        }
    }
}
/// Sees each stdout line, bounded like the buffer, before it is buffered. Returning false stops
/// the run.
pub(super) type StdoutObserver = Box<dyn FnMut(&[u8]) -> bool + Send>;
/// Receives every bounded line of both streams in place of the buffer, which then stays empty.
pub(super) type OutputSink = Arc<dyn Fn(&[u8]) + Send + Sync>;
#[derive(Default)]
pub(super) struct RunExtras {
    /// Host-written inputs, removed when the run ends or fails to start.
    pub(super) files: Vec<PathBuf>,
    pub(super) stdout_observer: Option<StdoutObserver>,
    /// Output that must never be kept, such as a sign-in's one-time addresses.
    pub(super) output_sink: Option<OutputSink>,
    /// Reads standard output whole, whatever its lines, into a buffer of its own of at most this
    /// many bytes, in place of the line buffer, the stdout observer and the sink; more ends the run
    /// at once. `ToolRun::take_whole_stdout` hands it over. Standard error and every other run keep
    /// the ordinary limits. Only the Codex model catalog, one long line of JSON, uses it.
    pub(super) whole_stdout: Option<usize>,
    /// The run is a program's own login, which opens the user's browser. What the program starts
    /// may outlive it, and must not hold up its end:
    ///
    /// - Windows: the program itself stays in the Job Object, but what it starts leaves it, because
    ///   that is what opens the browser, or the browser itself, and closing the user's browser is
    ///   not acceptable. ChemDraft only runs native programs, never script shims, so the login
    ///   itself is never one of the processes that leave.
    /// - macOS: the process group is ended as for any run. The system starts the browser outside
    ///   that group.
    /// - Linux: only the login program itself is signalled. Its `xdg-open` child may be or start
    ///   the browser in the same process group, which must stay alive. Other descendants are left
    ///   alone, and the group is never swept. A sign-in already known at quit gets SIGINT first and
    ///   SIGKILL after at most 500 ms if it is still unreaped; a late start is killed outright.
    /// - Unix: a process that left the group by itself is left alone on either system.
    ///
    /// A wrapper that does not pass signals on can leave its login running until it ends by itself.
    /// A survivor may have inherited an output pipe, which then stays open as long as it lives. Once
    /// the program has exited, the readers get `SIGN_IN_READER_WAIT` and are then left behind: such
    /// a thread holds only its end of the pipe and no lock, keeps draining it so the survivor never
    /// blocks on it, and ends when the survivor does.
    pub(super) sign_in: bool,
}

fn signals_process_group(platform: ProbePlatform, sign_in: bool) -> bool {
    match platform {
        ProbePlatform::MacOS | ProbePlatform::Windows => true,
        ProbePlatform::Linux => !sign_in,
    }
}

impl ToolRun {
    pub(super) fn log_notice(&self, message: &str) {
        self.shared
            .push(OutputStream::Stderr, message.as_bytes(), false);
    }
    pub fn spawn(
        rendered: RenderedRun,
        cwd: &Path,
        environment: &ParentEnv,
        timeout: Duration,
    ) -> Result<Arc<Self>, String> {
        Self::spawn_with_output_limit(rendered, cwd, environment, timeout, None)
    }
    pub(super) fn spawn_with_output_limit(
        rendered: RenderedRun,
        cwd: &Path,
        environment: &ParentEnv,
        timeout: Duration,
        output_limit: Option<usize>,
    ) -> Result<Arc<Self>, String> {
        Self::spawn_with_auth(
            rendered,
            cwd,
            environment,
            timeout,
            output_limit,
            None,
            None,
        )
    }
    /// As [`Self::spawn_with_output_limit`], but `start` starts the prepared command: the install's
    /// version check tries a busy file again (`install::start_unpacked`).
    pub(super) fn spawn_starting_with(
        rendered: RenderedRun,
        cwd: &Path,
        environment: &ParentEnv,
        timeout: Duration,
        output_limit: Option<usize>,
        start: impl FnOnce(&mut Command) -> std::io::Result<Child>,
    ) -> Result<Arc<Self>, String> {
        Self::spawn_supervised(
            ProbePlatform::current(),
            rendered,
            cwd,
            environment,
            timeout,
            output_limit,
            None,
            None,
            RunExtras::default(),
            start,
            None,
        )
    }
    pub(super) fn spawn_with_auth(
        rendered: RenderedRun,
        cwd: &Path,
        environment: &ParentEnv,
        timeout: Duration,
        output_limit: Option<usize>,
        codex_auth: Option<CodexAuth>,
        processes: Option<&Arc<CodexProcesses>>,
    ) -> Result<Arc<Self>, String> {
        let processes = processes
            .cloned()
            .or_else(|| codex_auth.as_ref().and_then(|auth| auth.processes.clone()));
        Self::spawn_supervised(
            ProbePlatform::current(),
            rendered,
            cwd,
            environment,
            timeout,
            output_limit,
            None,
            codex_auth,
            RunExtras::default(),
            Command::spawn,
            processes,
        )
    }
    pub(super) fn spawn_bound(
        rendered: RenderedRun,
        cwd: &Path,
        environment: &ParentEnv,
        timeout: Duration,
        binding: Option<RunBinding>,
        codex_auth: Option<CodexAuth>,
        extras: RunExtras,
    ) -> Result<Arc<Self>, String> {
        Self::spawn_supervised(
            ProbePlatform::current(),
            rendered,
            cwd,
            environment,
            timeout,
            None,
            binding,
            codex_auth,
            extras,
            Command::spawn,
            None,
        )
    }
    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(super) fn spawn_bound_on(
        platform: ProbePlatform,
        rendered: RenderedRun,
        cwd: &Path,
        environment: &ParentEnv,
        timeout: Duration,
        binding: Option<RunBinding>,
        codex_auth: Option<CodexAuth>,
        extras: RunExtras,
    ) -> Result<Arc<Self>, String> {
        Self::spawn_supervised(
            platform,
            rendered,
            cwd,
            environment,
            timeout,
            None,
            binding,
            codex_auth,
            extras,
            Command::spawn,
            None,
        )
    }
    #[allow(clippy::too_many_arguments)]
    fn spawn_supervised(
        platform: ProbePlatform,
        rendered: RenderedRun,
        cwd: &Path,
        environment: &ParentEnv,
        timeout: Duration,
        output_limit: Option<usize>,
        binding: Option<RunBinding>,
        codex_auth: Option<CodexAuth>,
        extras: RunExtras,
        start: impl FnOnce(&mut Command) -> std::io::Result<Child>,
        processes: Option<Arc<CodexProcesses>>,
    ) -> Result<Arc<Self>, String> {
        let RunExtras {
            files,
            stdout_observer,
            output_sink,
            whole_stdout,
            sign_in,
        } = extras;
        // Armed first: every early return below removes the staged files too.
        let attachment_cleanup = RunConfigCleanup(files);
        #[cfg(test)]
        let environment = {
            super::test_support::check_path(&rendered.program)?;
            let mut final_environment = environment.clone();
            final_environment.extend(rendered.env.clone());
            &super::test_support::isolated_parent(&final_environment, cwd)?
        };
        let processes =
            processes.or_else(|| codex_auth.as_ref().and_then(|auth| auth.processes.clone()));
        // Hold through registration so shutdown cannot miss a just-spawned probe.
        let mut registration = processes.as_ref().map(|p| p.0.lock().unwrap());
        if registration.as_ref().is_some_and(|list| list.shutting_down) {
            return Err("External tools are shutting down.".into());
        }
        let home = codex_auth.as_ref().map(CodexAuth::prepare);
        let environment = home
            .as_ref()
            .map(|home| home.apply(environment))
            .unwrap_or_else(|| environment.clone());
        let mut auth_cleanup = CodexAuthCleanup(codex_auth);
        let config_cleanup = RunConfigCleanup(
            binding
                .as_ref()
                .map(|_| cwd.join("claude-mcp.json"))
                .into_iter()
                .collect(),
        );
        if rendered
            .program
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("cmd") || s.eq_ignore_ascii_case("bat"))
        {
            return Err("Batch shims cannot be run; resolve a native executable first.".into());
        }
        let mut command = Command::new(&rendered.program);
        command
            .args(&rendered.args)
            .current_dir(cwd)
            .env_clear()
            .envs(&environment)
            .envs(rendered.env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .without_console_window();
        // Apply AFTER WithoutConsoleWindow: Windows creation_flags replaces, rather than ORs.
        #[cfg(unix)]
        platform::configure_unix_child(&mut command);
        #[cfg(windows)]
        platform::current()?.configure_child(&mut command);
        // Contain the process before it can execute vendor code or create descendants.
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            use windows_sys::Win32::System::Threading::{
                CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, CREATE_SUSPENDED,
            };
            command.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW | CREATE_SUSPENDED);
        }
        let mut child =
            start(&mut command).map_err(|e| format!("Could not start external tool: {e}"))?;
        #[cfg(windows)]
        let job = match WindowsJob::attach(&child, sign_in) {
            Ok(job) => job,
            Err(error) => {
                platform::kill_process_tree(child.id());
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "Could not contain external tool in a Job Object: {error}"
                ));
            }
        };
        #[cfg(windows)]
        if let Err(error) = resume_windows_child(&child) {
            job.terminate();
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("Could not resume contained external tool: {error}"));
        }
        let shared = Arc::new(Shared {
            buffer: Mutex::new(Buffer {
                lines: VecDeque::new(),
                bytes: 0,
                next: 0,
                dropped: 0,
                status: RunStatus::Running,
                cancel: None,
                kill_now: false,
                polled_finished_at: None,
                finished_at: None,
                captured_bytes: 0,
                output_limit_exceeded: false,
                whole_stdout: Vec::new(),
            }),
            changed: Condvar::new(),
            output_limit,
            whole_stdout,
        });
        let started = Instant::now();
        let run = Arc::new(Self {
            pid: child.id(),
            cwd: cwd.to_owned(),
            started_at: chrono::Utc::now().to_rfc3339(),
            linux_sign_in: platform == ProbePlatform::Linux && sign_in,
            shared: shared.clone(),
        });
        if let Some(list) = registration.as_mut() {
            list.runs.retain(|run| run.status().is_running());
            list.runs.push(run.clone());
        }
        if let Some(reason) = home.and_then(|home| home.fallback_reason) {
            run.log_notice(&reason.to_string());
        }
        let stdout = reader(
            child.stdout.take().expect("piped stdout"),
            OutputStream::Stdout,
            shared.clone(),
            stdout_observer,
            output_sink.clone(),
        );
        let stderr = reader(
            child.stderr.take().expect("piped stderr"),
            OutputStream::Stderr,
            shared.clone(),
            None,
            output_sink,
        );
        let stdin = child.stdin.take().expect("piped stdin");
        // A separate writer lets the watchdog stop a child that never consumes stdin.
        let stop_input = Arc::new(AtomicBool::new(false));
        let writer = thread::spawn({
            let stop = stop_input.clone();
            move || write_input(stdin, rendered.stdin.as_deref().unwrap_or(""), &stop)
        });
        // Test seams: a test may hold this run's timeout until its child is ready, and observe the
        // configured timeout and terminal status of each run in its directory.
        #[cfg(test)]
        let test_cwd = cwd.to_owned();
        #[cfg(test)]
        let timeout_armed = {
            let cwd = test_cwd.clone();
            move || !super::test_support::timeouts_held(&cwd)
        };
        #[cfg(not(test))]
        let timeout_armed = || true;
        // A test may also hold the kill that follows an elapsed grace; the signal is still sent.
        #[cfg(test)]
        let grace_kill_armed = {
            let cwd = test_cwd.clone();
            move || !super::test_support::grace_kills_held(&cwd)
        };
        #[cfg(not(test))]
        let grace_kill_armed = || true;
        let signal_group = signals_process_group(platform, sign_in);
        thread::spawn(move || {
            let pid = child.id();
            let mut interrupt_at = None;
            let status = loop {
                let armed = timeout_armed();
                let (reason, kill_now) = {
                    let mut b = shared.buffer.lock().unwrap();
                    if b.cancel.is_none() && started.elapsed() >= timeout && armed {
                        b.cancel = Some(KillReason::Timeout);
                    }
                    (b.cancel, b.kill_now)
                };
                if reason.is_some() && interrupt_at.is_none() {
                    #[cfg(unix)]
                    // SAFETY: the child has not been reaped. Ordinary runs and macOS sign-ins own
                    // the group; a Linux sign-in signals only the login pid, never its browser.
                    unsafe {
                        if signal_group {
                            libc::killpg(pid as libc::pid_t, libc::SIGINT);
                        } else {
                            libc::kill(pid as libc::pid_t, libc::SIGINT);
                        }
                    }
                    interrupt_at = Some(Instant::now());
                }
                let grace = reason.map_or(INTERRUPT_GRACE, |reason| {
                    interrupt_grace(platform, sign_in, reason)
                });
                if kill_now
                    || interrupt_at.is_some_and(|at| at.elapsed() >= grace) && grace_kill_armed()
                {
                    // A Windows tree kill would also end the browser a sign-in opened.
                    if signal_group && (cfg!(unix) || !sign_in) {
                        platform::kill_process_tree(pid);
                    }
                    #[cfg(windows)]
                    job.terminate();
                    let _ = child.kill();
                }
                // Never reap a Unix leader before sweeping its process group: PID reuse would
                // make a later kill unsafe, and descendants can retain the stdout pipe forever.
                // A Linux sign-in instead reaps only its login pid and never sweeps the group.
                let ready = if signal_group {
                    match platform::sweep_exited_process_group(pid, false) {
                        Ok(ready) => ready,
                        Err(error) if error.kind() == std::io::ErrorKind::Unsupported => true,
                        Err(error) => {
                            platform::kill_process_tree(pid);
                            let _ = child.kill();
                            let _ = child.wait();
                            break RunStatus::Failed {
                                message: format!("Could not supervise external tool: {error}"),
                            };
                        }
                    }
                } else {
                    true
                };
                if ready {
                    match child.try_wait() {
                        Ok(Some(exit)) => {
                            #[cfg(windows)]
                            job.terminate();
                            if let Some(reason) = reason {
                                break RunStatus::Killed { reason };
                            }
                            #[cfg(unix)]
                            let signal = {
                                use std::os::unix::process::ExitStatusExt;
                                exit.signal()
                            };
                            #[cfg(not(unix))]
                            let signal = None;
                            break RunStatus::Exited {
                                code: exit.code(),
                                signal,
                                duration_ms: started.elapsed().as_millis() as u64,
                            };
                        }
                        Ok(None) => (),
                        Err(error) => {
                            if signal_group {
                                platform::kill_process_tree(pid);
                            }
                            let _ = child.kill();
                            if signal_group {
                                let _ = platform::sweep_exited_process_group(pid, true);
                            }
                            let _ = child.wait();
                            break RunStatus::Failed {
                                message: format!("Could not wait for external tool: {error}"),
                            };
                        }
                    }
                }
                let lock = shared.buffer.lock().unwrap();
                let _ = shared
                    .changed
                    .wait_timeout(lock, Duration::from_millis(20))
                    .unwrap();
            };
            #[cfg(windows)]
            drop(job);
            // The child (and its Windows Job Object) has exited; discard credentials now.
            drop(config_cleanup);
            drop(attachment_cleanup);
            // Bounded: see write_input.
            stop_input.store(true, Ordering::SeqCst);
            let _ = writer.join();
            join_readers(
                [stdout, stderr],
                sign_in.then_some(SIGN_IN_READER_WAIT),
                &shared,
            );
            // Includes exit, cancellation, timeout and app shutdown, plus every isolated probe.
            // Publish completion only after refreshed credentials have been reconciled.
            if let Some(reason) = auth_cleanup.finish() {
                shared.push(OutputStream::Stderr, reason.as_bytes(), false);
            }
            // Release before publishing completion, so the next turn can bind immediately.
            drop(binding);
            let mut b = shared.buffer.lock().unwrap();
            // A cancel arriving just as the child exits still owns the terminal result.
            b.status = b
                .cancel
                .map(|reason| RunStatus::Killed { reason })
                .unwrap_or(status);
            // Recorded before completion is published, so a caller that saw it finish can read it.
            #[cfg(test)]
            super::test_support::record_finished(&test_cwd, timeout, b.status.clone(), b.kill_now);
            b.finished_at = Some(Instant::now());
            shared.changed.notify_all();
        });
        drop(registration);
        Ok(run)
    }
    pub fn poll(&self, cursor: u64, max_lines: usize, wait_ms: u64) -> ExternalToolRunPoll {
        let max_lines = max_lines.clamp(1, 5000);
        let mut b = self.shared.buffer.lock().unwrap();
        if cursor >= b.next && b.status.is_running() {
            b = self
                .shared
                .changed
                .wait_timeout_while(b, poll_wait(wait_ms), |b| {
                    cursor >= b.next && b.status.is_running()
                })
                .unwrap()
                .0;
        }
        let lines: Vec<_> = b
            .lines
            .iter()
            .filter(|l| l.seq >= cursor)
            .take(max_lines)
            .cloned()
            .collect();
        let next_cursor = lines
            .last()
            .map(|l| l.seq + 1)
            .unwrap_or(cursor.min(b.next));
        if !b.status.is_running() {
            b.polled_finished_at.get_or_insert_with(Instant::now);
        }
        ExternalToolRunPoll {
            lines,
            next_cursor,
            dropped_lines: b.dropped,
            status: b.status.clone(),
        }
    }
    pub fn status(&self) -> RunStatus {
        self.shared.buffer.lock().unwrap().status.clone()
    }
    pub(super) fn output_limit_exceeded(&self) -> bool {
        self.shared.buffer.lock().unwrap().output_limit_exceeded
    }
    /// Hands over, once, the standard output a `RunExtras::whole_stdout` run read; the run keeps
    /// none of it. Empty when the output passed its limit.
    pub(super) fn take_whole_stdout(&self) -> Vec<u8> {
        std::mem::take(&mut self.shared.buffer.lock().unwrap().whole_stdout)
    }
    /// Drain a bounded probe/version run, including output buffered before exit.
    pub(super) fn capture_output(
        &self,
        cap: usize,
        cancelled: impl Fn() -> bool,
    ) -> Result<CapturedOutput, CaptureError> {
        let mut stdout = String::new();
        let mut stderr = String::new();
        let mut cursor = 0;
        loop {
            if cancelled() {
                self.cancel(KillReason::Cancelled);
                self.wait_finished(Duration::from_secs(3));
                return Err(CaptureError::Cancelled);
            }
            let poll = self.poll(cursor, 5000, 100);
            cursor = poll.next_cursor;
            let drained = poll.lines.is_empty();
            if self.output_limit_exceeded() || poll.dropped_lines > 0 {
                self.cancel(KillReason::Cancelled);
                self.wait_finished(Duration::from_secs(3));
                return Err(CaptureError::OutputLimit);
            }
            for line in poll.lines {
                if line.truncated || stdout.len() + stderr.len() + line.text.len() + 1 > cap {
                    self.cancel(KillReason::Cancelled);
                    self.wait_finished(Duration::from_secs(3));
                    return Err(CaptureError::OutputLimit);
                }
                let output = if line.stream == OutputStream::Stdout {
                    &mut stdout
                } else {
                    &mut stderr
                };
                output.push_str(&line.text);
                output.push('\n');
            }
            if !poll.status.is_running() && drained {
                return Ok(CapturedOutput {
                    stdout,
                    stderr,
                    status: poll.status,
                });
            }
        }
    }
    pub fn cancel(&self, reason: KillReason) {
        let mut b = self.shared.buffer.lock().unwrap();
        if b.status.is_running() && b.cancel.is_none() {
            b.cancel = Some(reason);
            self.shared.changed.notify_all();
        }
    }
    /// Gives a Linux wrapper time to forward SIGINT to its login; every other sign-in ends at once.
    pub(super) fn quit_sign_in(&self) {
        if self.linux_sign_in {
            let mut b = self.shared.buffer.lock().unwrap();
            if b.status.is_running() {
                // A quit also shortens a cancellation already in progress to the quit grace.
                b.cancel = Some(KillReason::AppExit);
                self.shared.changed.notify_all();
            }
        } else {
            self.kill_now(KillReason::AppExit);
        }
    }
    /// Ends a process that has nothing to save at once, also one already being stopped politely.
    pub(super) fn kill_now(&self, reason: KillReason) {
        let mut b = self.shared.buffer.lock().unwrap();
        if b.status.is_running() {
            b.cancel.get_or_insert(reason);
            b.kill_now = true;
            self.shared.changed.notify_all();
        }
    }
    pub fn wait_finished(&self, timeout: Duration) -> bool {
        let b = self.shared.buffer.lock().unwrap();
        !self
            .shared
            .changed
            .wait_timeout_while(b, timeout, |b| b.status.is_running())
            .unwrap()
            .0
            .status
            .is_running()
    }
    pub fn removable(&self) -> bool {
        let b = self.shared.buffer.lock().unwrap();
        retention_expired(b.finished_at, b.polled_finished_at, Instant::now())
    }
}

fn retention_expired(finished: Option<Instant>, polled: Option<Instant>, now: Instant) -> bool {
    finished.is_some_and(|at| now.duration_since(at) >= Duration::from_secs(10 * 60))
        || polled.is_some_and(|at| now.duration_since(at) >= Duration::from_secs(60))
}

/// Writes the prompt, then closes stdin. A child that exits early fails the write. On Unix the
/// write is non-blocking and gives up once the supervisor sets `stop` after the process group is
/// gone, so a reader that escaped the group cannot hold this thread. On Windows the Job Object is
/// terminated before `stop` is set, which closes every reader and fails a blocked write.
fn write_input(mut stdin: ChildStdin, text: &str, stop: &AtomicBool) {
    #[cfg(unix)]
    let fd = {
        use std::os::unix::io::AsRawFd;
        let fd = stdin.as_raw_fd();
        // SAFETY: fd is the open pipe end this thread owns; only its status flags change.
        unsafe {
            let flags = libc::fcntl(fd, libc::F_GETFL);
            if flags >= 0 {
                libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
            }
        }
        fd
    };
    let mut rest = text.as_bytes();
    while !rest.is_empty() && !stop.load(Ordering::SeqCst) {
        match stdin.write(rest) {
            Ok(0) => break,
            Ok(n) => rest = &rest[n..],
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => (),
            #[cfg(unix)]
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                let mut ready = libc::pollfd {
                    fd,
                    events: libc::POLLOUT,
                    revents: 0,
                };
                // SAFETY: one initialized pollfd for the descriptor this thread owns.
                unsafe {
                    libc::poll(&mut ready, 1, 50);
                }
            }
            Err(_) => break,
        }
    }
}

/// Waits until both streams have been read to their end. With a `limit`, readers that are not done
/// by then are left behind (see `RunExtras::sign_in`), and at once when the run is killed outright.
fn join_readers(readers: [thread::JoinHandle<()>; 2], limit: Option<Duration>, shared: &Shared) {
    if let Some(limit) = limit {
        let exited = Instant::now();
        while !readers.iter().all(|reader| reader.is_finished()) {
            if exited.elapsed() >= limit || shared.buffer.lock().unwrap().kill_now {
                return;
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
    for reader in readers {
        let _ = reader.join();
    }
}

fn observe(observer: &mut Option<StdoutObserver>, shared: &Shared, line: &[u8]) {
    if observer.as_mut().is_some_and(|observe| !observe(line)) {
        *observer = None;
        {
            let mut b = shared.buffer.lock().unwrap();
            if b.status.is_running() {
                b.cancel.get_or_insert(KillReason::Cancelled);
            }
        }
        shared.push(
            OutputStream::Stderr,
            b"ChemDraft could not record that this run saw attached files, so it was stopped.",
            false,
        );
    }
}

/// Reads a stream to its end into `Buffer::whole_stdout`. Past `cap` bytes it drops what it read,
/// marks the output limit and ends the run at once; closing the pipe also ends a program still
/// writing.
fn read_whole(mut input: impl Read, shared: &Shared, cap: usize) {
    let mut chunk = vec![0; 64 * 1024];
    loop {
        let n = match input.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => n,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        let mut b = shared.buffer.lock().unwrap();
        if b.whole_stdout.len() + n > cap {
            b.whole_stdout = Vec::new();
            b.output_limit_exceeded = true;
            if b.status.is_running() {
                b.cancel.get_or_insert(KillReason::Cancelled);
                b.kill_now = true;
            }
            shared.changed.notify_all();
            break;
        }
        b.whole_stdout.extend_from_slice(&chunk[..n]);
    }
}

fn reader(
    input: impl Read + Send + 'static,
    stream: OutputStream,
    shared: Arc<Shared>,
    mut observer: Option<StdoutObserver>,
    sink: Option<OutputSink>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        if let Some(cap) = shared
            .whole_stdout
            .filter(|_| stream == OutputStream::Stdout)
        {
            return read_whole(input, &shared, cap);
        }
        let emit = |line: &[u8], truncated: bool| match &sink {
            Some(sink) => sink(line),
            None => shared.push(stream, line, truncated),
        };
        let mut reader = BufReader::new(input);
        let mut line = Vec::new();
        let mut truncated = false;
        loop {
            let available = match reader.fill_buf() {
                Ok(buf) => buf,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            };
            if available.is_empty() {
                if !line.is_empty() || truncated {
                    observe(&mut observer, &shared, &line);
                    emit(&line, truncated);
                }
                break;
            }
            let end = available.iter().position(|b| *b == b'\n');
            let n = end.map(|n| n + 1).unwrap_or(available.len());
            if let Some(cap) = shared.output_limit {
                let mut b = shared.buffer.lock().unwrap();
                b.captured_bytes = b.captured_bytes.saturating_add(n);
                if b.captured_bytes > cap {
                    b.output_limit_exceeded = true;
                    b.cancel.get_or_insert(KillReason::Cancelled);
                    shared.changed.notify_all();
                    break;
                }
            }
            let content = if end.is_some() {
                &available[..n - 1]
            } else {
                &available[..n]
            };
            let keep = content.len().min(MAX_LINE_BYTES - line.len());
            line.extend_from_slice(&content[..keep]);
            truncated |= keep < content.len();
            reader.consume(n);
            if end.is_some() {
                if line.last() == Some(&b'\r') {
                    line.pop();
                }
                observe(&mut observer, &shared, &line);
                emit(&line, truncated);
                line.clear();
                truncated = false;
            }
        }
    })
}

#[cfg(windows)]
struct WindowsJob(windows_sys::Win32::Foundation::HANDLE);
#[cfg(windows)]
fn resume_windows_child(child: &std::process::Child) -> std::io::Result<()> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        System::{
            Diagnostics::ToolHelp::*,
            Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME},
        },
    };
    // SAFETY: the snapshot is an owned kernel handle; no pointers are passed to this call.
    let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
    if raw == INVALID_HANDLE_VALUE {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: ownership transfers exactly once to the RAII guard.
    let snapshot = unsafe { OwnedHandle::from_raw_handle(raw) };
    // SAFETY: THREADENTRY32 is a plain C structure; dwSize is set before the API reads it.
    let mut entry: THREADENTRY32 = unsafe { std::mem::zeroed() };
    entry.dwSize = std::mem::size_of_val(&entry) as u32;
    // SAFETY: valid snapshot and initialized writable structure.
    let mut found = unsafe { Thread32First(snapshot.as_raw_handle(), &mut entry) };
    while found != 0 {
        if entry.th32OwnerProcessID == child.id() {
            // The only thread belongs to our child, suspended since process creation.
            // SAFETY: requesting a noninheritable handle for an existing thread.
            let raw = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID) };
            if raw.is_null() {
                return Err(std::io::Error::last_os_error());
            }
            // SAFETY: transfer the newly owned handle exactly once.
            let thread = unsafe { OwnedHandle::from_raw_handle(raw) };
            // SAFETY: this thread belongs to our still-owned child and was created suspended.
            if unsafe { ResumeThread(thread.as_raw_handle()) } == u32::MAX {
                return Err(std::io::Error::last_os_error());
            }
            return Ok(());
        }
        // SAFETY: same live snapshot and writable structure as Thread32First.
        found = unsafe { Thread32Next(snapshot.as_raw_handle(), &mut entry) };
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::NotFound,
        "Suspended child thread was not found.",
    ))
}
#[cfg(windows)]
// SAFETY: the job handle is owned, used only by the supervisor, and closed exactly once.
unsafe impl Send for WindowsJob {}
#[cfg(windows)]
impl WindowsJob {
    fn attach(child: &std::process::Child, release_descendants: bool) -> std::io::Result<Self> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::*;
        // SAFETY: null attributes/name request an unnamed, noninheritable job.
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        let job = Self(handle);
        // SAFETY: JOBOBJECT_EXTENDED_LIMIT_INFORMATION permits zero initialization.
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            | if release_descendants {
                JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK
            } else {
                0
            };
        // SAFETY: correct structure size and valid job/process handles, owned for this call.
        if unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&info) as u32,
            )
        } == 0
            || unsafe { AssignProcessToJobObject(handle, child.as_raw_handle()) } == 0
        {
            return Err(std::io::Error::last_os_error());
        }
        Ok(job)
    }
    fn terminate(&self) {
        // SAFETY: self owns a valid job handle.
        unsafe {
            windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0, 1);
        }
    }
}
#[cfg(windows)]
impl Drop for WindowsJob {
    fn drop(&mut self) {
        // SAFETY: this is the single owned reference to the handle.
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

#[cfg(test)]
mod retention_tests {
    use super::*;

    #[test]
    fn only_linux_sign_ins_leave_the_process_group_unsignalled() {
        for platform in [ProbePlatform::MacOS, ProbePlatform::Windows] {
            assert!(signals_process_group(platform, false));
            assert!(signals_process_group(platform, true));
        }
        assert!(signals_process_group(ProbePlatform::Linux, false));
        assert!(!signals_process_group(ProbePlatform::Linux, true));
    }

    #[test]
    fn only_linux_session_end_skips_the_ordinary_quit_grace() {
        assert_eq!(
            app_exit_stop(false),
            AppExitStop::InterruptThenKill,
            "an ordinary quit keeps its two seconds"
        );
        assert_eq!(app_exit_stop(true), AppExitStop::KillNow);
    }

    #[test]
    fn only_a_linux_sign_in_quit_has_a_half_second_forwarding_grace() {
        for platform in [ProbePlatform::MacOS, ProbePlatform::Windows] {
            for sign_in in [false, true] {
                assert_eq!(
                    interrupt_grace(platform, sign_in, KillReason::AppExit),
                    INTERRUPT_GRACE
                );
            }
        }
        assert_eq!(
            interrupt_grace(ProbePlatform::Linux, false, KillReason::AppExit),
            INTERRUPT_GRACE
        );
        assert_eq!(
            interrupt_grace(ProbePlatform::Linux, true, KillReason::AppExit),
            Duration::from_millis(500)
        );
        assert_eq!(
            interrupt_grace(ProbePlatform::Linux, true, KillReason::Cancelled),
            INTERRUPT_GRACE
        );
    }

    #[test]
    fn long_poll_wait_is_capped_at_one_second() {
        assert_eq!(poll_wait(600_000), Duration::from_secs(1));
        assert_eq!(poll_wait(u64::MAX), Duration::from_secs(1));
        assert_eq!(poll_wait(1001), Duration::from_secs(1));
        assert_eq!(poll_wait(1000), Duration::from_secs(1));
        assert_eq!(poll_wait(999), Duration::from_millis(999));
        assert_eq!(poll_wait(250), Duration::from_millis(250));
        assert_eq!(poll_wait(0), Duration::ZERO);
    }

    #[test]
    fn finished_runs_expire_even_without_a_poll() {
        let at = Instant::now();
        assert!(!retention_expired(
            None,
            None,
            at + Duration::from_secs(1000)
        ));
        assert!(!retention_expired(
            Some(at),
            None,
            at + Duration::from_secs(599)
        ));
        assert!(retention_expired(
            Some(at),
            None,
            at + Duration::from_secs(600)
        ));
        let polled = at + Duration::from_secs(10);
        assert!(!retention_expired(
            Some(at),
            Some(polled),
            at + Duration::from_secs(69)
        ));
        assert!(retention_expired(
            Some(at),
            Some(polled),
            at + Duration::from_secs(70)
        ));
    }
}
