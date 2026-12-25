//! Which button release a Linux popup menu hands back to the page, and which one keeps it open.
//! Plain Rust without GTK types, so the rules are tested on every platform.
use std::time::Duration;

/// GTK's own MENU_SHELL_TIMEOUT: a release this soon after opening never closes the menu, and
/// chooses a row only at the end of a flick.
const QUICK_RELEASE: Duration = Duration::from_millis(500);

/// A quick release ends a flick once the pointer moved this many drag thresholds. A sloppy click
/// of a few pixels must never run a row.
const FLICK_THRESHOLDS: f64 = 3.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReleaseAnswer {
    /// Not the opening press's release: GTK alone handles it.
    LeaveToGtk,
    /// The opening release at the end of a drag: copy it to the page, then let GTK choose or close.
    Forward,
    /// The opening release of a plain right-click, or a quick one that chose nothing: copy it to
    /// the page and stop it there.
    ForwardAndKeepOpen,
}

/// Shared by a menu and all its submenus. GTK passes an event a submenu does not use on to the
/// parent menu, so the same release can arrive twice; only the first arrival counts.
#[derive(Debug)]
pub(crate) struct OpeningRelease {
    opened_at: (f64, f64),
    drag_threshold: f64,
    pending: bool,
}

impl OpeningRelease {
    /// `opened_at` is the pointer on the screen when the menu opened, not the menu's corner: the
    /// menu may have been flipped or moved in from an edge.
    pub(crate) fn new(opened_at: (f64, f64), drag_threshold: f64) -> Self {
        Self {
            opened_at,
            drag_threshold,
            pending: true,
        }
    }

    /// The right button cannot be pressed again while it is still held, so after such a press the
    /// opening release is past and later ones belong to presses the page never saw. Another
    /// button's press says nothing: the right one may still be down.
    pub(crate) fn pressed(&mut self, button: u32) {
        if button == 3 {
            self.pending = false;
        }
    }

    /// `on_choosable_row` is whether the pointer is over a row that its menu has highlighted and
    /// that opens no submenu. It matters only for a quick release.
    pub(crate) fn released(
        &mut self,
        button: u32,
        at: (f64, f64),
        since_open: Duration,
        on_choosable_row: bool,
    ) -> ReleaseAnswer {
        if !self.pending || button != 3 {
            return ReleaseAnswer::LeaveToGtk;
        }
        self.pending = false;
        // The longer axis, as gtk_drag_check_threshold measures.
        let moved = (at.0 - self.opened_at.0)
            .abs()
            .max((at.1 - self.opened_at.1).abs());
        let dragged = if since_open < QUICK_RELEASE {
            on_choosable_row && moved >= FLICK_THRESHOLDS * self.drag_threshold
        } else {
            moved >= self.drag_threshold
        };
        if dragged {
            ReleaseAnswer::Forward
        } else {
            ReleaseAnswer::ForwardAndKeepOpen
        }
    }
}

#[cfg(test)]
mod tests {
    use super::ReleaseAnswer::{Forward, ForwardAndKeepOpen, LeaveToGtk};
    use super::*;

    const HELD: Duration = Duration::from_millis(1200);
    const QUICK: Duration = Duration::from_millis(499);

    fn opened() -> OpeningRelease {
        OpeningRelease::new((400.0, 300.0), 8.0)
    }

    #[test]
    fn a_held_button_that_did_not_move_keeps_the_menu_open() {
        for at in [(400.0, 300.0), (407.5, 292.5), (393.0, 307.0)] {
            for row in [false, true] {
                let answer = opened().released(3, at, HELD, row);
                assert_eq!(answer, ForwardAndKeepOpen, "{at:?} {row}");
            }
        }
    }

    #[test]
    fn a_drag_is_forwarded_and_left_to_gtk() {
        for at in [(408.0, 300.0), (400.0, 292.0), (460.0, 380.0)] {
            for row in [false, true] {
                let answer = opened().released(3, at, HELD, row);
                assert_eq!(answer, Forward, "{at:?} {row}");
            }
        }
    }

    #[test]
    fn a_quick_flick_onto_a_row_is_left_to_gtk() {
        for at in [(424.0, 300.0), (400.0, 276.0), (460.0, 380.0)] {
            assert_eq!(opened().released(3, at, QUICK, true), Forward, "{at:?}");
        }
    }

    #[test]
    fn a_quick_slip_onto_a_row_keeps_the_menu_open() {
        // The last one moved more than 24 px, but not on one axis.
        for at in [(410.0, 300.0), (400.0, 310.0), (423.5, 323.5)] {
            let answer = opened().released(3, at, QUICK, true);
            assert_eq!(answer, ForwardAndKeepOpen, "{at:?}");
            assert_eq!(opened().released(3, at, QUICK_RELEASE, true), Forward);
        }
    }

    #[test]
    fn a_quick_movement_that_ends_on_no_choosable_row_keeps_the_menu_open() {
        // Outside the rows, or on a row whose submenu GTK is about to open.
        let at = (460.0, 300.0);
        let answer = opened().released(3, at, QUICK, false);
        assert_eq!(answer, ForwardAndKeepOpen);
        assert_eq!(opened().released(3, at, QUICK_RELEASE, false), Forward);
    }

    #[test]
    fn the_opening_release_is_forwarded_only_once() {
        for at in [(400.0, 300.0), (460.0, 380.0)] {
            let mut release = opened();
            assert_ne!(release.released(3, at, HELD, true), LeaveToGtk);
            // The same event passed on from a submenu, and any later right-click.
            assert_eq!(release.released(3, at, HELD, true), LeaveToGtk);
            release.pressed(3);
            assert_eq!(release.released(3, at, HELD, true), LeaveToGtk);
        }
    }

    #[test]
    fn a_menu_opened_from_the_keyboard_forwards_nothing() {
        // No opening release comes. Each click in the menu starts with its own press.
        let mut release = opened();
        for button in [1, 3, 1, 3] {
            release.pressed(button);
            assert_eq!(
                release.released(button, (400.0, 300.0), HELD, true),
                LeaveToGtk
            );
        }
    }

    #[test]
    fn another_buttons_click_while_the_right_one_is_held_does_not_end_the_wait() {
        for button in [1, 2] {
            let mut release = opened();
            release.pressed(button);
            assert_eq!(
                release.released(button, (400.0, 300.0), HELD, false),
                LeaveToGtk
            );
            assert_eq!(
                release.released(3, (400.0, 300.0), HELD, false),
                ForwardAndKeepOpen
            );
        }
    }

    #[test]
    fn another_buttons_release_is_not_the_opening_one() {
        let mut release = opened();
        assert_eq!(release.released(1, (400.0, 300.0), HELD, true), LeaveToGtk);
        assert_eq!(release.released(2, (400.0, 300.0), HELD, true), LeaveToGtk);
        assert_eq!(
            release.released(3, (400.0, 300.0), HELD, true),
            ForwardAndKeepOpen
        );
    }
}
