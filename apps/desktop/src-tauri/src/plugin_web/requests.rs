//! Running requests. Each belongs to one plugin and one window (its owner id). A request has one
//! record and at most two tasks: the exchange while it runs, then a timer that removes the record
//! once it has lingered. Removing a record aborts whatever task it still has, so nothing outlives
//! it. No table lock is held over an await.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use reqwest::{Method, Url};
use serde::Serialize;
use tauri::async_runtime::JoinHandle;
use tokio::sync::watch;
use tokio::time::{timeout_at, Instant};

use super::error::{self, ErrorCode, FailCode, WebError};
use super::http;
use super::key_store::Kept;
use super::reply::{split_sign_in, Reader, Saving};
use super::secret::Secret;
use super::sign_ins::SignIns;

/// How long an ended request stays readable when nobody polls past its end.
pub const LINGER: Duration = Duration::from_secs(60);
/// Running requests per plugin.
pub const MAX_RUNNING: usize = 4;
/// Records a plugin has in all, running and ended; an ended one whose end was delivered to the
/// plugin makes room for a new request.
pub const MAX_RECORDS: usize = 16;
/// Cancelled ids remembered per owner, for a cancel that arrives before its request.
const MAX_EARLY_CANCELS: usize = 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StopReason {
    Cancelled,
    Timeout,
    AppExit,
    PluginUnregistered,
    NotAllowed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Saved {
    Stored,
    UntilQuit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Status {
    Running {
        #[serde(skip_serializing_if = "Option::is_none")]
        http_status: Option<u16>,
    },
    Finished {
        http_status: u16,
        #[serde(skip_serializing_if = "Option::is_none")]
        sign_in_saved: Option<Saved>,
    },
    Stopped {
        reason: StopReason,
    },
    Failed {
        code: FailCode,
        message: &'static str,
    },
}

impl Status {
    fn failed(code: FailCode) -> Self {
        Status::Failed {
            code,
            message: code.sentence(),
        }
    }

    fn stopped(reason: StopReason) -> Self {
        Status::Stopped { reason }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Poll {
    pub text: String,
    pub next_cursor: u64,
    pub status: Status,
}

/// What the exchange needs; built after every check has passed.
pub struct Job {
    pub client: reqwest::Client,
    pub method: Method,
    pub url: Url,
    pub body: Option<Vec<u8>>,
    pub sign_in: Option<Arc<Secret>>,
    pub timeout: Duration,
    pub max_reply: usize,
    pub save: Option<SaveJob>,
}

pub struct SaveJob {
    pub field: String,
    pub sign_ins: Arc<SignIns>,
    pub account: String,
    pub generation: u64,
}

/// Who a request is for, as checked at entry.
pub struct Target {
    pub plugin: String,
    pub owner: String,
    pub id: String,
    pub service: String,
    pub origin: String,
}

#[derive(Clone)]
pub struct Requests(Arc<Mutex<Table>>);

impl Default for Requests {
    fn default() -> Self {
        Self::with_linger(LINGER)
    }
}

struct Table {
    owners: HashMap<String, Owner>,
    entries: HashMap<String, Entry>,
    quitting: bool,
    next_serial: u64,
    linger: Duration,
}

struct Owner {
    plugin: String,
    released: bool,
    early_cancels: VecDeque<String>,
}

struct Entry {
    serial: u64,
    plugin: String,
    owner: String,
    service: String,
    origin: String,
    /// What the request sent, for `signOut({ usedBy })`.
    sign_in: Option<Arc<Secret>>,
    text: String,
    status: Status,
    ended: bool,
    end_delivered: bool,
    changed: watch::Sender<()>,
    task: Option<JoinHandle<()>>,
    expiry: Option<JoinHandle<()>>,
}

impl Entry {
    fn abort_tasks(&mut self) {
        for task in [self.task.take(), self.expiry.take()].into_iter().flatten() {
            task.abort();
        }
    }
}

fn wrong_plugin() -> WebError {
    WebError::invalid("This window belongs to another plugin.")
}

fn busy() -> WebError {
    WebError::new(
        ErrorCode::Busy,
        "The plugin already has four web requests running.",
    )
}

fn too_many_replies() -> WebError {
    WebError::new(
        ErrorCode::Busy,
        "The plugin has sixteen web requests whose replies it has not read to the end.",
    )
}

impl Table {
    fn owner(&mut self, plugin: &str, owner: &str) -> Result<&mut Owner, WebError> {
        let entry = self.owners.entry(owner.into()).or_insert_with(|| Owner {
            plugin: plugin.into(),
            released: false,
            early_cancels: VecDeque::new(),
        });
        if entry.plugin != plugin {
            return Err(wrong_plugin());
        }
        if entry.released || self.quitting {
            return Err(error::cancelled());
        }
        Ok(entry)
    }

    fn wanted(&mut self, plugin: &str, owner: &str, id: &str) -> Result<(), WebError> {
        let registration = self.owner(plugin, owner)?;
        if let Some(at) = registration.early_cancels.iter().position(|c| c == id) {
            registration.early_cancels.remove(at);
            return Err(error::cancelled());
        }
        if self.entries.contains_key(id) {
            return Err(WebError::invalid("That request id is already in use."));
        }
        Ok(())
    }

    fn mine(&mut self, plugin: &str, owner: &str, id: &str) -> Result<&mut Entry, WebError> {
        self.owner(plugin, owner)?;
        self.entries
            .get_mut(id)
            .filter(|e| e.plugin == plugin && e.owner == owner)
            .ok_or_else(error::unknown_request)
    }

    fn remove(&mut self, id: &str) {
        if let Some(mut entry) = self.entries.remove(id) {
            entry.abort_tasks();
        }
    }
}

impl Requests {
    pub fn with_linger(linger: Duration) -> Self {
        Requests(Arc::new(Mutex::new(Table {
            owners: HashMap::new(),
            entries: HashMap::new(),
            quitting: false,
            next_serial: 0,
            linger,
        })))
    }

    fn table(&self) -> MutexGuard<'_, Table> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Refuses a released window, a quitting app and a plugin that does not own the window.
    pub fn check_owner(&self, plugin: &str, owner: &str) -> Result<(), WebError> {
        self.table().owner(plugin, owner).map(|_| ())
    }

    /// The early checks, before anything is read or asked.
    pub fn wanted(&self, plugin: &str, owner: &str, id: &str) -> Result<(), WebError> {
        self.table().wanted(plugin, owner, id)
    }

    /// Records the request and starts it. Called while the allowance is held.
    pub fn enter(&self, target: Target, job: Job) -> Result<(), WebError> {
        let mut table = self.table();
        table.wanted(&target.plugin, &target.owner, &target.id)?;
        let running = table
            .entries
            .values()
            .filter(|e| e.plugin == target.plugin && !e.ended)
            .count();
        if running >= MAX_RUNNING {
            return Err(busy());
        }
        let records = table
            .entries
            .values()
            .filter(|e| e.plugin == target.plugin)
            .count();
        if records >= MAX_RECORDS {
            let oldest = table
                .entries
                .iter()
                .filter(|(_, e)| e.plugin == target.plugin && e.ended && e.end_delivered)
                .min_by_key(|(_, e)| e.serial)
                .map(|(id, _)| id.clone())
                .ok_or_else(too_many_replies)?;
            table.remove(&oldest);
        }
        table.next_serial += 1;
        let serial = table.next_serial;
        let sign_in = job.sign_in.clone();
        let task = tauri::async_runtime::spawn(run(self.clone(), target.id.clone(), serial, job));
        table.entries.insert(
            target.id,
            Entry {
                serial,
                plugin: target.plugin,
                owner: target.owner,
                service: target.service,
                origin: target.origin,
                sign_in,
                text: String::new(),
                status: Status::Running { http_status: None },
                ended: false,
                end_delivered: false,
                changed: watch::channel(()).0,
                task: Some(task),
                expiry: None,
            },
        );
        Ok(())
    }

    fn with_entry(&self, id: &str, serial: u64, action: impl FnOnce(&mut Entry)) {
        let mut table = self.table();
        if let Some(entry) = table
            .entries
            .get_mut(id)
            .filter(|e| e.serial == serial && !e.ended)
        {
            action(entry);
            entry.changed.send_replace(());
        }
    }

    fn end(&self, table: &mut Table, id: &str, status: Status, abort: bool) {
        let linger = table.linger;
        let quitting = table.quitting;
        let Some(entry) = table.entries.get_mut(id).filter(|e| !e.ended) else {
            return;
        };
        entry.status = status;
        entry.ended = true;
        if let Some(task) = entry.task.take() {
            if abort {
                task.abort();
            }
        }
        entry.changed.send_replace(());
        if quitting {
            return;
        }
        let (requests, id, serial) = (Arc::downgrade(&self.0), id.to_owned(), entry.serial);
        entry.expiry = Some(tauri::async_runtime::spawn(async move {
            tokio::time::sleep(linger).await;
            if let Some(table) = requests.upgrade() {
                let mut table = table.lock().unwrap_or_else(|p| p.into_inner());
                if table.entries.get(&id).is_some_and(|e| e.serial == serial) {
                    // This task is the expiry itself: detach it rather than abort it.
                    if let Some(mut entry) = table.entries.remove(&id) {
                        entry.expiry.take();
                        entry.abort_tasks();
                    }
                }
            }
        }));
    }

    fn finish(&self, id: &str, serial: u64, status: Status) {
        let mut table = self.table();
        if table.entries.get(id).is_some_and(|e| e.serial == serial) {
            self.end(&mut table, id, status, false);
        }
    }

    pub async fn poll(
        &self,
        plugin: &str,
        owner: &str,
        id: &str,
        cursor: u64,
        wait: Duration,
    ) -> Result<Poll, WebError> {
        let deadline = Instant::now() + wait;
        loop {
            let mut changed = {
                let mut table = self.table();
                let entry = table.mine(plugin, owner, id)?;
                let at = usize::try_from(cursor)
                    .ok()
                    .filter(|at| *at <= entry.text.len() && entry.text.is_char_boundary(*at))
                    .ok_or_else(|| {
                        WebError::invalid("That cursor is not one this request gave.")
                    })?;
                if entry.ended && entry.end_delivered && at == entry.text.len() {
                    let poll = Poll {
                        text: String::new(),
                        next_cursor: cursor,
                        status: entry.status.clone(),
                    };
                    table.remove(id);
                    return Ok(poll);
                }
                if entry.ended || at < entry.text.len() || Instant::now() >= deadline {
                    entry.end_delivered |= entry.ended;
                    return Ok(Poll {
                        text: entry.text[at..].to_owned(),
                        next_cursor: entry.text.len() as u64,
                        status: entry.status.clone(),
                    });
                }
                entry.changed.subscribe()
            };
            let _ = timeout_at(deadline, changed.changed()).await;
        }
    }

    pub fn cancel(&self, plugin: &str, owner: &str, id: &str) -> Result<(), WebError> {
        let mut table = self.table();
        table.owner(plugin, owner)?;
        match table.entries.get(id) {
            Some(e) if e.plugin != plugin || e.owner != owner => {
                return Err(error::unknown_request())
            }
            Some(e) if e.ended => table.remove(id),
            Some(_) => self.end(&mut table, id, Status::stopped(StopReason::Cancelled), true),
            None => {
                let early = &mut table.owner(plugin, owner)?.early_cancels;
                if !early.iter().any(|c| c == id) {
                    if early.len() == MAX_EARLY_CANCELS {
                        early.pop_front();
                    }
                    early.push_back(id.to_owned());
                }
            }
        }
        Ok(())
    }

    /// The sign-in a request of this window sent to `service`, while its record lasts.
    pub fn used_sign_in(
        &self,
        plugin: &str,
        owner: &str,
        id: &str,
        service: &str,
    ) -> Option<Arc<Secret>> {
        let mut table = self.table();
        let entry = table.mine(plugin, owner, id).ok()?;
        (entry.service == service)
            .then(|| entry.sign_in.clone())
            .flatten()
    }

    /// Ends the window's requests and forgets them. `false` when it was already released.
    pub fn release(&self, plugin: &str, owner: &str) -> Result<bool, WebError> {
        let mut table = self.table();
        if table
            .owners
            .get(owner)
            .is_some_and(|o| o.plugin == plugin && o.released)
        {
            return Ok(false);
        }
        let registration = table.owner(plugin, owner)?;
        registration.released = true;
        registration.early_cancels.clear();
        let ids: Vec<String> = table
            .entries
            .iter()
            .filter(|(_, e)| e.owner == owner)
            .map(|(id, _)| id.clone())
            .collect();
        for id in ids {
            self.end(
                &mut table,
                &id,
                Status::stopped(StopReason::PluginUnregistered),
                true,
            );
            table.remove(&id);
        }
        Ok(true)
    }

    /// Stops the plugin's running requests to `service` or one of `origins`, or all of them.
    pub fn withdraw(&self, plugin: &str, service: Option<&str>, origins: &[String]) {
        let mut table = self.table();
        let ids: Vec<String> = table
            .entries
            .iter()
            .filter(|(_, e)| {
                e.plugin == plugin
                    && !e.ended
                    && service.is_none_or(|s| e.service == s || origins.contains(&e.origin))
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in ids {
            self.end(
                &mut table,
                &id,
                Status::stopped(StopReason::NotAllowed),
                true,
            );
        }
    }

    pub fn shutdown(&self) {
        let mut table = self.table();
        table.quitting = true;
        let ids: Vec<String> = table.entries.keys().cloned().collect();
        for id in ids {
            self.end(&mut table, &id, Status::stopped(StopReason::AppExit), true);
        }
    }

    #[cfg(test)]
    pub(crate) fn record_count(&self) -> usize {
        self.table().entries.len()
    }

    /// The records of `plugin` that have ended, collected or not.
    #[cfg(test)]
    pub(crate) fn ended_count(&self, plugin: &str) -> usize {
        self.table()
            .entries
            .values()
            .filter(|e| e.plugin == plugin && e.ended)
            .count()
    }

    #[cfg(test)]
    pub(crate) fn live_tasks(&self) -> usize {
        self.table()
            .entries
            .values()
            .map(|e| usize::from(e.task.is_some()) + usize::from(e.expiry.is_some()))
            .sum()
    }
}

async fn run(requests: Requests, id: String, serial: u64, job: Job) {
    let status =
        match tokio::time::timeout(job.timeout, exchange(&requests, &id, serial, job)).await {
            Ok(status) => status,
            Err(_) => Status::stopped(StopReason::Timeout),
        };
    requests.finish(&id, serial, status);
}

async fn exchange(requests: &Requests, id: &str, serial: u64, job: Job) -> Status {
    let sent = http::request(
        &job.client,
        job.method,
        job.url,
        job.sign_in.as_deref(),
        job.body,
    );
    let request = match sent {
        Ok(request) => request,
        Err(code) => return Status::failed(code),
    };
    let mut response = match request.send().await {
        Ok(response) => response,
        Err(error) => return Status::failed(http::classify(&error)),
    };
    let http_status = response.status().as_u16();
    requests.with_entry(id, serial, |entry| {
        entry.status = Status::Running {
            http_status: Some(http_status),
        }
    });
    if response
        .content_length()
        .is_some_and(|length| length > job.max_reply as u64)
    {
        return Status::failed(FailCode::ReplyTooLarge);
    }
    let mut reader = Reader::new(job.max_reply, job.sign_in.clone(), job.save.is_some());
    loop {
        match response.chunk().await {
            Ok(Some(bytes)) => match reader.chunk(&bytes) {
                Ok(text) if !text.is_empty() => {
                    requests.with_entry(id, serial, |entry| entry.text.push_str(&text))
                }
                Ok(_) => {}
                Err(code) => return Status::failed(code),
            },
            Ok(None) => break,
            Err(error) => return Status::failed(http::classify(&error)),
        }
    }
    drop(response);
    let rest = match reader.end() {
        Ok(rest) => rest,
        Err(code) => return Status::failed(code),
    };
    let Some(save) = job.save else {
        requests.with_entry(id, serial, |entry| entry.text.push_str(&rest));
        return Status::Finished {
            http_status,
            sign_in_saved: None,
        };
    };
    match split_sign_in(http_status, rest, &save.field) {
        Saving::Bad => Status::failed(FailCode::BadReply),
        Saving::Pass(text) => {
            requests.with_entry(id, serial, |entry| entry.text.push_str(&text));
            Status::Finished {
                http_status,
                sign_in_saved: None,
            }
        }
        Saving::Save(secret, text) => {
            match save
                .sign_ins
                .save(&save.account, secret, save.generation)
                .await
            {
                Ok(kept) => {
                    requests.with_entry(id, serial, |entry| entry.text.push_str(&text));
                    Status::Finished {
                        http_status,
                        sign_in_saved: Some(match kept {
                            Kept::InPasswordStore => Saved::Stored,
                            Kept::UntilQuit => Saved::UntilQuit,
                        }),
                    }
                }
                Err(_) => Status::stopped(StopReason::Cancelled),
            }
        }
    }
}
