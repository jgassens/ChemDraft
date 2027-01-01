//! Allowances: one yes or no per plugin, install and service origin, kept in `allowances.json`
//! beside ChemDraft's other settings, written whole and renamed into place with mode 0600.
//!
//! The rules are those of the programs' consents: an allowance counts only for the same plugin id
//! and the same install identity (`external_tools::identity`), a new answer replaces the old, and
//! an answer is saved only while the install it was asked for is still the plugin's. An answer
//! is refused too when the plugin's allowances were taken back, or its window released, while the
//! question was open: the install id that `describe` hands out carries a count of those for that.
//!
//! Lock order: the decisions lock, then the install gate, then the request table.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use super::address::{self, Practice};
use super::error::{self, ErrorCode, WebError};
use super::manifest::{self, Installed};
use super::requests::Requests;

const FILE: &str = "allowances.json";
const MAX_BYTES: u64 = 1024 * 1024;
const MAX_TOKEN: usize = 600;

/// Returned when an answer names an install that is no longer the plugin's. The text matches the
/// programs' own, which the web view already recognises.
pub const INSTALL_CHANGED: &str = "The plugin installation changed during the request.";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Row {
    plugin_id: String,
    service_id: String,
    origin: String,
    install_id: String,
    granted: bool,
    at: String,
}

/// One allowance as Plugin Manager lists it; label and host come from the installed manifest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Allowance {
    pub plugin_id: String,
    pub service_id: String,
    pub label: String,
    pub host: String,
    pub origin: String,
}

#[derive(Clone, Default)]
pub struct AllowanceLock(Arc<Mutex<Decisions>>);

#[derive(Default)]
struct Decisions {
    plugins: HashMap<String, Withdrawals>,
}

/// What was taken back in this run. A withdrawal holds even when the file could not be written.
#[derive(Default)]
struct Withdrawals {
    epoch: u64,
    cleared: bool,
    origins: HashMap<String, bool>,
}

impl Withdrawals {
    fn withdrawn(&self, origin: &str) -> bool {
        self.origins.get(origin).copied().unwrap_or(self.cleared)
    }

    fn withdraw(&mut self, origins: Option<&[String]>) {
        self.epoch += 1;
        match origins {
            Some(origins) => {
                for origin in origins {
                    self.origins.insert(origin.clone(), true);
                }
            }
            None => {
                self.cleared = true;
                self.origins.values_mut().for_each(|w| *w = true);
            }
        }
    }
}

impl Decisions {
    fn epoch(&self, plugin: &str) -> u64 {
        self.plugins.get(plugin).map_or(0, |p| p.epoch)
    }

    fn withdrawn(&self, plugin: &str, origin: &str) -> bool {
        self.plugins
            .get(plugin)
            .is_some_and(|p| p.withdrawn(origin))
    }
}

impl AllowanceLock {
    /// Releases a window: its requests end, and a question still open for it can no longer be
    /// answered.
    pub async fn release(
        &self,
        requests: &Requests,
        plugin: &str,
        owner: &str,
    ) -> Result<(), WebError> {
        let mut decisions = self.0.lock().await;
        if requests.release(plugin, owner)? {
            decisions.plugins.entry(plugin.into()).or_default().epoch += 1;
        }
        Ok(())
    }
}

/// The plugin's services as the question and the checks see them.
pub struct View {
    pub installed: Installed,
    /// Per service, in manifest order.
    pub granted: Vec<bool>,
    epoch: u64,
}

impl View {
    /// The id `describe` hands out: the install identity and the count of withdrawals.
    pub fn question_install_id(&self) -> String {
        format!("{}#{}", self.installed.install_id, self.epoch)
    }

    pub fn allowed(&self, service_id: &str) -> bool {
        self.installed
            .services
            .iter()
            .zip(&self.granted)
            .any(|(s, granted)| s.id == service_id && *granted)
    }
}

#[derive(Clone)]
pub struct Allowances {
    lock: AllowanceLock,
    requests: Requests,
    path: Option<PathBuf>,
    catalog_dir: Option<PathBuf>,
    practice: Arc<Vec<Practice>>,
    #[cfg(test)]
    pub(crate) fail_write: bool,
}

impl Allowances {
    pub fn new(
        lock: AllowanceLock,
        requests: Requests,
        dir: Option<PathBuf>,
        catalog_dir: Option<PathBuf>,
        practice: Vec<Practice>,
    ) -> Self {
        Self {
            lock,
            requests,
            path: dir.map(|dir| dir.join(FILE)),
            catalog_dir,
            practice: Arc::new(practice),
            #[cfg(test)]
            fail_write: false,
        }
    }

    fn read(&self) -> io::Result<Vec<Row>> {
        let path = self.path.as_ref().ok_or(io::ErrorKind::NotFound)?;
        match read_capped(path, MAX_BYTES)? {
            None => Ok(Vec::new()),
            Some(bytes) => serde_json::from_slice(&bytes)
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e)),
        }
    }

    fn write(&self, rows: &[Row]) -> io::Result<()> {
        #[cfg(test)]
        if self.fail_write {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let mut bytes = serde_json::to_vec(rows)?;
        bytes.push(b'\n');
        write_private_atomic(self.path.as_ref().ok_or(io::ErrorKind::NotFound)?, &bytes)
    }

    fn installed(&self, plugin_id: &str) -> Result<Installed, WebError> {
        manifest::read(self.catalog_dir.as_deref(), plugin_id, &self.practice)
    }

    /// Runs `action` with the plugin's services and allowances as they are now, while no answer,
    /// withdrawal or install can land. No network or password-store call inside `action`.
    pub async fn with_view<T: Send + 'static>(
        &self,
        plugin_id: String,
        action: impl FnOnce(View) -> Result<T, WebError> + Send + 'static,
    ) -> Result<T, WebError> {
        check_plugin(&plugin_id)?;
        let this = self.clone();
        let decisions = self.lock.0.clone().lock_owned().await;
        blocking(move || {
            crate::app_handoff::while_installs_hold(|| {
                let installed = this.installed(&plugin_id)?;
                let rows = this.read().unwrap_or_default();
                let granted = installed
                    .services
                    .iter()
                    .map(|s| {
                        !decisions.withdrawn(&plugin_id, &s.origin)
                            && rows.iter().any(|r| {
                                r.granted
                                    && r.plugin_id == plugin_id
                                    && r.origin == s.origin
                                    && r.install_id == installed.install_id
                            })
                    })
                    .collect();
                action(View {
                    installed,
                    granted,
                    epoch: decisions.epoch(&plugin_id),
                })
            })
        })
        .await
    }

    /// Saves the answer to the question asked for `install_id` and `host` (as `describe` gave
    /// them). An update can keep the install and change a service's origin, so a host that is not
    /// the service's present one is refused like a changed install.
    pub async fn save(
        &self,
        plugin_id: String,
        service_id: String,
        install_id: String,
        host: String,
        granted: bool,
    ) -> Result<(), WebError> {
        check_plugin(&plugin_id)?;
        if !address::valid_service_id(&service_id) {
            return Err(WebError::invalid("That is not a service id."));
        }
        let (identity, epoch) = (install_id.len() <= MAX_TOKEN)
            .then(|| install_id.rsplit_once('#'))
            .flatten()
            .and_then(|(identity, epoch)| Some((identity.to_owned(), epoch.parse::<u64>().ok()?)))
            .filter(|(identity, _)| !identity.is_empty())
            .ok_or_else(|| WebError::invalid("The install named is not valid."))?;
        let this = self.clone();
        let mut decisions = self.lock.0.clone().lock_owned().await;
        blocking(move || {
            if decisions.epoch(&plugin_id) != epoch {
                return Err(WebError::new(
                    ErrorCode::Cancelled,
                    "Permission was taken back while the question was open.",
                ));
            }
            crate::app_handoff::while_installs_hold(|| {
                let installed = this.installed(&plugin_id).map_err(|e| match e.code {
                    ErrorCode::NotAllowed => WebError::new(ErrorCode::NotAllowed, INSTALL_CHANGED),
                    _ => e,
                })?;
                if installed.install_id != identity {
                    return Err(WebError::new(ErrorCode::NotAllowed, INSTALL_CHANGED));
                }
                let service = installed
                    .service(&service_id)
                    .ok_or_else(|| WebError::invalid("The plugin does not name that service."))?;
                if service.host != host {
                    return Err(WebError::new(ErrorCode::NotAllowed, INSTALL_CHANGED));
                }
                let origin = service.origin.clone();
                if !granted {
                    let origins = [origin.clone()];
                    decisions
                        .plugins
                        .entry(plugin_id.clone())
                        .or_default()
                        .withdraw(Some(&origins));
                    this.requests
                        .withdraw(&plugin_id, Some(&service_id), &origins);
                    return this
                        .set(&plugin_id, &service_id, &origin, &identity, false)
                        .map_err(|_| withdrawal_error());
                }
                this.set(&plugin_id, &service_id, &origin, &identity, true)
                    .map_err(|_| error::settings_error())?;
                if let Some(plugin) = decisions.plugins.get_mut(&plugin_id) {
                    plugin.origins.insert(origin, false);
                }
                Ok(())
            })
        })
        .await
    }

    fn set(
        &self,
        plugin_id: &str,
        service_id: &str,
        origin: &str,
        install_id: &str,
        granted: bool,
    ) -> io::Result<()> {
        let mut rows = self.read()?;
        rows.retain(|r| r.plugin_id != plugin_id || r.origin != origin);
        rows.push(Row {
            plugin_id: plugin_id.into(),
            service_id: service_id.into(),
            origin: origin.into(),
            install_id: install_id.into(),
            granted,
            at: chrono::Utc::now().to_rfc3339(),
        });
        self.write(&rows)
    }

    /// Takes back one service's allowance, or all of the plugin's, and stops their requests.
    /// Returns the origin and install identity of each sign-in that must go, even when the file
    /// could not be written. Uninstalling removes the plugin's catalog record before this runs, so
    /// the pairs come from the installed manifest, when it can still be read (with the current
    /// identity), and from the plugin's allowance rows (with the identity in the row).
    pub async fn withdraw(
        &self,
        plugin_id: String,
        service_id: Option<String>,
    ) -> Result<(Vec<(String, String)>, Result<(), WebError>), WebError> {
        check_plugin(&plugin_id)?;
        if service_id
            .as_deref()
            .is_some_and(|id| !address::valid_service_id(id))
        {
            return Err(WebError::invalid("That is not a service id."));
        }
        let this = self.clone();
        let mut decisions = self.lock.0.clone().lock_owned().await;
        blocking(move || {
            crate::app_handoff::while_installs_hold(|| {
                let installed = this.installed(&plugin_id).ok();
                let rows = this.read();
                let mut pairs: HashSet<(String, String)> = HashSet::new();
                for i in installed.iter() {
                    for s in &i.services {
                        if service_id.as_ref().is_none_or(|id| &s.id == id) {
                            pairs.insert((s.origin.clone(), i.install_id.clone()));
                        }
                    }
                }
                for r in rows.iter().flatten() {
                    if r.plugin_id == plugin_id
                        && service_id.as_ref().is_none_or(|id| &r.service_id == id)
                    {
                        pairs.insert((r.origin.clone(), r.install_id.clone()));
                    }
                }
                let mut pairs: Vec<(String, String)> = pairs.into_iter().collect();
                pairs.sort();
                let mut origins: Vec<String> = pairs.iter().map(|(o, _)| o.clone()).collect();
                origins.dedup();
                let plugin = decisions.plugins.entry(plugin_id.clone()).or_default();
                plugin.withdraw(service_id.is_some().then_some(&origins[..]));
                this.requests
                    .withdraw(&plugin_id, service_id.as_deref(), &origins);
                let written = rows.and_then(|mut rows| {
                    rows.retain(|r| r.plugin_id != plugin_id || !origins.contains(&r.origin));
                    if service_id.is_none() {
                        rows.retain(|r| r.plugin_id != plugin_id);
                    }
                    this.write(&rows)
                });
                Ok((pairs, written.map_err(|_| withdrawal_error())))
            })
        })
        .await
    }

    /// Every allowance that holds now, judged against each plugin's installed manifest.
    pub async fn list(&self) -> Result<Vec<Allowance>, WebError> {
        let this = self.clone();
        let decisions = self.lock.0.clone().lock_owned().await;
        blocking(move || {
            let rows = this.read().map_err(|_| error::settings_error())?;
            crate::app_handoff::while_installs_hold(|| {
                let mut manifests: HashMap<String, Option<Installed>> = HashMap::new();
                Ok(rows
                    .into_iter()
                    .filter(|r| r.granted && !decisions.withdrawn(&r.plugin_id, &r.origin))
                    .filter_map(|r| {
                        let installed = manifests
                            .entry(r.plugin_id.clone())
                            .or_insert_with(|| this.installed(&r.plugin_id).ok())
                            .as_ref()?;
                        // An allowance counts by origin and install, as `with_view` judges it, so
                        // it is listed under the service's id as the manifest names it now.
                        let service = installed.services.iter().find(|s| s.origin == r.origin)?;
                        (installed.install_id == r.install_id).then(|| Allowance {
                            plugin_id: r.plugin_id.clone(),
                            service_id: service.id.clone(),
                            label: service.label.clone(),
                            host: service.host.clone(),
                            origin: r.origin.clone(),
                        })
                    })
                    .collect())
            })
        })
        .await
    }
}

fn check_plugin(plugin_id: &str) -> Result<(), WebError> {
    if crate::external_tools::valid_plugin_id(plugin_id) {
        Ok(())
    } else {
        Err(WebError::invalid("That is not a plugin id."))
    }
}

fn withdrawal_error() -> WebError {
    WebError::new(
        ErrorCode::NotReady,
        "Permission is taken back until ChemDraft quits, but ChemDraft could not save that.",
    )
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, WebError> + Send + 'static,
) -> Result<T, WebError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| error::settings_error())?
}

/// The file's bytes, `None` when it does not exist, an error when it is over `max` bytes.
fn read_capped(path: &Path, max: u64) -> io::Result<Option<Vec<u8>>> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let mut bytes = Vec::new();
    file.take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "file too large"));
    }
    Ok(Some(bytes))
}

/// Writes a private temporary file beside `path`, then renames it over `path`.
fn write_private_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    crate::external_tools::private_dir(dir)?;
    let temp = dir.join(format!("allowances-{}.tmp", crate::external_tools::nonce()));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::super::manifest::tests::{install, main_service, manifest, temp_dir, PLUGIN};
    use super::*;
    use serde_json::json;

    fn store(dir: &Path) -> Allowances {
        Allowances::new(
            AllowanceLock::default(),
            Requests::default(),
            Some(dir.join("local")),
            Some(dir.into()),
            Vec::new(),
        )
    }

    fn pair(origin: &str, install: &str) -> (String, String) {
        (origin.to_string(), install.to_string())
    }

    impl Allowances {
        async fn question(&self) -> String {
            self.with_view(PLUGIN.into(), |v| Ok(v.question_install_id()))
                .await
                .unwrap()
        }

        async fn granted(&self) -> bool {
            self.with_view(PLUGIN.into(), |v| Ok(v.allowed("main")))
                .await
                .unwrap()
        }

        async fn answer(&self, install: &str, granted: bool) -> Result<(), WebError> {
            self.save(
                PLUGIN.into(),
                "main".into(),
                install.into(),
                "api.example.org".into(),
                granted,
            )
            .await
        }
    }

    #[tokio::test]
    async fn an_allowance_holds_for_the_plugin_install_and_origin() {
        let dir = temp_dir("allow-basic");
        install(&dir, "i-1", &manifest(main_service()));
        let s = store(&dir);
        assert!(!s.granted().await);
        let question = s.question().await;
        assert_eq!(question, "installed:i-1#0");
        s.answer(&question, true).await.unwrap();
        assert!(s.granted().await);
        assert_eq!(
            s.list().await.unwrap(),
            vec![Allowance {
                plugin_id: PLUGIN.into(),
                service_id: "main".into(),
                label: "Example service".into(),
                host: "api.example.org".into(),
                origin: "https://api.example.org".into(),
            }]
        );

        // A new install of the same plugin is asked again.
        install(&dir, "i-2", &manifest(main_service()));
        assert!(!s.granted().await);
        assert!(s.list().await.unwrap().is_empty());

        // So is an update that changes the origin.
        install(&dir, "i-1", &manifest(main_service()));
        assert!(s.granted().await);
        install(
            &dir,
            "i-1",
            &manifest(
                json!([{ "id": "main", "label": "Example service", "origin": "https://api2.example.org" }]),
            ),
        );
        assert!(!s.granted().await);
    }

    #[tokio::test]
    async fn an_allowance_is_listed_under_the_service_id_the_manifest_has_now() {
        let dir = temp_dir("allow-renamed");
        install(&dir, "i-1", &manifest(main_service()));
        let s = store(&dir);
        s.answer(&s.question().await, true).await.unwrap();
        // An update of the same install renames the service and keeps its origin.
        install(
            &dir,
            "i-1",
            &manifest(
                json!([{ "id": "primary", "label": "Renamed service", "origin": "https://api.example.org" }]),
            ),
        );
        let listed = s.list().await.unwrap();
        assert_eq!(
            listed,
            vec![Allowance {
                plugin_id: PLUGIN.into(),
                service_id: "primary".into(),
                label: "Renamed service".into(),
                host: "api.example.org".into(),
                origin: "https://api.example.org".into(),
            }]
        );
        let (origins, written) = s
            .withdraw(PLUGIN.into(), Some(listed[0].service_id.clone()))
            .await
            .unwrap();
        written.unwrap();
        assert_eq!(
            origins,
            vec![pair("https://api.example.org", "installed:i-1")]
        );
        assert!(s.list().await.unwrap().is_empty());
        assert!(s.read().unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_answer_for_an_install_that_is_gone_is_not_saved() {
        let dir = temp_dir("allow-changed");
        install(&dir, "i-1", &manifest(main_service()));
        let s = store(&dir);
        let question = s.question().await;
        install(&dir, "i-2", &manifest(main_service()));
        let refused = s.answer(&question, true).await.unwrap_err();
        assert_eq!(refused.code, ErrorCode::NotAllowed);
        assert_eq!(refused.message, INSTALL_CHANGED);
        assert!(!dir.join("local").join(FILE).exists());
        for bad in ["", "installed:i-1", "#0", "installed:i-1#x"] {
            assert_eq!(
                s.answer(bad, true).await.unwrap_err().code,
                ErrorCode::InvalidArgs,
                "{bad}"
            );
        }
    }

    #[tokio::test]
    async fn an_answer_for_a_host_the_service_no_longer_has_is_not_saved() {
        let dir = temp_dir("allow-host");
        install(&dir, "i-1", &manifest(main_service()));
        let s = store(&dir);
        let question = s.question().await;
        // An update keeps the install and moves the service to another origin.
        install(
            &dir,
            "i-1",
            &manifest(
                json!([{ "id": "main", "label": "Example service", "origin": "https://api2.example.org" }]),
            ),
        );
        for granted in [true, false] {
            let refused = s.answer(&question, granted).await.unwrap_err();
            assert_eq!(refused.code, ErrorCode::NotAllowed);
            assert_eq!(refused.message, INSTALL_CHANGED);
        }
        assert!(!dir.join("local").join(FILE).exists());
        // A refused no withdraws nothing: the question is asked again about the new address.
        assert_eq!(s.question().await, question);
        let refused = s
            .save(
                PLUGIN.into(),
                "main".into(),
                question.clone(),
                "api.example.org".into(),
                true,
            )
            .await
            .unwrap_err();
        assert_eq!(refused.message, INSTALL_CHANGED);
        s.save(
            PLUGIN.into(),
            "main".into(),
            question,
            "api2.example.org".into(),
            true,
        )
        .await
        .unwrap();
        assert!(s.granted().await);
    }

    #[tokio::test]
    async fn an_answer_after_a_withdrawal_or_release_during_the_question_is_refused() {
        let dir = temp_dir("allow-withdrawn");
        install(&dir, "i-1", &manifest(main_service()));
        let s = store(&dir);
        let question = s.question().await;
        let (_, written) = s
            .withdraw(PLUGIN.into(), Some("main".into()))
            .await
            .unwrap();
        written.unwrap();
        let refused = s.answer(&question, true).await.unwrap_err();
        assert_eq!(refused.code, ErrorCode::Cancelled);
        let question = s.question().await;
        s.lock.release(&s.requests, PLUGIN, "w1").await.unwrap();
        assert_eq!(
            s.answer(&question, true).await.unwrap_err().code,
            ErrorCode::Cancelled
        );
        let question = s.question().await;
        s.answer(&question, true).await.unwrap();
        assert!(s.granted().await);
    }

    #[tokio::test]
    async fn a_no_and_a_withdrawal_hold_even_when_the_file_cannot_be_written() {
        let dir = temp_dir("allow-write");
        install(&dir, "i-1", &manifest(main_service()));
        let s = store(&dir);
        s.answer(&s.question().await, true).await.unwrap();
        let mut broken = s.clone();
        broken.fail_write = true;
        let (origins, written) = broken
            .withdraw(PLUGIN.into(), Some("main".into()))
            .await
            .unwrap();
        assert_eq!(
            origins,
            vec![pair("https://api.example.org", "installed:i-1")]
        );
        assert!(written
            .unwrap_err()
            .message
            .contains("until ChemDraft quits"));
        assert!(!s.granted().await);
        assert!(s.list().await.unwrap().is_empty());
        // The file still says yes; a new store, as after a restart, reads it.
        assert!(store(&dir).granted().await);
        s.answer(&s.question().await, true).await.unwrap();
        assert!(s.granted().await);

        let refused = broken.answer(&s.question().await, false).await.unwrap_err();
        assert!(refused.message.contains("until ChemDraft quits"));
        assert!(!s.granted().await);
    }

    #[tokio::test]
    async fn clearing_a_plugin_removes_every_row_and_names_every_origin() {
        let dir = temp_dir("allow-clear");
        install(
            &dir,
            "i-1",
            &manifest(json!([
                { "id": "main", "label": "Example service", "origin": "https://api.example.org" },
                { "id": "other", "label": "Other", "origin": "https://other.example.org" }
            ])),
        );
        let s = store(&dir);
        s.answer(&s.question().await, true).await.unwrap();
        s.save(
            PLUGIN.into(),
            "other".into(),
            s.question().await,
            "other.example.org".into(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(s.list().await.unwrap().len(), 2);
        // Uninstalled before the allowances are cleared: the rows still name the origins.
        fs::remove_file(dir.join("installed-plugins.json")).unwrap();
        let (origins, written) = s.withdraw(PLUGIN.into(), None).await.unwrap();
        written.unwrap();
        assert_eq!(
            origins,
            vec![
                pair("https://api.example.org", "installed:i-1"),
                pair("https://other.example.org", "installed:i-1")
            ]
        );
        assert!(s.read().unwrap().is_empty());
    }

    #[tokio::test]
    async fn withdrawing_names_the_install_of_the_manifest_and_of_each_row_without_duplicates() {
        let dir = temp_dir("allow-pairs");
        install(&dir, "i-1", &manifest(main_service()));
        let s = store(&dir);
        s.answer(&s.question().await, true).await.unwrap();
        // The plugin was replaced by another install: the row still names the first one.
        install(&dir, "i-2", &manifest(main_service()));
        let (pairs, written) = s.withdraw(PLUGIN.into(), None).await.unwrap();
        written.unwrap();
        assert_eq!(
            pairs,
            vec![
                pair("https://api.example.org", "installed:i-1"),
                pair("https://api.example.org", "installed:i-2"),
            ]
        );
        // The manifest and the row agree: one pair.
        install(&dir, "i-2", &manifest(main_service()));
        s.answer(&s.question().await, true).await.unwrap();
        let (pairs, _) = s
            .withdraw(PLUGIN.into(), Some("main".into()))
            .await
            .unwrap();
        assert_eq!(
            pairs,
            vec![pair("https://api.example.org", "installed:i-2")]
        );
    }

    #[tokio::test]
    async fn a_damaged_file_is_no_allowance() {
        let dir = temp_dir("allow-damaged");
        install(&dir, "i-1", &manifest(main_service()));
        fs::create_dir_all(dir.join("local")).unwrap();
        fs::write(dir.join("local").join(FILE), "[not json").unwrap();
        let s = store(&dir);
        assert!(!s.granted().await);
        assert_eq!(
            s.answer(&s.question().await, true).await.unwrap_err().code,
            ErrorCode::NotReady
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_file_is_private_and_holds_no_sign_in() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("allow-mode");
        install(&dir, "i-1", &manifest(main_service()));
        let s = store(&dir);
        s.answer(&s.question().await, true).await.unwrap();
        let path = dir.join("local").join(FILE);
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let names: Vec<_> = fs::read_dir(dir.join("local"))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec![FILE.to_string()]);
    }
}
