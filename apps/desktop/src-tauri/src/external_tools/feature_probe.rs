//! Per-executable Codex feature discovery, shared by status and run creation.
use super::{
    catalog::RenderedRun,
    codex_auth::CodexAuth,
    env::{self, ParentEnv},
    pins,
    probe::{CatalogFailure, ProbePlatform},
    program_cache::{self, ProgramCache, ProgramFile, ReadBlock},
    run::{CaptureError, RunStatus, ToolRun},
};
#[cfg(test)]
use std::sync::Mutex;
use std::{collections::BTreeSet, path::Path, sync::Arc, time::Duration};

/// How long one read of the list may take before it is ended. Longer than a run waits for it: on a
/// slow computer a run gives up first, the read goes on, and a later request uses its list.
pub(super) const CODEX_FEATURE_TIMEOUT: Duration = Duration::from_secs(90);
/// How long a run waits for the list before it is refused with [`FEATURES_STARTING`].
pub(super) const CODEX_FEATURE_RUN_WAIT: Duration = Duration::from_secs(20);
const CODEX_FEATURE_OUTPUT_CAP: usize = 64 * 1024;

/// The refusal of a run whose Codex is not the pinned version and whose feature list could not be
/// read. The next request reads the list again.
pub(super) const FEATURES_UNREADABLE: &str =
    "ChemDraft couldn't read this Codex's features, so it did not start it. Send the request again.";
/// The refusal of a run whose Codex is not the pinned version and whose feature list is still being
/// read after the run's wait. The read goes on, and the next request joins it or uses its list.
pub(super) const FEATURES_STARTING: &str =
    "Codex is still starting up, so ChemDraft did not start it yet. Send the request again in a moment.";
/// The refusal of a run whose Codex file changed after its feature list was read.
pub(super) const FEATURES_FILE_CHANGED: &str =
    "Codex changed while ChemDraft was reading its features, so it did not start it. Send the request again.";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct FeatureAnswer {
    pub features: Option<BTreeSet<String>>,
    pub pending: bool,
    /// The program file whose list this is: a run starts only that file.
    pub file: Option<ProgramFile>,
}

/// An answered list lives until the executable's size or modification time changes. Concurrent
/// statuses and runs share one in-flight process. Every supported Codex (0.162.1 on) has
/// `features list`, so every answer is a list; anything else is a failed read, which is read again
/// by the next run, by a status refresh, or when the file changes ([`ProgramCache`]).
#[derive(Clone, Default)]
pub struct FeatureCatalogCache {
    cache: ProgramCache<BTreeSet<String>>,
    /// A test's replacement for the read's limit and the run's wait.
    #[cfg(test)]
    limits: Arc<Mutex<Option<(Duration, Duration)>>>,
}

impl FeatureCatalogCache {
    /// Replaces the read's limit and the run's wait, so that a test never waits for a real one.
    #[cfg(test)]
    pub(super) fn set_limits(&self, read: Duration, run_wait: Duration) {
        *self.limits.lock().unwrap() = Some((read, run_wait));
    }

    /// The read's limit and the run's wait. Tests get the one-minute hang guard
    /// (`run::supervision_limit`) unless they set their own.
    fn limits(&self) -> (Duration, Duration) {
        #[cfg(test)]
        if let Some(limits) = *self.limits.lock().unwrap() {
            return limits;
        }
        (
            super::run::supervision_limit(CODEX_FEATURE_TIMEOUT),
            super::run::supervision_limit(CODEX_FEATURE_RUN_WAIT),
        )
    }

    #[cfg(test)]
    pub(super) fn len(&self) -> usize {
        self.cache.len()
    }

    /// The list for a run: a failed read is tried again, and the wait is long, as a run cannot
    /// start without it. Called before the run takes the mutation lock.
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
            true,
            self.limits().1,
        )
    }

    /// Keeps the list `answered_by` gives as that of `program`, for a test whose program cannot
    /// itself be started (a shim refused at spawn) but must get past the feature list.
    #[cfg(test)]
    pub(super) fn read_as(
        &self,
        program: &Path,
        answered_by: &Path,
        run_dir: &Path,
    ) -> FeatureAnswer {
        let answer = self.cache.read(
            program,
            false,
            true,
            super::run::supervision_limit(Duration::ZERO),
            || {
                start_features(
                    answered_by,
                    &Default::default(),
                    run_dir,
                    false,
                    None,
                    self.limits().0,
                )
            },
            finish_features,
        );
        FeatureAnswer {
            features: answer.value,
            pending: answer.pending,
            file: answer.file,
        }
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
        let timeout = self.limits().0;
        let answer = self.cache.read(
            program,
            managed,
            refresh,
            wait,
            || start_features(program, parent, run_dir, managed, codex_auth, timeout),
            finish_features,
        );
        FeatureAnswer {
            features: answer.value,
            pending: answer.pending,
            file: answer.file,
        }
    }

    pub(super) fn block_managed(&self) -> (ReadBlock, Vec<Arc<ToolRun>>) {
        self.cache.block_managed()
    }
}

/// The features a run disables: those this Codex lists, or, only when its list could not be read
/// and the Codex that runs is the pinned version (`version`, read again from that very file by
/// [`fallback_version`]), the pinned list (`None`). Any other Codex is refused: the pinned list
/// lacks its newer names. A list still being read refuses with its own sentence.
pub(super) fn run_features(
    answer: &FeatureAnswer,
    version: Option<&str>,
) -> Result<Option<BTreeSet<String>>, &'static str> {
    match &answer.features {
        Some(features) => Ok(Some(features.clone())),
        None if version == Some(pins::CODEX_VERSION) => Ok(None),
        None if answer.pending => Err(FEATURES_STARTING),
        None => Err(FEATURES_UNREADABLE),
    }
}

/// In the fallback case only (no list, and a status that says the pinned version, which can be
/// 30 s old and is not tied to the file), the version of `program` read again by `read_version`.
/// `None` unless the file is the one whose list was asked for before and after that read.
pub(super) fn fallback_version(
    answer: &FeatureAnswer,
    status_version: Option<&str>,
    program: &Path,
    read_version: impl FnOnce() -> Result<String, String>,
) -> Option<String> {
    if answer.features.is_some() || status_version != Some(pins::CODEX_VERSION) {
        return None;
    }
    let file = ProgramFile::of(program).filter(|file| Some(file) == answer.file.as_ref())?;
    let version = read_version().ok()?;
    (ProgramFile::of(program) == Some(file)).then_some(version)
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

/// Reads a finished `features list`. Only a clean exit with at least one feature row is an answer.
pub(super) fn finish_features(run: &ToolRun) -> Result<BTreeSet<String>, CatalogFailure> {
    let output = run
        .capture_output(CODEX_FEATURE_OUTPUT_CAP, || false)
        .map_err(|error| match error {
            CaptureError::OutputLimit => CatalogFailure::OutputLimit,
            CaptureError::Cancelled => CatalogFailure::Stopped,
        })?;
    match output.status {
        RunStatus::Exited { code: Some(0), .. } => {
            parse_codex_features(&output.stdout).ok_or(CatalogFailure::Unreadable)
        }
        RunStatus::Exited { code, signal, .. }
            if program_cache::crashed(code, signal, ProbePlatform::current()) =>
        {
            Err(CatalogFailure::Crashed)
        }
        RunStatus::Exited { .. } => Err(CatalogFailure::Unreadable),
        RunStatus::Killed { .. } => Err(CatalogFailure::Stopped),
        RunStatus::Failed { .. } => Err(CatalogFailure::Start),
        // Never expected after `capture_output`; a failed read, so the entry is never left reading.
        RunStatus::Running => Err(CatalogFailure::Unreadable),
    }
}

/// The feature rows of `codex features list`: a name, a stage and the default. Any row whose first
/// field is a feature name and whose last is `true` or `false` counts, whatever stage stands
/// between (`stable`, `under development`, `deprecated`, or one a later Codex adds); headings and
/// other human-readable lines are skipped. The one parser of this output, the real-Codex checks
/// included.
pub(super) fn parse_codex_feature_rows(stdout: &str) -> Vec<(&str, bool)> {
    stdout
        .lines()
        .filter_map(|line| {
            let fields: Vec<_> = line.split_whitespace().collect();
            if fields.len() < 3 {
                return None;
            }
            let (name, default) = (fields[0], fields[fields.len() - 1]);
            let enabled = match default {
                "true" => true,
                "false" => false,
                _ => return None,
            };
            name.bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
                .then_some((name, enabled))
        })
        .collect()
}

/// The names this Codex lists, or `None` when it lists none (a failed read).
pub(super) fn parse_codex_features(stdout: &str) -> Option<BTreeSet<String>> {
    let features: BTreeSet<String> = parse_codex_feature_rows(stdout)
        .into_iter()
        .map(|(name, _)| name.to_owned())
        .collect();
    (!features.is_empty()).then_some(features)
}
