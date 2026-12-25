//! The wire form of a clipboard offer on its way to the Linux clipboard keeper, and the rules for
//! when ChemDraft may hand it over and tell the keeper to take the clipboard. Std only, no GTK, so
//! the tests run on every host; `linux_clipboard_keeper.rs` runs the processes.
//!
//! Frame: 8 magic bytes, a `u32` body length, then the body. Body: a `u32` target count, a `u32`
//! payload count, each target (`u32` name length, name, `u32` payload index), then each payload
//! (one byte, 1 for plain text, `u32` length, bytes). All numbers are little endian. The reader
//! stops at the end of the frame, so the byte that follows ("go") stays in the pipe.

use std::ffi::OsStr;
use std::fmt;
use std::io::Read;
use std::time::Duration;

/// The whole hand-over, from the start of the quit step to the keeper owning the copy.
pub(crate) const HAND_OVER_LIMIT: Duration = Duration::from_millis(2000);

/// The keeper's GTK is up and it has read the offer.
pub(crate) const LOADED: u8 = b'L';
/// ChemDraft still owns the clipboard: publish now.
pub(crate) const GO: u8 = b'G';
/// The keeper owns the clipboard.
pub(crate) const OWNED: u8 = b'O';

const MAGIC: [u8; 8] = *b"CDKEEP1\n";
const HEADER_BYTES: usize = MAGIC.len() + 4;
const MAX_BODY_BYTES: usize = 160 * 1024 * 1024;
const MAX_TARGETS: usize = 256;
const MAX_PAYLOADS: usize = 64;
const MAX_NAME_BYTES: usize = 256;
/// What a target needs at least (name length and index), and a payload (flag and length).
const MIN_TARGET_BYTES: usize = 8;
const MIN_PAYLOAD_BYTES: usize = 5;

/// An offer as `PreparedOffer` holds it: each target with its payload index, and each payload with
/// its plain-text flag.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct WireOffer {
    pub(crate) targets: Vec<(String, u32)>,
    pub(crate) payloads: Vec<(bool, Vec<u8>)>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Refusal {
    Empty,
    Truncated,
    BadMagic,
    TooLarge,
    TooMany,
    BadName,
    BadIndex,
    BadFlag,
    Trailing,
}

impl fmt::Display for Refusal {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(match self {
            Self::Empty => "the offer has no targets",
            Self::Truncated => "the offer is cut off",
            Self::BadMagic => "not a keeper offer",
            Self::TooLarge => "the offer is too large",
            Self::TooMany => "the offer has too many targets or payloads",
            Self::BadName => "a target name is empty, too long or not UTF-8",
            Self::BadIndex => "a target points at a payload that is not there",
            Self::BadFlag => "a payload flag is neither 0 nor 1",
            Self::Trailing => "the offer has bytes after its end",
        })
    }
}

/// The frame for an offer. Refuses what [`read_offer`] would refuse, so nothing is sent that cannot
/// be read.
pub(crate) fn encode(
    targets: &[(String, u32)],
    payloads: &[(bool, Vec<u8>)],
) -> Result<Vec<u8>, Refusal> {
    if targets.is_empty() {
        return Err(Refusal::Empty);
    }
    if targets.len() > MAX_TARGETS || payloads.len() > MAX_PAYLOADS {
        return Err(Refusal::TooMany);
    }
    let mut body_bytes = 8;
    for (name, index) in targets {
        if name.is_empty() || name.len() > MAX_NAME_BYTES {
            return Err(Refusal::BadName);
        }
        if *index as usize >= payloads.len() {
            return Err(Refusal::BadIndex);
        }
        body_bytes += MIN_TARGET_BYTES + name.len();
    }
    for (_, bytes) in payloads {
        body_bytes += MIN_PAYLOAD_BYTES + bytes.len();
        if body_bytes > MAX_BODY_BYTES {
            return Err(Refusal::TooLarge);
        }
    }
    let mut frame = Vec::with_capacity(HEADER_BYTES + body_bytes);
    frame.extend_from_slice(&MAGIC);
    frame.extend_from_slice(&(body_bytes as u32).to_le_bytes());
    frame.extend_from_slice(&(targets.len() as u32).to_le_bytes());
    frame.extend_from_slice(&(payloads.len() as u32).to_le_bytes());
    for (name, index) in targets {
        frame.extend_from_slice(&(name.len() as u32).to_le_bytes());
        frame.extend_from_slice(name.as_bytes());
        frame.extend_from_slice(&index.to_le_bytes());
    }
    for (plain, bytes) in payloads {
        frame.push(u8::from(*plain));
        frame.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        frame.extend_from_slice(bytes);
    }
    Ok(frame)
}

/// Read one frame from `reader`, and no byte after it. The body grows as bytes arrive, so a false
/// length costs nothing until the bytes are there.
pub(crate) fn read_offer(reader: &mut impl Read) -> Result<WireOffer, Refusal> {
    let mut header = [0u8; HEADER_BYTES];
    reader
        .read_exact(&mut header)
        .map_err(|_| Refusal::Truncated)?;
    if header[..MAGIC.len()] != MAGIC {
        return Err(Refusal::BadMagic);
    }
    let length = u32::from_le_bytes([header[8], header[9], header[10], header[11]]) as usize;
    if length > MAX_BODY_BYTES {
        return Err(Refusal::TooLarge);
    }
    let mut body = Vec::new();
    let mut chunk = [0u8; 64 * 1024];
    while body.len() < length {
        let want = (length - body.len()).min(chunk.len());
        match reader.read(&mut chunk[..want]) {
            Ok(0) => return Err(Refusal::Truncated),
            Ok(count) => body.extend_from_slice(&chunk[..count]),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return Err(Refusal::Truncated),
        }
    }
    decode_body(&body)
}

struct Bytes<'a>(&'a [u8]);

impl<'a> Bytes<'a> {
    fn take(&mut self, count: usize) -> Result<&'a [u8], Refusal> {
        if count > self.0.len() {
            return Err(Refusal::Truncated);
        }
        let (head, rest) = self.0.split_at(count);
        self.0 = rest;
        Ok(head)
    }

    fn u32(&mut self) -> Result<u32, Refusal> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }
}

fn decode_body(body: &[u8]) -> Result<WireOffer, Refusal> {
    let mut bytes = Bytes(body);
    let target_count = bytes.u32()? as usize;
    let payload_count = bytes.u32()? as usize;
    if target_count == 0 {
        return Err(Refusal::Empty);
    }
    if target_count > MAX_TARGETS || payload_count > MAX_PAYLOADS {
        return Err(Refusal::TooMany);
    }
    if target_count * MIN_TARGET_BYTES + payload_count * MIN_PAYLOAD_BYTES > bytes.0.len() {
        return Err(Refusal::Truncated);
    }
    let mut targets = Vec::with_capacity(target_count);
    for _ in 0..target_count {
        let length = bytes.u32()? as usize;
        if length == 0 || length > MAX_NAME_BYTES {
            return Err(Refusal::BadName);
        }
        let name = std::str::from_utf8(bytes.take(length)?).map_err(|_| Refusal::BadName)?;
        let index = bytes.u32()?;
        if index as usize >= payload_count {
            return Err(Refusal::BadIndex);
        }
        targets.push((name.to_string(), index));
    }
    let mut payloads = Vec::with_capacity(payload_count);
    for _ in 0..payload_count {
        let plain = match bytes.take(1)?[0] {
            0 => false,
            1 => true,
            _ => return Err(Refusal::BadFlag),
        };
        let length = bytes.u32()? as usize;
        payloads.push((plain, bytes.take(length)?.to_vec()));
    }
    if !bytes.0.is_empty() {
        return Err(Refusal::Trailing);
    }
    Ok(WireOffer { targets, payloads })
}

/// A Wayland session: `WAYLAND_DISPLAY` set and not empty.
pub(crate) fn is_wayland_session(wayland_display: Option<&OsStr>) -> bool {
    wayland_display.is_some_and(|name| !name.is_empty())
}

/// Whether the quit may hand the copy over at all. In a Wayland session only an active ChemDraft
/// surely knows of a newer copy.
pub(crate) fn may_hand_over(wayland_display: Option<&OsStr>, own_window_active: bool) -> bool {
    own_window_active || !is_wayland_session(wayland_display)
}

/// Whether ChemDraft may tell the keeper "go": it still has the same publish (`started_with`, never
/// 0 for an owner) as when the hand-over began, the X server says this process owns the clipboard,
/// and time is not up.
pub(crate) fn may_say_go(
    started_with: u64,
    owning_now: u64,
    server_says_ours: bool,
    elapsed: Duration,
) -> bool {
    started_with != 0
        && owning_now == started_with
        && server_says_ours
        && elapsed <= HAND_OVER_LIMIT
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> WireOffer {
        let names = ["application/x-chemdraft-selection", "image/png"];
        let mut targets: Vec<(String, u32)> = names
            .iter()
            .enumerate()
            .map(|(index, name)| (name.to_string(), index as u32))
            .collect();
        // Plain text and its aliases share one payload.
        for alias in ["text/plain", "UTF8_STRING", "STRING"] {
            targets.push((alias.to_string(), 2));
        }
        let payloads = vec![
            (false, vec![0xff, 0xfe, 0x00, 0x80]),
            (false, Vec::new()),
            (true, "H₂O".as_bytes().to_vec()),
        ];
        WireOffer { targets, payloads }
    }

    fn body_of(frame: &[u8]) -> Vec<u8> {
        frame[HEADER_BYTES..].to_vec()
    }

    fn with_body(body: &[u8]) -> Vec<u8> {
        let mut frame = MAGIC.to_vec();
        frame.extend_from_slice(&(body.len() as u32).to_le_bytes());
        frame.extend_from_slice(body);
        frame
    }

    fn read(frame: &[u8]) -> Result<WireOffer, Refusal> {
        read_offer(&mut &frame[..])
    }

    #[test]
    fn linux_keeper_an_offer_comes_back_as_it_went() {
        let WireOffer { targets, payloads } = sample();
        let frame = encode(&targets, &payloads).unwrap();
        let offer = read(&frame).unwrap();
        assert_eq!(offer.targets, targets);
        assert_eq!(offer.payloads, payloads);
        // The aliases still share one payload.
        assert_eq!(offer.targets[2].1, offer.targets[4].1);
    }

    #[test]
    fn linux_keeper_the_reader_leaves_the_byte_after_the_frame() {
        let WireOffer { targets, payloads } = sample();
        let mut stream = encode(&targets, &payloads).unwrap();
        stream.push(GO);
        let mut reader = &stream[..];
        assert!(read_offer(&mut reader).is_ok());
        assert_eq!(reader, &[GO]);
    }

    #[test]
    fn linux_keeper_the_signal_bytes_differ() {
        assert_ne!(LOADED, GO);
        assert_ne!(GO, OWNED);
        assert_ne!(LOADED, OWNED);
    }

    #[test]
    fn linux_keeper_cut_off_input_is_refused_at_every_length() {
        let WireOffer { targets, payloads } = sample();
        let frame = encode(&targets, &payloads).unwrap();
        for length in 0..frame.len() {
            assert_eq!(read(&frame[..length]), Err(Refusal::Truncated), "{length}");
        }
    }

    #[test]
    fn linux_keeper_a_wrong_magic_is_refused() {
        let WireOffer { targets, payloads } = sample();
        let mut frame = encode(&targets, &payloads).unwrap();
        frame[0] ^= 1;
        assert_eq!(read(&frame), Err(Refusal::BadMagic));
    }

    #[test]
    fn linux_keeper_a_false_length_is_refused_without_the_bytes_it_claims() {
        let mut frame = MAGIC.to_vec();
        frame.extend_from_slice(&(MAX_BODY_BYTES as u32).to_le_bytes());
        frame.extend_from_slice(&[0; 10]);
        assert_eq!(read(&frame), Err(Refusal::Truncated));
        let mut frame = MAGIC.to_vec();
        frame.extend_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(read(&frame), Err(Refusal::TooLarge));

        // A payload that claims more bytes than the body holds.
        let WireOffer { targets, payloads } = sample();
        let mut body = body_of(&encode(&targets, &payloads).unwrap());
        let at = body.len() - "H₂O".len() - 4;
        body[at..at + 4].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(read(&with_body(&body)), Err(Refusal::Truncated));
    }

    #[test]
    fn linux_keeper_a_target_must_point_at_a_payload_that_is_there() {
        let WireOffer {
            mut targets,
            payloads,
        } = sample();
        targets[0].1 = payloads.len() as u32;
        assert_eq!(encode(&targets, &payloads), Err(Refusal::BadIndex));
        targets[0].1 = 0;
        let mut body = body_of(&encode(&targets, &payloads).unwrap());
        // The first target's index follows its 4-byte length and name.
        let at = 8 + 4 + targets[0].0.len();
        body[at..at + 4].copy_from_slice(&3u32.to_le_bytes());
        assert_eq!(read(&with_body(&body)), Err(Refusal::BadIndex));
    }

    #[test]
    fn linux_keeper_bytes_after_the_end_of_the_body_are_refused() {
        let WireOffer { targets, payloads } = sample();
        let mut body = body_of(&encode(&targets, &payloads).unwrap());
        body.push(0);
        assert_eq!(read(&with_body(&body)), Err(Refusal::Trailing));
    }

    #[test]
    fn linux_keeper_absurd_counts_are_refused() {
        for (targets, payloads) in [
            (u32::MAX, 1),
            (1, u32::MAX),
            (MAX_TARGETS as u32 + 1, 1),
            (1, MAX_PAYLOADS as u32 + 1),
        ] {
            let mut body = targets.to_le_bytes().to_vec();
            body.extend_from_slice(&payloads.to_le_bytes());
            assert_eq!(read(&with_body(&body)), Err(Refusal::TooMany));
        }
        // Counts the body cannot hold are cut off, not allocated.
        let mut body = 200u32.to_le_bytes().to_vec();
        body.extend_from_slice(&60u32.to_le_bytes());
        assert_eq!(read(&with_body(&body)), Err(Refusal::Truncated));
        let mut body = 0u32.to_le_bytes().to_vec();
        body.extend_from_slice(&0u32.to_le_bytes());
        assert_eq!(read(&with_body(&body)), Err(Refusal::Empty));
    }

    #[test]
    fn linux_keeper_a_bad_name_or_flag_is_refused() {
        let WireOffer { targets, payloads } = sample();
        let frame = encode(&targets, &payloads).unwrap();

        let mut body = body_of(&frame);
        // First name byte: not UTF-8.
        body[12] = 0xff;
        assert_eq!(read(&with_body(&body)), Err(Refusal::BadName));

        let mut body = body_of(&frame);
        // First payload's flag: after the targets.
        let at = 8 + targets.iter().map(|(n, _)| 8 + n.len()).sum::<usize>();
        body[at] = 2;
        assert_eq!(read(&with_body(&body)), Err(Refusal::BadFlag));

        let long = vec![("x".repeat(MAX_NAME_BYTES + 1), 0)];
        assert_eq!(encode(&long, &payloads), Err(Refusal::BadName));
        assert_eq!(
            encode(&[(String::new(), 0)], &payloads),
            Err(Refusal::BadName)
        );
        assert_eq!(encode(&[], &payloads), Err(Refusal::Empty));
    }

    #[test]
    fn linux_keeper_a_wayland_session_hands_over_only_from_an_active_window() {
        let wayland = Some(OsStr::new("wayland-0"));
        assert!(is_wayland_session(wayland));
        assert!(may_hand_over(wayland, true));
        assert!(!may_hand_over(wayland, false));
        for x11 in [None, Some(OsStr::new(""))] {
            assert!(!is_wayland_session(x11));
            assert!(may_hand_over(x11, true));
            assert!(may_hand_over(x11, false));
        }
    }

    #[test]
    fn linux_keeper_go_needs_the_same_owner_and_time() {
        let limit = HAND_OVER_LIMIT;
        assert!(may_say_go(7, 7, true, Duration::ZERO));
        assert!(may_say_go(7, 7, true, limit));
        assert!(!may_say_go(7, 7, true, limit + Duration::from_millis(1)));
        // Another program took the clipboard, or ChemDraft published again.
        assert!(!may_say_go(7, 0, true, Duration::ZERO));
        assert!(!may_say_go(7, 8, true, Duration::ZERO));
        // The X server knows of a newer copy that no event has told GTK of yet.
        assert!(!may_say_go(7, 7, false, Duration::ZERO));
        // Never for a start that was not an owner.
        assert!(!may_say_go(0, 0, true, Duration::ZERO));
    }
}
