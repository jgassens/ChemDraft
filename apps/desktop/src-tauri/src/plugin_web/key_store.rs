//! Where plugin web sign-ins are kept: the computer's password store (macOS Keychain, Windows
//! Credential Manager, Linux Secret Service), service `org.chemdraft.desktop.plugin-web` for a
//! stable build and the same with `.dev` added for any other, account = plugin id, a space, the
//! service's origin, a space, and the install identity (`sign_ins::account`). A sign-in is never
//! written to a file.
//!
//! **Every method can block for a long time** while the system asks the user (an allow prompt,
//! an unlock dialog). `sign_ins.rs` runs these calls one at a time on blocking threads.
//!
//! What the platform crates report (keyring 4.2.0, read in the cargo registry):
//! - Missing entry: `Error::NoEntry` on all three (Keychain item not found -25300; Windows
//!   `ERROR_NOT_FOUND`; Secret Service: no match).
//! - No password store (the sign-in is kept in memory until quit) is only a Linux case, in two
//!   forms: (1) `Error::NoDefaultStore`: `keyring::Entry::store_status()` is an error because
//!   `zbus_secret_service_keyring_store::Store::new()` could not connect to a Secret Service on
//!   the session bus. The result is decided once per run, so a service that starts later is used
//!   after a restart. (2) `Error::NoStorageAccess` whose source is
//!   `secret_service::Error::NoResult`: a Secret Service answers but has no default collection
//!   (WSL, a fresh KDE wallet). The source is told apart by its type, never by its text. macOS and
//!   Windows stores always initialise.
//! - A store that refuses: any other `Error::NoStorageAccess` (Secret Service locked or prompt
//!   dismissed; Keychain read-only, unavailable or not owned by this app; Windows no logon
//!   session). macOS and Windows report "the user pressed Deny" (-25293, -128) as
//!   `PlatformFailure`. Once a store exists, `NoStorageAccess` and `PlatformFailure` are both
//!   errors when reading or writing. An error during read-back after a successful write keeps
//!   the new sign-in in memory as well as in the store.
//! - macOS uses the login keychain's generic password item (`keychain::Store`), not the
//!   data-protection keychain, which development builds have no entitlement for.
//! - Windows sign-ins are written with persistence `Local` (this computer only) instead of the
//!   crate's default `Enterprise`, which can travel with a roaming profile. The `keyring` wrapper
//!   has no modifiers; `keyring_core::Entry::new_with_modifiers` does.
//! - The platform's error number is not logged: the crates keep it inside the boxed source, in
//!   types (`security_framework`, `windows`) that ChemDraft does not depend on.

#[cfg(any(test, windows))]
use std::collections::HashMap;
use std::fmt;
#[cfg(test)]
use std::sync::{Mutex, MutexGuard};

use zeroize::Zeroize;

use super::secret::Secret;

const KEY_SERVICE_STABLE: &str = "org.chemdraft.desktop.plugin-web";
const KEY_SERVICE_DEV: &str = "org.chemdraft.desktop.plugin-web.dev";

/// A stable build and a development build never share an item, so one cannot overwrite or
/// delete the other's sign-ins.
pub fn key_service(stable_build: bool) -> &'static str {
    if stable_build {
        KEY_SERVICE_STABLE
    } else {
        KEY_SERVICE_DEV
    }
}

/// What this system calls the place sign-ins are kept, for the sentences below.
#[cfg(target_os = "macos")]
const STORE_NAME: &str = "Keychain";
#[cfg(windows)]
const STORE_NAME: &str = "Credential Manager";
#[cfg(not(any(target_os = "macos", windows)))]
const STORE_NAME: &str = "password store";

/// Where a sign-in that was stored stays.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kept {
    InPasswordStore,
    /// Only the copy in memory can be used until ChemDraft quits.
    UntilQuit,
}

/// What `delete` did in the password store.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeleteOutcome {
    /// The password store was reached and held the named sign-in, which is now gone.
    Removed,
    /// The password store was reached and held no such sign-in.
    NotFound,
    /// No password store could be reached, so a copy from an earlier run may still be there.
    StoreNotReached,
}

/// A plain sentence fit to show; it never holds a sign-in or the platform's own text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyStoreError {
    NoStore,
    Refused,
    /// The store failed in some other way. On macOS and Windows this includes the user pressing
    /// Deny, which those systems report as a general failure.
    Failed,
    /// A stored value could not be read as a sign-in.
    Damaged,
}

impl KeyStoreError {
    fn kind(self) -> &'static str {
        match self {
            KeyStoreError::NoStore => "noStore",
            KeyStoreError::Refused => "refused",
            KeyStoreError::Failed => "failed",
            KeyStoreError::Damaged => "damaged",
        }
    }
}

impl fmt::Display for KeyStoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            KeyStoreError::NoStore => f.write_str(
                "ChemDraft can't reach this computer's password store. Check that it is running, then quit ChemDraft and open it again.",
            ),
            KeyStoreError::Refused => write!(
                f,
                "The {STORE_NAME} did not allow ChemDraft to use it. Allow access when it asks, or unlock it, and try again."
            ),
            KeyStoreError::Failed => write!(
                f,
                "The {STORE_NAME} did not give ChemDraft access, or reported a problem. When the system asks, allow ChemDraft, then try again."
            ),
            KeyStoreError::Damaged => {
                f.write_str("The saved sign-in cannot be read. Sign in again.")
            }
        }
    }
}

impl std::error::Error for KeyStoreError {}

pub trait KeyStore: Send + Sync {
    fn get(&self, id: &str) -> Result<Option<Secret>, KeyStoreError>;
    fn set(&self, id: &str, key: &Secret) -> Result<Kept, KeyStoreError>;
    /// Removes the sign-in everywhere it can be reached; fine when there is none.
    fn delete(&self, id: &str) -> Result<DeleteOutcome, KeyStoreError>;
}

/// What the password store itself can answer. The real one is [`KeyringBackend`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BackendError {
    NoStore,
    Refused,
    Failed,
    Damaged,
}

trait Backend: Send + Sync {
    /// `Ok(None)` when there is no entry.
    fn get(&self, id: &str) -> Result<Option<String>, BackendError>;
    fn set(&self, id: &str, text: &str) -> Result<(), BackendError>;
    /// Fine when there is no entry; `Ok(false)` then.
    fn delete(&self, id: &str) -> Result<bool, BackendError>;
}

struct KeyringBackend {
    service: &'static str,
}

#[cfg(not(windows))]
fn entry(service: &str, id: &str) -> Result<keyring::Entry, BackendError> {
    keyring::Entry::new(service, id).map_err(map_error)
}

#[cfg(windows)]
fn entry(service: &str, id: &str) -> Result<keyring::Entry, BackendError> {
    // `store_status` sets the default store up, as `Entry::new` would.
    if keyring::Entry::store_status().is_err() {
        return Err(BackendError::NoStore);
    }
    // Persistence applies when the secret is written: this computer only, no roaming profile.
    let modifiers = HashMap::from([("persistence", "Local")]);
    let inner =
        keyring_core::Entry::new_with_modifiers(service, id, &modifiers).map_err(map_error)?;
    Ok(keyring::Entry { inner })
}

/// True for a Secret Service that answers but has no default collection. Told apart by type.
#[cfg(all(
    unix,
    not(any(target_os = "macos", target_os = "ios", target_os = "android"))
))]
fn is_no_collection(source: &(dyn std::error::Error + Send + Sync + 'static)) -> bool {
    matches!(
        source.downcast_ref::<secret_service::Error>(),
        Some(secret_service::Error::NoResult)
    )
}

#[cfg(not(all(
    unix,
    not(any(target_os = "macos", target_os = "ios", target_os = "android"))
)))]
fn is_no_collection(_source: &(dyn std::error::Error + Send + Sync + 'static)) -> bool {
    false
}

fn map_error(error: keyring::Error) -> BackendError {
    use keyring::Error as E;
    match error {
        E::NoDefaultStore => BackendError::NoStore,
        E::NoStorageAccess(source) if is_no_collection(&*source) => BackendError::NoStore,
        E::NoStorageAccess(_) => BackendError::Refused,
        // These carry the stored bytes; wipe them and say nothing of them.
        E::BadEncoding(mut bytes) | E::BadDataFormat(mut bytes, _) => {
            bytes.zeroize();
            BackendError::Damaged
        }
        _ => BackendError::Failed,
    }
}

impl Backend for KeyringBackend {
    fn get(&self, id: &str) -> Result<Option<String>, BackendError> {
        match entry(self.service, id)?.get_password() {
            Ok(text) => Ok(Some(text)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(other) => Err(map_error(other)),
        }
    }

    fn set(&self, id: &str, text: &str) -> Result<(), BackendError> {
        entry(self.service, id)?
            .set_password(text)
            .map_err(map_error)
    }

    fn delete(&self, id: &str) -> Result<bool, BackendError> {
        match entry(self.service, id)?.delete_credential() {
            Ok(()) => Ok(true),
            Err(keyring::Error::NoEntry) => Ok(false),
            Err(other) => Err(map_error(other)),
        }
    }
}

/// Only `sign_ins.rs` holds a sign-in between calls.
pub struct SystemKeyStore {
    backend: Box<dyn Backend>,
}

impl SystemKeyStore {
    /// `stable_build` is the answer of `app_update_install::is_stable_build` for the app
    /// identifier; it chooses the service name (see [`key_service`]).
    pub fn new(stable_build: bool) -> Self {
        Self {
            backend: Box::new(KeyringBackend {
                service: key_service(stable_build),
            }),
        }
    }

    fn save(&self, id: &str, key: &Secret) -> Result<Kept, KeyStoreError> {
        match self.backend.set(id, key.expose_for_request_header()) {
            Ok(()) => {}
            Err(BackendError::NoStore) => return Ok(Kept::UntilQuit),
            Err(other) => return Err(error_of(other)),
        }
        // A read error does not undo a successful write.
        let Ok(stored) = self.backend.get(id) else {
            return Ok(Kept::InPasswordStore);
        };
        Ok(match stored.and_then(|text| Secret::parse(text).ok()) {
            Some(back) if back.same_as(key) => Kept::InPasswordStore,
            _ => Kept::UntilQuit,
        })
    }
}

fn error_of(error: BackendError) -> KeyStoreError {
    match error {
        BackendError::NoStore => KeyStoreError::NoStore,
        BackendError::Refused => KeyStoreError::Refused,
        BackendError::Damaged => KeyStoreError::Damaged,
        BackendError::Failed => KeyStoreError::Failed,
    }
}

/// Logs a failure once, with the operation and the kind only: never the platform's text, the
/// account or the sign-in.
fn logged<T>(operation: &str, result: Result<T, KeyStoreError>) -> Result<T, KeyStoreError> {
    if let Err(error) = &result {
        log::warn!(
            "Plugin web sign-in store: {operation} failed ({})",
            error.kind()
        );
    }
    result
}

impl KeyStore for SystemKeyStore {
    fn get(&self, id: &str) -> Result<Option<Secret>, KeyStoreError> {
        let result = match self.backend.get(id) {
            Ok(Some(text)) => Secret::parse(text)
                .map(Some)
                .map_err(|_| KeyStoreError::Damaged),
            Ok(None) => Ok(None),
            Err(error) => Err(error_of(error)),
        };
        logged("read", result)
    }

    fn set(&self, id: &str, key: &Secret) -> Result<Kept, KeyStoreError> {
        logged("save", self.save(id, key))
    }

    fn delete(&self, id: &str) -> Result<DeleteOutcome, KeyStoreError> {
        let result = match self.backend.delete(id) {
            Ok(true) => Ok(DeleteOutcome::Removed),
            Ok(false) => Ok(DeleteOutcome::NotFound),
            Err(BackendError::NoStore) => Ok(DeleteOutcome::StoreNotReached),
            Err(error) => Err(error_of(error)),
        };
        logged("delete", result)
    }
}

/// Sign-ins in memory only, for other modules' tests. Never touches the password store.
#[cfg(test)]
#[derive(Default)]
pub struct MemoryKeyStore {
    keys: Mutex<HashMap<String, Secret>>,
}

#[cfg(test)]
impl MemoryKeyStore {
    pub fn new() -> Self {
        Self::default()
    }

    fn keys(&self) -> MutexGuard<'_, HashMap<String, Secret>> {
        self.keys
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(test)]
impl KeyStore for MemoryKeyStore {
    fn get(&self, id: &str) -> Result<Option<Secret>, KeyStoreError> {
        Ok(self.keys().get(id).cloned())
    }

    fn set(&self, id: &str, key: &Secret) -> Result<Kept, KeyStoreError> {
        self.keys().insert(id.to_owned(), key.clone());
        Ok(Kept::UntilQuit)
    }

    fn delete(&self, id: &str) -> Result<DeleteOutcome, KeyStoreError> {
        Ok(match self.keys().remove(id) {
            Some(_) => DeleteOutcome::Removed,
            None => DeleteOutcome::NotFound,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    /// A scripted password store. `fail_*` make that call answer with the error.
    #[derive(Default)]
    struct Fake {
        items: Mutex<HashMap<String, String>>,
        no_store: bool,
        refuse_set: bool,
        refuse_get: bool,
        fail_delete: bool,
        /// The write is kept, then reading it back is refused.
        refuse_get_after_set: Option<BackendError>,
        deletes: AtomicUsize,
        /// A write that does not read back: `set` stores this text instead.
        store_instead: Option<String>,
        /// A write that is accepted and then not kept at all.
        drop_writes: bool,
    }

    impl Backend for Arc<Fake> {
        fn get(&self, id: &str) -> Result<Option<String>, BackendError> {
            if self.no_store {
                return Err(BackendError::NoStore);
            }
            if self.refuse_get {
                return Err(BackendError::Refused);
            }
            if let Some(error) = self.refuse_get_after_set {
                if self.items.lock().unwrap().contains_key(id) {
                    return Err(error);
                }
            }
            Ok(self.items.lock().unwrap().get(id).cloned())
        }
        fn set(&self, id: &str, text: &str) -> Result<(), BackendError> {
            if self.no_store {
                return Err(BackendError::NoStore);
            }
            if self.refuse_set {
                return Err(BackendError::Refused);
            }
            if self.drop_writes {
                return Ok(());
            }
            let text = self
                .store_instead
                .clone()
                .unwrap_or_else(|| text.to_owned());
            self.items.lock().unwrap().insert(id.to_owned(), text);
            Ok(())
        }
        fn delete(&self, id: &str) -> Result<bool, BackendError> {
            self.deletes.fetch_add(1, Ordering::SeqCst);
            if self.no_store {
                return Err(BackendError::NoStore);
            }
            if self.fail_delete {
                return Err(BackendError::Failed);
            }
            Ok(self.items.lock().unwrap().remove(id).is_some())
        }
    }

    fn store(fake: Fake) -> (SystemKeyStore, Arc<Fake>) {
        let fake = Arc::new(fake);
        (
            SystemKeyStore {
                backend: Box::new(fake.clone()),
            },
            fake,
        )
    }

    const A: &str = "org.example.lab https://api.example.org";
    const B: &str = "org.example.lab https://other.example.org";

    fn key(text: &str) -> Secret {
        Secret::parse(text.to_owned()).unwrap()
    }

    #[test]
    fn a_stored_key_reads_back_from_the_password_store() {
        let (s, fake) = store(Fake::default());
        assert!(s.get(A).unwrap().is_none());
        assert_eq!(s.set(A, &key("test-key-1")).unwrap(), Kept::InPasswordStore);
        assert_eq!(fake.items.lock().unwrap()[A], "test-key-1");
        let got = s.get(A).unwrap().unwrap();
        assert_eq!(got.expose_for_request_header(), "test-key-1");
    }

    #[test]
    fn signing_out_does_not_ask_to_read_the_key_again() {
        let (s, fake) = store(Fake {
            refuse_get_after_set: Some(BackendError::Failed),
            ..Fake::default()
        });
        s.set(A, &key("test-key-1")).unwrap();
        assert_eq!(s.delete(A).unwrap(), DeleteOutcome::Removed);
        assert_eq!(fake.deletes.load(Ordering::SeqCst), 1);
        assert!(fake.items.lock().unwrap().is_empty());
    }

    #[test]
    fn a_missing_key_is_none_not_an_error() {
        let (s, _) = store(Fake::default());
        assert!(s.get(B).unwrap().is_none());
    }

    #[test]
    fn an_unavailable_store_does_not_mean_the_saved_entry_is_gone() {
        let (s, _) = store(Fake {
            no_store: true,
            ..Fake::default()
        });
        assert_eq!(
            s.get(A).unwrap_err().to_string(),
            "ChemDraft can't reach this computer's password store. Check that it is running, then quit ChemDraft and open it again."
        );
    }

    #[test]
    fn no_password_store_leaves_the_key_to_the_session() {
        let (s, fake) = store(Fake {
            no_store: true,
            ..Fake::default()
        });
        assert_eq!(s.set(A, &key("test-key-1")).unwrap(), Kept::UntilQuit);
        assert!(fake.items.lock().unwrap().is_empty());
        assert_eq!(s.get(A).unwrap_err(), KeyStoreError::NoStore);
    }

    #[test]
    fn a_refusing_store_is_an_error_and_never_a_fall_back() {
        let (s, _) = store(Fake {
            refuse_set: true,
            ..Fake::default()
        });
        assert_eq!(
            s.set(A, &key("test-key-1")).unwrap_err(),
            KeyStoreError::Refused
        );

        let (s, _) = store(Fake {
            refuse_get: true,
            ..Fake::default()
        });
        assert_eq!(s.get(A).unwrap_err(), KeyStoreError::Refused);
    }

    #[test]
    fn a_missing_or_different_value_leaves_the_key_to_the_session() {
        let (s, fake) = store(Fake {
            store_instead: Some("test-key-2".into()),
            ..Fake::default()
        });
        assert_eq!(s.set(A, &key("test-key-1")).unwrap(), Kept::UntilQuit);
        let got = s.get(A).unwrap().unwrap();
        assert_eq!(got.expose_for_request_header(), "test-key-2");
        assert_eq!(fake.items.lock().unwrap()[A], "test-key-2");

        let (s, _) = store(Fake {
            drop_writes: true,
            ..Fake::default()
        });
        assert_eq!(s.set(A, &key("test-key-1")).unwrap(), Kept::UntilQuit);
    }

    #[test]
    fn any_read_back_error_counts_as_kept_in_the_store() {
        for error in [
            BackendError::Refused,
            BackendError::Failed,
            BackendError::Damaged,
            BackendError::NoStore,
        ] {
            let (s, fake) = store(Fake {
                refuse_get_after_set: Some(error),
                ..Fake::default()
            });
            assert_eq!(s.set(A, &key("test-key-1")).unwrap(), Kept::InPasswordStore);
            assert_eq!(fake.items.lock().unwrap()[A], "test-key-1");
            assert_eq!(s.get(A).unwrap_err(), error_of(error));
            assert_eq!(fake.deletes.load(Ordering::SeqCst), 0);
        }
    }

    #[test]
    fn delete_says_whether_the_store_was_reached_and_held_one() {
        let (s, _) = store(Fake::default());
        assert_eq!(s.delete(A).unwrap(), DeleteOutcome::NotFound);
        s.set(A, &key("test-key-1")).unwrap();
        assert_eq!(s.delete(A).unwrap(), DeleteOutcome::Removed);
        let (s, _) = store(Fake {
            no_store: true,
            ..Fake::default()
        });
        assert_eq!(s.delete(A).unwrap(), DeleteOutcome::StoreNotReached);
    }

    #[test]
    fn stable_and_development_builds_use_different_services() {
        assert_eq!(key_service(true), "org.chemdraft.desktop.plugin-web");
        assert_eq!(key_service(false), "org.chemdraft.desktop.plugin-web.dev");
        assert_ne!(key_service(true), key_service(false));
        // The answer comes from the program's own rule for a stable build.
        use crate::app_update_install::is_stable_build;
        assert_eq!(
            key_service(is_stable_build("org.chemdraft.desktop")),
            key_service(true)
        );
        assert_eq!(
            key_service(is_stable_build("org.chemdraft.desktop.dev")),
            key_service(false)
        );
    }

    #[test]
    fn error_sentences_name_the_store_and_the_allow_step() {
        for e in [KeyStoreError::Refused, KeyStoreError::Failed] {
            assert!(e.to_string().contains(STORE_NAME));
            assert!(e.to_string().contains("allow"));
        }
    }

    #[cfg(all(
        unix,
        not(any(target_os = "macos", target_os = "ios", target_os = "android"))
    ))]
    #[test]
    fn no_default_collection_is_no_store_but_a_locked_one_is_a_refusal() {
        use keyring::Error as E;
        let source =
            |e: secret_service::Error| -> Box<dyn std::error::Error + Send + Sync> { Box::new(e) };
        assert_eq!(
            map_error(E::NoStorageAccess(source(secret_service::Error::NoResult))),
            BackendError::NoStore
        );
        assert_eq!(
            map_error(E::NoStorageAccess(source(secret_service::Error::Locked))),
            BackendError::Refused
        );
        assert_eq!(
            map_error(E::NoStorageAccess(source(secret_service::Error::Prompt))),
            BackendError::Refused
        );
    }

    #[test]
    fn a_failed_delete_leaves_the_stored_key() {
        let (s, _) = store(Fake {
            fail_delete: true,
            ..Fake::default()
        });
        s.set(A, &key("test-key-1")).unwrap();
        assert_eq!(s.delete(A).unwrap_err(), KeyStoreError::Failed);
        assert!(s.get(A).unwrap().unwrap().same_as(&key("test-key-1")));
    }

    #[test]
    fn a_stored_value_that_is_not_a_key_is_damaged() {
        let (s, fake) = store(Fake::default());
        fake.items
            .lock()
            .unwrap()
            .insert(A.into(), "two words".into());
        assert_eq!(s.get(A).unwrap_err(), KeyStoreError::Damaged);
    }

    #[test]
    fn platform_errors_map_as_read_from_the_crates() {
        use keyring::Error as E;
        let boxed = || -> Box<dyn std::error::Error + Send + Sync> { "x".into() };
        assert_eq!(map_error(E::NoDefaultStore), BackendError::NoStore);
        assert_eq!(
            map_error(E::NoStorageAccess(boxed())),
            BackendError::Refused
        );
        assert_eq!(map_error(E::PlatformFailure(boxed())), BackendError::Failed);
        assert_eq!(map_error(E::BadEncoding(vec![1, 2])), BackendError::Damaged);
        assert_eq!(
            map_error(E::TooLong("account".into(), 10)),
            BackendError::Failed
        );
    }

    #[test]
    fn error_sentences_hold_no_key() {
        for e in [
            KeyStoreError::Refused,
            KeyStoreError::Failed,
            KeyStoreError::Damaged,
        ] {
            assert!(!e.to_string().is_empty());
            assert!(e.to_string().ends_with('.'));
        }
    }

    #[test]
    fn the_memory_store_round_trips() {
        let m = MemoryKeyStore::new();
        assert!(m.get("a").unwrap().is_none());
        assert_eq!(m.set("a", &key("test-key-1")).unwrap(), Kept::UntilQuit);
        assert_eq!(
            m.get("a").unwrap().unwrap().expose_for_request_header(),
            "test-key-1"
        );
        assert_eq!(m.delete("a").unwrap(), DeleteOutcome::Removed);
        assert_eq!(m.delete("a").unwrap(), DeleteOutcome::NotFound);
    }
}
