//! Construct from an explicit parent map; never inherit a shell environment wholesale.
use super::probe::ProbePlatform;
#[cfg(any(target_os = "linux", test))]
use std::ffi::OsStr;
use std::{
    collections::BTreeMap,
    ffi::OsString,
    path::{Path, PathBuf},
};
pub type ParentEnv = BTreeMap<String, String>;

pub(super) fn parent_env_from(
    variables: impl IntoIterator<Item = (OsString, OsString)>,
) -> ParentEnv {
    variables
        .into_iter()
        .filter_map(|(key, value)| Some((key.into_string().ok()?, value.into_string().ok()?)))
        .collect()
}

/// The process environment without entries that are not valid UTF-8.
pub fn parent_env() -> ParentEnv {
    parent_env_from(std::env::vars_os())
}

/// Sessions remain in this stable home; refreshed credentials reconcile to the user’s login.
#[derive(Debug)]
pub struct CodexHome {
    pub path: Option<PathBuf>,
    pub fallback_reason: Option<FallbackReason>,
}

/// Why the isolated Codex home is not in use. `Display` is the full technical text, for a run's log;
/// only `card_text` may reach the Setup card.
#[derive(Debug)]
pub enum FallbackReason {
    /// The user has nothing to do: Codex runs with their own home.
    Routine(String),
    /// Two Codex sign-ins could not be reconciled. Nothing in ChemDraft ends this state.
    SignInConflict(String),
}
impl FallbackReason {
    pub fn card_text(&self) -> Option<&'static str> {
        match self {
            Self::Routine(_) => None,
            Self::SignInConflict(_) => Some("ChemDraft could not safely combine two different copies of your Codex sign-in, so Codex now uses only your own (sign in again if asked), and earlier ChemDraft conversations may not continue."),
        }
    }
}
impl std::fmt::Display for FallbackReason {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let (Self::Routine(reason) | Self::SignInConflict(reason)) = self;
        write!(
            f,
            "Codex home isolation unavailable; using the user's real Codex home. {reason}"
        )
    }
}
impl From<String> for FallbackReason {
    fn from(reason: String) -> Self {
        Self::Routine(reason)
    }
}
impl From<&str> for FallbackReason {
    fn from(reason: &str) -> Self {
        Self::Routine(reason.into())
    }
}
impl CodexHome {
    pub fn apply(&self, parent: &ParentEnv) -> ParentEnv {
        let mut parent = parent.clone();
        parent.retain(|key, _| !key.eq_ignore_ascii_case("CODEX_HOME"));
        if let Some(path) = &self.path {
            parent.insert("CODEX_HOME".into(), path.to_string_lossy().into_owned());
        }
        parent
    }
}

pub fn real_codex_home(platform: ProbePlatform, parent: &ParentEnv) -> Option<PathBuf> {
    if let Some(path) = get(parent, "CODEX_HOME").filter(|s| !s.is_empty()) {
        return Some(PathBuf::from(path));
    }
    let home = get(
        parent,
        if platform == ProbePlatform::Windows {
            "USERPROFILE"
        } else {
            "HOME"
        },
    )?;
    if home.is_empty() {
        return None;
    }
    // Parameterized Windows paths must also be testable on a Unix host.
    Some(match platform {
        ProbePlatform::MacOS | ProbePlatform::Linux => Path::new(home).join(".codex"),
        ProbePlatform::Windows => {
            PathBuf::from(format!("{}\\.codex", home.trim_end_matches(['\\', '/'])))
        }
    })
}

/// The environment of a program's own login: the user's real home and login, never the isolated
/// Codex home a run uses. A relative CODEX_HOME is resolved against ChemDraft's working directory,
/// as status checks and runs resolve it, and not against the sign-in's own directory.
/// On Windows the login program may start the browser as its child, which lives on with this
/// environment: it keeps the user's own TEMP and TMP and gets the Program Files variables. Linux
/// likewise keeps the user's temporary and display variables. An AI run does not receive DISPLAY,
/// WAYLAND_DISPLAY or XAUTHORITY, but it does receive XDG_RUNTIME_DIR, which the login's keyring may
/// need and through which a program could find the display.
pub fn sign_in_env(
    platform: ProbePlatform,
    parent: &ParentEnv,
    binary: &Path,
    dir: &Path,
    managed: bool,
) -> ParentEnv {
    let appdirs = appimage_dirs(platform, parent);
    let mut environment = child_env_with_appdirs(platform, parent, binary, dir, managed, &appdirs);
    for (key, value) in environment.iter_mut() {
        if key.eq_ignore_ascii_case("CODEX_HOME") && !value.is_empty() {
            if let Ok(path) = std::path::absolute(&*value) {
                *value = path.to_string_lossy().into_owned();
            }
        }
    }
    match platform {
        ProbePlatform::Windows => {
            let temp = get(parent, "TEMP").filter(|value| !value.is_empty());
            let tmp = get(parent, "TMP").filter(|value| !value.is_empty());
            for (key, value) in [("TEMP", temp.or(tmp)), ("TMP", tmp.or(temp))] {
                if let Some(value) = value {
                    environment.insert(key.into(), value.into());
                }
            }
            for key in [
                "ProgramFiles(x86)",
                "ProgramW6432",
                "CommonProgramFiles",
                "CommonProgramFiles(x86)",
                "CommonProgramW6432",
            ] {
                if let Some(value) = get(parent, key) {
                    environment.insert(key.into(), value.into());
                }
            }
        }
        ProbePlatform::Linux => {
            for key in [
                "DISPLAY",
                "WAYLAND_DISPLAY",
                "XAUTHORITY",
                "DESKTOP_SESSION",
                "BROWSER",
            ] {
                if let Some(value) = get(parent, key) {
                    environment.insert(key.into(), value.into());
                }
            }
            environment.retain(|key, _| {
                !["TMPDIR", "TEMP", "TMP"]
                    .iter()
                    .any(|name| key.eq_ignore_ascii_case(name))
            });
            for key in ["TMPDIR", "TEMP", "TMP"] {
                if let Some(value) = get(parent, key).filter(|value| !value.is_empty()) {
                    environment.insert(key.into(), value.into());
                }
            }
        }
        ProbePlatform::MacOS => {}
    }
    scrub_appimage_environment(&mut environment, &appdirs);
    environment
}

#[cfg(test)]
pub(super) use super::codex_auth::prepare_codex_home_with_link;
pub use super::codex_auth::{prepare_codex_home, reconcile_codex_home_auth};

pub fn get<'a>(parent: &'a ParentEnv, key: &str) -> Option<&'a str> {
    parent
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(key))
        .map(|(_, v)| v.as_str())
}

/// The AppImage's AppDir as written and as resolved: the one disk access per environment. Empty
/// off Linux and outside an AppImage.
pub(super) fn appimage_dirs(platform: ProbePlatform, parent: &ParentEnv) -> Vec<PathBuf> {
    if platform != ProbePlatform::Linux {
        return Vec::new();
    }
    #[cfg(any(target_os = "linux", test))]
    {
        let cwd = std::env::current_dir().ok();
        let written = crate::linux_startup::appimage_root(
            get(parent, "APPIMAGE").map(OsStr::new),
            get(parent, "APPDIR").map(OsStr::new),
            cwd.as_deref(),
        );
        let resolved = written
            .as_ref()
            .and_then(|dir| std::fs::canonicalize(dir).ok());
        written.into_iter().chain(resolved).collect()
    }
    #[cfg(not(any(target_os = "linux", test)))]
    {
        let _ = parent;
        Vec::new()
    }
}

/// AppRun sets its variables by putting `$APPDIR` in front, so a value is compared as written and
/// never resolved: a link into the AppDir from elsewhere is not the AppImage's.
pub(super) fn is_appimage_path(path: &Path, appdirs: &[PathBuf]) -> bool {
    appdirs.iter().any(|dir| path.starts_with(dir))
}

fn scrub_appimage_environment(environment: &mut ParentEnv, appdirs: &[PathBuf]) {
    if appdirs.is_empty() {
        return;
    }
    for (key, value) in environment.iter_mut() {
        let upper = key.to_ascii_uppercase();
        if upper.starts_with("XDG_") && upper.ends_with("_DIRS") {
            *value = value
                .split(':')
                .filter(|entry| !is_appimage_path(Path::new(entry), appdirs))
                .collect::<Vec<_>>()
                .join(":");
        }
    }
    environment
        .retain(|_, value| !value.is_empty() && !is_appimage_path(Path::new(value), appdirs));
}

pub fn tool_overrides(managed: bool) -> Vec<(String, String)> {
    let mut pairs = [
        "DISABLE_AUTOUPDATER",
        "DISABLE_ERROR_REPORTING",
        "DISABLE_TELEMETRY",
    ]
    .map(|k| (k.to_owned(), "1".to_owned()))
    .to_vec();
    if managed {
        pairs.push(("DISABLE_UPDATES".into(), "1".into()));
    }
    pairs
}
pub fn child_env(
    platform: ProbePlatform,
    parent: &ParentEnv,
    binary: &Path,
    run_dir: &Path,
    managed: bool,
) -> ParentEnv {
    let appdirs = appimage_dirs(platform, parent);
    child_env_with_appdirs(platform, parent, binary, run_dir, managed, &appdirs)
}
/// [`child_env`] without the AppImage's `appdirs`, resolved once by the caller.
fn child_env_with_appdirs(
    platform: ProbePlatform,
    parent: &ParentEnv,
    binary: &Path,
    run_dir: &Path,
    managed: bool,
    appdirs: &[PathBuf],
) -> ParentEnv {
    let common = [
        "HOME",
        "USER",
        "LOGNAME",
        "LANG",
        "CLAUDE_CONFIG_DIR",
        "CODEX_HOME",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "NO_PROXY",
        "ALL_PROXY",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "NODE_EXTRA_CA_CERTS",
    ];
    let windows = [
        "USERPROFILE",
        "HOMEDRIVE",
        "HOMEPATH",
        "APPDATA",
        "LOCALAPPDATA",
        "PROGRAMDATA",
        "ProgramFiles",
        "SystemRoot",
        "windir",
        "SystemDrive",
        "ComSpec",
        "PATHEXT",
        "USERNAME",
        "USERDOMAIN",
        "NUMBER_OF_PROCESSORS",
        "PROCESSOR_ARCHITECTURE",
        "OS",
    ];
    let mut result: ParentEnv = parent
        .iter()
        .filter(|(key, _)| {
            let upper = key.to_ascii_uppercase();
            common.iter().any(|k| key.eq_ignore_ascii_case(k))
                || upper.starts_with("LC_")
                || upper.starts_with("XDG_")
                || (platform == ProbePlatform::Linux
                    && key.eq_ignore_ascii_case("DBUS_SESSION_BUS_ADDRESS"))
                || (platform == ProbePlatform::Windows
                    && windows.iter().any(|k| key.eq_ignore_ascii_case(k)))
        })
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let binary = binary.to_string_lossy();
    let parent_dir = match platform {
        ProbePlatform::MacOS | ProbePlatform::Linux => Path::new(binary.as_ref())
            .parent()
            .unwrap_or(Path::new("/usr/bin"))
            .to_string_lossy()
            .into_owned(),
        ProbePlatform::Windows => binary
            .rsplit_once(['\\', '/'])
            .map(|(p, _)| p.to_owned())
            .unwrap_or_else(|| r"C:\Windows\System32".into()),
    };
    let path = match platform {
        ProbePlatform::MacOS => format!("{parent_dir}:/usr/bin:/bin:/usr/sbin:/sbin"),
        ProbePlatform::Linux => {
            format!("{parent_dir}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")
        }
        ProbePlatform::Windows => {
            // Winsock needs SystemRoot even when the caller supplies an empty parent.
            let root = get(parent, "SystemRoot").unwrap_or(r"C:\Windows");
            let windir = get(parent, "windir").unwrap_or(root);
            result.retain(|key, _| {
                !key.eq_ignore_ascii_case("SystemRoot") && !key.eq_ignore_ascii_case("windir")
            });
            result.insert("SystemRoot".into(), root.into());
            result.insert("windir".into(), windir.into());
            let root = root.trim_end_matches(['\\', '/']);
            format!("{parent_dir};{root}\\System32;{root};{root}\\System32\\Wbem")
        }
    };
    result.insert("PATH".into(), path);
    for key in ["TMPDIR", "TEMP", "TMP"] {
        result.insert(key.into(), run_dir.to_string_lossy().into_owned());
    }
    result.insert("TERM".into(), "dumb".into());
    result.insert("NO_COLOR".into(), "1".into());
    result.extend(tool_overrides(managed));
    scrub_appimage_environment(&mut result, appdirs);
    result
}

/// Never inherit CHEMDRAFT_* values. Only a Rust-owned credential supplied
/// explicitly for a bound run is allowed (Codex reads this variable by name).
pub(super) fn with_mcp_token(mut environment: ParentEnv, bound_token: Option<&str>) -> ParentEnv {
    environment.retain(|key, _| !key.to_ascii_uppercase().starts_with("CHEMDRAFT_"));
    if let Some(token) = bound_token {
        environment.insert("CHEMDRAFT_MCP_TOKEN".into(), token.into());
    }
    environment
}
