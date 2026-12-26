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
use std::{collections::BTreeSet, path::Path, sync::Arc, time::Duration};

const CODEX_FEATURE_TIMEOUT: Duration = Duration::from_secs(15);
const CODEX_FEATURE_RUN_WAIT: Duration = Duration::from_secs(20);
const CODEX_FEATURE_OUTPUT_CAP: usize = 64 * 1024;

/// The refusal of a run whose Codex is not the pinned version and whose feature list could not be
/// read. The next request reads the list again.
pub(super) const FEATURES_UNREADABLE: &str =
    "ChemDraft couldn't read this Codex's features, so it did not start it. Send the request again.";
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
}

impl FeatureCatalogCache {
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
            super::run::supervision_limit(CODEX_FEATURE_RUN_WAIT),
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
        let answer = self.cache.read(
            program,
            managed,
            refresh,
            wait,
            || {
                start_features(
                    program,
                    parent,
                    run_dir,
                    managed,
                    codex_auth,
                    super::run::supervision_limit(CODEX_FEATURE_TIMEOUT),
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

    pub(super) fn block_managed(&self) -> (ReadBlock, Vec<Arc<ToolRun>>) {
        self.cache.block_managed()
    }
}

/// The features a run disables: those this Codex lists, or, only when its list could not be read
/// and the Codex that runs is the pinned version (`version`, as the status knows it), the pinned
/// list (`None`). Any other Codex is refused: the pinned list lacks its newer names.
pub(super) fn run_features(
    answer: &FeatureAnswer,
    version: Option<&str>,
) -> Result<Option<BTreeSet<String>>, &'static str> {
    match &answer.features {
        Some(features) => Ok(Some(features.clone())),
        None if version == Some(pins::CODEX_VERSION) => Ok(None),
        None => Err(FEATURES_UNREADABLE),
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
        RunStatus::Running => unreachable!("capture_output drains a finished run"),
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
