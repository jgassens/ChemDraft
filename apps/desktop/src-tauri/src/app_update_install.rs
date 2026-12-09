//! Windows app updates: keep ChemDraft whole until the installer has actually started.
//!
//! The cause this module exists for (tauri-plugin-updater 2.12.0, tauri 2.11.2): the plugin's
//! `check` command builds every `Update` through `UpdaterExt::updater_builder`, which always installs
//! an `on_before_exit` hook that calls `AppHandle::cleanup_before_exit`. On Windows,
//! `Update::install` runs that hook *before* `ShellExecuteW` launches the installer. The cleanup
//! clears the app's, every window's and every webview's resource table and hides every window
//! (`window.hide()` under `cfg(windows)`), on the assumption that `std::process::exit(0)` follows.
//! When `ShellExecuteW` fails instead (the all-users installer's UAC prompt cancelled is
//! `ERROR_CANCELLED`, os error 1223), `install` returns the error to the webview, but the document
//! window is already hidden and the native update handle already dropped: ChemDraft keeps running
//! with no window at all. The plugin's `Builder` offers no way to replace that hook.
//!
//! The fix: register the plugin behind [`CommandOverride`], which keeps its name (`updater`, so the
//! `updater:default` grant in `capabilities/app-updates.json` and the JS `@tauri-apps/plugin-updater`
//! calls are unchanged) and delegates everything to it except `check`. Our `check` is the plugin's
//! own, line for line, with the hook replaced by [`before_installer_launch`], which does nothing
//! irreversible. The `Update` it returns lives in the same webview resource table, so the plugin's
//! `download`, `install` and `close` find it as before. On success `install` still ends the process
//! with `exit(0)` right after `ShellExecuteW`; the skipped cleanup had nothing that must happen before
//! then (ChemDraft has no tray icon, the `tray-icon` feature is off, and the OS reclaims the dropped
//! resources). On failure the window is still there, the error reaches the webview, and the handle
//! can be closed so the next check offers the update again. See docs/releasing/windows-updates.md.

use serde::Serialize;
use tauri::{
    ipc::Invoke, plugin::Plugin, webview::PageLoadPayload, AppHandle, RunEvent, Runtime, Url,
    Webview, Window,
};

/// The plugin command this module answers itself; every other one goes to the plugin unchanged.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) const OVERRIDDEN_COMMAND: &str = "check";

/// Whether an IPC command addressed to the wrapped plugin is answered by the override.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn answered_by_override(command: &str, overridden: &str) -> bool {
    command == overridden
}

type CommandHandler<R> = Box<dyn Fn(Invoke<R>) -> bool + Send + Sync>;

/// A plugin that answers one of its commands itself and hands everything else, setup included, to
/// the plugin it wraps. It keeps the wrapped plugin's name, so Tauri's ACL (resolved by plugin name
/// and command before `extend_api` runs) and the plugin's config section apply unchanged.
#[cfg_attr(not(windows), allow(dead_code))] // only the Windows updater is wrapped
pub(crate) struct CommandOverride<R: Runtime> {
    inner: Box<dyn Plugin<R>>,
    command: &'static str,
    handler: CommandHandler<R>,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl<R: Runtime> CommandOverride<R> {
    pub(crate) fn new<P, H>(inner: P, command: &'static str, handler: H) -> Self
    where
        P: Plugin<R> + 'static,
        H: Fn(Invoke<R>) -> bool + Send + Sync + 'static,
    {
        Self {
            inner: Box::new(inner),
            command,
            handler: Box::new(handler),
        }
    }
}

impl<R: Runtime> Plugin<R> for CommandOverride<R> {
    fn name(&self) -> &'static str {
        self.inner.name()
    }

    fn initialize(
        &mut self,
        app: &AppHandle<R>,
        config: serde_json::Value,
    ) -> Result<(), Box<dyn std::error::Error>> {
        self.inner.initialize(app, config)
    }

    // `initialization_script_2` is left at its default (this script, main frame only): its return
    // type is not re-exported by tauri. The updater plugin has no initialization script at all.
    fn initialization_script(&self) -> Option<String> {
        self.inner.initialization_script()
    }

    fn window_created(&mut self, window: Window<R>) {
        self.inner.window_created(window)
    }

    fn webview_created(&mut self, webview: Webview<R>) {
        self.inner.webview_created(webview)
    }

    fn on_navigation(&mut self, webview: &Webview<R>, url: &Url) -> bool {
        self.inner.on_navigation(webview, url)
    }

    fn on_page_load(&mut self, webview: &Webview<R>, payload: &PageLoadPayload<'_>) {
        self.inner.on_page_load(webview, payload)
    }

    fn on_event(&mut self, app: &AppHandle<R>, event: &RunEvent) {
        self.inner.on_event(app, event)
    }

    fn extend_api(&mut self, invoke: Invoke<R>) -> bool {
        if answered_by_override(invoke.message.command(), self.command) {
            (self.handler)(invoke)
        } else {
            self.inner.extend_api(invoke)
        }
    }
}

/// What `check` returns to `new Update(metadata)` in `@tauri-apps/plugin-updater`; the same fields
/// and casing as the plugin's own (crate-private) `Metadata`.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) struct UpdateMetadata {
    pub(crate) rid: tauri::ResourceId,
    pub(crate) current_version: String,
    pub(crate) version: String,
    pub(crate) date: Option<String>,
    pub(crate) body: Option<String>,
    pub(crate) raw_json: serde_json::Value,
}

/// The publish date as the manifest announced it (`pub_date`, RFC 3339), which is what the plugin
/// parsed into `Update::date`. The plugin re-formats its parsed value; the `time` crate is not a
/// direct dependency here, so the announced text is passed on instead. Nothing in ChemDraft reads it.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn announced_pub_date(raw_json: &serde_json::Value) -> Option<String> {
    raw_json
        .get("pub_date")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned)
}

/// The `on_before_exit` hook for ChemDraft's updates. `Update::install` calls it before
/// `ShellExecuteW`, so it must not do anything that cannot be undone if the installer never starts
/// (UAC cancelled, installer missing, blocked by policy). The document session was already written by
/// the webview (`runUpdateFlow` in apps/desktop/src/appUpdates.ts), and on success the process ends
/// with `exit(0)` immediately after `ShellExecuteW`, so there is deliberately nothing to do here.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn before_installer_launch() {}

/// The updater plugin, with `check` replaced so its updates carry [`before_installer_launch`].
#[cfg(windows)]
pub(crate) fn updater_plugin<R: Runtime>() -> CommandOverride<R> {
    CommandOverride::new(
        tauri_plugin_updater::Builder::new().build::<R>(),
        OVERRIDDEN_COMMAND,
        // `#![plugin(updater)]`: should `removeUnusedCommands` ever be turned on, the command is
        // looked up as `plugin:updater|check` (granted by `updater:default`), not as an app command.
        tauri::generate_handler![#![plugin(updater)] check],
    )
}

/// tauri-plugin-updater 2.12.0's `commands::check`, with the `on_before_exit` hook replaced. Keep
/// the arguments in step with the plugin's JS `check(options)` when the plugin is upgraded.
#[cfg(windows)]
#[tauri::command]
async fn check<R: Runtime>(
    webview: Webview<R>,
    headers: Option<Vec<(String, String)>>,
    timeout: Option<u64>,
    proxy: Option<String>,
    target: Option<String>,
) -> tauri_plugin_updater::Result<Option<UpdateMetadata>> {
    use tauri::Manager;
    use tauri_plugin_updater::UpdaterExt;

    let mut builder = webview
        .updater_builder()
        .on_before_exit(before_installer_launch);
    if let Some(headers) = headers {
        for (key, value) in headers {
            builder = builder.header(key, value)?;
        }
    }
    if let Some(timeout) = timeout {
        builder = builder.timeout(std::time::Duration::from_millis(timeout));
    }
    if let Some(proxy) = proxy {
        builder = builder.proxy(Url::parse(&proxy)?);
    }
    if let Some(target) = target {
        builder = builder.target(target);
    }

    let Some(update) = builder.build()?.check().await? else {
        return Ok(None);
    };
    let date = update
        .date
        .and_then(|_| announced_pub_date(&update.raw_json));
    Ok(Some(UpdateMetadata {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        date,
        body: update.body.clone(),
        raw_json: update.raw_json.clone(),
        rid: webview.resources_table().add(update),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_check_is_answered_by_the_override() {
        assert!(answered_by_override("check", OVERRIDDEN_COMMAND));
        for command in ["download", "install", "download_and_install", "", "Check"] {
            assert!(
                !answered_by_override(command, OVERRIDDEN_COMMAND),
                "{command:?} must reach the plugin itself"
            );
        }
    }

    #[tauri::command]
    async fn stand_in_check() -> Result<Option<UpdateMetadata>, String> {
        Ok(None)
    }

    #[test]
    fn the_wrapper_keeps_the_wrapped_plugin_name() {
        // Built the way `updater_plugin` builds it on Windows. Tauri resolves the ACL and the
        // `plugins.<name>` config by this name, so it must stay the wrapped plugin's.
        let wrapped: CommandOverride<tauri::Wry> = CommandOverride::new(
            tauri::plugin::Builder::<tauri::Wry>::new("updater").build(),
            OVERRIDDEN_COMMAND,
            tauri::generate_handler![#![plugin(updater)] stand_in_check],
        );
        assert_eq!(wrapped.name(), "updater");
        assert_eq!(wrapped.initialization_script(), None);
    }

    #[test]
    fn metadata_matches_the_plugin_js_update_constructor() {
        let metadata = UpdateMetadata {
            rid: 7,
            current_version: "1.2.3".into(),
            version: "1.2.4".into(),
            date: Some("2026-12-01T12:00:00Z".into()),
            body: Some("Notes".into()),
            raw_json: serde_json::json!({ "version": "1.2.4" }),
        };
        assert_eq!(
            serde_json::to_value(&metadata).unwrap(),
            serde_json::json!({
                "rid": 7,
                "currentVersion": "1.2.3",
                "version": "1.2.4",
                "date": "2026-12-01T12:00:00Z",
                "body": "Notes",
                "rawJson": { "version": "1.2.4" }
            })
        );
    }

    #[test]
    fn announced_pub_date_reads_the_manifest_field() {
        assert_eq!(
            announced_pub_date(&serde_json::json!({ "pub_date": "2026-12-01T12:00:00Z" })),
            Some("2026-12-01T12:00:00Z".to_owned())
        );
        assert_eq!(announced_pub_date(&serde_json::json!({})), None);
        assert_eq!(
            announced_pub_date(&serde_json::json!({ "pub_date": 5 })),
            None
        );
    }

    #[test]
    fn the_install_hook_leaves_the_app_untouched() {
        // The hook takes no app handle, so it cannot hide windows or clear resource tables; calling
        // it is all there is to check on a host without the updater.
        before_installer_launch();
    }
}
