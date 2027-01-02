//! Plugin web access: requests from a plugin to the services its installed manifest names, after
//! the user allowed it, with a saved sign-in per service that only this module ever reads. See
//! `docs/architecture/plugin-web-access.md`.
//!
//! The commands are for the main window only (`capabilities/plugin-web.json`). Each is a thin
//! async function over `ops.rs`; none blocks the main thread, files and the install gate are used
//! on blocking threads, and the password store only in the turns of `sign_ins.rs`. No origin,
//! host or label is taken from the web view: they come from the installed manifest.
//!
//! Debug builds only: `CHEMDRAFT_PLUGIN_WEB_PRACTICE=<plugin id>/<service id>=<address>;...`
//! replaces a service's origin with a practice address on this computer.

pub(crate) mod address;
mod allowances;
pub(crate) mod error;
#[cfg(test)]
mod fake;
mod http;
pub mod key_store;
mod manifest;
mod ops;
mod reply;
mod requests;
pub mod secret;
mod sign_ins;
#[cfg(test)]
mod tests;

use std::sync::{Arc, Mutex};

use serde::Deserialize;
use tauri::{AppHandle, Manager, Runtime};

use address::Practice;
use allowances::{Allowance, AllowanceLock, Allowances};
use error::WebError;
use ops::{Description, SendRequest, Sent, SignedOut, Web, WebStatus};
use requests::{Poll, Requests};
use sign_ins::{SignIns, STORE_WAIT};

const PRACTICE_VARIABLE: &str = "CHEMDRAFT_PLUGIN_WEB_PRACTICE";

/// The one [`Web`], made on first use because it needs the app's folders. The request table and
/// the allowance lock exist from the start, so quitting and releasing need no folders.
#[derive(Default)]
pub struct PluginWebState {
    web: Mutex<Option<Arc<Web>>>,
    requests: Requests,
    lock: AllowanceLock,
}

/// The practice entries a development build accepts.
fn practice_config(value: Option<String>, debug_build: bool, identifier: &str) -> Vec<Practice> {
    if !debug_build || !crate::build_channel::is_development_identifier(identifier) {
        return Vec::new();
    }
    value
        .map(|v| address::parse_practice(&v))
        .unwrap_or_default()
}

fn web<R: Runtime>(app: &AppHandle<R>) -> Arc<Web> {
    let state = app.state::<PluginWebState>();
    let mut slot = state.web.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(web) = slot.as_ref() {
        return web.clone();
    }
    let channel = crate::build_channel::BuildChannel::from_identifier(&app.config().identifier);
    let practice = practice_config(
        std::env::var(PRACTICE_VARIABLE).ok(),
        cfg!(debug_assertions),
        &app.config().identifier,
    );
    let made = Arc::new(Web {
        allowances: Allowances::new(
            state.lock.clone(),
            state.requests.clone(),
            app.path()
                .app_local_data_dir()
                .ok()
                .map(|dir| dir.join("plugin-web")),
            app.path().app_data_dir().ok(),
            practice,
        ),
        requests: state.requests.clone(),
        sign_ins: SignIns::new(
            Arc::new(key_store::SystemKeyStore::new(channel)),
            STORE_WAIT,
        ),
        open: Arc::new(|page| crate::problem_reports::open_external_address(&page)),
        clients: Default::default(),
    });
    *slot = Some(made.clone());
    made
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PluginRequest {
    plugin_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AllowRequest {
    plugin_id: String,
    service_id: String,
    install_id: String,
    /// The host the question showed, as `plugin_web_describe` gave it.
    host: String,
    granted: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EmptyRequest {}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DisallowRequest {
    plugin_id: String,
    #[serde(default)]
    service_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StatusRequest {
    plugin_id: String,
    owner_id: String,
    service_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PollRequest {
    plugin_id: String,
    owner_id: String,
    request_id: String,
    cursor: u64,
    #[serde(default)]
    wait_ms: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CancelRequest {
    plugin_id: String,
    owner_id: String,
    request_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SignOutRequest {
    plugin_id: String,
    owner_id: String,
    service_id: String,
    #[serde(default)]
    used_by: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenPageRequest {
    plugin_id: String,
    owner_id: String,
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OwnerRequest {
    plugin_id: String,
    owner_id: String,
}

/// The installed plugin's services, for the permission question; the install id is to be handed
/// back with the answer.
#[tauri::command]
pub async fn plugin_web_describe<R: Runtime>(
    app: AppHandle<R>,
    request: PluginRequest,
) -> Result<Description, WebError> {
    web(&app).describe(request.plugin_id).await
}

/// Saves the answer to the question asked for `installId` and `host`; refused when the install
/// changed, the service's host is no longer `host`, or an allowance was taken back meanwhile.
#[tauri::command]
pub async fn plugin_web_allow<R: Runtime>(
    app: AppHandle<R>,
    request: AllowRequest,
) -> Result<(), WebError> {
    web(&app)
        .allow(
            request.plugin_id,
            request.service_id,
            request.install_id,
            request.host,
            request.granted,
        )
        .await
}

#[tauri::command]
pub async fn plugin_web_allowances<R: Runtime>(
    app: AppHandle<R>,
    request: EmptyRequest,
) -> Result<Vec<Allowance>, WebError> {
    let EmptyRequest {} = request;
    web(&app).allowances().await
}

/// Takes back one allowance, or all of a plugin's (also on uninstall), with their requests and
/// sign-ins.
#[tauri::command]
pub async fn plugin_web_disallow<R: Runtime>(
    app: AppHandle<R>,
    request: DisallowRequest,
) -> Result<(), WebError> {
    web(&app)
        .disallow(request.plugin_id, request.service_id)
        .await
}

#[tauri::command]
pub async fn plugin_web_status<R: Runtime>(
    app: AppHandle<R>,
    request: StatusRequest,
) -> Result<WebStatus, WebError> {
    web(&app)
        .status(&request.plugin_id, &request.owner_id, &request.service_id)
        .await
}

#[tauri::command]
pub async fn plugin_web_request<R: Runtime>(
    app: AppHandle<R>,
    request: SendRequest,
) -> Result<Sent, WebError> {
    let planned = ops::check_request(request)?;
    web(&app).request(planned).await
}

#[tauri::command]
pub async fn plugin_web_poll(
    state: tauri::State<'_, PluginWebState>,
    request: PollRequest,
) -> Result<Poll, WebError> {
    ops::poll(
        &state.requests,
        &request.plugin_id,
        &request.owner_id,
        &request.request_id,
        request.cursor,
        request.wait_ms,
    )
    .await
}

#[tauri::command]
pub async fn plugin_web_cancel(
    state: tauri::State<'_, PluginWebState>,
    request: CancelRequest,
) -> Result<(), WebError> {
    ops::check_owner_ids(&request.plugin_id, &request.owner_id)?;
    ops::check_request_id(&request.request_id)?;
    state
        .requests
        .cancel(&request.plugin_id, &request.owner_id, &request.request_id)
}

#[tauri::command]
pub async fn plugin_web_sign_out<R: Runtime>(
    app: AppHandle<R>,
    request: SignOutRequest,
) -> Result<SignedOut, WebError> {
    web(&app)
        .sign_out(
            &request.plugin_id,
            &request.owner_id,
            &request.service_id,
            request.used_by,
        )
        .await
}

#[tauri::command]
pub async fn plugin_web_open_page<R: Runtime>(
    app: AppHandle<R>,
    request: OpenPageRequest,
) -> Result<(), WebError> {
    web(&app)
        .open_page(&request.plugin_id, &request.owner_id, request.url)
        .await
}

/// Ends the window's requests; called when the plugin is unregistered or its window goes.
#[tauri::command]
pub async fn plugin_web_owner_release(
    state: tauri::State<'_, PluginWebState>,
    request: OwnerRequest,
) -> Result<(), WebError> {
    ops::check_owner_ids(&request.plugin_id, &request.owner_id)?;
    state
        .lock
        .release(&state.requests, &request.plugin_id, &request.owner_id)
        .await
}

/// Ends every request at quit.
pub(crate) fn shutdown<R: Runtime>(app: &AppHandle<R>) {
    app.state::<PluginWebState>().requests.shutdown();
}
