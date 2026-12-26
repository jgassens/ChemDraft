//! Per-executable Codex feature discovery, shared by status and run creation.
use super::{
    catalog::RenderedRun,
    codex_auth::CodexAuth,
    env::{self, ParentEnv},
    probe::{CatalogFailure, ProbePlatform},
    run::{CaptureError, RunStatus, ToolRun},
};
use std::{
    collections::{BTreeSet, HashMap},
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant, SystemTime},
};

const CODEX_FEATURE_TIMEOUT: Duration = Duration::from_secs(15);
const CODEX_FEATURE_RUN_WAIT: Duration = Duration::from_secs(20);
const CODEX_FEATURE_OUTPUT_CAP: usize = 64 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
struct ProgramFile {
    size: u64,
    modified: SystemTime,
}

#[derive(Clone)]
enum FeatureProbeState {
    Running(Arc<ToolRun>),
    /// `None` means this program has no usable `features list` command. A successful command whose
    /// output has no feature rows is a failed read instead, so a refresh may try it again.
    Ready(Option<BTreeSet<String>>),
    Failed,
}

#[derive(Clone)]
struct FeatureProbeEntry {
    number: u64,
    file: ProgramFile,
    managed: bool,
    state: FeatureProbeState,
}

#[derive(Default)]
struct FeatureProbeInner {
    entries: Mutex<FeatureEntries>,
    changed: Condvar,
    #[cfg(test)]
    timeout: Mutex<Option<Duration>>,
}

#[derive(Default)]
struct FeatureEntries {
    begun: u64,
    programs: HashMap<PathBuf, FeatureProbeEntry>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct FeatureAnswer {
    pub features: Option<BTreeSet<String>>,
    pub pending: bool,
}

/// An answered list lives until the executable's size or modification time changes. Concurrent
/// statuses and runs share one in-flight process; failures are retried only by an explicit refresh.
#[derive(Clone, Default)]
pub struct FeatureCatalogCache {
    inner: Arc<FeatureProbeInner>,
}

impl FeatureCatalogCache {
    fn timeout(&self) -> Duration {
        #[cfg(test)]
        if let Some(timeout) = *self.inner.timeout.lock().unwrap() {
            return timeout;
        }
        super::run::supervision_limit(CODEX_FEATURE_TIMEOUT)
    }

    fn run_wait() -> Duration {
        super::run::supervision_limit(CODEX_FEATURE_RUN_WAIT)
    }

    #[cfg(test)]
    pub(super) fn set_timeout(&self, timeout: Duration) {
        *self.inner.timeout.lock().unwrap() = Some(timeout);
    }

    #[cfg(test)]
    pub(super) fn len(&self) -> usize {
        self.inner.entries.lock().unwrap().programs.len()
    }

    pub(super) fn for_run(
        &self,
        program: &Path,
        parent: &ParentEnv,
        run_dir: &Path,
        managed: bool,
        codex_auth: Option<&CodexAuth>,
    ) -> FeatureAnswer {
        self.codex_features(
            program,
            parent,
            run_dir,
            managed,
            codex_auth,
            false,
            Self::run_wait(),
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn codex_features(
        &self,
        program: &Path,
        parent: &ParentEnv,
        run_dir: &Path,
        managed: bool,
        codex_auth: Option<&CodexAuth>,
        refresh: bool,
        wait: Duration,
    ) -> FeatureAnswer {
        let Some(file) = std::fs::metadata(program).ok().and_then(|metadata| {
            Some(ProgramFile {
                size: metadata.len(),
                modified: metadata.modified().ok()?,
            })
        }) else {
            return FeatureAnswer::default();
        };
        let mut entries = self.inner.entries.lock().unwrap();
        let start = match entries.programs.get(program) {
            Some(entry) if entry.file == file => match &entry.state {
                FeatureProbeState::Ready(features) => {
                    return FeatureAnswer {
                        features: features.clone(),
                        pending: false,
                    }
                }
                FeatureProbeState::Failed => refresh,
                FeatureProbeState::Running(_) => false,
            },
            _ => true,
        };
        if start {
            entries.begun += 1;
            let number = entries.begun;
            // Started under the lock, so install, removal and shutdown see every begun probe.
            let state = match start_features(
                program,
                parent,
                run_dir,
                managed,
                codex_auth,
                self.timeout(),
            ) {
                Ok(run) => {
                    let inner = self.inner.clone();
                    let (program, probe) = (program.to_owned(), run.clone());
                    thread::spawn(move || {
                        let outcome = finish_features(&probe);
                        drop(probe);
                        let mut entries = inner.entries.lock().unwrap();
                        if let Some(entry) = entries
                            .programs
                            .get_mut(&program)
                            .filter(|entry| entry.number == number)
                        {
                            entry.state = match outcome {
                                Ok(features) => FeatureProbeState::Ready(features),
                                Err(_) => FeatureProbeState::Failed,
                            };
                        }
                        drop(entries);
                        inner.changed.notify_all();
                    });
                    FeatureProbeState::Running(run)
                }
                Err(_) => FeatureProbeState::Failed,
            };
            entries.programs.insert(
                program.to_owned(),
                FeatureProbeEntry {
                    number,
                    file: file.clone(),
                    managed,
                    state,
                },
            );
        }

        let deadline = Instant::now() + wait;
        loop {
            let Some(entry) = entries.programs.get(program).filter(|e| e.file == file) else {
                return FeatureAnswer {
                    features: None,
                    pending: true,
                };
            };
            match &entry.state {
                FeatureProbeState::Ready(features) => {
                    return FeatureAnswer {
                        features: features.clone(),
                        pending: false,
                    }
                }
                FeatureProbeState::Failed => return FeatureAnswer::default(),
                FeatureProbeState::Running(_) => {
                    let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                        return FeatureAnswer {
                            features: None,
                            pending: true,
                        };
                    };
                    entries = self
                        .inner
                        .changed
                        .wait_timeout(entries, remaining)
                        .unwrap()
                        .0;
                }
            }
        }
    }

    /// Ends managed-copy reads before install, update or removal replaces the executable.
    pub(super) fn stop_managed(&self) -> Result<(), String> {
        let runs = {
            let mut entries = self.inner.entries.lock().unwrap();
            let mut runs = Vec::new();
            entries.programs.retain(|_, entry| match &entry.state {
                FeatureProbeState::Running(run) if entry.managed => {
                    runs.push(run.clone());
                    false
                }
                _ => true,
            });
            runs
        };
        self.inner.changed.notify_all();
        for run in &runs {
            run.kill_now(super::run::KillReason::Cancelled);
        }
        for run in runs {
            if !run.wait_finished(super::run::supervision_limit(Duration::from_secs(5))) {
                return Err("Codex's feature list did not stop; try again.".into());
            }
        }
        Ok(())
    }
}

pub(super) fn start_features(
    program: &Path,
    parent: &ParentEnv,
    run_dir: &Path,
    managed: bool,
    codex_auth: Option<&CodexAuth>,
    timeout: Duration,
) -> Result<Arc<ToolRun>, CatalogFailure> {
    let environment = env::child_env(ProbePlatform::current(), parent, program, run_dir, managed);
    ToolRun::spawn_with_auth(
        RenderedRun {
            program: program.to_owned(),
            args: ["features", "list"].map(String::from).to_vec(),
            env: Vec::new(),
            stdin: None,
        },
        run_dir,
        &environment,
        timeout,
        Some(CODEX_FEATURE_OUTPUT_CAP),
        codex_auth.cloned(),
        None,
    )
    .map_err(|_| CatalogFailure::Start)
}

pub(super) fn finish_features(run: &ToolRun) -> Result<Option<BTreeSet<String>>, CatalogFailure> {
    let output = run
        .capture_output(CODEX_FEATURE_OUTPUT_CAP, || false)
        .map_err(|error| match error {
            CaptureError::OutputLimit => CatalogFailure::OutputLimit,
            CaptureError::Cancelled => CatalogFailure::Stopped,
        })?;
    match output.status {
        RunStatus::Exited { code: Some(0), .. } => parse_codex_features(&output.stdout)
            .map(Some)
            .ok_or(CatalogFailure::Unreadable),
        RunStatus::Exited { .. } => Ok(None),
        RunStatus::Killed { .. } => Err(CatalogFailure::Stopped),
        RunStatus::Failed { .. } => Err(CatalogFailure::Start),
        RunStatus::Running => unreachable!("capture_output drains a finished run"),
    }
}

/// Reads feature rows while ignoring headings and other human-readable output. Stages may contain
/// spaces, so the default is the final field and the stage is everything between it and the name.
pub(super) fn parse_codex_features(stdout: &str) -> Option<BTreeSet<String>> {
    let features: BTreeSet<String> = stdout
        .lines()
        .filter_map(|line| {
            let fields: Vec<_> = line.split_whitespace().collect();
            let (name, default) = (fields.first()?, fields.last()?);
            if fields.len() < 3
                || !matches!(default, &"true" | &"false")
                || !matches!(
                    fields[1..fields.len() - 1].join(" ").as_str(),
                    "stable" | "experimental" | "under development" | "removed"
                )
                || name.is_empty()
                || !name
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
            {
                return None;
            }
            Some((*name).to_owned())
        })
        .collect();
    (!features.is_empty()).then_some(features)
}
