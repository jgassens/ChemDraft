//! What each command does, over one [`Web`]. Who is allowed is decided here, natively, from the
//! installed manifest and the saved allowances, again at the moment a request is entered.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::address;
use super::allowances::{Allowance, Allowances};
use super::error::{self, ErrorCode, WebError};
use super::http;
use super::requests::{Job, Poll, Requests, SaveJob, Target};
use super::sign_ins::{account, SignIns};

/// Opens a page in the user's browser.
pub type Opener = Arc<dyn Fn(String) -> Result<(), String> + Send + Sync>;

const MAX_BODY: usize = 8 * 1024 * 1024;
const MAX_REPLY: u64 = 8 * 1024 * 1024;
const MAX_SAVE_REPLY: u64 = 64 * 1024;
const DEFAULT_REPLY: u64 = 64 * 1024;
const DEFAULT_TIMEOUT_MS: u64 = 30_000;

pub struct Web {
    pub allowances: Allowances,
    pub requests: Requests,
    pub sign_ins: Arc<SignIns>,
    pub open: Opener,
    pub clients: tokio::sync::OnceCell<http::Clients>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Description {
    pub install_id: String,
    pub services: Vec<ServiceView>,
    pub pages: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceView {
    pub id: String,
    pub label: String,
    pub host: String,
    pub origin: String,
    pub granted: bool,
    pub practice: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebStatus {
    pub allowed: bool,
    pub signed_in: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sent {
    pub request_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedOut {
    pub deleted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum WebMethod {
    Get,
    Post,
    Put,
    Delete,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveSignIn {
    field: String,
}

/// `plugin_web_request`'s argument. The caller makes the request id.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SendRequest {
    pub plugin_id: String,
    pub owner_id: String,
    pub request_id: String,
    pub service_id: String,
    pub method: WebMethod,
    pub path: String,
    // `null` is a body too, so a present field is kept even when it is null.
    #[serde(default, deserialize_with = "present")]
    pub body: Option<Value>,
    #[serde(default)]
    pub use_sign_in: bool,
    #[serde(default)]
    pub save_sign_in: Option<SaveSignIn>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub max_reply_bytes: Option<u64>,
}

fn present<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(input).map(Some)
}

/// A request as checked by [`check_request`].
pub struct Planned {
    plugin_id: String,
    owner_id: String,
    request_id: String,
    service_id: String,
    method: WebMethod,
    path: String,
    body: Option<Vec<u8>>,
    use_sign_in: bool,
    save_field: Option<String>,
    timeout_ms: u64,
    max_reply: u64,
}

pub fn invalid() -> WebError {
    WebError::invalid("Check the web request and try again.")
}

fn unknown_service() -> WebError {
    WebError::invalid("The plugin does not name that service.")
}

fn signed_out() -> WebError {
    WebError::new(
        ErrorCode::SignedOut,
        "There is no saved sign-in for this service.",
    )
}

pub fn check_owner_ids(plugin: &str, owner: &str) -> Result<(), WebError> {
    if crate::external_tools::valid_plugin_id(plugin)
        && crate::external_tools::catalog::identifier(owner, 1, 128)
    {
        Ok(())
    } else {
        Err(invalid())
    }
}

pub fn check_request_id(id: &str) -> Result<(), WebError> {
    if crate::external_tools::catalog::identifier(id, 1, 128) {
        Ok(())
    } else {
        Err(invalid())
    }
}

fn check_service_id(id: &str) -> Result<(), WebError> {
    if address::valid_service_id(id) {
        Ok(())
    } else {
        Err(invalid())
    }
}

/// Every rule of the request's own shape; the body is encoded here, once.
pub fn check_request(r: SendRequest) -> Result<Planned, WebError> {
    check_owner_ids(&r.plugin_id, &r.owner_id)?;
    check_request_id(&r.request_id)?;
    check_service_id(&r.service_id)?;
    if !address::valid_path(&r.path) {
        return Err(WebError::invalid(
            "The request path must start with one / and use plain characters, without # or . segments.",
        ));
    }
    if r.body.is_some() && r.method == WebMethod::Get {
        return Err(WebError::invalid("A GET request cannot carry a body."));
    }
    let save_field = r.save_sign_in.map(|s| s.field);
    if r.use_sign_in && save_field.is_some() {
        return Err(WebError::invalid(
            "A request cannot both use and save a sign-in.",
        ));
    }
    if save_field
        .as_deref()
        .is_some_and(|f| !address::valid_field(f))
    {
        return Err(WebError::invalid("That is not a reply field name."));
    }
    let timeout_ms = r.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    let reply_limit = if save_field.is_some() {
        MAX_SAVE_REPLY
    } else {
        MAX_REPLY
    };
    let max_reply = r.max_reply_bytes.unwrap_or(DEFAULT_REPLY);
    if !(1_000..=1_800_000).contains(&timeout_ms) || !(1..=reply_limit).contains(&max_reply) {
        return Err(invalid());
    }
    let body = r
        .body
        .map(|value| serde_json::to_vec(&value).map_err(|_| invalid()))
        .transpose()?;
    if body.as_ref().is_some_and(|b| b.len() > MAX_BODY) {
        return Err(WebError::invalid("The request body is larger than 8 MiB."));
    }
    Ok(Planned {
        plugin_id: r.plugin_id,
        owner_id: r.owner_id,
        request_id: r.request_id,
        service_id: r.service_id,
        method: r.method,
        path: r.path,
        body,
        use_sign_in: r.use_sign_in,
        save_field,
        timeout_ms,
        max_reply,
    })
}

impl Web {
    pub async fn describe(&self, plugin_id: String) -> Result<Description, WebError> {
        self.allowances
            .with_view(plugin_id, |view| {
                Ok(Description {
                    install_id: view.question_install_id(),
                    services: view
                        .installed
                        .services
                        .iter()
                        .zip(&view.granted)
                        .map(|(s, granted)| ServiceView {
                            id: s.id.clone(),
                            label: s.label.clone(),
                            host: s.host.clone(),
                            origin: s.origin.clone(),
                            granted: *granted,
                            practice: s.practice,
                        })
                        .collect(),
                    pages: view.installed.pages.clone(),
                })
            })
            .await
    }

    pub async fn allow(
        &self,
        plugin_id: String,
        service_id: String,
        install_id: String,
        host: String,
        granted: bool,
    ) -> Result<(), WebError> {
        self.allowances
            .save(plugin_id, service_id, install_id, host, granted)
            .await
    }

    pub async fn allowances(&self) -> Result<Vec<Allowance>, WebError> {
        self.allowances.list().await
    }

    /// Takes back one allowance or all of a plugin's, stops their requests and deletes their
    /// sign-ins. Uninstalling calls it without a service.
    pub async fn disallow(
        &self,
        plugin_id: String,
        service_id: Option<String>,
    ) -> Result<(), WebError> {
        let all = service_id.is_none();
        let (sign_ins, written) = self
            .allowances
            .withdraw(plugin_id.clone(), service_id)
            .await?;
        let mut accounts: Vec<String> = sign_ins
            .iter()
            .map(|(origin, install)| account(&plugin_id, origin, install))
            .collect();
        if all {
            accounts.extend(self.sign_ins.accounts_of(&plugin_id));
        }
        accounts.sort();
        accounts.dedup();
        let forgotten = self.sign_ins.forget(accounts).await;
        written.and(forgotten)
    }

    /// The service's origin and the install identity, read together, and whether the plugin may
    /// use the service now.
    async fn service(
        &self,
        plugin_id: &str,
        service_id: &str,
    ) -> Result<(String, String, bool), WebError> {
        let id = service_id.to_owned();
        self.allowances
            .with_view(plugin_id.to_owned(), move |view| {
                let service = view.installed.service(&id).ok_or_else(unknown_service)?;
                Ok((
                    service.origin.clone(),
                    view.installed.install_id.clone(),
                    view.allowed(&id),
                ))
            })
            .await
    }

    pub async fn status(
        &self,
        plugin_id: &str,
        owner_id: &str,
        service_id: &str,
    ) -> Result<WebStatus, WebError> {
        check_owner_ids(plugin_id, owner_id)?;
        check_service_id(service_id)?;
        self.requests.check_owner(plugin_id, owner_id)?;
        let (origin, install, allowed) = self.service(plugin_id, service_id).await?;
        let signed_in = allowed
            && self
                .sign_ins
                .get(&account(plugin_id, &origin, &install))
                .await?
                .is_some();
        Ok(WebStatus { allowed, signed_in })
    }

    pub async fn request(self: &Arc<Self>, planned: Planned) -> Result<Sent, WebError> {
        let (plugin, owner, id) = (
            planned.plugin_id.clone(),
            planned.owner_id.clone(),
            planned.request_id.clone(),
        );
        self.requests.wanted(&plugin, &owner, &id)?;
        let (origin, install, allowed) = self.service(&plugin, &planned.service_id).await?;
        if !allowed {
            return Err(error::not_allowed());
        }
        let account = account(&plugin, &origin, &install);
        let sign_in = if planned.use_sign_in {
            Some(self.sign_ins.get(&account).await?.ok_or_else(signed_out)?)
        } else {
            None
        };
        let clients = self.clients().await?;
        let web = self.clone();
        self.allowances
            .with_view(plugin.clone(), move |view| {
                let service = view
                    .installed
                    .service(&planned.service_id)
                    .ok_or_else(unknown_service)?;
                if !view.allowed(&service.id)
                    || service.origin != origin
                    || view.installed.install_id != install
                {
                    return Err(error::not_allowed());
                }
                if sign_in
                    .as_ref()
                    .is_some_and(|s| !web.sign_ins.current(&account, s))
                {
                    return Err(signed_out());
                }
                let url =
                    address::request_url(&service.origin, &planned.path).ok_or_else(invalid)?;
                let save = planned.save_field.map(|field| SaveJob {
                    field,
                    sign_ins: web.sign_ins.clone(),
                    generation: web.sign_ins.generation(&account),
                    account: account.clone(),
                });
                let job = Job {
                    client: clients.pick(service.practice),
                    method: match planned.method {
                        WebMethod::Get => reqwest::Method::GET,
                        WebMethod::Post => reqwest::Method::POST,
                        WebMethod::Put => reqwest::Method::PUT,
                        WebMethod::Delete => reqwest::Method::DELETE,
                    },
                    url,
                    body: planned.body,
                    sign_in,
                    timeout: std::time::Duration::from_millis(planned.timeout_ms),
                    max_reply: planned.max_reply as usize,
                    save,
                };
                web.requests.enter(
                    Target {
                        plugin: planned.plugin_id,
                        owner: planned.owner_id,
                        id: planned.request_id,
                        service: service.id.clone(),
                        origin: service.origin.clone(),
                    },
                    job,
                )
            })
            .await?;
        Ok(Sent { request_id: id })
    }

    async fn clients(&self) -> Result<http::Clients, WebError> {
        self.clients
            .get_or_try_init(|| async {
                tokio::task::spawn_blocking(http::Clients::new)
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .ok_or_else(|| {
                        WebError::new(
                            ErrorCode::NotReady,
                            "ChemDraft could not prepare a secure connection.",
                        )
                    })
            })
            .await
            .cloned()
    }

    pub async fn sign_out(
        &self,
        plugin_id: &str,
        owner_id: &str,
        service_id: &str,
        used_by: Option<String>,
    ) -> Result<SignedOut, WebError> {
        check_owner_ids(plugin_id, owner_id)?;
        check_service_id(service_id)?;
        if let Some(id) = &used_by {
            check_request_id(id)?;
        }
        self.requests.check_owner(plugin_id, owner_id)?;
        let (origin, install, _) = self.service(plugin_id, service_id).await?;
        let used = used_by.map(|id| {
            self.requests
                .used_sign_in(plugin_id, owner_id, &id, service_id)
        });
        let deleted = self
            .sign_ins
            .sign_out(&account(plugin_id, &origin, &install), used)
            .await?;
        Ok(SignedOut { deleted })
    }

    /// Opens `url` when the plugin's first service is allowed and the page is on a host the
    /// manifest names, or a practice address.
    pub async fn open_page(
        &self,
        plugin_id: &str,
        owner_id: &str,
        url: String,
    ) -> Result<(), WebError> {
        check_owner_ids(plugin_id, owner_id)?;
        self.requests.check_owner(plugin_id, owner_id)?;
        let page = self
            .allowances
            .with_view(plugin_id.to_owned(), move |view| {
                let first = view
                    .installed
                    .services
                    .first()
                    .ok_or_else(error::not_allowed)?;
                if !view.allowed(&first.id) {
                    return Err(error::not_allowed());
                }
                address::page(
                    &url,
                    &view.installed.pages,
                    &view.installed.practice_pages(),
                )
                .ok_or_else(|| WebError::invalid("The page is not on a site this plugin names."))
            })
            .await?;
        let open = self.open.clone();
        tokio::task::spawn_blocking(move || open(page))
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or_else(|| {
                WebError::new(
                    ErrorCode::NotReady,
                    "ChemDraft could not open your web browser.",
                )
            })
    }
}

pub async fn poll(
    requests: &Requests,
    plugin_id: &str,
    owner_id: &str,
    request_id: &str,
    cursor: u64,
    wait_ms: u64,
) -> Result<Poll, WebError> {
    check_owner_ids(plugin_id, owner_id)?;
    check_request_id(request_id)?;
    if wait_ms > 1000 {
        return Err(invalid());
    }
    requests
        .poll(
            plugin_id,
            owner_id,
            request_id,
            cursor,
            std::time::Duration::from_millis(wait_ms),
        )
        .await
}
