//! Where the floating windows stand, top to bottom, on Linux X11 (XWayland included), and a fixed
//! order for where that cannot be read.
//!
//! A native prompt (a file chooser, a message box) hides the floating windows and shows them again
//! when it ends, in the order `UtilitySuspension` recorded before the hide. macOS and Windows read
//! that order from the system. X11 keeps it in the window manager's `_NET_CLIENT_LIST_STACKING` on
//! the root window: every window it manages, bottom to top, each by its X window id. This module
//! reads that list (the one X11 call, in `x11`), matches it to the ids of our GTK toplevels, and
//! answers with the same top-to-bottom list of labels the other platforms give.
//!
//! It never fails. Native Wayland has no such list, a window manager may not publish one, and a
//! reading can fail or miss a window; every window still comes back. A window the list does not name
//! goes below the ones it does, in a fixed order (restore priority, then label), so the result is
//! the same every time instead of the order of a hash map.
//!
//! The parts that decide are plain functions, tested on every host. Only the X11 calls are
//! Linux-only.
//!
//! Which windows Linux raises, all by one restack request after the window is mapped (never an
//! activation, a focus request or a move): the windows a restore pass shows again, in the recorded
//! order (`restack_restored_utilities`); a plugin panel asked for during the prompt, once it is
//! built after the pass; and the windows shown for the first time or reopened: toolbars
//! (`ensure_toolset_window`), plugin panels, hosted dialogs, Preferences and the file warnings
//! window (`raise_shown_window`), and flyouts and the tooltip (their own raises). A window the
//! window manager maps without activating is put under the windows of the active application, so
//! without these a window shown for the first time would land under a toolbar raised by the pass.

use std::collections::HashSet;

/// The floating windows in the order they are shown again.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Stacking {
    /// Every given label once, topmost first.
    pub(crate) top_to_bottom: Vec<String>,
    /// How many of them the window manager's list did not name.
    pub(crate) unlisted: usize,
}

/// The labels of `windows` (each with its X window id, when it has one) from the top of the stack
/// down. `listed` is `_NET_CLIENT_LIST_STACKING`, bottom to top, or `None` when it could not be read.
///
/// A window the list names is placed as the list places it. Ids in the list that none of `windows`
/// has (other programs, our own windows that were not asked about) are ignored. A window without an
/// id, or one the list does not name, goes below every listed window, ordered by `priority` and then
/// by label as the restore orders them from the bottom: panels and dialogs lowest, then toolbars,
/// flyouts, and the tooltip. A label given twice counts once.
pub(crate) fn top_to_bottom(
    listed: Option<&[u32]>,
    windows: &[(String, Option<u32>)],
    priority: impl Fn(&str) -> u8,
) -> Stacking {
    let listed = listed.unwrap_or_default();
    let mut seen = HashSet::new();
    let mut found: Vec<(usize, &str)> = Vec::new();
    let mut unlisted: Vec<&str> = Vec::new();
    for (label, xid) in windows {
        if !seen.insert(label.as_str()) {
            continue;
        }
        match xid.and_then(|xid| listed.iter().rposition(|entry| *entry == xid)) {
            Some(position) => found.push((position, label.as_str())),
            None => unlisted.push(label.as_str()),
        }
    }
    unlisted.sort_by_key(|label| (priority(label), *label));
    found.sort_by_key(|(position, label)| (*position, *label));
    let unlisted_count = unlisted.len();
    let mut bottom_to_top: Vec<String> = unlisted
        .into_iter()
        .chain(found.into_iter().map(|(_, label)| label))
        .map(String::from)
        .collect();
    bottom_to_top.reverse();
    Stacking {
        top_to_bottom: bottom_to_top,
        unlisted: unlisted_count,
    }
}

/// The X window ids in the items of a window-list property, in their order. An item that is zero
/// (no window) or too large to be an X resource id is left out, whatever else the list holds.
/// Generic over the item type because Xlib hands a 32-bit property back as C longs.
pub(crate) fn window_ids<T: Copy + TryInto<u32>>(items: &[T]) -> Vec<u32> {
    items
        .iter()
        .filter_map(|item| TryInto::<u32>::try_into(*item).ok())
        .filter(|id| *id != 0)
        .collect()
}

/// Linux, main thread. The labels of the visible floating `windows`, topmost first, from the window
/// manager's stacking list on X11 and from a fixed order everywhere else (see the module comment).
/// Never an error. Read before anything is hidden: a hidden window is no longer in the list.
#[cfg(target_os = "linux")]
pub(crate) fn linux_top_to_bottom<R: tauri::Runtime>(
    windows: &[tauri::WebviewWindow<R>],
    priority: impl Fn(&str) -> u8,
) -> Vec<String> {
    use std::sync::atomic::{AtomicBool, Ordering};
    static REPORTED: AtomicBool = AtomicBool::new(false);

    let reading = x11::read(windows);
    let stacking = top_to_bottom(reading.listed.as_deref(), &reading.windows, priority);
    // Native Wayland, and a session without an X server, have no list and say nothing. On X11 a
    // list that cannot be read, or that lacks a window, is worth one line in the log, not one for
    // every prompt.
    let shortfall = match (reading.x11, &reading.listed) {
        (false, _) => None,
        (true, None) => Some("could not be read".to_string()),
        (true, Some(_)) if stacking.unlisted != 0 => Some(format!(
            "does not name {} of {} floating windows",
            stacking.unlisted,
            reading.windows.len()
        )),
        (true, Some(_)) => None,
    };
    if let Some(shortfall) = shortfall.filter(|_| !REPORTED.swap(true, Ordering::Relaxed)) {
        eprintln!(
            "chemdraft: the window manager's _NET_CLIENT_LIST_STACKING {shortfall}; the floating \
             windows come back in a fixed order"
        );
    }
    stacking.top_to_bottom
}

/// The X11 reading behind `linux_top_to_bottom`. GTK and Xlib belong to the main thread, and every
/// Xlib request here runs inside a GDK error trap, as `palette_focus_linux.rs` and
/// `monitor_query.rs` run theirs: a window can be destroyed between two requests, and the trap turns
/// the resulting error into a failed reading instead of Xlib's default handler exiting the process.
#[cfg(target_os = "linux")]
mod x11 {
    use super::window_ids;
    use gtk::{gdk, glib::translate::ToGlibPtr, prelude::*};
    use std::os::raw::{c_char, c_int, c_long, c_uchar, c_ulong, c_void};
    use tauri::{Runtime, WebviewWindow};

    #[link(name = "gdk-3")]
    extern "C" {
        fn gdk_x11_window_get_xid(window: *mut gdk::ffi::GdkWindow) -> c_ulong;
        fn gdk_x11_display_get_xdisplay(display: *mut gdk::ffi::GdkDisplay) -> *mut c_void;
        fn gdk_x11_display_error_trap_push(display: *mut gdk::ffi::GdkDisplay);
        fn gdk_x11_display_error_trap_pop(display: *mut gdk::ffi::GdkDisplay) -> c_int;
    }
    #[link(name = "X11")]
    extern "C" {
        fn XDefaultRootWindow(display: *mut c_void) -> c_ulong;
        fn XInternAtom(display: *mut c_void, name: *const c_char, only_if_exists: c_int)
            -> c_ulong;
        #[allow(clippy::too_many_arguments)]
        fn XGetWindowProperty(
            display: *mut c_void,
            window: c_ulong,
            property: c_ulong,
            long_offset: c_long,
            long_length: c_long,
            delete: c_int,
            req_type: c_ulong,
            actual_type_return: *mut c_ulong,
            actual_format_return: *mut c_int,
            nitems_return: *mut c_ulong,
            bytes_after_return: *mut c_ulong,
            prop_return: *mut *mut c_uchar,
        ) -> c_int;
        fn XFree(data: *mut c_void) -> c_int;
    }

    /// What one reading found.
    pub(super) struct Reading {
        /// Whether GDK runs on an X11 display. Native Wayland does not, and has nothing to read.
        pub(super) x11: bool,
        /// Each asked-about window's label, with the X window id of its GTK toplevel when known.
        pub(super) windows: Vec<(String, Option<u32>)>,
        /// `_NET_CLIENT_LIST_STACKING`, bottom to top; `None` when it could not be read.
        pub(super) listed: Option<Vec<u32>>,
    }

    pub(super) fn read<R: Runtime>(windows: &[WebviewWindow<R>]) -> Reading {
        let mut reading = Reading {
            x11: false,
            windows: windows
                .iter()
                .map(|window| (window.label().to_string(), None))
                .collect(),
            listed: None,
        };
        // GTK and Xlib belong to the main thread.
        if !gtk::is_initialized_main_thread() {
            return reading;
        }
        let Some(display) = gdk::Display::default() else {
            return reading;
        };
        // `DisplayExtManual::backend` panics on an unknown backend; compare the type name instead.
        if display.type_().name() != "GdkX11Display" {
            return reading;
        }
        reading.x11 = true;
        for (entry, window) in reading.windows.iter_mut().zip(windows) {
            entry.1 = window_xid(window);
        }
        let display_ptr: *mut gdk::ffi::GdkDisplay = display.to_glib_none().0;
        // SAFETY: GTK's main thread (checked above), on an X11 display (checked above), inside an
        // error trap: any X error becomes a non-zero pop, and the reading is then dropped.
        // `client_list_stacking` frees what Xlib allocates. Popping the trap synchronizes, so the
        // error is known here.
        let (listed, error) = unsafe {
            gdk_x11_display_error_trap_push(display_ptr);
            let listed = client_list_stacking(display_ptr);
            (listed, gdk_x11_display_error_trap_pop(display_ptr))
        };
        reading.listed = listed.filter(|_| error == 0);
        reading
    }

    /// The X window of `window`'s GTK toplevel: the id the window manager lists it by. `None` while
    /// it has no realized GDK window. Only on an X11 display.
    fn window_xid<R: Runtime>(window: &WebviewWindow<R>) -> Option<u32> {
        let surface = window.gtk_window().ok()?.window()?;
        let surface_ptr: *mut gdk::ffi::GdkWindow = surface.to_glib_none().0;
        // SAFETY: a realized toplevel on an X11 display, kept alive by `surface` for the call; it
        // only reads the window's id and sends no request.
        let xid = unsafe { gdk_x11_window_get_xid(surface_ptr) };
        u32::try_from(xid).ok().filter(|xid| *xid != 0)
    }

    /// The root window's `_NET_CLIENT_LIST_STACKING`, bottom to top. `None` when no window manager
    /// published it, when it is not a complete 32-bit list of windows, or when the reply failed.
    ///
    /// SAFETY: `display` is GDK's live X11 display, on GTK's main thread, inside an error trap.
    unsafe fn client_list_stacking(display: *mut gdk::ffi::GdkDisplay) -> Option<Vec<u32>> {
        const SUCCESS: c_int = 0;
        const XA_WINDOW: c_ulong = 33;
        const ONLY_IF_EXISTS: c_int = 1;
        // Far more windows than any desktop holds. A longer list is not read at all: half of an
        // order would put the windows after the cut in the wrong place.
        const MAX_ITEMS: c_long = 16 * 1024;

        let xdisplay = gdk_x11_display_get_xdisplay(display);
        if xdisplay.is_null() {
            return None;
        }
        let atom = XInternAtom(
            xdisplay,
            c"_NET_CLIENT_LIST_STACKING".as_ptr(),
            ONLY_IF_EXISTS,
        );
        if atom == 0 {
            return None;
        }
        let root = XDefaultRootWindow(xdisplay);
        let (mut kind, mut format, mut items, mut after) = (0, 0, 0, 0);
        let mut data: *mut c_uchar = std::ptr::null_mut();
        let status = XGetWindowProperty(
            xdisplay,
            root,
            atom,
            0,
            MAX_ITEMS,
            0,
            XA_WINDOW,
            &mut kind,
            &mut format,
            &mut items,
            &mut after,
            &mut data,
        );
        let complete =
            status == SUCCESS && kind == XA_WINDOW && format == 32 && after == 0 && !data.is_null();
        let list = if complete {
            // Xlib returns format-32 data as an array of C longs.
            let count = usize::try_from(items).unwrap_or(0);
            Some(window_ids(std::slice::from_raw_parts(
                data.cast::<c_ulong>(),
                count,
            )))
        } else {
            None
        };
        if !data.is_null() {
            XFree(data.cast());
        }
        list
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utility_restore_priority;
    use crate::utility_suspension::UtilitySuspension;

    const MAIN: &str = "toolset-core-main";
    const RINGS: &str = "toolset-core-rings";
    const ARROWS: &str = "toolset-core-arrows";
    const FLYOUT: &str = "toolset-popover-core-rings";
    const TOOLTIP: &str = "toolset-tooltip";
    const PANEL: &str = "plugin-panel-v1x61x62";
    const DIALOG: &str = "dialog-main-pageSize-1";

    /// What `utility_windows_top_to_bottom` gives on Linux, for `windows` as (label, X id).
    fn read(listed: Option<&[u32]>, windows: &[(&str, Option<u32>)]) -> Stacking {
        let windows: Vec<_> = windows
            .iter()
            .map(|(label, xid)| (label.to_string(), *xid))
            .collect();
        top_to_bottom(listed, &windows, utility_restore_priority)
    }

    fn labels(order: &[&str]) -> Vec<String> {
        order.iter().map(|label| label.to_string()).collect()
    }

    #[test]
    fn the_real_priorities_put_panels_lowest_then_toolbars_flyouts_and_the_tooltip() {
        // The fixed order below is built from these; the test names the labels it relies on.
        let rank: Vec<u8> = [PANEL, DIALOG, MAIN, RINGS, ARROWS, FLYOUT, TOOLTIP]
            .into_iter()
            .map(utility_restore_priority)
            .collect();
        assert_eq!(rank, [0, 0, 1, 1, 1, 2, 3]);
    }

    #[test]
    fn a_property_reply_keeps_its_window_ids_in_order_and_drops_what_is_no_window() {
        assert_eq!(
            window_ids(&[0x03a0_0007_u64, 0x01c0_0003, 0x0420_0001]),
            [0x03a0_0007, 0x01c0_0003, 0x0420_0001]
        );
        // No window (0), and a value no X resource id can have, are left out; the rest stays put.
        let too_large = u64::from(u32::MAX) + 1;
        assert_eq!(
            window_ids(&[0x03a0_0007_u64, 0, too_large, 0x0420_0001]),
            [0x03a0_0007, 0x0420_0001]
        );
        // A list of 32-bit longs (a 32-bit build) reads the same way.
        assert_eq!(window_ids(&[5_u32, 0, 9]), [5, 9]);
        assert!(window_ids::<u64>(&[]).is_empty());
    }

    #[test]
    fn listed_windows_come_back_top_to_bottom_as_the_window_manager_stacks_them() {
        // Bottom to top: another program, Rings, another program, Main, Arrows, another program.
        // Our windows are asked about in no particular order.
        let listed = [900, 11, 901, 12, 13, 902];
        let windows = [
            (MAIN, Some(12)),
            (ARROWS, Some(13)),
            (RINGS, Some(11)),
            (PANEL, Some(1000)),
        ];
        let stacking = read(Some(&listed), &windows);
        // The panel's id (1000) is not in the list: it is unlisted and goes below the listed ones.
        assert_eq!(
            stacking.top_to_bottom,
            labels(&[ARROWS, MAIN, RINGS, PANEL])
        );
        assert_eq!(stacking.unlisted, 1);
        // The window manager's order wins over priority, label and the order asked in.
        let all_listed = [(RINGS, Some(11)), (ARROWS, Some(13)), (MAIN, Some(12))];
        let stacking = read(Some(&listed), &all_listed);
        assert_eq!(stacking.top_to_bottom, labels(&[ARROWS, MAIN, RINGS]));
        assert_eq!(stacking.unlisted, 0);
    }

    #[test]
    fn a_small_toolbar_lying_on_a_larger_one_stays_on_it() {
        // The report: Arrows on Rings came back with Arrows behind. Either way round it is kept.
        for (listed, expected) in [([21, 22], [RINGS, ARROWS]), ([22, 21], [ARROWS, RINGS])] {
            let windows = [(ARROWS, Some(21)), (RINGS, Some(22))];
            // `listed` is bottom to top: the one named last is on top.
            let stacking = read(Some(&listed), &windows);
            assert_eq!(stacking.top_to_bottom, labels(&expected));
        }
    }

    #[test]
    fn other_programs_and_windows_nobody_asked_about_are_ignored() {
        let listed = [1, 2, 3, 4, 5];
        // Only Main (3) is ours; 1, 2, 4 and 5 are other programs or other ChemDraft windows.
        let stacking = read(Some(&listed), &[(MAIN, Some(3))]);
        assert_eq!(stacking.top_to_bottom, labels(&[MAIN]));
        assert_eq!(stacking.unlisted, 0);
        // Nothing asked about: nothing comes back.
        let stacking = read(Some(&listed), &[]);
        assert!(stacking.top_to_bottom.is_empty());
        assert_eq!(stacking.unlisted, 0);
    }

    #[test]
    fn a_window_the_list_misses_goes_below_the_listed_ones_by_priority_then_label() {
        // Rings and Arrows are listed (Rings higher). The rest is not: no id, or an id the list
        // does not hold. They go below, ordered from the bottom by priority and then by label.
        let listed = [31, 32];
        let windows = [
            (TOOLTIP, None),
            (RINGS, Some(32)),
            (PANEL, Some(77)),
            (MAIN, None),
            (ARROWS, Some(31)),
            (DIALOG, None),
            (FLYOUT, Some(78)),
        ];
        let stacking = read(Some(&listed), &windows);
        assert_eq!(
            stacking.top_to_bottom,
            // Top to bottom: the listed Rings and Arrows, then the unlisted from the top of the
            // fixed order down (tooltip, flyout, toolbar Main, then the panel and dialog by label).
            labels(&[RINGS, ARROWS, TOOLTIP, FLYOUT, MAIN, PANEL, DIALOG])
        );
        assert_eq!(stacking.unlisted, 5);
    }

    #[test]
    fn an_unreadable_list_gives_the_same_fixed_order_whatever_order_the_windows_come_in() {
        let all = [
            (MAIN, Some(1)),
            (PANEL, Some(2)),
            (TOOLTIP, None),
            (RINGS, Some(3)),
            (DIALOG, Some(4)),
            (ARROWS, Some(5)),
            (FLYOUT, Some(6)),
        ];
        // From the bottom: panels and dialogs by label (dialog, panel), toolbars by label (arrows,
        // main, rings), the flyout, the tooltip. Here from the top down.
        let expected = labels(&[TOOLTIP, FLYOUT, RINGS, MAIN, ARROWS, PANEL, DIALOG]);
        let empty: &[u32] = &[];
        for listed in [None, Some(empty)] {
            for turn in 0..all.len() {
                let mut windows = all;
                windows.rotate_left(turn);
                for reversed in [false, true] {
                    if reversed {
                        windows.reverse();
                    }
                    let stacking = read(listed, &windows);
                    assert_eq!(stacking.top_to_bottom, expected, "{listed:?} {turn}");
                    assert_eq!(stacking.unlisted, all.len());
                }
            }
        }
    }

    #[test]
    fn a_label_given_twice_comes_back_once() {
        let listed = [1, 2];
        let stacking = read(
            Some(&listed),
            &[(MAIN, Some(1)), (RINGS, Some(2)), (MAIN, Some(2))],
        );
        assert_eq!(stacking.top_to_bottom, labels(&[RINGS, MAIN]));
    }

    /// The labels `UtilitySuspension` shows again, bottom to top, when `top_to_bottom` was read for
    /// `snapshot` (in the order a hash map happened to give it).
    fn restore_order(snapshot: &[&str], top_to_bottom: Vec<String>) -> Vec<String> {
        let mut state = UtilitySuspension::default();
        state.begin(
            snapshot
                .iter()
                .map(|label| (label.to_string(), true, false, false)),
            Some(top_to_bottom),
        );
        state.release(false).unwrap()
    }

    #[test]
    fn the_restore_order_is_what_was_read_whatever_order_the_windows_were_snapshotted_in() {
        let listed = [900, 31, 901, 33, 32];
        let windows = [
            (ARROWS, Some(32)),
            (MAIN, Some(31)),
            (RINGS, Some(33)),
            (PANEL, None),
        ];
        let stacking = read(Some(&listed), &windows);
        // Top to bottom: Arrows, Rings, Main, then the panel the list did not name.
        assert_eq!(
            stacking.top_to_bottom,
            labels(&[ARROWS, RINGS, MAIN, PANEL])
        );
        let snapshots: [[&str; 4]; 3] = [
            [PANEL, ARROWS, MAIN, RINGS],
            [RINGS, PANEL, MAIN, ARROWS],
            [MAIN, RINGS, ARROWS, PANEL],
        ];
        for snapshot in snapshots {
            // Bottom to top, the way `restore_utility_labels` takes it.
            assert_eq!(
                restore_order(&snapshot, stacking.top_to_bottom.clone()),
                labels(&[PANEL, MAIN, RINGS, ARROWS])
            );
        }
    }

    #[test]
    fn with_no_list_the_restore_order_is_fixed_and_every_window_comes_back() {
        let windows = [
            (MAIN, Some(1)),
            (RINGS, Some(2)),
            (ARROWS, Some(3)),
            (PANEL, Some(4)),
            (FLYOUT, Some(5)),
        ];
        let stacking = read(None, &windows);
        let expected = labels(&[PANEL, ARROWS, MAIN, RINGS, FLYOUT]);
        for snapshot in [
            [MAIN, RINGS, ARROWS, PANEL, FLYOUT],
            [FLYOUT, PANEL, ARROWS, RINGS, MAIN],
            [ARROWS, FLYOUT, MAIN, PANEL, RINGS],
        ] {
            let restored = restore_order(&snapshot, stacking.top_to_bottom.clone());
            assert_eq!(restored, expected);
            // Nothing is dropped, and nothing is shown twice.
            assert_eq!(restored.len(), windows.len());
        }
    }

    #[test]
    fn the_linux_wiring_reads_before_the_hide_and_restacks_after_the_shows() {
        // The Linux code is not compiled on other hosts, so its wiring is checked as text.
        let lib = include_str!("lib.rs");
        let body = |signature: &str| {
            let start = lib
                .find(signature)
                .unwrap_or_else(|| panic!("missing {signature}"));
            &lib[start..start + lib[start..].find("\n}\n").unwrap()]
        };

        // The read answers on Linux with an order, never an error; other systems keep their own.
        let read = body("fn utility_windows_top_to_bottom<R: Runtime>(");
        assert!(read.contains(
            "#[cfg(target_os = \"linux\")]\n    {\n        Ok(utility_stacking::linux_top_to_bottom(\n            windows,\n            utility_restore_priority,\n        ))\n    }"
        ));
        assert!(read.contains(
            "#[cfg(not(any(target_os = \"macos\", windows, target_os = \"linux\")))]\n    {\n        Err("
        ));
        // It runs in the first acquisition, before the first hide.
        let suspend = body("async fn suspend_toolset_windows(");
        assert!(
            suspend
                .find("utility_windows_top_to_bottom(&visible_windows)")
                .unwrap()
                < suspend.find("window.hide()").unwrap()
        );

        // The restack is Linux only, planned before `finish_restore` forgets the order, and queued
        // after every show of the pass.
        let restore = body("fn restore_utility_labels<R: Runtime>(");
        // Linux shows bottom to top, so the last window mapped is the top one; the other systems
        // keep their top-down walk.
        assert!(restore.contains(
            "#[cfg(not(target_os = \"linux\"))]\n    let labels = labels.into_iter().rev();\n    #[cfg(target_os = \"linux\")]\n    let labels = labels.into_iter();\n    let mut result = Ok(());\n    for label in labels {"
        ));
        let pass = restore
            .find("#[cfg(target_os = \"linux\")]\n    let pass = labels.clone();")
            .unwrap();
        let shown = restore
            .find("restore_utility_in_document_group(&window)")
            .unwrap();
        let planned = restore
            .find("#[cfg(target_os = \"linux\")]\n    let restack = ")
            .unwrap();
        let finished = restore.find(".finish_restore();").unwrap();
        let queued = restore
            .find("#[cfg(target_os = \"linux\")]\n    restack_restored_utilities(app, restack);")
            .unwrap();
        assert!(pass < shown && shown < planned && planned < finished && finished < queued);
        assert!(restore[planned..finished].contains(".restack_after(&pass);"));

        // The restack asks for a raise after the queued show, and nothing else: no activation, no
        // focus, and the suspension is not locked while windows are called.
        let restack = body("fn restack_restored_utilities<R: Runtime>(");
        assert!(lib
            .contains("#[cfg(target_os = \"linux\")]\nfn restack_restored_utilities<R: Runtime>("));
        assert!(restack.contains("utility_window::raise_after_queued_show("));
        for forbidden in [
            "UTILITY_SUSPENSION",
            "present",
            "set_focus",
            "request_user_attention",
            "set_position",
        ] {
            assert!(!restack.contains(forbidden), "{forbidden}");
        }
        // It checks for a quit only: the suspension is still active while a panel asked for during
        // the prompt is built and restacked, so a check for it would skip that panel.
        assert!(restack.contains("raise_after_queued_show(&window, || !quit_in_progress())"));
    }

    /// The text of the function in `source` whose signature starts with `signature`, up to its
    /// closing brace.
    fn function<'a>(source: &'a str, signature: &str) -> &'a str {
        let start = source
            .find(signature)
            .unwrap_or_else(|| panic!("missing {signature}"));
        &source[start..start + source[start..].find("\n}\n").unwrap()]
    }

    #[test]
    fn a_toolbar_opened_for_the_first_time_is_raised_like_a_reopened_one() {
        // The Linux code is not compiled on other hosts, so its wiring is checked as text.
        let lib = include_str!("lib.rs");
        let ensure = function(lib, "fn ensure_toolset_window<");
        let (reopen, built) = ensure.split_at(ensure.find("builder.build()").unwrap());

        // A reopened palette is raised through the shared sibling raise, after its show.
        assert!(reopen.contains("raise_shown_window(&target, RaiseMode::AboveSiblings)"));

        // A new one goes through the same call, in the Linux block that shows it, after the show
        // and the map correction. It is the only raise in the creation, so macOS and Windows build
        // their palettes as before.
        let shown = built
            .find("utility_window::set_visible(&window, true)?;")
            .unwrap();
        let corrected = built
            .find("correct_pinned_palette_after_map(&window, \"creation\");")
            .unwrap();
        let raised = built
            .find("raise_shown_window(&window, RaiseMode::AboveSiblings);")
            .unwrap();
        assert!(shown < corrected && corrected < raised);
        assert_eq!(built.matches("raise_shown_window(").count(), 1);
        let gate = built[..raised].rfind("#[cfg(").unwrap();
        assert!(built[gate..].starts_with("#[cfg(target_os = \"linux\")]\n    {\n"));

        // What the shared raise does: a restack request queued after Tao's show, skipped while the
        // floating windows are suspended or the app quits, and only a restack request.
        let dialogs = include_str!("dialog_windows.rs");
        let raise = function(
            dialogs,
            "pub(crate) fn raise_among_owned_windows<R: Runtime>(",
        );
        assert!(raise.contains(
            "#[cfg(target_os = \"linux\")]\n    if mode == RaiseMode::AboveSiblings {\n        super::utility_window::raise_after_queued_show(window, || {\n            !super::utility_windows_suspended()\n        })?;\n    }"
        ));
        assert!(lib.contains(
            "fn utility_windows_suspended() -> bool {\n    quit_in_progress()\n        || UTILITY_SUSPENSION"
        ));
        let utility = include_str!("utility_window.rs");
        let restack = function(utility, "pub(super) fn raise<R: Runtime>(");
        assert!(restack.contains("surface.raise();"));
        for forbidden in [
            "present",
            "set_focus",
            "set_accept_focus",
            "set_position",
            "move_",
            "activate",
        ] {
            assert!(!restack.contains(forbidden), "{forbidden}");
        }
    }

    #[test]
    fn a_plugin_panel_asked_for_during_a_prompt_is_raised_after_the_pass_that_raised_the_others() {
        // The model. A panel asked for during the prompt joins the recorded order at the top, but it
        // has no window until the worker builds it after the pass, so the pass cannot raise it.
        let mut state = UtilitySuspension::default();
        state.begin(
            [(MAIN.to_string(), true, false, false)],
            Some(labels(&[MAIN])),
        );
        state.defer_show(PANEL.to_string());
        let pass = state.release(false).unwrap();
        assert_eq!(pass, labels(&[MAIN, PANEL]));
        state.start_restore();
        state.restored(MAIN);
        assert_eq!(state.restack_after(&pass), labels(&[MAIN]));
        // Once built it is restored, and the order has it above Main: it is raised after the pass.
        state.restored(PANEL);
        assert_eq!(state.restack_after(&pass), labels(&[MAIN, PANEL]));

        // The wiring: the pass restores the existing windows first, then the panels are built, and
        // each is raised right after its build, Linux only.
        let lib = include_str!("lib.rs");
        let suspend = function(lib, "async fn suspend_toolset_windows(");
        assert!(
            suspend
                .find("let restored = restore_suspended_utility_windows(&app);")
                .unwrap()
                < suspend
                    .find("restore_deferred_plugin_panels(&restore_app)")
                    .unwrap()
        );
        let build = function(lib, "fn build_or_show_plugin_panel<R: Runtime>(");
        let restored = build
            .find("let restored = restore_utility_in_document_group(&target);")
            .unwrap();
        let queued = build.find("restack_restored_utilities(").unwrap();
        assert!(restored < queued);
        assert!(build[restored..queued].contains("if restored.is_ok() {"));
        assert!(build[..restored]
            .trim_end()
            .ends_with("#[cfg(target_os = \"linux\")]\n            {"));
        // The other systems restore it as before.
        assert!(build.contains(
            "#[cfg(not(target_os = \"linux\"))]\n            {\n                restore_utility_in_document_group(&target)\n            }"
        ));
    }
}
