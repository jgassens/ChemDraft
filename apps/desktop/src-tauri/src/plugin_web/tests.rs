//! Plugin web access end to end, against the local fake server. The service's origin is replaced
//! by the fake server's practice address; no test touches the real password store.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::address::parse_practice;
use super::allowances::{AllowanceLock, Allowances};
use super::error::{ErrorCode, FailCode, WebError};
use super::fake::{Fake, Recorded, Response};
use super::key_store::{DeleteOutcome, Kept, KeyStore, KeyStoreError};
use super::manifest::tests::{install, main_service, manifest, temp_dir, PLUGIN};
use super::ops::{self, SendRequest, Web};
use super::requests::{Requests, Saved, Status, StopReason};
use super::secret::Secret;
use super::sign_ins::SignIns;

const OWNER: &str = "window-1";

/// A password store in memory that can be told to refuse writes.
#[derive(Default)]
struct TestStore {
    keys: Mutex<HashMap<String, String>>,
    refuse_set: AtomicBool,
    /// Deleting finds no password store to reach.
    no_store: AtomicBool,
}

impl TestStore {
    fn held(&self) -> HashMap<String, String> {
        self.keys.lock().unwrap().clone()
    }
}

impl KeyStore for TestStore {
    fn get(&self, id: &str) -> Result<Option<Secret>, KeyStoreError> {
        Ok(self
            .keys
            .lock()
            .unwrap()
            .get(id)
            .map(|t| Secret::parse(t.clone()).unwrap()))
    }

    fn set(&self, id: &str, key: &Secret) -> Result<Kept, KeyStoreError> {
        if self.refuse_set.load(Ordering::SeqCst) {
            return Err(KeyStoreError::Refused);
        }
        self.keys
            .lock()
            .unwrap()
            .insert(id.into(), key.expose_for_request_header().into());
        Ok(Kept::InPasswordStore)
    }

    fn delete(&self, id: &str) -> Result<DeleteOutcome, KeyStoreError> {
        if self.no_store.load(Ordering::SeqCst) {
            return Ok(DeleteOutcome::StoreNotReached);
        }
        Ok(match self.keys.lock().unwrap().remove(id) {
            Some(_) => DeleteOutcome::Removed,
            None => DeleteOutcome::NotFound,
        })
    }
}

struct Harness {
    fake: Fake,
    dir: std::path::PathBuf,
    web: Arc<Web>,
    store: Arc<TestStore>,
    opened: Arc<Mutex<Vec<String>>>,
}

async fn harness_with<F>(name: &str, linger: Duration, handler: F) -> Harness
where
    F: Fn(&Recorded) -> Response + Send + Sync + 'static,
{
    let fake = Fake::start(handler).await;
    let dir = temp_dir(name);
    install(&dir, "i-1", &manifest(main_service()));
    let practice = parse_practice(&format!("{PLUGIN}/main={}", fake.address()));
    let store = Arc::new(TestStore::default());
    let requests = Requests::with_linger(linger);
    let opened = Arc::new(Mutex::new(Vec::new()));
    let log = opened.clone();
    let web = Arc::new(Web {
        allowances: Allowances::new(
            AllowanceLock::default(),
            requests.clone(),
            Some(dir.join("local")),
            Some(dir.clone()),
            practice,
        ),
        requests,
        sign_ins: SignIns::new(store.clone(), Duration::from_secs(5)),
        open: Arc::new(move |page| {
            log.lock().unwrap().push(page);
            Ok(())
        }),
        clients: Default::default(),
    });
    Harness {
        fake,
        dir,
        web,
        store,
        opened,
    }
}

async fn harness<F>(name: &str, handler: F) -> Harness
where
    F: Fn(&Recorded) -> Response + Send + Sync + 'static,
{
    harness_with(name, Duration::from_secs(60), handler).await
}

impl Harness {
    fn account(&self) -> String {
        self.account_of("installed:i-1")
    }

    fn account_of(&self, install: &str) -> String {
        super::sign_ins::account(PLUGIN, &self.fake.address(), install)
    }

    async fn allow(&self) {
        let described = self.web.describe(PLUGIN.into()).await.unwrap();
        self.web
            .allow(
                PLUGIN.into(),
                "main".into(),
                described.install_id,
                described.services[0].host.clone(),
                true,
            )
            .await
            .unwrap();
    }

    async fn send(&self, extra: Value) -> Result<String, WebError> {
        let mut request = json!({
            "pluginId": PLUGIN, "ownerId": OWNER, "serviceId": "main",
            "method": "GET", "path": "/v1/x",
        });
        for (k, v) in extra.as_object().unwrap() {
            request[k] = v.clone();
        }
        let request: SendRequest = serde_json::from_value(request).map_err(|_| ops::invalid())?;
        Ok(self
            .web
            .request(ops::check_request(request)?)
            .await?
            .request_id)
    }

    async fn poll(&self, id: &str, cursor: u64) -> Result<super::requests::Poll, WebError> {
        ops::poll(&self.web.requests, PLUGIN, OWNER, id, cursor, 1000).await
    }

    /// Polls until the request ends; the end has then been delivered but not polled past.
    async fn finish(&self, id: &str) -> (String, Status) {
        let (mut text, mut cursor) = (String::new(), 0);
        loop {
            let poll = self.poll(id, cursor).await.unwrap();
            text.push_str(&poll.text);
            cursor = poll.next_cursor;
            if !matches!(poll.status, Status::Running { .. }) {
                return (text, poll.status);
            }
        }
    }

    /// Waits until the request has some reply text.
    async fn started(&self, id: &str) {
        for _ in 0..100 {
            if !self.poll(id, 0).await.unwrap().text.is_empty() {
                return;
            }
        }
        panic!("the request never started");
    }

    async fn save_sign_in(&self, id: &str) -> Status {
        let id = self
            .send(json!({ "requestId": id, "method": "POST", "path": "/signin", "saveSignIn": { "field": "token" } }))
            .await
            .unwrap();
        self.finish(&id).await.1
    }
}

fn finished(http_status: u16) -> Status {
    Status::Finished {
        http_status,
        sign_in_saved: None,
    }
}

fn failed(code: FailCode) -> Status {
    Status::Failed {
        code,
        message: code.sentence(),
    }
}

/// Signs in with whatever key the path names, `/signin` meaning test-key-1.
fn service(request: &Recorded) -> Response {
    match request.path.as_str() {
        "/signin" => Response::json(200, r#"{"token":"test-key-1","user":"u"}"#),
        "/signin2" => Response::json(200, r#"{"token":"test-key-2"}"#),
        "/expired" => Response::json(401, r#"{"error":"sign in again"}"#),
        _ => Response::json(200, r#"{"ok":true}"#),
    }
}

#[tokio::test]
async fn a_request_goes_to_the_named_service_with_its_method_path_and_body() {
    let h = harness("send", service).await;
    h.allow().await;
    let id = h
        .send(json!({ "requestId": "r1", "method": "POST", "path": "/v1/things?x=1", "body": { "a": [1, "b"] } }))
        .await
        .unwrap();
    assert_eq!(id, "r1");
    assert_eq!(
        h.finish("r1").await,
        (r#"{"ok":true}"#.into(), finished(200))
    );
    let seen = h.fake.requests();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].method, "POST");
    assert_eq!(seen[0].path, "/v1/things?x=1");
    assert_eq!(seen[0].header("content-type"), Some("application/json"));
    assert_eq!(seen[0].json(), json!({ "a": [1, "b"] }));
    assert_eq!(
        seen[0].header("user-agent"),
        Some(super::http::user_agent().as_str())
    );
    assert!(seen[0].header("authorization").is_none());
    assert!(seen[0].header("referer").is_none());

    for (method, body) in [("PUT", Some(json!(null))), ("DELETE", None), ("GET", None)] {
        let mut extra = json!({ "requestId": format!("m-{method}"), "method": method });
        if let Some(body) = body {
            extra["body"] = body;
        }
        h.send(extra).await.unwrap();
        assert_eq!(h.finish(&format!("m-{method}")).await.1, finished(200));
    }
    let seen = h.fake.requests();
    assert_eq!(seen[1].method, "PUT");
    assert_eq!(seen[1].body, b"null");
    assert_eq!(seen[2].method, "DELETE");
    assert!(seen[2].body.is_empty());
}

#[tokio::test]
async fn nothing_is_sent_without_the_allowance_and_status_never_uses_the_network() {
    let h = harness("allowed", service).await;
    let status = h.web.status(PLUGIN, OWNER, "main").await.unwrap();
    assert!(!status.allowed && !status.signed_in);
    let refused = h.send(json!({ "requestId": "r1" })).await.unwrap_err();
    assert_eq!(refused.code, ErrorCode::NotAllowed);

    // A no is saved and still sends nothing.
    let described = h.web.describe(PLUGIN.into()).await.unwrap();
    h.web
        .allow(
            PLUGIN.into(),
            "main".into(),
            described.install_id,
            described.services[0].host.clone(),
            false,
        )
        .await
        .unwrap();
    assert_eq!(
        h.send(json!({ "requestId": "r2" })).await.unwrap_err().code,
        ErrorCode::NotAllowed
    );
    assert!(h.fake.requests().is_empty());

    h.allow().await;
    let status = h.web.status(PLUGIN, OWNER, "main").await.unwrap();
    assert!(status.allowed && !status.signed_in);
    assert!(h.fake.requests().is_empty());
    assert_eq!(
        h.save_sign_in("s1").await,
        Status::Finished {
            http_status: 200,
            sign_in_saved: Some(Saved::Stored)
        }
    );
    let status = h.web.status(PLUGIN, OWNER, "main").await.unwrap();
    assert!(status.allowed && status.signed_in);
    assert_eq!(h.fake.requests().len(), 1);
    assert_eq!(
        h.web.status(PLUGIN, OWNER, "other").await.unwrap_err().code,
        ErrorCode::InvalidArgs
    );
}

#[tokio::test]
async fn describe_reads_the_installed_manifest() {
    let h = harness("describe", service).await;
    let described = serde_json::to_value(h.web.describe(PLUGIN.into()).await.unwrap()).unwrap();
    let host = h.fake.address().trim_start_matches("http://").to_owned();
    assert_eq!(
        described,
        json!({
            "installId": "installed:i-1#0",
            "services": [{
                "id": "main", "label": "Example service", "host": host,
                "origin": h.fake.address(), "granted": false, "practice": true
            }],
            "pages": ["pay.example.org"]
        })
    );
    h.allow().await;
    let described = h.web.describe(PLUGIN.into()).await.unwrap();
    assert!(described.services[0].granted);
    assert_eq!(h.web.allowances().await.unwrap().len(), 1);
}

#[tokio::test]
async fn any_status_is_an_answer_and_a_redirect_is_not_followed() {
    let elsewhere = Fake::start(|_| Response::json(200, "{}")).await;
    let target = format!("{}/stolen", elsewhere.address());
    let h = harness("status", move |r| match r.path.as_str() {
        "/signin" => Response::json(200, r#"{"token":"test-key-1"}"#),
        "/404" => Response::text(404, "missing"),
        "/500" => Response::json(500, r#"{"error":"x"}"#),
        path => Response::redirect(path[1..].parse().unwrap(), &target),
    })
    .await;
    h.allow().await;
    h.save_sign_in("s").await;
    assert_eq!(
        h.send(json!({ "requestId": "a", "path": "/404" }))
            .await
            .unwrap(),
        "a"
    );
    assert_eq!(h.finish("a").await, ("missing".into(), finished(404)));
    h.send(json!({ "requestId": "b", "path": "/500" }))
        .await
        .unwrap();
    assert_eq!(h.finish("b").await.1, finished(500));
    for status in [301u16, 302, 303, 307, 308] {
        let id = format!("redirect-{status}");
        h.send(json!({ "requestId": id, "method": "POST", "path": format!("/{status}"), "body": {}, "useSignIn": true }))
            .await
            .unwrap();
        assert_eq!(h.finish(&id).await.1, finished(status));
    }
    assert!(elsewhere.requests().is_empty());
}

#[tokio::test]
async fn the_reply_counter_counts_across_lines_and_chunks() {
    let h = harness("counter", |r| match r.path.as_str() {
        "/chunks" => Response::chunked(&["line\n".repeat(600), "line\n".repeat(600)]),
        "/one" => Response::text(200, &"x".repeat(5000)),
        _ => Response::chunked(&["a".repeat(2500), "b".repeat(2500)]),
    })
    .await;
    h.allow().await;
    h.send(json!({ "requestId": "lines", "path": "/chunks", "maxReplyBytes": 4000 }))
        .await
        .unwrap();
    let (text, status) = h.finish("lines").await;
    assert_eq!(status, failed(FailCode::ReplyTooLarge));
    assert!(text.len() <= 4000);
    h.send(json!({ "requestId": "exact", "path": "/x", "maxReplyBytes": 5000 }))
        .await
        .unwrap();
    assert_eq!(h.finish("exact").await.0.len(), 5000);
    h.send(json!({ "requestId": "over", "path": "/x", "maxReplyBytes": 4999 }))
        .await
        .unwrap();
    assert_eq!(h.finish("over").await.1, failed(FailCode::ReplyTooLarge));
    // A stated length over the limit is refused before any byte is read.
    h.send(json!({ "requestId": "stated", "path": "/one", "maxReplyBytes": 4999 }))
        .await
        .unwrap();
    assert_eq!(
        h.finish("stated").await,
        (String::new(), failed(FailCode::ReplyTooLarge))
    );
}

#[tokio::test]
async fn reply_text_is_utf8_and_the_cursor_is_a_character_boundary() {
    let h = harness("utf8", |_| Response::text(200, "aé€😀")).await;
    h.allow().await;
    h.send(json!({ "requestId": "u" })).await.unwrap();
    let (text, status) = h.finish("u").await;
    assert_eq!(text, "aé€😀");
    assert_eq!(status, finished(200));
    for cursor in [2, 100] {
        assert_eq!(
            h.poll("u", cursor).await.unwrap_err().code,
            ErrorCode::InvalidArgs
        );
    }
    assert_eq!(h.poll("u", 3).await.unwrap().text, "€😀");
}

#[tokio::test]
async fn a_sign_in_is_saved_from_its_field_and_never_handed_on() {
    let h = harness("save", |r| match r.path.as_str() {
        "/signin" => Response::json(200, r#"{"token":"test-key-1","user":"u"}"#),
        "/nofield" => Response::json(200, r#"{"user":"u"}"#),
        "/refused" => Response::json(401, r#"{"token":"test-key-9","error":"no"}"#),
        _ => Response::json(200, "{}"),
    })
    .await;
    h.allow().await;
    h.send(json!({ "requestId": "s", "method": "POST", "path": "/signin", "saveSignIn": { "field": "token" } }))
        .await
        .unwrap();
    let (text, status) = h.finish("s").await;
    assert_eq!(text, r#"{"user":"u"}"#);
    assert_eq!(
        status,
        Status::Finished {
            http_status: 200,
            sign_in_saved: Some(Saved::Stored)
        }
    );
    assert_eq!(h.store.held()[&h.account()], "test-key-1");

    h.send(json!({ "requestId": "n", "path": "/nofield", "saveSignIn": { "field": "token" } }))
        .await
        .unwrap();
    assert_eq!(
        h.finish("n").await,
        (String::new(), failed(FailCode::BadReply))
    );
    h.send(json!({ "requestId": "r", "path": "/refused", "saveSignIn": { "field": "token" } }))
        .await
        .unwrap();
    assert_eq!(
        h.finish("r").await,
        (r#"{"error":"no"}"#.into(), finished(401))
    );
    assert_eq!(h.store.held()[&h.account()], "test-key-1");

    // The saved sign-in goes in the Authorization header of a request that asks for it.
    h.send(json!({ "requestId": "use", "useSignIn": true }))
        .await
        .unwrap();
    h.finish("use").await;
    let seen = h.fake.requests();
    assert_eq!(
        seen.last().unwrap().header("authorization"),
        Some("Bearer test-key-1")
    );
    assert!(!seen.last().unwrap().path.contains("test-key"));

    // A password store that refuses keeps it until quit.
    h.store.refuse_set.store(true, Ordering::SeqCst);
    h.send(json!({ "requestId": "q", "path": "/signin", "saveSignIn": { "field": "token" } }))
        .await
        .unwrap();
    assert_eq!(
        h.finish("q").await.1,
        Status::Finished {
            http_status: 200,
            sign_in_saved: Some(Saved::UntilQuit)
        }
    );
}

#[tokio::test]
async fn use_sign_in_without_one_is_refused_and_save_is_bounded() {
    let h = harness("signed-out", service).await;
    h.allow().await;
    assert_eq!(
        h.send(json!({ "requestId": "u", "useSignIn": true }))
            .await
            .unwrap_err()
            .code,
        ErrorCode::SignedOut
    );
    assert_eq!(
        h.send(
            json!({ "requestId": "s", "saveSignIn": { "field": "token" }, "maxReplyBytes": 65537 })
        )
        .await
        .unwrap_err()
        .code,
        ErrorCode::InvalidArgs
    );
    assert!(h.fake.requests().is_empty());
}

#[tokio::test]
async fn nothing_is_delivered_from_a_chunk_that_completes_the_sign_in() {
    let h = harness("echo", |r| match r.path.as_str() {
        "/signin" => Response::json(200, r#"{"token":"test-key-1"}"#),
        "/whole" => Response::text(200, "your sign-in is test-key-1, see"),
        _ => Response::chunked(&["hello ".into(), "test-ke".into(), "y-1 tail".into()]),
    })
    .await;
    h.allow().await;
    h.save_sign_in("s").await;
    h.send(json!({ "requestId": "split", "useSignIn": true }))
        .await
        .unwrap();
    let (text, status) = h.finish("split").await;
    assert_eq!(status, failed(FailCode::BadReply));
    assert!("hello test-ke".starts_with(&text), "{text}");
    assert!(!text.contains("test-key-1"));
    h.send(json!({ "requestId": "whole", "path": "/whole", "useSignIn": true }))
        .await
        .unwrap();
    assert_eq!(
        h.finish("whole").await,
        (String::new(), failed(FailCode::BadReply))
    );
    // Without the sign-in sent, the same reply passes.
    h.send(json!({ "requestId": "plain", "path": "/whole" }))
        .await
        .unwrap();
    assert_eq!(h.finish("plain").await.1, finished(200));
}

#[tokio::test]
async fn a_reply_of_any_status_is_refused_that_holds_the_sign_in_as_json_writes_it() {
    let h = harness("echo-json", |r| match r.path.as_str() {
        "/signin" => Response::json(200, r#"{"token":"te\"st-key"}"#),
        "/error" => Response::json(500, r#"{"error":"bad te\"st-key"}"#),
        _ => Response::chunked(&[r#"{"error":"bad te\"s"#.into(), r#"t-key"}"#.into()]),
    })
    .await;
    h.allow().await;
    h.save_sign_in("s").await;
    for (id, path) in [("whole", "/error"), ("split", "/split")] {
        h.send(json!({ "requestId": id, "path": path, "useSignIn": true }))
            .await
            .unwrap();
        let (text, status) = h.finish(id).await;
        assert_eq!(status, failed(FailCode::BadReply), "{id}");
        assert!(
            !text.contains("te\\\"s") && !text.contains("te\"s"),
            "{id}: {text}"
        );
    }
}

#[tokio::test]
async fn an_old_requests_sign_out_with_used_by_leaves_a_newer_sign_in() {
    let h = harness("used-by", service).await;
    h.allow().await;
    h.save_sign_in("s1").await;
    h.send(json!({ "requestId": "old", "path": "/expired", "useSignIn": true }))
        .await
        .unwrap();
    assert_eq!(h.finish("old").await.1, finished(401));
    h.send(json!({ "requestId": "s2", "path": "/signin2", "saveSignIn": { "field": "token" } }))
        .await
        .unwrap();
    h.finish("s2").await;
    let late = h
        .web
        .sign_out(PLUGIN, OWNER, "main", Some("old".into()))
        .await
        .unwrap();
    assert!(!late.deleted);
    assert_eq!(h.store.held()[&h.account()], "test-key-2");
    assert!(h.web.status(PLUGIN, OWNER, "main").await.unwrap().signed_in);

    h.send(json!({ "requestId": "new", "path": "/expired", "useSignIn": true }))
        .await
        .unwrap();
    h.finish("new").await;
    assert!(
        h.web
            .sign_out(PLUGIN, OWNER, "main", Some("new".into()))
            .await
            .unwrap()
            .deleted
    );
    assert!(h.store.held().is_empty());
    assert!(!h.web.status(PLUGIN, OWNER, "main").await.unwrap().signed_in);
    // A request that is gone, or sent no sign-in, deletes nothing.
    h.save_sign_in("s3").await;
    for used in ["gone", "s3"] {
        assert!(
            !h.web
                .sign_out(PLUGIN, OWNER, "main", Some(used.into()))
                .await
                .unwrap()
                .deleted
        );
    }
    assert!(
        h.web
            .sign_out(PLUGIN, OWNER, "main", None)
            .await
            .unwrap()
            .deleted
    );
    assert!(
        !h.web
            .sign_out(PLUGIN, OWNER, "main", None)
            .await
            .unwrap()
            .deleted
    );
}

/// Signing out, or taking the allowance back, as the next two tests do it.
#[derive(Clone, Copy)]
enum Leave {
    SignOut,
    TakeBack,
}

impl Harness {
    async fn leave(&self, how: Leave) -> Result<bool, WebError> {
        match how {
            Leave::TakeBack => self
                .web
                .disallow(PLUGIN.into(), Some("main".into()))
                .await
                .map(|_| true),
            Leave::SignOut => self
                .web
                .sign_out(PLUGIN, OWNER, "main", None)
                .await
                .map(|out| out.deleted),
        }
    }

    /// Saves a sign-in that only the process holds, because the store refuses the save.
    async fn save_in_memory_only(&self, id: &str) {
        self.store.refuse_set.store(true, Ordering::SeqCst);
        assert_eq!(
            self.save_sign_in(id).await,
            Status::Finished {
                http_status: 200,
                sign_in_saved: Some(Saved::UntilQuit)
            }
        );
    }
}

/// Signing out, and taking the allowance back, with no password store to reach.
#[tokio::test]
async fn without_a_password_store_a_copy_that_may_remain_is_not_known_to_be_gone() {
    for how in [Leave::SignOut, Leave::TakeBack] {
        let h = harness("no-store", service).await;
        h.allow().await;
        // Saved in the password store, which then cannot be reached: a copy may be there.
        h.save_sign_in("s").await;
        h.store.no_store.store(true, Ordering::SeqCst);
        let refused = h.leave(how).await.unwrap_err();
        assert_eq!(refused.code, ErrorCode::PasswordStore);
        assert!(refused.message.contains("could not remove"));
        // The sign-in is forgotten in memory all the same.
        assert!(h.web.sign_ins.get(&h.account()).await.unwrap().is_none());

        // A sign-in kept in memory only, after the store refused the save, is not known to be the
        // only one: the earlier copy was never confirmed deleted.
        h.allow().await;
        h.save_in_memory_only("m").await;
        let refused = h.leave(how).await.unwrap_err();
        assert_eq!(refused.code, ErrorCode::PasswordStore);
        assert!(h.web.sign_ins.get(&h.account()).await.unwrap().is_none());
        assert!(h.store.held().contains_key(&h.account()));

        // Signed in through the store in an earlier run, never read in this one: it may be there.
        assert_eq!(
            h.leave(how).await.unwrap_err().code,
            ErrorCode::PasswordStore
        );
    }
}

/// A failed deletion sets the flag, so a later memory-only sign-in is not reported as removed.
#[tokio::test]
async fn a_failed_deletion_of_an_unread_entry_keeps_a_later_in_memory_sign_in_unclean() {
    for how in [Leave::SignOut, Leave::TakeBack] {
        let store = Arc::new(TestStore::default());
        let account = "p http://x i-1".to_string();
        // An earlier run saved an entry; this run never reads it.
        store
            .keys
            .lock()
            .unwrap()
            .insert(account.clone(), "s".repeat(8));
        let sign_ins = SignIns::new(store.clone(), Duration::from_secs(5));
        store.no_store.store(true, Ordering::SeqCst);
        store.refuse_set.store(true, Ordering::SeqCst);
        let leave = |s: Arc<SignIns>, a: String| async move {
            match how {
                Leave::SignOut => s.sign_out(&a, None).await.map(|_| ()),
                Leave::TakeBack => s.forget(vec![a]).await,
            }
        };
        assert!(leave(sign_ins.clone(), account.clone()).await.is_err());
        // Signed in again in memory only; leaving must not claim a clean removal.
        let g = sign_ins.generation(&account);
        sign_ins
            .save(&account, Secret::parse("t".repeat(8)).unwrap(), g)
            .await
            .unwrap();
        assert!(leave(sign_ins.clone(), account.clone()).await.is_err());
        assert!(store.held().contains_key(&account));
    }
}

/// With no password store from the start, signing in and leaving twice works.
#[tokio::test]
async fn with_no_password_store_signing_in_and_out_twice_works() {
    for how in [Leave::SignOut, Leave::TakeBack] {
        let h = harness("no-store-twice", service).await;
        h.store.no_store.store(true, Ordering::SeqCst);
        for id in ["m1", "m2"] {
            h.allow().await;
            h.save_in_memory_only(id).await;
            assert!(h.leave(how).await.unwrap());
        }
    }
}

#[tokio::test]
async fn a_sign_in_that_was_only_ever_in_memory_is_removed_cleanly() {
    for how in [Leave::SignOut, Leave::TakeBack] {
        let h = harness("memory-only", service).await;
        h.allow().await;
        h.store.no_store.store(true, Ordering::SeqCst);
        h.save_in_memory_only("m").await;
        assert!(h.web.status(PLUGIN, OWNER, "main").await.unwrap().signed_in);
        assert!(h.leave(how).await.unwrap());
        assert!(h.web.sign_ins.get(&h.account()).await.unwrap().is_none());
    }
}

#[tokio::test]
async fn once_a_deletion_reaches_the_store_a_later_memory_only_sign_in_is_removed_cleanly() {
    for how in [Leave::SignOut, Leave::TakeBack] {
        let h = harness("deleted-later", service).await;
        h.allow().await;
        h.save_sign_in("s").await;
        h.store.no_store.store(true, Ordering::SeqCst);
        assert_eq!(
            h.leave(how).await.unwrap_err().code,
            ErrorCode::PasswordStore
        );
        assert_eq!(h.store.held().len(), 1);

        // The store can be reached now, and the deletion is confirmed.
        h.store.no_store.store(false, Ordering::SeqCst);
        h.allow().await;
        h.leave(how).await.unwrap();
        assert!(h.store.held().is_empty());

        // The store is unreachable again and the next sign-in is memory only: nothing remains.
        h.store.no_store.store(true, Ordering::SeqCst);
        h.allow().await;
        h.save_in_memory_only("m").await;
        assert!(h.leave(how).await.unwrap());
    }
}

#[tokio::test]
async fn a_replaced_install_does_not_read_the_sign_in_of_the_old_one() {
    let h = harness("replaced", service).await;
    h.allow().await;
    h.save_sign_in("s").await;
    assert!(h.store.held().contains_key(&h.account_of("installed:i-1")));

    // The same plugin id and origin, installed again. The old entry cannot be deleted.
    install(&h.dir, "i-2", &manifest(main_service()));
    h.store.no_store.store(true, Ordering::SeqCst);
    assert_eq!(
        h.web.disallow(PLUGIN.into(), None).await.unwrap_err().code,
        ErrorCode::PasswordStore
    );
    assert!(h.store.held().contains_key(&h.account_of("installed:i-1")));
    h.allow().await;
    let status = h.web.status(PLUGIN, OWNER, "main").await.unwrap();
    assert!(status.allowed && !status.signed_in);
    assert_eq!(
        h.send(json!({ "requestId": "r", "useSignIn": true }))
            .await
            .unwrap_err()
            .code,
        ErrorCode::SignedOut
    );

    // Signed in again, the new install keeps its own entry beside the old one.
    h.store.no_store.store(false, Ordering::SeqCst);
    h.save_sign_in("s2").await;
    assert_eq!(h.store.held().len(), 2);
    assert!(h.web.status(PLUGIN, OWNER, "main").await.unwrap().signed_in);
}

#[tokio::test]
async fn an_update_that_keeps_the_install_keeps_the_sign_in() {
    let h = harness("update-keeps", service).await;
    h.allow().await;
    h.save_sign_in("s").await;
    install(
        &h.dir,
        "i-1",
        &manifest(
            json!([{ "id": "main", "label": "Renamed service", "origin": "https://api.example.org" }]),
        ),
    );
    let status = h.web.status(PLUGIN, OWNER, "main").await.unwrap();
    assert!(status.allowed && status.signed_in);
    h.send(json!({ "requestId": "r", "useSignIn": true }))
        .await
        .unwrap();
    assert_eq!(h.finish("r").await.1, finished(200));
    assert_eq!(h.store.held().len(), 1);
}

#[tokio::test]
async fn taking_the_allowance_back_stops_a_request_in_flight() {
    let h = harness("withdraw", |r| match r.path.as_str() {
        "/signin" => Response::json(200, r#"{"token":"test-key-1"}"#),
        _ => Response::stalled(200, "partial"),
    })
    .await;
    h.allow().await;
    h.save_sign_in("s").await;
    h.send(json!({ "requestId": "long", "useSignIn": true }))
        .await
        .unwrap();
    h.started("long").await;
    assert_eq!(
        h.poll("long", 0).await.unwrap().status,
        Status::Running {
            http_status: Some(200)
        }
    );
    h.web
        .disallow(PLUGIN.into(), Some("main".into()))
        .await
        .unwrap();
    let (_, status) = h.finish("long").await;
    assert_eq!(
        status,
        Status::Stopped {
            reason: StopReason::NotAllowed
        }
    );
    for _ in 0..100 {
        if h.fake.hung_up() == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(h.fake.hung_up(), 1);
    assert!(h.store.held().is_empty());
    assert!(h.web.allowances().await.unwrap().is_empty());
    assert_eq!(
        h.send(json!({ "requestId": "after" }))
            .await
            .unwrap_err()
            .code,
        ErrorCode::NotAllowed
    );
}

#[tokio::test]
async fn uninstalling_removes_allowances_and_sign_ins_even_without_the_manifest() {
    let h = harness("uninstall", service).await;
    h.allow().await;
    h.save_sign_in("s").await;
    assert_eq!(h.store.held().len(), 1);
    assert!(h.store.held().contains_key(&h.account_of("installed:i-1")));
    std::fs::remove_file(h.dir.join("installed-plugins.json")).unwrap();
    h.web.disallow(PLUGIN.into(), None).await.unwrap();
    assert!(h.store.held().is_empty());
    install(&h.dir, "i-1", &manifest(main_service()));
    assert!(h.web.allowances().await.unwrap().is_empty());
    assert!(!h.web.status(PLUGIN, OWNER, "main").await.unwrap().allowed);
}

#[tokio::test]
async fn per_request_records_and_tasks_are_gone_after_the_end() {
    let h = harness_with("records", Duration::from_millis(200), |r| {
        match r.path.as_str() {
            "/stall" => Response::stalled(200, "partial"),
            _ => Response::text(200, "done"),
        }
    })
    .await;
    h.allow().await;

    // Polled past the end.
    h.send(json!({ "requestId": "a" })).await.unwrap();
    assert_eq!(h.finish("a").await, ("done".into(), finished(200)));
    assert_eq!(h.web.requests.record_count(), 1);
    let past = h.poll("a", 4).await.unwrap();
    assert_eq!(past.text, "");
    assert_eq!(h.web.requests.record_count(), 0);
    assert_eq!(h.web.requests.live_tasks(), 0);
    assert_eq!(
        h.poll("a", 4).await.unwrap_err().code,
        ErrorCode::UnknownRequest
    );

    // Not polled past: gone when it has lingered.
    h.send(json!({ "requestId": "b" })).await.unwrap();
    h.finish("b").await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(h.web.requests.record_count(), 0);
    assert_eq!(h.web.requests.live_tasks(), 0);

    // Cancelled while running, then polled past.
    h.send(json!({ "requestId": "c", "path": "/stall" }))
        .await
        .unwrap();
    h.started("c").await;
    h.web.requests.cancel(PLUGIN, OWNER, "c").unwrap();
    let (text, status) = h.finish("c").await;
    assert_eq!(text, "partial");
    assert_eq!(
        status,
        Status::Stopped {
            reason: StopReason::Cancelled
        }
    );
    h.poll("c", 7).await.unwrap();
    assert_eq!(h.web.requests.record_count(), 0);

    // An ended request that is cancelled is forgotten at once.
    h.send(json!({ "requestId": "d" })).await.unwrap();
    h.finish("d").await;
    h.web.requests.cancel(PLUGIN, OWNER, "d").unwrap();
    assert_eq!(h.web.requests.record_count(), 0);
    assert_eq!(h.web.requests.live_tasks(), 0);

    // Released with the window: running and ended requests both go.
    h.send(json!({ "requestId": "e", "path": "/stall" }))
        .await
        .unwrap();
    h.send(json!({ "requestId": "f" })).await.unwrap();
    h.started("e").await;
    h.finish("f").await;
    let lock = AllowanceLock::default();
    lock.release(&h.web.requests, PLUGIN, OWNER).await.unwrap();
    assert_eq!(h.web.requests.record_count(), 0);
    assert_eq!(h.web.requests.live_tasks(), 0);
    assert_eq!(h.poll("e", 0).await.unwrap_err().code, ErrorCode::Cancelled);
    assert_eq!(
        h.send(json!({ "requestId": "g" })).await.unwrap_err().code,
        ErrorCode::Cancelled
    );
    for _ in 0..100 {
        if h.fake.hung_up() == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(h.fake.hung_up(), 2);
}

#[tokio::test]
async fn four_requests_run_at_a_time_and_a_whole_request_times_out() {
    let h = harness("busy", |_| Response::stalled(200, "partial")).await;
    h.allow().await;
    for i in 0..4 {
        h.send(json!({ "requestId": format!("r{i}"), "timeoutMs": 2000 }))
            .await
            .unwrap();
    }
    for i in 0..4 {
        h.started(&format!("r{i}")).await;
    }
    assert_eq!(
        h.send(json!({ "requestId": "r4" })).await.unwrap_err().code,
        ErrorCode::Busy
    );
    let (text, status) = h.finish("r0").await;
    assert_eq!(text, "partial");
    assert_eq!(
        status,
        Status::Stopped {
            reason: StopReason::Timeout
        }
    );
    for i in 1..4 {
        h.finish(&format!("r{i}")).await;
    }
    h.send(json!({ "requestId": "r5", "timeoutMs": 1000 }))
        .await
        .unwrap();
}

#[tokio::test]
async fn small_replies_read_to_their_end_never_make_the_plugin_busy() {
    let h = harness("many", service).await;
    h.allow().await;
    for i in 0..40 {
        let id = format!("r{i}");
        h.send(json!({ "requestId": id })).await.unwrap();
        assert_eq!(h.finish(&id).await.1, finished(200), "{id}");
    }
    assert!(h.web.requests.record_count() <= 16);
}

#[tokio::test]
async fn sixteen_replies_nobody_collected_are_busy_until_one_is_read_to_its_end() {
    let h = harness("uncollected", service).await;
    h.allow().await;
    for batch in 0..4 {
        for i in 0..4 {
            h.send(json!({ "requestId": format!("r{}", batch * 4 + i) }))
                .await
                .unwrap();
        }
        for _ in 0..500 {
            if h.web.requests.ended_count(PLUGIN) == (batch + 1) * 4 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(h.web.requests.ended_count(PLUGIN), (batch + 1) * 4);
    }
    assert_eq!(
        h.send(json!({ "requestId": "r16" }))
            .await
            .unwrap_err()
            .code,
        ErrorCode::Busy
    );
    assert_eq!(h.web.requests.record_count(), 16);
    // Reading one to its end makes room: its record goes, the others stay readable.
    assert_eq!(h.finish("r5").await.1, finished(200));
    h.send(json!({ "requestId": "r16" })).await.unwrap();
    assert_eq!(h.web.requests.record_count(), 16);
    assert_eq!(
        h.poll("r5", 0).await.unwrap_err().code,
        ErrorCode::UnknownRequest
    );
    assert_eq!(h.finish("r0").await.1, finished(200));
    assert_eq!(h.finish("r16").await.1, finished(200));
}

#[tokio::test]
async fn a_cancel_that_arrives_first_refuses_its_request_and_ids_are_checked() {
    let h = harness("early", service).await;
    h.allow().await;
    h.web.requests.cancel(PLUGIN, OWNER, "early").unwrap();
    assert_eq!(
        h.send(json!({ "requestId": "early" }))
            .await
            .unwrap_err()
            .code,
        ErrorCode::Cancelled
    );
    h.send(json!({ "requestId": "dup" })).await.unwrap();
    assert_eq!(
        h.send(json!({ "requestId": "dup" }))
            .await
            .unwrap_err()
            .code,
        ErrorCode::InvalidArgs
    );
    // Another window of the same plugin, or another plugin, cannot read it.
    assert_eq!(
        ops::poll(&h.web.requests, PLUGIN, "window-2", "dup", 0, 0)
            .await
            .unwrap_err()
            .code,
        ErrorCode::UnknownRequest
    );
    assert_eq!(
        ops::poll(&h.web.requests, "org.example.other", OWNER, "dup", 0, 0)
            .await
            .unwrap_err()
            .code,
        ErrorCode::InvalidArgs
    );
}

#[tokio::test]
async fn quitting_ends_every_request() {
    let h = harness("quit", |_| Response::stalled(200, "partial")).await;
    h.allow().await;
    h.send(json!({ "requestId": "q" })).await.unwrap();
    h.started("q").await;
    h.web.requests.shutdown();
    assert_eq!(h.web.requests.live_tasks(), 0);
    assert_eq!(h.poll("q", 0).await.unwrap_err().code, ErrorCode::Cancelled);
    assert_eq!(
        h.send(json!({ "requestId": "late" }))
            .await
            .unwrap_err()
            .code,
        ErrorCode::Cancelled
    );
}

#[tokio::test]
async fn bad_request_shapes_are_refused_before_anything_is_sent() {
    let h = harness("shapes", service).await;
    h.allow().await;
    for extra in [
        json!({ "requestId": "a", "body": {} }),
        json!({ "requestId": "a", "method": "PATCH" }),
        json!({ "requestId": "a", "path": "/v1/../x" }),
        json!({ "requestId": "a", "path": "v1" }),
        json!({ "requestId": "a", "useSignIn": true, "saveSignIn": { "field": "token" } }),
        json!({ "requestId": "a", "saveSignIn": { "field": "1x" } }),
        json!({ "requestId": "a", "saveSignIn": { "field": "token", "extra": 1 } }),
        json!({ "requestId": "a", "timeoutMs": 999 }),
        json!({ "requestId": "a", "timeoutMs": 1_800_001 }),
        json!({ "requestId": "a", "maxReplyBytes": 0 }),
        json!({ "requestId": "a", "maxReplyBytes": 8_388_609 }),
        json!({ "requestId": "a", "unknown": true }),
        json!({ "requestId": "a", "origin": "https://evil.example" }),
        json!({ "requestId": "" }),
        json!({ "requestId": "a b" }),
        json!({ "requestId": "a", "serviceId": "Main" }),
        json!({ "requestId": "a", "ownerId": "" }),
        json!({ "requestId": "a", "method": "POST", "body": "x".repeat(8 * 1024 * 1024) }),
    ] {
        let error = h.send(extra.clone()).await.unwrap_err();
        assert_eq!(
            error.code,
            ErrorCode::InvalidArgs,
            "{}",
            &extra.to_string()[..60.min(extra.to_string().len())]
        );
    }
    assert_eq!(
        h.send(json!({ "requestId": "a", "serviceId": "other" }))
            .await
            .unwrap_err()
            .code,
        ErrorCode::InvalidArgs
    );
    assert_eq!(
        ops::poll(&h.web.requests, PLUGIN, OWNER, "a", 0, 1001)
            .await
            .unwrap_err()
            .code,
        ErrorCode::InvalidArgs
    );
    assert!(h.fake.requests().is_empty());
    h.send(json!({ "requestId": "a", "maxReplyBytes": 8_388_608, "timeoutMs": 1_800_000 }))
        .await
        .unwrap();
}

#[tokio::test]
async fn a_page_opens_only_when_allowed_and_named() {
    let h = harness("page", service).await;
    let refused = h
        .web
        .open_page(PLUGIN, OWNER, "https://pay.example.org/c".into())
        .await
        .unwrap_err();
    assert_eq!(refused.code, ErrorCode::NotAllowed);
    h.allow().await;
    h.web
        .open_page(PLUGIN, OWNER, "https://pay.example.org/c?x=1".into())
        .await
        .unwrap();
    let practice = format!("{}/pay/1", h.fake.address());
    h.web
        .open_page(PLUGIN, OWNER, practice.clone())
        .await
        .unwrap();
    for page in [
        "https://evil.example/c",
        "http://pay.example.org/c",
        "https://api.example.org/c",
        "https://user@pay.example.org/c",
    ] {
        assert_eq!(
            h.web
                .open_page(PLUGIN, OWNER, page.into())
                .await
                .unwrap_err()
                .code,
            ErrorCode::InvalidArgs,
            "{page}"
        );
    }
    assert_eq!(
        *h.opened.lock().unwrap(),
        vec!["https://pay.example.org/c?x=1".to_string(), practice]
    );
    assert!(h.fake.requests().is_empty());
}

#[tokio::test]
async fn a_sign_in_belongs_to_the_origin_it_came_from() {
    let h = harness("origin", service).await;
    h.allow().await;
    h.save_sign_in("s").await;
    assert!(h.store.held().contains_key(&h.account()));
    // An update that moves the service elsewhere has neither its allowance nor its sign-in.
    install(
        &h.dir,
        "i-1",
        &manifest(
            json!([{ "id": "main", "label": "Example service", "origin": "https://api2.example.org" }]),
        ),
    );
    let requests = h.web.requests.clone();
    let moved = Web {
        allowances: Allowances::new(
            AllowanceLock::default(),
            requests.clone(),
            Some(h.dir.join("local")),
            Some(h.dir.clone()),
            Vec::new(),
        ),
        requests,
        sign_ins: h.web.sign_ins.clone(),
        open: h.web.open.clone(),
        clients: Default::default(),
    };
    let status = moved.status(PLUGIN, OWNER, "main").await.unwrap();
    assert!(!status.allowed && !status.signed_in);
    let elsewhere = super::sign_ins::account(PLUGIN, "https://api2.example.org", "installed:i-1");
    assert!(h.web.sign_ins.get(&elsewhere).await.unwrap().is_none());
}

#[test]
fn a_practice_address_is_ignored_outside_a_development_build() {
    let value = || Some(format!("{PLUGIN}/main=http://127.0.0.1:4300"));
    let development = "org.chemdraft.desktop.dev";
    assert_eq!(super::practice_config(value(), true, development).len(), 1);
    assert!(super::practice_config(value(), false, development).is_empty());
    for identifier in [
        "org.chemdraft.desktop",
        "org.chemdraft.desktop.nightly",
        "org.chemdraft.desktop.dev.untrusted",
    ] {
        assert!(super::practice_config(value(), true, identifier).is_empty());
        assert!(super::practice_config(value(), false, identifier).is_empty());
    }
    assert!(super::practice_config(None, true, development).is_empty());
}

#[test]
fn errors_and_statuses_serialize_as_the_contract_says() {
    let error = serde_json::to_value(super::error::not_allowed()).unwrap();
    assert_eq!(error["code"], "notAllowed");
    for (status, expected) in [
        (
            Status::Running { http_status: None },
            json!({ "state": "running" }),
        ),
        (
            Status::Running {
                http_status: Some(200),
            },
            json!({ "state": "running", "httpStatus": 200 }),
        ),
        (
            Status::Finished {
                http_status: 201,
                sign_in_saved: Some(Saved::UntilQuit),
            },
            json!({ "state": "finished", "httpStatus": 201, "signInSaved": "untilQuit" }),
        ),
        (
            Status::Stopped {
                reason: StopReason::PluginUnregistered,
            },
            json!({ "state": "stopped", "reason": "pluginUnregistered" }),
        ),
        (
            failed(FailCode::ReplyTooLarge),
            json!({ "state": "failed", "code": "replyTooLarge", "message": FailCode::ReplyTooLarge.sentence() }),
        ),
    ] {
        assert_eq!(serde_json::to_value(status).unwrap(), expected);
    }
    for code in [
        FailCode::Unreachable,
        FailCode::TimedOut,
        FailCode::Insecure,
        FailCode::ReplyTooLarge,
        FailCode::BadReply,
    ] {
        assert!(code.sentence().ends_with('.'));
        assert!(!code.sentence().contains("http"));
    }
}

#[tokio::test]
async fn no_server_is_unreachable() {
    let dead = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port())
    };
    let h = harness("dead", service).await;
    let dir = h.dir.clone();
    let requests = Requests::default();
    let web = Arc::new(Web {
        allowances: Allowances::new(
            AllowanceLock::default(),
            requests.clone(),
            Some(dir.join("local")),
            Some(dir),
            parse_practice(&format!("{PLUGIN}/main={dead}")),
        ),
        requests,
        sign_ins: h.web.sign_ins.clone(),
        open: h.web.open.clone(),
        clients: Default::default(),
    });
    let described = web.describe(PLUGIN.into()).await.unwrap();
    web.allow(
        PLUGIN.into(),
        "main".into(),
        described.install_id,
        described.services[0].host.clone(),
        true,
    )
    .await
    .unwrap();
    let request: SendRequest = serde_json::from_value(json!({
        "pluginId": PLUGIN, "ownerId": OWNER, "requestId": "d", "serviceId": "main",
        "method": "GET", "path": "/"
    }))
    .unwrap();
    web.request(ops::check_request(request).unwrap())
        .await
        .unwrap();
    let poll = loop {
        let poll = ops::poll(&web.requests, PLUGIN, OWNER, "d", 0, 1000)
            .await
            .unwrap();
        if !matches!(poll.status, Status::Running { .. }) {
            break poll;
        }
    };
    assert_eq!(poll.status, failed(FailCode::Unreachable));
}

fn key(text: &str) -> Secret {
    Secret::parse(text.into()).unwrap()
}

#[tokio::test]
async fn a_save_that_began_before_another_one_finished_does_not_replace_it() {
    let store = Arc::new(TestStore::default());
    let sign_ins = SignIns::new(store.clone(), Duration::from_secs(5));
    let account = super::sign_ins::account(PLUGIN, "https://api.example.org", "installed:i-1");
    let generation = sign_ins.generation(&account);
    // Both began at the same generation; the one passed first is queued, and so finishes, first.
    let (finishes_first, finishes_second) = tokio::join!(
        sign_ins.save(&account, key("test-key-2"), generation),
        sign_ins.save(&account, key("test-key-1"), generation),
    );
    assert_eq!(finishes_first.unwrap(), Kept::InPasswordStore);
    assert_eq!(finishes_second.unwrap_err().code, ErrorCode::Cancelled);
    assert_eq!(store.held()[&account], "test-key-2");
    assert_eq!(sign_ins.generation(&account), generation + 1);
    // A save that began after the first one finished can replace it.
    sign_ins
        .save(&account, key("test-key-3"), generation + 1)
        .await
        .unwrap();
    assert_eq!(store.held()[&account], "test-key-3");
}

#[tokio::test]
async fn accounts_of_plugin_ids_that_differ_only_in_case_stay_apart() {
    let origin = "https://api.example.org";
    let (upper, lower) = ("Org.Example.Lab", "org.example.lab");
    assert_eq!(
        super::sign_ins::account(lower, origin, "installed:i-1"),
        format!("{lower} {origin} installed:i-1")
    );
    // Each install has its own identity, so the accounts differ even without regard to case.
    let (a, b) = (
        super::sign_ins::account(upper, origin, "installed:i-1"),
        super::sign_ins::account(lower, origin, "installed:i-2"),
    );
    assert_ne!(a.to_lowercase(), b.to_lowercase());

    let sign_ins = SignIns::new(Arc::new(TestStore::default()), Duration::from_secs(5));
    sign_ins.save(&a, key("test-key-1"), 0).await.unwrap();
    sign_ins.save(&b, key("test-key-2"), 0).await.unwrap();
    let other = super::sign_ins::account(upper, "https://other.example.org", "installed:i-1");
    sign_ins.save(&other, key("test-key-3"), 0).await.unwrap();
    let mut found = sign_ins.accounts_of(upper);
    found.sort();
    let mut expected = vec![a.clone(), other];
    expected.sort();
    assert_eq!(found, expected);
    assert_eq!(sign_ins.accounts_of(lower), vec![b]);
    assert!(sign_ins.accounts_of("org.example").is_empty());
}

#[test]
fn the_longest_account_stays_within_what_windows_allows() {
    // Windows allows at most 513 characters for a credential's user name.
    let plugin = "a".repeat(128);
    let label = "b".repeat(63);
    let origin = format!("https://{label}.{label}.{label}.{}.org", "b".repeat(49));
    assert_eq!(origin.len(), 253);
    assert!(crate::external_tools::valid_plugin_id(&plugin));
    assert!(super::address::valid_origin(&origin));
    let install = "installed:123e4567-e89b-42d3-a456-426614174000";
    let account = super::sign_ins::account(&plugin, &origin, install);
    assert!(account.len() <= 512, "{}", account.len());
}
