//! The services and pages of an INSTALLED plugin, read here from its catalog record and package
//! manifest, never from the web view. Call [`read`] inside `app_handoff::while_installs_hold`, so
//! no catalog commit lands between the identity and the manifest.

use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use serde::Deserialize;

use super::address::{self, Practice};
use super::error::{ErrorCode, WebError};
use crate::external_tools::identity;

const MAX_MANIFEST: u64 = 1024 * 1024;
const MAX_CATALOG: u64 = 1024 * 1024;

/// One service as the plugin may use it now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Service {
    pub id: String,
    pub label: String,
    /// Where requests go: the manifest's origin, or a practice address in a debug build.
    pub origin: String,
    /// The host, with the port when there is one.
    pub host: String,
    pub practice: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Installed {
    pub install_id: String,
    pub services: Vec<Service>,
    pub pages: Vec<String>,
}

impl Installed {
    pub fn service(&self, id: &str) -> Option<&Service> {
        self.services.iter().find(|s| s.id == id)
    }

    /// Practice addresses `openPage` may open.
    pub fn practice_pages(&self) -> Vec<String> {
        self.services
            .iter()
            .filter(|s| s.practice)
            .map(|s| s.origin.clone())
            .collect()
    }
}

#[derive(Deserialize)]
struct Catalog {
    plugins: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    id: String,
    version: String,
    staged_path: String,
    source_checksum: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    id: String,
    version: String,
    api_version: String,
    permissions: Vec<String>,
    web_access: Option<WebAccess>,
}

#[derive(Deserialize)]
struct WebAccess {
    services: Vec<RawService>,
    #[serde(default)]
    pages: Vec<String>,
}

#[derive(Deserialize)]
struct RawService {
    id: String,
    label: String,
    origin: String,
}

fn unavailable() -> WebError {
    WebError::new(
        ErrorCode::NotAllowed,
        "This plugin is not installed with web access, so it cannot contact a service.",
    )
}

/// The plugin's install identity, services and pages. A bundled plugin has no installed manifest
/// and gets none.
pub fn read(
    catalog_dir: Option<&Path>,
    plugin_id: &str,
    practice: &[Practice],
) -> Result<Installed, WebError> {
    let snapshot = identity::Snapshot::read(catalog_dir)
        .map_err(|message| WebError::new(ErrorCode::NotReady, message))?;
    let install_id = snapshot
        .identity(plugin_id)
        .map_err(|message| WebError::new(ErrorCode::NotReady, message))?;
    if install_id == identity::BUNDLED {
        return Err(unavailable());
    }
    let base = catalog_dir.ok_or_else(unavailable)?;
    let record = record(base, plugin_id)?;
    let bytes = package_manifest(base, &record).map_err(|_| unavailable())?;
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
    if manifest.id != plugin_id || manifest.version != record.version {
        return Err(unavailable());
    }
    let web = checked(manifest).ok_or_else(unavailable)?;
    let services = web
        .services
        .into_iter()
        .map(|raw| {
            let replaced = practice
                .iter()
                .find(|p| p.plugin == plugin_id && p.service == raw.id);
            let origin = replaced.map_or(raw.origin, |p| p.address.clone());
            let host = origin.split_once("://").map_or("", |(_, h)| h).to_owned();
            Service {
                id: raw.id,
                label: raw.label,
                origin,
                host,
                practice: replaced.is_some(),
            }
        })
        .collect();
    Ok(Installed {
        install_id,
        services,
        pages: web.pages,
    })
}

/// The manifest's `webAccess` when it is valid, `network.fetch` is declared and the API version
/// needs 0.1.34 or later.
fn checked(manifest: Manifest) -> Option<WebAccess> {
    let web = manifest.web_access?;
    let ids_unique = web
        .services
        .iter()
        .enumerate()
        .all(|(i, s)| web.services[..i].iter().all(|o| o.id != s.id));
    let origins_unique = web
        .services
        .iter()
        .enumerate()
        .all(|(i, s)| web.services[..i].iter().all(|o| o.origin != s.origin));
    let valid = manifest.permissions.iter().any(|p| p == "network.fetch")
        && needs_web_api(&manifest.api_version)
        && (1..=4).contains(&web.services.len())
        && web.pages.len() <= 8
        && ids_unique
        && origins_unique
        && web.services.iter().all(|s| {
            address::valid_service_id(&s.id)
                && address::valid_label(&s.label)
                && address::valid_origin(&s.origin)
        })
        && web.pages.iter().all(|p| address::valid_host(p));
    valid.then_some(web)
}

/// Whether the declared range starts at 0.1.34 or later, read as the plugin API reads it.
pub fn needs_web_api(range: &str) -> bool {
    let trimmed = range.trim();
    let bare = trimmed
        .strip_prefix(['^', '~'])
        .unwrap_or(trimmed)
        .trim_start();
    let core = bare.split(['-', '+']).next().unwrap_or_default();
    let parts: Vec<Option<u64>> = core.split('.').map(|p| p.parse().ok()).collect();
    let [Some(major), Some(minor), Some(patch)] = parts[..] else {
        return false;
    };
    (major, minor, patch) >= (0, 1, 34)
}

fn record(base: &Path, plugin_id: &str) -> Result<Record, WebError> {
    let bytes = read_bounded(&base.join("installed-plugins.json"), MAX_CATALOG)
        .map_err(|_| unavailable())?;
    let catalog: Catalog = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
    // The identity read above already refused duplicates and unreadable records of this id.
    catalog
        .plugins
        .into_iter()
        .filter(|v| v.get("id").and_then(serde_json::Value::as_str) == Some(plugin_id))
        .find_map(|v| serde_json::from_value::<Record>(v).ok())
        .filter(|r| r.id == plugin_id)
        .ok_or_else(unavailable)
}

/// The two package places the installer uses, as `app_handoff::catalog` reads them.
fn package_relative(record: &Record) -> Option<PathBuf> {
    let checksum = &record.source_checksum;
    let checksum_valid = checksum.len() == 64
        && checksum
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if record.staged_path == format!("installed-plugins/{}", record.id)
        && crate::external_tools::valid_plugin_id(&record.id)
    {
        Some(PathBuf::from("installed-plugins").join(&record.id))
    } else if checksum_valid
        && record.staged_path == format!("installed-plugins/packages/{checksum}")
    {
        Some(
            PathBuf::from("installed-plugins")
                .join("packages")
                .join(checksum),
        )
    } else {
        None
    }
}

fn package_manifest(base: &Path, record: &Record) -> std::io::Result<Vec<u8>> {
    let relative = package_relative(record)
        .ok_or(std::io::ErrorKind::InvalidInput)?
        .join("manifest.json");
    let root = base.canonicalize()?;
    let mut path = root.clone();
    for part in relative.components() {
        if !matches!(part, Component::Normal(_)) {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        path.push(part);
        if reparse(&fs::symlink_metadata(&path)?) {
            return Err(std::io::ErrorKind::PermissionDenied.into());
        }
    }
    if !path.canonicalize()?.starts_with(&root) {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    let mut bytes = read_bounded(&path, MAX_MANIFEST)?;
    // The installer's decoder drops one leading byte order mark.
    if bytes.starts_with(b"\xEF\xBB\xBF") {
        bytes.drain(..3);
    }
    Ok(bytes)
}

fn reparse(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

fn read_bounded(path: &Path, max: u64) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(max + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::{json, Value};

    pub(crate) const PLUGIN: &str = "org.example.lab";

    /// A catalog folder holding one installed package of `PLUGIN` with `manifest`.
    pub(crate) fn install(dir: &Path, install_id: &str, manifest: &Value) {
        let package = dir.join("installed-plugins").join(PLUGIN);
        fs::create_dir_all(&package).unwrap();
        fs::write(
            package.join("manifest.json"),
            serde_json::to_vec(manifest).unwrap(),
        )
        .unwrap();
        let record = json!({
            "id": PLUGIN,
            "version": manifest["version"],
            "stagedPath": format!("installed-plugins/{PLUGIN}"),
            "sourceChecksum": "0".repeat(64),
            "installedAt": "2026-12-31T00:00:00Z",
            "handoffInstallId": install_id,
        });
        fs::write(
            dir.join("installed-plugins.json"),
            serde_json::to_vec(&json!({ "version": 1, "plugins": [record] })).unwrap(),
        )
        .unwrap();
    }

    pub(crate) fn manifest(services: Value) -> Value {
        json!({
            "id": PLUGIN,
            "name": "Example lab",
            "version": "1.0.0",
            "apiVersion": "^0.1.34",
            "entry": "index.js",
            "permissions": ["network.fetch"],
            "webAccess": { "services": services, "pages": ["pay.example.org"] },
        })
    }

    pub(crate) fn main_service() -> Value {
        json!([{ "id": "main", "label": "Example service", "origin": "https://api.example.org" }])
    }

    pub(crate) fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "chemdraft-plugin-web-{name}-{}",
            crate::external_tools::nonce()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_installed_manifest_names_the_services_and_pages() {
        let dir = temp_dir("manifest-read");
        install(&dir, "i-1", &manifest(main_service()));
        let installed = read(Some(&dir), PLUGIN, &[]).unwrap();
        assert_eq!(installed.install_id, "installed:i-1");
        assert_eq!(
            installed.services,
            vec![Service {
                id: "main".into(),
                label: "Example service".into(),
                origin: "https://api.example.org".into(),
                host: "api.example.org".into(),
                practice: false,
            }]
        );
        assert_eq!(installed.pages, vec!["pay.example.org".to_string()]);
        assert!(installed.practice_pages().is_empty());
    }

    #[test]
    fn a_practice_address_replaces_only_its_own_service() {
        let dir = temp_dir("manifest-practice");
        install(
            &dir,
            "i-1",
            &manifest(json!([
                { "id": "main", "label": "Example service", "origin": "https://api.example.org" },
                { "id": "other", "label": "Other", "origin": "https://other.example.org" }
            ])),
        );
        let practice = address::parse_practice(
            "org.example.lab/main=http://127.0.0.1:4300;org.example.other/other=http://127.0.0.1:1",
        );
        let installed = read(Some(&dir), PLUGIN, &practice).unwrap();
        assert_eq!(installed.services[0].origin, "http://127.0.0.1:4300");
        assert_eq!(installed.services[0].host, "127.0.0.1:4300");
        assert!(installed.services[0].practice);
        assert_eq!(installed.services[1].origin, "https://other.example.org");
        assert!(!installed.services[1].practice);
        assert_eq!(installed.practice_pages(), vec!["http://127.0.0.1:4300"]);
    }

    #[test]
    fn a_manifest_without_valid_web_access_has_none() {
        let mut cases = Vec::new();
        let mut m = manifest(main_service());
        m["permissions"] = json!([]);
        cases.push(m);
        for api in ["^0.1.33", "0.1.33", "~0.1.3", "latest", "0.1"] {
            let mut m = manifest(main_service());
            m["apiVersion"] = json!(api);
            cases.push(m);
        }
        let mut m = manifest(main_service());
        m.as_object_mut().unwrap().remove("webAccess");
        cases.push(m);
        cases.push(manifest(json!([])));
        cases.push(manifest(json!([
            { "id": "a", "label": "A", "origin": "https://a.example.org" },
            { "id": "b", "label": "B", "origin": "https://b.example.org" },
            { "id": "c", "label": "C", "origin": "https://c.example.org" },
            { "id": "d", "label": "D", "origin": "https://d.example.org" },
            { "id": "e", "label": "E", "origin": "https://e.example.org" }
        ])));
        cases.push(manifest(json!([
            { "id": "a", "label": "A", "origin": "https://a.example.org" },
            { "id": "a", "label": "B", "origin": "https://b.example.org" }
        ])));
        cases.push(manifest(json!([
            { "id": "a", "label": "A", "origin": "https://a.example.org" },
            { "id": "b", "label": "B", "origin": "https://a.example.org" }
        ])));
        for origin in address::tests::fixture().origins.bad {
            cases.push(manifest(
                json!([{ "id": "main", "label": "Example", "origin": origin }]),
            ));
        }
        cases.push(manifest(
            json!([{ "id": "Main", "label": "Example", "origin": "https://api.example.org" }]),
        ));
        cases.push(manifest(
            json!([{ "id": "main", "label": "", "origin": "https://api.example.org" }]),
        ));
        let mut m = manifest(main_service());
        m["webAccess"]["pages"] = json!(["*.example.org"]);
        cases.push(m);
        let mut m = manifest(main_service());
        m["webAccess"]["pages"] = json!(vec!["pay.example.org"; 9]);
        cases.push(m);
        let mut m = manifest(main_service());
        m["version"] = json!("2.0.0");
        cases.push(m);
        for (i, case) in cases.iter().enumerate() {
            let dir = temp_dir("manifest-bad");
            install(&dir, "i-1", case);
            if i == cases.len() - 1 {
                // The record keeps version 1.0.0 while the package says 2.0.0.
                let catalog = dir.join("installed-plugins.json");
                let text = fs::read_to_string(&catalog).unwrap();
                fs::write(&catalog, text.replace("2.0.0", "1.0.0")).unwrap();
            }
            let error = read(Some(&dir), PLUGIN, &[]).unwrap_err();
            assert!(
                matches!(error.code, ErrorCode::NotAllowed | ErrorCode::NotReady),
                "case {i}"
            );
        }
    }

    #[test]
    fn pages_default_to_none_and_a_byte_order_mark_is_dropped() {
        let dir = temp_dir("manifest-bom");
        let mut m = manifest(main_service());
        m["webAccess"].as_object_mut().unwrap().remove("pages");
        install(&dir, "i-1", &m);
        let path = dir
            .join("installed-plugins")
            .join(PLUGIN)
            .join("manifest.json");
        let mut bytes = b"\xEF\xBB\xBF".to_vec();
        bytes.extend(fs::read(&path).unwrap());
        fs::write(&path, bytes).unwrap();
        assert!(read(Some(&dir), PLUGIN, &[]).unwrap().pages.is_empty());
    }

    #[test]
    fn a_bundled_or_missing_plugin_has_no_web_access() {
        let dir = temp_dir("manifest-none");
        assert_eq!(
            read(Some(&dir), PLUGIN, &[]).unwrap_err().code,
            ErrorCode::NotAllowed
        );
        assert_eq!(
            read(None, PLUGIN, &[]).unwrap_err().code,
            ErrorCode::NotReady
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_package_is_not_read() {
        let dir = temp_dir("manifest-link");
        install(&dir, "i-1", &manifest(main_service()));
        let package = dir.join("installed-plugins").join(PLUGIN);
        let elsewhere = temp_dir("manifest-link-target");
        fs::rename(&package, elsewhere.join("p")).unwrap();
        std::os::unix::fs::symlink(elsewhere.join("p"), &package).unwrap();
        assert!(read(Some(&dir), PLUGIN, &[]).is_err());
    }

    #[test]
    fn the_api_range_is_read_as_the_plugin_api_reads_it() {
        for range in [
            "^0.1.34",
            "0.1.34",
            "~0.1.34",
            " ^0.1.40 ",
            "0.2.0",
            "^0.1.34-beta.1",
        ] {
            assert!(needs_web_api(range), "{range}");
        }
        for range in ["^0.1.33", "0.1.9", "", "^0.1", "*", "^0.1.x", ">=0.1.34"] {
            assert!(!needs_web_api(range), "{range}");
        }
    }
}
