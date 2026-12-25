//! The rules of a picture copy's late full write on Linux: when it may still replace the quick write
//! that put the same copy on the clipboard. Plain times, lengths and numbers, no GTK, so the tests run
//! on every host; `linux_clipboard.rs` does what they say.

use std::time::{Duration, Instant};

/// How long another program has to answer for the private item.
pub(crate) const ANSWER_LIMIT: Duration = Duration::from_millis(500);
/// How long the whole operation may take, every wait for the main loop included.
pub(crate) const OPERATION_LIMIT: Duration = Duration::from_millis(2000);

/// Whether something handled at `now` is still within `limit` of `start`. Asked when it is handled: a
/// busy main loop may run it late, and before the timer that should have ended the wait.
pub(crate) fn in_time(start: Instant, now: Instant, limit: Duration) -> bool {
    now.saturating_duration_since(start) <= limit
}

/// Whether an answer of `length` bytes (GTK: negative for no answer) can be the `wanted` bytes, alone
/// or with a terminator.
pub(crate) fn answer_length_fits(wanted: usize, length: i32) -> bool {
    usize::try_from(length).is_ok_and(|length| length == wanted || length == wanted + 1)
}

/// Who holds the clipboard. Two equal looks found the same holder with nothing in between:
/// ChemDraft's own offer is known by its publish number alone, so a late signal about that very
/// publish changes nothing, and another program by the count of owner changes seen so far.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Holder {
    ChemDraft { publish: u64 },
    Other { owner_changes: u64 },
}

impl Holder {
    /// `publish` is the number of the offer GTK holds for ChemDraft, or 0 for none.
    pub(crate) fn new(publish: u64, owner_changes: u64) -> Self {
        if publish == 0 {
            Self::Other { owner_changes }
        } else {
            Self::ChemDraft { publish }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linux_replace_a_limit_is_judged_by_the_clock_not_by_its_timer() {
        let start = Instant::now();
        for limit in [ANSWER_LIMIT, OPERATION_LIMIT] {
            assert!(in_time(start, start, limit));
            assert!(in_time(start, start + limit, limit));
            assert!(!in_time(
                start,
                start + limit + Duration::from_millis(1),
                limit
            ));
        }
        // An answer in the last moment still leaves time for the callback that writes.
        assert!(in_time(start, start + ANSWER_LIMIT, OPERATION_LIMIT));
    }

    #[test]
    fn linux_replace_only_an_answer_of_the_wanted_length_is_read() {
        assert!(answer_length_fits(20, 20));
        assert!(answer_length_fits(20, 21));
        for length in [-1, 0, 19, 22, i32::MAX] {
            assert!(!answer_length_fits(20, length), "{length}");
        }
    }

    #[test]
    fn linux_replace_chemdrafts_own_late_signal_is_not_another_holder() {
        let first = Holder::new(7, 3);
        assert_eq!(first, Holder::ChemDraft { publish: 7 });
        assert_eq!(first, Holder::new(7, 4));
        // Published again, or lost to another program: not the offer that was compared.
        assert_ne!(first, Holder::new(8, 3));
        assert_ne!(first, Holder::new(0, 3));
    }

    #[test]
    fn linux_replace_another_program_is_the_same_holder_only_while_nothing_changed() {
        let first = Holder::new(0, 3);
        assert_eq!(first, Holder::Other { owner_changes: 3 });
        assert_eq!(first, Holder::new(0, 3));
        // Another owner since, or ChemDraft itself copied meanwhile.
        assert_ne!(first, Holder::new(0, 4));
        assert_ne!(first, Holder::new(9, 3));
    }
}
