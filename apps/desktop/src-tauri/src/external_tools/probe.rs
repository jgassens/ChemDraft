//! Platform-parameterized discovery and bounded CLI probes. Batch shims are never executable.
use super::{
    catalog::{parse_codex_models, AuthStatus, RenderedRun, ToolId, ToolModel, ToolSpec},
    codex_auth::CodexAuth,
    env::{self, ParentEnv},
    pins::ToolPlatform,
    run::{CaptureError, CodexProcesses, RunStatus, ToolRun},
};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant, SystemTime},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProbePlatform {
    MacOS,
    Windows,
    Linux,
}
impl ProbePlatform {
    pub fn current() -> Self {
        match std::env::consts::OS {
            "macos" => Self::MacOS,
            "windows" => Self::Windows,
            "linux" => Self::Linux,
            _ => Self::MacOS,
        }
    }
    pub fn from_tool_platform(platform: ToolPlatform) -> Self {
        match platform {
            ToolPlatform::DarwinArm64 | ToolPlatform::DarwinX64 => Self::MacOS,
            ToolPlatform::WindowsX64 => Self::Windows,
            ToolPlatform::LinuxX64 => Self::Linux,
        }
    }
    pub fn uses_login_shell_path(self) -> bool {
        match self {
            Self::MacOS | Self::Linux => true,
            Self::Windows => false,
        }
    }
}
fn join(platform: ProbePlatform, base: &str, child: &str) -> PathBuf {
    match platform {
        ProbePlatform::MacOS | ProbePlatform::Linux => Path::new(base).join(child),
        ProbePlatform::Windows => PathBuf::from(format!(
            "{}\\{}",
            base.trim_end_matches(['\\', '/']),
            child.replace('/', "\\")
        )),
    }
}
pub fn candidate_dirs(
    platform: ProbePlatform,
    home: &Path,
    parent: &ParentEnv,
    login_path: Option<&str>,
) -> Vec<PathBuf> {
    let home = home.to_string_lossy();
    let mut dirs = match platform {
        ProbePlatform::MacOS => vec![
            join(platform, &home, ".local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
            join(platform, &home, ".codex/bin"),
            join(platform, &home, ".npm-global/bin"),
        ],
        ProbePlatform::Linux => vec![
            join(platform, &home, ".local/bin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/usr/bin"),
            join(platform, &home, ".codex/bin"),
            join(platform, &home, ".npm-global/bin"),
        ],
        ProbePlatform::Windows => {
            let home = env::get(parent, "USERPROFILE").unwrap_or(&home);
            let mut dirs = vec![join(platform, home, ".local/bin")];
            for (key, suffix) in [
                ("LOCALAPPDATA", "Microsoft/WinGet/Links"),
                ("APPDATA", "npm"),
                ("ProgramFiles", "nodejs"),
            ] {
                if let Some(base) = env::get(parent, key) {
                    dirs.push(join(platform, base, suffix));
                }
            }
            dirs
        }
    };
    let tails: Vec<Option<&str>> = match platform {
        ProbePlatform::MacOS => vec![login_path],
        ProbePlatform::Linux => vec![env::get(parent, "PATH"), login_path],
        ProbePlatform::Windows => vec![env::get(parent, "PATH")],
    };
    for tail in tails.iter().flatten() {
        for dir in tail.split(if platform == ProbePlatform::Windows {
            ';'
        } else {
            ':'
        }) {
            // Empty entries mean current directory in PATH: never search them.
            let dir = dir.trim_matches('"');
            if !dir.is_empty() {
                let path = PathBuf::from(dir);
                if !dirs.contains(&path) {
                    dirs.push(path);
                }
            }
        }
    }
    if let Some(appdir) = env::appimage_dir(platform, parent) {
        dirs.retain(|path| !env::is_appimage_path(path, &appdir));
    }
    dirs
}
pub fn candidate_paths(
    tool: ToolId,
    platform: ProbePlatform,
    home: &Path,
    parent: &ParentEnv,
    login_path: Option<&str>,
) -> Vec<PathBuf> {
    let mut result = Vec::new();
    for dir in candidate_dirs(platform, home, parent, login_path) {
        match platform {
            ProbePlatform::MacOS | ProbePlatform::Linux => {
                result.push(dir.join(tool.as_str()));
            }
            ProbePlatform::Windows => {
                let mut extensions = vec![".exe".to_owned()];
                for ext in env::get(parent, "PATHEXT")
                    .unwrap_or(".EXE;.COM;.CMD;.BAT")
                    .split(';')
                {
                    let ext = ext.to_ascii_lowercase();
                    if [".exe", ".com", ".cmd", ".bat"].contains(&ext.as_str())
                        && !extensions.contains(&ext)
                    {
                        extensions.push(ext);
                    }
                }
                for ext in extensions {
                    result.push(join(
                        platform,
                        &dir.to_string_lossy(),
                        &format!("{}{ext}", tool.as_str()),
                    ));
                }
            }
        }
    }
    result
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Candidate {
    Runnable(PathBuf),
    ShimNeedsResolution(PathBuf),
    Missing,
}
pub fn resolve_candidates(paths: &[PathBuf], exists: impl Fn(&Path) -> bool) -> Candidate {
    let mut shim = None;
    for path in paths {
        if !exists(path) {
            continue;
        }
        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
        if ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat") {
            if shim.is_none() {
                shim = Some(path.clone());
            }
            continue;
        }
        return Candidate::Runnable(path.clone());
    }
    shim.map(Candidate::ShimNeedsResolution)
        .unwrap_or(Candidate::Missing)
}
pub const PATH_MARKER: &str = "__CHEMDRAFT_PATH__";
pub fn parse_login_shell_path(output: &str) -> Result<String, String> {
    let path = output
        .lines()
        .find_map(|line| line.strip_prefix(PATH_MARKER))
        .ok_or("Login shell did not print the PATH marker.")?;
    if path.is_empty() {
        return Err("Login shell printed an empty PATH.".into());
    }
    Ok(path.to_owned())
}
#[derive(Default)]
pub struct LoginShellPath {
    captured: Mutex<Option<Result<String, String>>>,
}
impl LoginShellPath {
    pub(super) fn capture(
        &self,
        shell: &Path,
        parent: &ParentEnv,
        run_dir: &Path,
        processes: Option<&Arc<CodexProcesses>>,
    ) -> Result<String, String> {
        let mut captured = self.captured.lock().unwrap();
        if let Some(value) = captured.as_ref() {
            return value.clone();
        }
        let result = execute_tracked(
            shell,
            &["-l", "-c", "printf '\\n__CHEMDRAFT_PATH__%s\\n' \"$PATH\""],
            parent,
            run_dir,
            false,
            super::run::supervision_limit(Duration::from_secs(5)),
            64 * 1024,
            processes,
        )
        .and_then(|output| parse_login_shell_path(&output.stdout));
        *captured = Some(result.clone());
        result
    }
}
#[derive(Debug, Clone)]
pub struct ProbeResult {
    pub path: PathBuf,
    pub version: String,
    pub auth: AuthStatus,
    pub probed_at: String,
}
#[derive(Default)]
pub struct ProbeCache {
    entries: Mutex<ProbeEntries>,
    pub login_path: LoginShellPath,
    pub models: ModelCatalogCache,
}

pub(super) const CODEX_MODEL_FIRST_WAIT: Duration = Duration::from_secs(2);
const CODEX_MODEL_TIMEOUT: Duration = Duration::from_secs(10);
const CODEX_MODEL_OUTPUT_CAP: usize = 8 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
struct ModelFile {
    size: u64,
    modified: SystemTime,
}
#[derive(Clone)]
enum ModelProbeState {
    Running,
    Ready(Option<Vec<ToolModel>>),
}
#[derive(Clone)]
struct ModelProbeEntry {
    file: ModelFile,
    state: ModelProbeState,
}
#[derive(Default)]
struct ModelCatalogInner {
    entries: Mutex<std::collections::HashMap<PathBuf, ModelProbeEntry>>,
    changed: Condvar,
}
/// Unlike the short health-probe cache, a completed catalog lives until the executable changes.
#[derive(Clone, Default)]
pub struct ModelCatalogCache {
    inner: Arc<ModelCatalogInner>,
}
impl ModelCatalogCache {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn codex_models(
        &self,
        program: &Path,
        parent: &ParentEnv,
        run_dir: &Path,
        managed: bool,
        codex_auth: Option<&CodexAuth>,
        wait: Duration,
    ) -> Option<Vec<ToolModel>> {
        let metadata = std::fs::metadata(program).ok()?;
        let file = ModelFile {
            size: metadata.len(),
            modified: metadata.modified().ok()?,
        };
        let spawn = {
            let mut entries = self.inner.entries.lock().unwrap();
            match entries.get(program) {
                Some(entry) if entry.file == file => match &entry.state {
                    ModelProbeState::Ready(models) => return models.clone(),
                    ModelProbeState::Running => false,
                },
                _ => {
                    entries.insert(
                        program.to_owned(),
                        ModelProbeEntry {
                            file: file.clone(),
                            state: ModelProbeState::Running,
                        },
                    );
                    true
                }
            }
        };
        if spawn {
            let inner = self.inner.clone();
            let program = program.to_owned();
            let parent = parent.clone();
            let run_dir = run_dir.to_owned();
            let codex_auth = codex_auth.cloned();
            let completion_file = file.clone();
            thread::spawn(move || {
                // The catalog can contain long instructions. It is parsed here and never logged or
                // returned; only the small, filtered id/label list crosses the status boundary.
                let models = execute_in_home(
                    &program,
                    &["debug", "models", "--bundled"],
                    (&parent, codex_auth.as_ref()),
                    &run_dir,
                    managed,
                    super::run::supervision_limit(CODEX_MODEL_TIMEOUT),
                    CODEX_MODEL_OUTPUT_CAP,
                )
                .ok()
                .filter(|output| output.code == Some(0))
                .and_then(|output| parse_codex_models(&output.stdout));
                let mut entries = inner.entries.lock().unwrap();
                if entries.get(&program).is_some_and(|entry| {
                    entry.file == completion_file && matches!(entry.state, ModelProbeState::Running)
                }) {
                    entries.insert(
                        program,
                        ModelProbeEntry {
                            file: completion_file,
                            state: ModelProbeState::Ready(models),
                        },
                    );
                }
                drop(entries);
                inner.changed.notify_all();
            });
        }

        let deadline = Instant::now() + wait;
        let mut entries = self.inner.entries.lock().unwrap();
        loop {
            let entry = entries.get(program)?;
            if entry.file != file {
                return None;
            }
            match &entry.state {
                ModelProbeState::Ready(models) => return models.clone(),
                ModelProbeState::Running => {
                    let remaining = deadline.checked_duration_since(Instant::now())?;
                    let (next, timeout) =
                        self.inner.changed.wait_timeout(entries, remaining).unwrap();
                    entries = next;
                    if timeout.timed_out() {
                        return None;
                    }
                }
            }
        }
    }
}

/// Probes are numbered as they begin, so one that began earlier never replaces a later one,
/// whichever finishes last.
#[derive(Default)]
struct ProbeEntries {
    begun: u64,
    tools: HashMap<ToolId, ToolProbes>,
}
#[derive(Default)]
struct ToolProbes {
    /// Probes numbered up to this one began before the last invalidation.
    old: u64,
    cached: Option<CachedProbe>,
}
struct CachedProbe {
    number: u64,
    at: Instant,
    value: Result<ProbeResult, String>,
}
impl ProbeCache {
    pub fn get_or_probe(
        &self,
        tool: ToolId,
        refresh: bool,
        probe: impl FnOnce() -> Result<ProbeResult, String>,
    ) -> Result<ProbeResult, String> {
        let number = {
            let mut entries = self.entries.lock().unwrap();
            if !refresh {
                if let Some(cached) = entries.tools.get(&tool).and_then(|t| t.cached.as_ref()) {
                    if cached.at.elapsed() < Duration::from_secs(30) {
                        return cached.value.clone();
                    }
                }
            }
            entries.begun += 1;
            entries.begun
        };
        let value = probe();
        let mut entries = self.entries.lock().unwrap();
        let probes = entries.tools.entry(tool).or_default();
        if let Some(newer) = probes.cached.as_ref().filter(|c| c.number > number) {
            return newer.value.clone();
        }
        // An install, uninstall or sign-in during the probe made its result old.
        if number > probes.old {
            probes.cached = Some(CachedProbe {
                number,
                at: Instant::now(),
                value: value.clone(),
            });
        }
        value
    }
    /// Drops the cached result and makes every probe that has begun old.
    pub fn invalidate(&self, tool: ToolId) {
        let mut entries = self.entries.lock().unwrap();
        let begun = entries.begun;
        *entries.tools.entry(tool).or_default() = ToolProbes {
            old: begun,
            cached: None,
        };
    }
}
pub(super) fn probe_tool(
    spec: &ToolSpec,
    path: &Path,
    parent: &ParentEnv,
    run_dir: &Path,
    managed: bool,
    codex_auth: Option<&CodexAuth>,
) -> Result<ProbeResult, String> {
    probe_tool_tracked(spec, path, parent, run_dir, managed, codex_auth, None)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn probe_tool_tracked(
    spec: &ToolSpec,
    path: &Path,
    parent: &ParentEnv,
    run_dir: &Path,
    managed: bool,
    codex_auth: Option<&CodexAuth>,
    processes: Option<&Arc<CodexProcesses>>,
) -> Result<ProbeResult, String> {
    #[cfg(test)]
    super::test_support::check_path(path)?;
    if matches!(
        resolve_candidates(&[path.to_owned()], |p| p.is_file()),
        Candidate::ShimNeedsResolution(_)
    ) {
        return Err("A .cmd/.bat shim needs resolution to a native executable; install the vendor's native CLI.".into());
    }
    let resolved = std::fs::canonicalize(path)
        .map_err(|_| "External tool executable could not be resolved.".to_owned())?;
    #[cfg(test)]
    super::test_support::check_path(&resolved)?;
    let path = resolved.as_path();
    if spec.tool == ToolId::Codex {
        require_codex_helper(path, ProbePlatform::current())?;
    }
    let output = execute_in_home_tracked(
        path,
        spec.version_args,
        (parent, codex_auth),
        run_dir,
        managed,
        super::run::supervision_limit(Duration::from_secs(10)),
        64 * 1024,
        processes,
    )?;
    if output.code != Some(0) {
        return Err("External tool --version failed.".into());
    }
    let version = spec
        .parse_version(&output.stdout)
        .ok_or("Unrecognized external tool version.")?;
    if !spec.supports_version(&version) {
        return Err(format!(
            "{} requires version {} or later (found {version}).",
            spec.display_name, spec.minimum_version
        ));
    }
    let ask = |args: &[&str]| {
        execute_in_home_tracked(
            path,
            args,
            (parent, codex_auth),
            run_dir,
            managed,
            super::run::supervision_limit(Duration::from_secs(15)),
            64 * 1024,
            processes,
        )
        .map(|auth| spec.parse_auth(auth.code, &auth.stdout, &auth.stderr))
    };
    let mut auth = ask(spec.auth_status_args)?;
    if let Some(args) = spec.run_auth_status_args.filter(|_| !auth.signed_in) {
        // The user's settings may hide a login a run would use. Any other answer, or none, keeps
        // the ordinary one, which explains what is in the way.
        if let Some(seen_by_run) = ask(args).ok().filter(|auth| auth.signed_in) {
            auth = seen_by_run;
        }
    }
    Ok(ProbeResult {
        path: path.to_owned(),
        version,
        auth,
        probed_at: chrono::Utc::now().to_rfc3339(),
    })
}

pub(super) fn codex_helper_name(platform: ProbePlatform) -> &'static str {
    match platform {
        ProbePlatform::MacOS | ProbePlatform::Linux => "codex-code-mode-host",
        ProbePlatform::Windows => "codex-code-mode-host.exe",
    }
}

pub(super) fn require_codex_helper(binary: &Path, platform: ProbePlatform) -> Result<(), String> {
    let helper = binary.with_file_name(codex_helper_name(platform));
    #[cfg(test)]
    super::test_support::check_path(&helper)?;
    let metadata = std::fs::metadata(&helper).ok().filter(|m| m.is_file());
    let Some(metadata) = metadata else {
        return Err(format!("Codex's code-mode helper (codex-code-mode-host) is missing next to {}; reinstall Codex from its official package or let ChemDraft install it.", binary.display()));
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o111 == 0 {
            return Err(format!(
                "Codex's code-mode helper is not executable: {}.",
                helper.display()
            ));
        }
    }
    #[cfg(not(unix))]
    let _ = metadata;
    Ok(())
}
pub struct ProbeOutput {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}
pub(super) fn execute(
    program: &Path,
    args: &[&str],
    parent: &ParentEnv,
    run_dir: &Path,
    managed: bool,
    timeout: Duration,
    cap: usize,
) -> Result<ProbeOutput, String> {
    execute_tracked(program, args, parent, run_dir, managed, timeout, cap, None)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn execute_tracked(
    program: &Path,
    args: &[&str],
    parent: &ParentEnv,
    run_dir: &Path,
    managed: bool,
    timeout: Duration,
    cap: usize,
    processes: Option<&Arc<CodexProcesses>>,
) -> Result<ProbeOutput, String> {
    execute_in_home_tracked(
        program,
        args,
        (parent, None),
        run_dir,
        managed,
        timeout,
        cap,
        processes,
    )
}

pub(super) fn execute_in_home(
    program: &Path,
    args: &[&str],
    home: (&ParentEnv, Option<&CodexAuth>),
    run_dir: &Path,
    managed: bool,
    timeout: Duration,
    cap: usize,
) -> Result<ProbeOutput, String> {
    execute_in_home_tracked(program, args, home, run_dir, managed, timeout, cap, None)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn execute_in_home_tracked(
    program: &Path,
    args: &[&str],
    home: (&ParentEnv, Option<&CodexAuth>),
    run_dir: &Path,
    managed: bool,
    timeout: Duration,
    cap: usize,
    processes: Option<&Arc<CodexProcesses>>,
) -> Result<ProbeOutput, String> {
    let (parent, codex_auth) = home;
    let environment = env::child_env(ProbePlatform::current(), parent, program, run_dir, managed);
    let run = ToolRun::spawn_with_auth(
        RenderedRun {
            program: program.to_owned(),
            args: args.iter().map(|s| (*s).into()).collect(),
            env: Vec::new(),
            stdin: None,
        },
        run_dir,
        &environment,
        timeout,
        Some(cap),
        codex_auth.cloned(),
        processes,
    )?;
    let output = run
        .capture_output(cap, || false)
        .map_err(|error| match error {
            CaptureError::OutputLimit => {
                "External tool probe exceeded its output limit.".to_owned()
            }
            CaptureError::Cancelled => "External tool probe was canceled.".to_owned(),
        })?;
    match output.status {
        RunStatus::Exited { code, .. } => Ok(ProbeOutput {
            code,
            stdout: output.stdout,
            stderr: output.stderr,
        }),
        RunStatus::Killed { .. } => Err("External tool probe timed out.".into()),
        RunStatus::Failed { message } => Err(message),
        RunStatus::Running => unreachable!("capture_output drains a finished run"),
    }
}
