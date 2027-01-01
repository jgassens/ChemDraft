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

/// The password-store account: plugin id, a space, and the origin requests go to. Windows
/// compares credential names without case, so an id with an uppercase letter also ends in a
/// space and its bytes in lowercase hex, which keeps ids that differ only in case apart.
pub fn account(plugin: &str, origin: &str) -> String {
    if !plugin.bytes().any(|b| b.is_ascii_uppercase()) {
        return format!("{plugin} {origin}");
    }
    let hex: String = plugin.bytes().map(|b| format!("{b:02x}")).collect();
    format!("{plugin} {origin} {hex}")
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
    /// The held sign-in was saved in this run without reaching the password store, so no copy of
    /// it is there.
    until_quit: bool,
}

impl Account {
    /// Forgets the sign-in; `true` when it existed only in memory.
    fn clear(&mut self) -> bool {
        self.generation += 1;
        let memory_only = matches!(self.token, Token::Known(..)) && self.until_quit;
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
            if entry.generation != generation {
                drop(accounts);
                if kept == Kept::InPasswordStore {
                    let _ = s.store.delete(&account);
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
    /// the sign-in was kept in memory only.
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
        let answer = self.turn(move |s| s.store.delete(&account).map_err(|_| not_removed()));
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
                failed |= match s.store.delete(account) {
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
