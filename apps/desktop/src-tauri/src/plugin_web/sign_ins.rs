//! Saved sign-ins, one per plugin and service origin. The password store is used only in turns
//! queued in order and run one at a time on a blocking thread; a command can stop waiting without
//! cancelling its turn. The short state lock protects what is held in memory.
//!
//! Each account has a generation. Signing out, taking the allowance back and a successful save
//! raise it, so a save that was decided before cannot bring an old sign-in back or replace a
//! newer one.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tokio::sync::{mpsc, oneshot};

use super::error::{ErrorCode, WebError};
use super::key_store::{DeleteOutcome, Kept, KeyStore, KeyStoreError};
use super::secret::Secret;

pub const STORE_WAIT: Duration = Duration::from_secs(60);

type Turn = Box<dyn FnOnce() + Send>;
type Answer<T> = oneshot::Receiver<Result<T, WebError>>;

/// The password-store account: plugin id, a space, the origin requests go to, a space, and the
/// install identity exactly as `Installed.install_id` and an allowance row hold it. A sign-in
/// belongs to one install, as an allowance does, so another install of the same plugin id never
/// reads it, and an update that keeps the install identity keeps it. Every install has its own
/// identity, so ids that differ only in case (Windows compares credential names without case)
/// still give accounts that differ. Windows allows at most 513 characters for the name; the
/// longest plugin id, origin and identity come to 429 bytes.
pub fn account(plugin: &str, origin: &str, install: &str) -> String {
    format!("{plugin} {origin} {install}")
}

#[derive(Default)]
enum Token {
    #[default]
    Unread,
    Known(Arc<Secret>),
    Missing,
}

#[derive(Default)]
struct Account {
    token: Token,
    generation: u64,
    /// The held sign-in was saved in this run without reaching the password store.
    until_quit: bool,
    /// A copy may be in the password store: a sign-in was saved there or read from there in this
    /// run, or a deletion that did not reach the store was made for a sign-in not known to be in
    /// memory only; no deletion has reached the store since. It outlives `clear`, so a sign-in
    /// kept in memory after a failed deletion is still not known to be the only one.
    may_be_stored: bool,
}

impl Account {
    /// Forgets the sign-in; `true` when it existed only in memory and no copy may remain in the
    /// password store.
    fn clear(&mut self) -> bool {
        self.generation += 1;
        let memory_only =
            matches!(self.token, Token::Known(..)) && self.until_quit && !self.may_be_stored;
        self.token = Token::Missing;
        self.until_quit = false;
        memory_only
    }
}

pub struct SignIns {
    store: Arc<dyn KeyStore>,
    accounts: Mutex<HashMap<String, Account>>,
    turns: mpsc::UnboundedSender<Turn>,
    wait: Duration,
}

fn store_error(error: KeyStoreError) -> WebError {
    WebError::new(ErrorCode::PasswordStore, error.to_string())
}

fn waiting() -> WebError {
    WebError::new(
        ErrorCode::PasswordStore,
        "The computer's password store is still waiting for you. Allow ChemDraft when it asks, then try again.",
    )
}

fn stopped() -> WebError {
    WebError::new(
        ErrorCode::PasswordStore,
        "The password store stopped unexpectedly. Try again.",
    )
}

/// Whether a deletion reached the password store, which then holds no copy.
fn reached(result: &Result<DeleteOutcome, KeyStoreError>) -> bool {
    matches!(result, Ok(outcome) if *outcome != DeleteOutcome::StoreNotReached)
}

fn not_removed() -> WebError {
    WebError::new(
        ErrorCode::PasswordStore,
        "Signed out until ChemDraft quits, but ChemDraft could not remove the saved sign-in from the password store.",
    )
}

impl SignIns {
    /// Needs a tokio runtime: the queue runs on it.
    pub fn new(store: Arc<dyn KeyStore>, wait: Duration) -> Arc<Self> {
        let (turns, mut queue) = mpsc::unbounded_channel::<Turn>();
        tokio::spawn(async move {
            while let Some(turn) = queue.recv().await {
                let _ = tokio::task::spawn_blocking(turn).await;
            }
        });
        Arc::new(SignIns {
            store,
            accounts: Mutex::new(HashMap::new()),
            turns,
            wait,
        })
    }

    fn accounts(&self) -> MutexGuard<'_, HashMap<String, Account>> {
        self.accounts.lock().unwrap_or_else(|p| p.into_inner())
    }

    // Enqueue synchronously. Spawning tasks to take a lock would let them change order.
    fn turn<T: Send + 'static>(
        self: &Arc<Self>,
        work: impl FnOnce(&Arc<Self>) -> Result<T, WebError> + Send + 'static,
    ) -> Answer<T> {
        let me = self.clone();
        let (tx, rx) = oneshot::channel();
        let _ = self.turns.send(Box::new(move || {
            let _ = tx.send(work(&me));
        }));
        rx
    }

    async fn wait<T>(&self, answer: Answer<T>) -> Result<T, WebError> {
        tokio::time::timeout(self.wait, answer)
            .await
            .map_err(|_| waiting())?
            .map_err(|_| stopped())?
    }

    pub fn generation(&self, account: &str) -> u64 {
        self.accounts().get(account).map_or(0, |a| a.generation)
    }

    /// Whether `sign_in` is still the account's sign-in.
    pub fn current(&self, account: &str, sign_in: &Arc<Secret>) -> bool {
        matches!(
            self.accounts().get(account).map(|a| &a.token),
            Some(Token::Known(held)) if Arc::ptr_eq(held, sign_in)
        )
    }

    fn held(&self, account: &str) -> Option<Option<Arc<Secret>>> {
        match self.accounts().get(account).map(|a| &a.token) {
            Some(Token::Known(held)) => Some(Some(held.clone())),
            Some(Token::Missing) => Some(None),
            _ => None,
        }
    }

    /// Notes the outcome of a deletion. One that reached the store leaves no copy. One that did
    /// not leaves a copy that may remain, unless the sign-in was known to be in memory only
    /// (`memory_only`, as `clear` returned it), in which case the flag is left alone.
    fn deleted(
        &self,
        account: &str,
        result: &Result<DeleteOutcome, KeyStoreError>,
        memory_only: bool,
    ) {
        let reached = reached(result);
        if reached || !memory_only {
            let mut accounts = self.accounts();
            if reached {
                if let Some(entry) = accounts.get_mut(account) {
                    entry.may_be_stored = false;
                }
            } else {
                accounts
                    .entry(account.to_owned())
                    .or_default()
                    .may_be_stored = true;
            }
        }
    }

    /// The saved sign-in, read from the password store the first time.
    pub async fn get(self: &Arc<Self>, account: &str) -> Result<Option<Arc<Secret>>, WebError> {
        if let Some(held) = self.held(account) {
            return Ok(held);
        }
        let generation = self.generation(account);
        let account = account.to_owned();
        let answer = self.turn(move |s| {
            if let Some(held) = s.held(&account) {
                return Ok(held);
            }
            let read = s.store.get(&account).map_err(store_error)?;
            let mut accounts = s.accounts();
            let entry = accounts.entry(account.clone()).or_default();
            if read.is_some() {
                entry.may_be_stored = true;
            }
            if entry.generation != generation {
                return Ok(None);
            }
            let read = read.map(Arc::new);
            entry.token = match &read {
                Some(secret) => Token::Known(secret.clone()),
                None => Token::Missing,
            };
            Ok(read)
        });
        self.wait(answer).await
    }

    /// Saves `secret` unless the account was signed out, withdrawn or saved since `generation`;
    /// a successful save raises the generation. A password store that refuses leaves the sign-in
    /// in memory until quit.
    pub async fn save(
        self: &Arc<Self>,
        account: &str,
        secret: Secret,
        generation: u64,
    ) -> Result<Kept, WebError> {
        let account = account.to_owned();
        let answer = self.turn(move |s| {
            if s.generation(&account) != generation {
                return Err(super::error::cancelled());
            }
            let kept = s.store.set(&account, &secret).unwrap_or(Kept::UntilQuit);
            let mut accounts = s.accounts();
            let entry = accounts.entry(account.clone()).or_default();
            if kept == Kept::InPasswordStore {
                entry.may_be_stored = true;
            }
            if entry.generation != generation {
                drop(accounts);
                if kept == Kept::InPasswordStore {
                    let deleted = s.store.delete(&account);
                    s.deleted(&account, &deleted, false);
                }
                return Err(super::error::cancelled());
            }
            entry.generation += 1;
            entry.token = Token::Known(Arc::new(secret));
            entry.until_quit = kept == Kept::UntilQuit;
            Ok(kept)
        });
        self.wait(answer).await
    }

    /// Deletes the sign-in. With `used`, only while the held sign-in is that one; `Some(None)`
    /// means the request named sent none, or is gone, and nothing is deleted. A password store
    /// that cannot be reached may still hold an earlier sign-in, so that is `not_removed`, unless
    /// the sign-in was kept in memory only and no copy may remain in the store.
    pub async fn sign_out(
        self: &Arc<Self>,
        account: &str,
        used: Option<Option<Arc<Secret>>>,
    ) -> Result<bool, WebError> {
        let (had, memory_only) = {
            let mut accounts = self.accounts();
            let entry = accounts.entry(account.to_owned()).or_default();
            let had = matches!(entry.token, Token::Known(..));
            match (&used, &entry.token) {
                (None, _) => {}
                (Some(Some(used)), Token::Known(held)) if held.same_as(used) => {}
                (Some(_), _) => return Ok(false),
            }
            (had, entry.clear())
        };
        let account = account.to_owned();
        let answer = self.turn(move |s| {
            let deleted = s.store.delete(&account);
            s.deleted(&account, &deleted, memory_only);
            deleted.map_err(|_| not_removed())
        });
        let outcome = self.wait(answer).await?;
        if outcome == DeleteOutcome::StoreNotReached && !memory_only {
            return Err(not_removed());
        }
        Ok(had || outcome == DeleteOutcome::Removed)
    }

    /// The accounts of `plugin` held in memory.
    pub fn accounts_of(&self, plugin: &str) -> Vec<String> {
        let prefix = format!("{plugin} ");
        self.accounts()
            .keys()
            .filter(|k| k.starts_with(&prefix))
            .cloned()
            .collect()
    }

    /// Forgets and deletes the sign-ins of `accounts`, for a withdrawn allowance.
    pub async fn forget(self: &Arc<Self>, accounts: Vec<String>) -> Result<(), WebError> {
        let memory_only: Vec<bool> = {
            let mut held = self.accounts();
            accounts
                .iter()
                .map(|account| held.entry(account.clone()).or_default().clear())
                .collect()
        };
        let answer = self.turn(move |s| {
            let mut failed = false;
            for (account, memory_only) in accounts.iter().zip(memory_only) {
                let deleted = s.store.delete(account);
                s.deleted(account, &deleted, memory_only);
                failed |= match deleted {
                    Err(_) => true,
                    Ok(outcome) => outcome == DeleteOutcome::StoreNotReached && !memory_only,
                };
            }
            if failed {
                Err(not_removed())
            } else {
                Ok(())
            }
        });
        self.wait(answer).await
    }
}
