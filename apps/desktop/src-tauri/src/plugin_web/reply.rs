//! Reading one reply. One counter takes every received body byte before anything else looks at
//! it; then, with a sign-in sent, the raw bytes are searched for its text across chunk borders;
//! only then is the text decoded and handed on. A reply that saves a sign-in is held back whole.

use std::sync::Arc;

use serde_json::Value;
use zeroize::Zeroize;

use super::error::FailCode;
use super::secret::Secret;

pub struct Reader {
    max: usize,
    received: usize,
    /// The end of a character that the next chunk completes.
    pending: Vec<u8>,
    guard: Option<(Arc<Secret>, Vec<u8>)>,
    hold: bool,
    held: Vec<u8>,
}

impl Reader {
    /// `guard` is the sign-in the request sent; `hold` keeps the whole reply until [`Reader::end`].
    pub fn new(max: usize, guard: Option<Arc<Secret>>, hold: bool) -> Self {
        Reader {
            max,
            received: 0,
            pending: Vec::new(),
            guard: guard.map(|secret| (secret, Vec::new())),
            hold,
            held: Vec::new(),
        }
    }

    /// The text this chunk completes, `""` while held.
    pub fn chunk(&mut self, bytes: &[u8]) -> Result<String, FailCode> {
        self.received = self.received.saturating_add(bytes.len());
        if self.received > self.max {
            return Err(FailCode::ReplyTooLarge);
        }
        if let Some((secret, tail)) = &mut self.guard {
            let needle = secret.expose_for_request_header().as_bytes();
            let mut window = std::mem::take(tail);
            window.extend_from_slice(bytes);
            if window.windows(needle.len()).any(|w| w == needle) {
                window.zeroize();
                return Err(FailCode::BadReply);
            }
            let keep = window.len().min(needle.len() - 1);
            *tail = window[window.len() - keep..].to_vec();
            window.zeroize();
        }
        if self.hold {
            self.held.extend_from_slice(bytes);
            return Ok(String::new());
        }
        self.pending.extend_from_slice(bytes);
        match std::str::from_utf8(&self.pending) {
            Ok(text) => {
                let text = text.to_owned();
                self.pending.clear();
                Ok(text)
            }
            Err(error) if error.error_len().is_none() => {
                let valid = error.valid_up_to();
                let text = String::from_utf8(self.pending[..valid].to_vec())
                    .map_err(|_| FailCode::BadReply)?;
                self.pending.drain(..valid);
                Ok(text)
            }
            Err(_) => Err(FailCode::BadReply),
        }
    }

    /// The rest: nothing unless held, or a character left unfinished, which is a bad reply.
    pub fn end(&mut self) -> Result<String, FailCode> {
        if !self.pending.is_empty() {
            return Err(FailCode::BadReply);
        }
        let held = std::mem::take(&mut self.held);
        String::from_utf8(held).map_err(|e| {
            e.into_bytes().zeroize();
            FailCode::BadReply
        })
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        self.held.zeroize();
        if let Some((_, tail)) = &mut self.guard {
            tail.zeroize();
        }
    }
}

/// What a reply that saves a sign-in comes to.
#[derive(Debug)]
pub enum Saving {
    /// A 2xx object with a valid sign-in: save it and pass on the rest.
    Save(Secret, String),
    /// Any other status: passed on, without the field.
    Pass(String),
    /// A 2xx reply without a valid sign-in: nothing is saved or passed on.
    Bad,
}

/// Splits the sign-in at the top-level `field` off a complete reply. Wipes `text`.
pub fn split_sign_in(status: u16, mut text: String, field: &str) -> Saving {
    let parsed = serde_json::from_str::<Value>(&text);
    let success = (200..300).contains(&status);
    let saving = match parsed {
        Ok(Value::Object(mut object)) => match object.remove(field) {
            Some(Value::String(value)) if success => match Secret::parse(value) {
                Ok(secret) => {
                    let rest = Value::Object(object).to_string();
                    if quotes(&rest, &secret) {
                        Saving::Bad
                    } else {
                        Saving::Save(secret, rest)
                    }
                }
                Err(_) => Saving::Bad,
            },
            Some(mut other) => {
                wipe_value(&mut other);
                if success {
                    Saving::Bad
                } else {
                    Saving::Pass(Value::Object(object).to_string())
                }
            }
            None if success => Saving::Bad,
            None => Saving::Pass(text.clone()),
        },
        _ if success => Saving::Bad,
        _ => Saving::Pass(text.clone()),
    };
    text.zeroize();
    saving
}

/// Whether `text` holds the sign-in, as it is or as JSON writes it.
fn quotes(text: &str, secret: &Secret) -> bool {
    let plain = secret.expose_for_request_header();
    let mut written = Value::String(plain.to_owned()).to_string();
    let found = text.contains(plain) || text.contains(&written[1..written.len() - 1]);
    written.zeroize();
    found
}

fn wipe_value(value: &mut Value) {
    match value {
        Value::String(text) => text.zeroize(),
        Value::Array(items) => items.iter_mut().for_each(wipe_value),
        Value::Object(map) => map.values_mut().for_each(wipe_value),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn secret(text: &str) -> Arc<Secret> {
        Arc::new(Secret::parse(text.into()).unwrap())
    }

    #[test]
    fn one_counter_covers_every_chunk() {
        let mut r = Reader::new(10, None, false);
        assert_eq!(r.chunk(b"abcd\n").unwrap(), "abcd\n");
        assert_eq!(r.chunk(b"efgh\n").unwrap(), "efgh\n");
        assert_eq!(r.chunk(b"i"), Err(FailCode::ReplyTooLarge));
        let mut r = Reader::new(10, None, true);
        r.chunk(b"0123456789").unwrap();
        assert_eq!(r.chunk(b"x"), Err(FailCode::ReplyTooLarge));
    }

    #[test]
    fn a_character_split_across_chunks_waits_for_its_end() {
        let bytes = "aé€😀".as_bytes();
        let mut r = Reader::new(100, None, false);
        let mut text = String::new();
        for b in bytes {
            text.push_str(&r.chunk(&[*b]).unwrap());
        }
        assert_eq!(text, "aé€😀");
        assert_eq!(r.end().unwrap(), "");
        let mut r = Reader::new(100, None, false);
        assert_eq!(r.chunk(&bytes[..2]).unwrap(), "a");
        assert_eq!(r.end(), Err(FailCode::BadReply));
    }

    #[test]
    fn invalid_utf8_is_a_bad_reply() {
        let mut r = Reader::new(100, None, false);
        assert_eq!(r.chunk(b"ok\xff"), Err(FailCode::BadReply));
        let mut r = Reader::new(100, None, true);
        r.chunk(b"ok\xc3").unwrap();
        assert_eq!(r.end(), Err(FailCode::BadReply));
    }

    #[test]
    fn the_sign_in_is_found_across_chunk_borders_and_its_chunk_is_withheld() {
        let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
        assert_eq!(r.chunk(b"hello test-").unwrap(), "hello test-");
        assert_eq!(r.chunk(b"ke"), Ok("ke".into()));
        assert_eq!(r.chunk(b"y-1 and more"), Err(FailCode::BadReply));

        let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
        for b in b"xxtest-key-" {
            r.chunk(&[*b]).unwrap();
        }
        assert_eq!(r.chunk(b"1"), Err(FailCode::BadReply));

        let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
        assert_eq!(r.chunk(b"a test-key-1 b"), Err(FailCode::BadReply));

        let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
        assert_eq!(r.chunk(b"test-key-").unwrap(), "test-key-");
        assert_eq!(r.chunk(b"2 test-key").unwrap(), "2 test-key");
        assert_eq!(r.chunk(b"-3").unwrap(), "-3");
    }

    #[test]
    fn a_held_reply_comes_out_whole_at_the_end() {
        let mut r = Reader::new(100, None, true);
        assert_eq!(r.chunk("{\"a\":\"é".as_bytes()[..6].as_ref()).unwrap(), "");
        assert_eq!(r.chunk(&"{\"a\":\"é\"}".as_bytes()[6..]).unwrap(), "");
        assert_eq!(r.end().unwrap(), "{\"a\":\"é\"}");
    }

    #[test]
    fn a_sign_in_is_split_off_a_successful_object() {
        let Saving::Save(secret, rest) = split_sign_in(
            200,
            r#"{"token":"test-key-1","user":{"n":1}}"#.into(),
            "token",
        ) else {
            panic!()
        };
        assert_eq!(secret.expose_for_request_header(), "test-key-1");
        assert_eq!(rest, r#"{"user":{"n":1}}"#);
        assert!(!rest.contains("test-key"));
    }

    #[test]
    fn a_success_without_a_valid_sign_in_is_bad() {
        for text in [
            r#"{"user":1}"#,
            r#"{"token":""}"#,
            r#"{"token":"two words"}"#,
            r#"{"token":5}"#,
            r#"{"token":null}"#,
            r#"["test-key-1"]"#,
            "test-key-1",
            "",
        ] {
            assert!(
                matches!(split_sign_in(201, text.into(), "token"), Saving::Bad),
                "{text}"
            );
        }
        // The rest may not repeat the sign-in.
        for text in [
            r#"{"token":"test-key-1","copy":"test-key-1"}"#,
            r#"{"token":"test-key-1","note":"is test-key-1"}"#,
            r#"{"token":"test\"key","copy":"test\"key"}"#,
        ] {
            assert!(
                matches!(split_sign_in(200, text.into(), "token"), Saving::Bad),
                "{text}"
            );
        }
        // The field is top-level only.
        assert!(matches!(
            split_sign_in(200, r#"{"data":{"token":"test-key-1"}}"#.into(), "token"),
            Saving::Bad
        ));
    }

    #[test]
    fn any_other_status_passes_without_the_field() {
        let Saving::Pass(text) = split_sign_in(
            401,
            r#"{"token":"test-key-1","error":"no"}"#.into(),
            "token",
        ) else {
            panic!()
        };
        assert_eq!(text, r#"{"error":"no"}"#);
        let Saving::Pass(text) = split_sign_in(302, "<p>moved</p>".into(), "token") else {
            panic!()
        };
        assert_eq!(text, "<p>moved</p>");
        let Saving::Pass(text) = split_sign_in(500, r#"{ "error": "x" }"#.into(), "token") else {
            panic!()
        };
        assert_eq!(text, r#"{ "error": "x" }"#);
    }
}
