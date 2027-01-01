//! A saved sign-in. It can be built only by [`Secret::parse`], which checks it, and it can never be
//! printed, formatted or serialized: `Debug` prints `Secret(..)`, there is no `Display` and no
//! `Serialize`. The text is wiped when the value is dropped.

use std::fmt;

use zeroize::Zeroize;

const MAX_LEN: usize = 512;

/// Why a sign-in was refused. The sentences never quote the input.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecretError {
    Empty,
    TooLong,
    BadCharacters,
}

impl fmt::Display for SecretError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            SecretError::Empty => "The sign-in is empty.",
            SecretError::TooLong => "The sign-in is longer than 512 characters.",
            SecretError::BadCharacters => {
                "A sign-in may only have visible letters, digits and symbols, with no spaces or line breaks."
            }
        })
    }
}

impl std::error::Error for SecretError {}

#[cfg_attr(test, derive(Clone))]
pub struct Secret(String);

impl Secret {
    /// Accepts 1-512 printable ASCII characters with no space. Takes the text by value and wipes
    /// it whatever the outcome.
    pub fn parse(mut text: String) -> Result<Secret, SecretError> {
        let parsed = Self::check(&text);
        text.zeroize();
        parsed
    }

    fn check(text: &str) -> Result<Secret, SecretError> {
        if text.is_empty() {
            return Err(SecretError::Empty);
        }
        if text.len() > MAX_LEN {
            return Err(SecretError::TooLong);
        }
        if !text.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(SecretError::BadCharacters);
        }
        Ok(Secret(text.to_owned()))
    }

    /// The text, for the request header, the password store and the reply check only. Never log
    /// it, put it in an error, or hand it to the web view.
    pub fn expose_for_request_header(&self) -> &str {
        &self.0
    }

    /// Compares without stopping at the first difference.
    pub fn same_as(&self, other: &Secret) -> bool {
        let (a, b) = (self.0.as_bytes(), other.0.as_bytes());
        let mut diff = a.len() ^ b.len();
        for i in 0..a.len().max(b.len()) {
            diff |= usize::from(a.get(i).copied().unwrap_or(0) ^ b.get(i).copied().unwrap_or(0));
        }
        diff == 0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(..)")
    }
}

impl Secret {
    fn wipe(&mut self) {
        self.0.zeroize();
    }
}

impl Drop for Secret {
    fn drop(&mut self) {
        self.wipe();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_a_plain_sign_in_as_it_is() {
        let s = Secret::parse("test-key-1".into()).unwrap();
        assert_eq!(s.expose_for_request_header(), "test-key-1");
    }

    #[test]
    fn refuses_empty_long_and_odd_text_without_quoting_it() {
        assert_eq!(Secret::parse("".into()).unwrap_err(), SecretError::Empty);
        assert_eq!(
            Secret::parse("a".repeat(513)).unwrap_err(),
            SecretError::TooLong
        );
        assert!(Secret::parse("a".repeat(512)).is_ok());
        for bad in [
            "test key",
            "test\nkey",
            "tést-key",
            "test\u{0}key",
            "a\tb",
            " test-key",
            "test-key\n",
        ] {
            let err = Secret::parse(bad.into()).unwrap_err();
            assert_eq!(err, SecretError::BadCharacters, "{bad:?}");
            assert!(!err.to_string().contains("test"));
        }
    }

    #[test]
    fn debug_hides_the_text() {
        let s = Secret::parse("test-key-1".into()).unwrap();
        assert_eq!(format!("{s:?}"), "Secret(..)");
        assert_eq!(format!("{s:#?}"), "Secret(..)");
        assert_eq!(format!("{:?}", Some(&s)), "Some(Secret(..))");
    }

    #[test]
    fn compares_by_text() {
        let a = Secret::parse("test-key-1".into()).unwrap();
        assert!(a.same_as(&a.clone()));
        assert!(!a.same_as(&Secret::parse("test-key-2".into()).unwrap()));
        assert!(!a.same_as(&Secret::parse("test-key-1x".into()).unwrap()));
    }

    #[test]
    fn wiping_clears_the_buffer() {
        let mut s = Secret::parse("test-key-1".into()).unwrap();
        let ptr = s.0.as_ptr();
        let len = s.0.len();
        s.wipe();
        // SAFETY: `s` is alive, so its buffer is still allocated; zeroize keeps the capacity.
        let after = unsafe { std::slice::from_raw_parts(ptr, len) };
        assert!(after.iter().all(|b| *b == 0));
    }
}
