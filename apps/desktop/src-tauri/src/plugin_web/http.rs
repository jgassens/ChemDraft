//! The one place that makes a client for plugin web requests.
//!
//! - Redirects are never followed: a 3xx answer comes back as an ordinary reply, and nothing,
//!   least of all a sign-in, is sent anywhere it points.
//! - Nothing is retried.
//! - 15 seconds to connect, 120 seconds without a byte ([`IDLE_TIMEOUT`]); the caller bounds the
//!   whole request.
//! - Our own fixed `User-Agent`, naming only ChemDraft and its version, and no `Referer`.
//! - The system's proxy settings, as ChemDraft's other downloads use them, except that a practice
//!   address on this computer never goes through a proxy.
//! - A sign-in goes only in the `Authorization` header, marked sensitive so that no debug output
//!   shows it. Nothing here logs a request, a header or a reply, and no error holds an address.

use std::time::Duration;

use reqwest::header::{HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use reqwest::{Method, RequestBuilder, Url};
use zeroize::Zeroize;

use super::error::FailCode;
use super::secret::Secret;
use crate::network_error::{
    classify_error, download_tls_policy, DownloadPlatform, NetworkCategory,
};

pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// No byte for this long ends a request, however long the whole may take.
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(120);

/// `ChemDraft/<version>`.
pub fn user_agent() -> String {
    format!("ChemDraft/{}", env!("CARGO_PKG_VERSION"))
}

/// The two clients, made once: loading the system's certificates is slow.
#[derive(Clone)]
pub struct Clients {
    remote: reqwest::Client,
    local: reqwest::Client,
}

impl Clients {
    pub fn new() -> Result<Self, FailCode> {
        Ok(Clients {
            remote: client(false)?,
            local: client(true)?,
        })
    }

    /// `this_computer` is true only for a practice address.
    pub fn pick(&self, this_computer: bool) -> reqwest::Client {
        if this_computer {
            self.local.clone()
        } else {
            self.remote.clone()
        }
    }
}

/// A client for one kind of address. `this_computer` is true only for a practice address.
fn client(this_computer: bool) -> Result<reqwest::Client, FailCode> {
    let policy = download_tls_policy(DownloadPlatform::current());
    let mut builder = reqwest::Client::builder()
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::none())
        .tls_built_in_webpki_certs(policy.webpki_roots)
        .tls_built_in_native_certs(policy.native_roots)
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(IDLE_TIMEOUT)
        .user_agent(user_agent())
        .referer(false);
    if this_computer {
        builder = builder.no_proxy();
    }
    builder.build().map_err(|_| FailCode::Unreachable)
}

/// A request with an optional JSON body, and the sign-in (if any) in the `Authorization` header
/// and nowhere else.
pub fn request(
    client: &reqwest::Client,
    method: Method,
    url: Url,
    sign_in: Option<&Secret>,
    body: Option<Vec<u8>>,
) -> Result<RequestBuilder, FailCode> {
    let mut request = client.request(method, url);
    if let Some(sign_in) = sign_in {
        request = request.header(AUTHORIZATION, bearer(sign_in)?);
    }
    if let Some(body) = body {
        request = request.header(CONTENT_TYPE, "application/json").body(body);
    }
    Ok(request)
}

/// `Bearer <sign-in>`, marked sensitive. The text built on the way is wiped.
fn bearer(sign_in: &Secret) -> Result<HeaderValue, FailCode> {
    let mut text = format!("Bearer {}", sign_in.expose_for_request_header());
    let value = HeaderValue::from_str(&text);
    text.zeroize();
    let mut value = value.map_err(|_| FailCode::BadReply)?;
    value.set_sensitive(true);
    Ok(value)
}

pub fn classify(error: &reqwest::Error) -> FailCode {
    // Only the category is used: the error's own text holds the address.
    match classify_error(error, "service").category {
        NetworkCategory::Timeout => FailCode::TimedOut,
        NetworkCategory::CertificateUntrusted
        | NetworkCategory::CertificateOther
        | NetworkCategory::TlsOther => FailCode::Insecure,
        _ => FailCode::Unreachable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sign_in_header_is_sensitive() {
        let good = bearer(&Secret::parse("test-key-1".into()).unwrap()).unwrap();
        assert!(good.is_sensitive());
        assert_eq!(format!("{good:?}"), "Sensitive");
        // The secret type admits only visible ASCII, which a header always takes.
        assert!(bearer(&Secret::parse("~!#$%&'*+-.^_`|".into()).unwrap()).is_ok());
    }

    #[test]
    fn the_clients_are_built_for_both_kinds_of_address() {
        assert!(Clients::new().is_ok());
    }

    #[test]
    fn the_user_agent_names_only_chemdraft_and_its_version() {
        let agent = user_agent();
        assert!(agent.starts_with("ChemDraft/"));
        assert!(agent
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "/.-".contains(c)));
    }
}
