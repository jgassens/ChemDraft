//! Reading one reply. One counter takes every received body byte before anything else looks at
//! it; then, with a sign-in sent, the raw bytes are searched for its text, as it is, as JSON
//! writes it and with every `/` written `\/`, across chunk borders; only then is the text decoded and handed on. The end of the
//! bytes so far that could begin the sign-in is kept back until it proves to be something else, so
//! no part of the sign-in is handed on while the rest of the reply still arrives piece by piece. A
//! reply that saves a sign-in is held back whole.

use std::sync::Arc;

use serde_json::Value;
use zeroize::Zeroize;

use super::error::FailCode;
use super::secret::Secret;

/// The sign-in's text in the forms a reply can hold it (as it is, as JSON writes it, and the JSON
/// form with every `/` written `\/`), and the end of the reply kept back because it may begin
/// any of them. Other escapes, such as `\u`, are not decoded.
struct Guard {
    needles: Vec<Vec<u8>>,
    kept: Vec<u8>,
}

impl Guard {
    fn new(secret: &Secret) -> Self {
        let plain = secret.expose_for_request_header();
        let mut written = Value::String(plain.to_owned()).to_string();
        let mut needles = vec![plain.as_bytes().to_vec()];
        let json = written.as_bytes()[1..written.len() - 1].to_vec();
        if json != needles[0] {
            needles.push(json);
        }
        let slashes = written[1..written.len() - 1]
            .replace('/', "\\/")
            .into_bytes();
        if !needles.contains(&slashes) {
            needles.push(slashes);
        }
        written.zeroize();
        Guard {
            needles,
            kept: Vec::new(),
        }
    }

    /// Takes the next bytes and returns those that can be handed on: everything before the
    /// longest end that is also the beginning of the sign-in. `None` when the sign-in is found.
    fn take(&mut self, bytes: &[u8]) -> Option<Vec<u8>> {
        let mut window = std::mem::take(&mut self.kept);
        window.extend_from_slice(bytes);
        let found = self
            .needles
            .iter()
            .any(|needle| window.windows(needle.len()).any(|w| w == needle.as_slice()));
        if found {
            window.zeroize();
            return None;
        }
        let keep = self
            .needles
            .iter()
            .map(|needle| {
                (1..needle.len().min(window.len() + 1))
                    .rev()
                    .find(|n| window.ends_with(&needle[..*n]))
                    .unwrap_or(0)
            })
            .max()
            .unwrap_or(0);
        self.kept = window.split_off(window.len() - keep);
        Some(window)
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        self.kept.zeroize();
        self.needles.iter_mut().for_each(|n| n.zeroize());
    }
}

pub struct Reader {
    max: usize,
    received: usize,
    /// The end of a character that the next chunk completes.
    pending: Vec<u8>,
    guard: Option<Guard>,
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
            guard: guard.map(|secret| Guard::new(&secret)),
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
        let mut released = match &mut self.guard {
            Some(guard) => guard.take(bytes).ok_or(FailCode::BadReply)?,
            None => bytes.to_vec(),
        };
        if self.hold {
            self.held.extend_from_slice(&released);
            released.zeroize();
            return Ok(String::new());
        }
        self.pending.extend_from_slice(&released);
        released.zeroize();
        self.decode()
    }

    /// The complete characters in `pending`; an unfinished one waits for the next chunk.
    fn decode(&mut self) -> Result<String, FailCode> {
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

    /// The rest: the end kept back as a possible beginning of the sign-in, and the held reply; a
    /// character left unfinished is a bad reply.
    pub fn end(&mut self) -> Result<String, FailCode> {
        let mut kept = self
            .guard
            .as_mut()
            .map(|guard| std::mem::take(&mut guard.kept))
            .unwrap_or_default();
        if self.hold {
            self.held.extend_from_slice(&kept);
        } else {
            self.pending.extend_from_slice(&kept);
        }
        kept.zeroize();
        if !self.hold {
            let text = self.decode()?;
            return if self.pending.is_empty() {
                Ok(text)
            } else {
                Err(FailCode::BadReply)
            };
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

    /// Feeds `chunks`, returning the text handed on before the first refusal, or with the end.
    fn feed(r: &mut Reader, chunks: &[&[u8]]) -> (String, Result<(), FailCode>) {
        let mut out = String::new();
        for chunk in chunks {
            match r.chunk(chunk) {
                Ok(text) => out.push_str(&text),
                Err(code) => return (out, Err(code)),
            }
        }
        match r.end() {
            Ok(text) => out.push_str(&text),
            Err(code) => return (out, Err(code)),
        }
        (out, Ok(()))
    }

    #[test]
    fn the_sign_in_is_found_across_chunk_borders_and_none_of_it_is_handed_on() {
        let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
        assert_eq!(r.chunk(b"hello test-").unwrap(), "hello ");
        assert_eq!(r.chunk(b"ke").unwrap(), "");
        assert_eq!(r.chunk(b"y-1 and more"), Err(FailCode::BadReply));

        let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
        let bytes: Vec<&[u8]> = b"xx test-key-1".chunks(1).collect();
        let (out, result) = feed(&mut r, &bytes);
        assert_eq!(result, Err(FailCode::BadReply));
        assert_eq!(out, "xx ");

        let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
        assert_eq!(r.chunk(b"a test-key-1 b"), Err(FailCode::BadReply));
    }

    #[test]
    fn a_reply_that_only_starts_like_the_sign_in_arrives_whole() {
        let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
        assert_eq!(r.chunk(b"test-key-").unwrap(), "");
        assert_eq!(r.chunk(b"2 test-key").unwrap(), "test-key-2 ");
        assert_eq!(r.chunk(b"-3").unwrap(), "test-key-3");
        assert_eq!(r.end().unwrap(), "");

        // The end kept back goes out with `end()` when nothing follows it.
        let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
        assert_eq!(r.chunk(b"ok test-k").unwrap(), "ok ");
        assert_eq!(r.end().unwrap(), "test-k");

        // Text keeps arriving piece by piece while the end is held.
        let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
        assert_eq!(
            r.chunk(b"first line\nsecond t").unwrap(),
            "first line\nsecond "
        );
        assert_eq!(r.chunk(b"hird line\nt").unwrap(), "third line\n");
        assert_eq!(r.end().unwrap(), "t");

        // Every split of a reply gives the same text.
        let reply = "ab test-key-2 test-ke test-key-";
        for cut in 0..=reply.len() {
            let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
            let (out, result) = feed(
                &mut r,
                &[&reply.as_bytes()[..cut], &reply.as_bytes()[cut..]],
            );
            assert_eq!(result, Ok(()));
            assert_eq!(out, reply, "{cut}");
        }
    }

    #[test]
    fn a_character_cut_by_a_chunk_border_is_kept_with_the_end_held_back() {
        let reply = "é test-key-1é test-ké";
        let bytes = reply.as_bytes();
        let sign_in = reply.find("test-key-1").unwrap();
        for cut in 0..=bytes.len() {
            let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
            let (out, result) = feed(&mut r, &[&bytes[..cut], &bytes[cut..]]);
            assert_eq!(result, Err(FailCode::BadReply), "{cut}");
            assert!(out.len() <= sign_in, "{cut}");
            assert!(reply.starts_with(&out), "{cut}");
        }
        let rest = "é test-ké";
        for cut in 0..=rest.len() {
            let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
            let (out, result) = feed(&mut r, &[&rest.as_bytes()[..cut], &rest.as_bytes()[cut..]]);
            assert_eq!(result, Ok(()));
            assert_eq!(out, rest, "{cut}");
        }
        // An unfinished character after the kept end is still a bad reply.
        let mut r = Reader::new(1000, Some(secret("test-key-1")), false);
        r.chunk(b"test-k\xc3").unwrap();
        assert_eq!(r.end(), Err(FailCode::BadReply));
    }

    #[test]
    fn the_sign_in_is_found_as_json_writes_it() {
        let sign_in = "te\"st\\key";
        let written = r#"{"echo":"te\"st\\key"}"#;
        for bytes in [written.as_bytes(), sign_in.as_bytes()] {
            for size in 1..=bytes.len() {
                let chunks: Vec<&[u8]> = bytes.chunks(size).collect();
                let mut r = Reader::new(1000, Some(secret(sign_in)), false);
                let (out, result) = feed(&mut r, &chunks);
                assert_eq!(result, Err(FailCode::BadReply), "{size}");
                assert!(!out.contains("te"), "{size}: {out}");
            }
        }
        // A reply of any status is checked: the guard does not look at the status.
        let mut r = Reader::new(1000, Some(secret(sign_in)), false);
        assert_eq!(r.chunk(br#"{"error":"te\"s"#).unwrap(), r#"{"error":""#);
        assert_eq!(r.chunk(br#"t\\key"}"#), Err(FailCode::BadReply));
    }

    #[test]
    fn a_sign_in_with_a_slash_is_found_as_it_is_and_with_the_slash_escaped() {
        let sign_in = "ab/cd/ef";
        for reply in [
            r#"{"echo":"ab/cd/ef"}"#,
            r#"{"echo":"ab\/cd\/ef"}"#,
            r#"ab\/cd\/ef"#,
            "ab/cd/ef",
        ] {
            let bytes = reply.as_bytes();
            for cut in 0..=bytes.len() {
                let mut r = Reader::new(1000, Some(secret(sign_in)), false);
                let (out, result) = feed(&mut r, &[&bytes[..cut], &bytes[cut..]]);
                assert_eq!(result, Err(FailCode::BadReply), "{reply} {cut}");
                assert!(!out.contains("ab"), "{reply} {cut}: {out}");
            }
        }
        // A sign-in with a slash and a quote is found in every spelling, split anywhere.
        let sign_in = "te/st\"key";
        for reply in [r#"x te/st\"key"#, r#"x te\/st\"key"#] {
            let bytes = reply.as_bytes();
            for cut in 0..=bytes.len() {
                let mut r = Reader::new(1000, Some(secret(sign_in)), false);
                let (out, result) = feed(&mut r, &[&bytes[..cut], &bytes[cut..]]);
                assert_eq!(result, Err(FailCode::BadReply), "{reply} {cut}");
                assert!(!out.contains("te"), "{reply} {cut}: {out}");
            }
        }
        // Text that only starts like either spelling still arrives whole.
        let reply = r#"ab\/cd\/e ab/cd/e ab\/"#;
        for cut in 0..=reply.len() {
            let mut r = Reader::new(1000, Some(secret("ab/cd/ef")), false);
            let (out, result) = feed(
                &mut r,
                &[&reply.as_bytes()[..cut], &reply.as_bytes()[cut..]],
            );
            assert_eq!(result, Ok(()));
            assert_eq!(out, reply, "{cut}");
        }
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
