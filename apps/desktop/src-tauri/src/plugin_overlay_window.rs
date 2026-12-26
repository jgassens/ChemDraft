//! A plugin's open canvas overlay (its chat box) as its own native window.
//!
//! The overlay's icon stays in the drawing; the open box is a floating window the user can drag
//! anywhere, onto another display too (AGENTS.md §12, "Canvas overlay exception" and "Tools and
//! dialogs float"). The window reuses the plugin panel builder (`build_or_show_plugin_panel` in
//! lib.rs, `PluginPanelWindowKind::Chat`), so it joins everything a panel joins through the
//! `plugin-panel-` label prefix: the utility suspension (native prompts, number boxes, minimize),
//! canvas occlusion, document ownership (macOS child window, Windows and Linux owner), the native
//! close path and its closed event, utility stacking, screen-capture hiding and the panel
//! capabilities.
//!
//! What differs from a panel is focus. A panel is non-activating and takes the keyboard only through
//! the panel input lease. A chat window is an ordinary key window: built `focusable(true)` and
//! `focused(false)`, never made non-activating (no macOS `NonactivatingPanel`, no Windows
//! `WS_EX_NOACTIVATE`), never part of the lease (`is_input_focus_window_label` leaves it out), so
//! IME, select menus, Tab order and the system edit shortcuts behave as in any focused window. Its
//! open asks for focus or not: with focus it becomes the key window only while ChemDraft is already
//! the active application, and never brings ChemDraft in front of another program.
//!
//! Only the document window opens one (`authorize_open`), and Rust makes its label from the plugin
//! and overlay ids (`window_id`). The page is `/?window=pluginOverlay` (step 3 of the overlay
//! window work adds it); until its first paint the window stays hidden (`first_paint.rs`), with a
//! fallback so it is never left invisible.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::{Manager, Runtime};

use super::{panel_window_frame, ScreenRect};

/// Every chat window label starts with this. It is a plugin panel label (`plugin-panel-`), so the
/// window joins the panel lists; `v1o` sets it apart from the app's panel ids (`v1x…`), and
/// `open_plugin_panel_window` refuses a panel id that would land under it.
pub(super) const LABEL_PREFIX: &str = "plugin-panel-v1o";

/// The page a chat window loads. Its `windowId` query value is the label without `plugin-panel-`.
pub(super) const ROUTE: &str = "/?window=pluginOverlay";

/// The longest plugin id or overlay id accepted, in UTF-8 bytes. Both are hex-encoded into the
/// label, so this keeps a label under 1100 characters.
const ID_MAX_BYTES: usize = 256;

/// The longest title accepted, in characters (the window title is `ChemDraft <title>`).
const TITLE_MAX_CHARS: usize = 200;

/// How long a chat window waits for its page's first paint before the fallback shows it anyway.
/// The fallback is for a page that never paints; a healthy page acknowledges within a few hundred
/// milliseconds, and a cold Windows dev start was measured up to 4 s (the palettes' 5 s,
/// `palette_first_paint::TOOLBAR_FIRST_PAINT_FALLBACK`).
pub(super) const FIRST_PAINT_FALLBACK: Duration = Duration::from_millis(5000);

/// Counts document page loads. A chat window still waiting for its first paint when the document
/// page reloads is not revealed afterwards.
static DOCUMENT_PAGE_EPOCH: AtomicU64 = AtomicU64::new(0);

/// Only the document window may open a chat window.
pub(super) fn authorize_open(caller: &str) -> Result<(), String> {
    if caller == super::MAIN_WINDOW_LABEL {
        Ok(())
    } else {
        Err("Only the document window may open a plugin overlay window.".into())
    }
}

fn validate_id(value: &str, what: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > ID_MAX_BYTES || value.chars().any(char::is_control) {
        return Err(format!("Invalid {what} id for an overlay window."));
    }
    Ok(())
}

fn hex(value: &str) -> String {
    value
        .as_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The window id (the label after `plugin-panel-`): `v1o<hex plugin id>x<hex overlay id>`, lowercase
/// UTF-8 hex like `pluginPanelWindowId` in panelBridge.ts. Injective: hex never contains `x` and
/// neither id is empty, so the first `x` after `v1o` splits the two exactly.
pub(super) fn window_id(plugin_id: &str, overlay_id: &str) -> Result<String, String> {
    validate_id(plugin_id, "plugin")?;
    validate_id(overlay_id, "overlay")?;
    Ok(format!("v1o{}x{}", hex(plugin_id), hex(overlay_id)))
}

/// The native label of a plugin's overlay window (the command builds it from [`window_id`]).
#[cfg(test)]
pub(super) fn window_label(plugin_id: &str, overlay_id: &str) -> Result<String, String> {
    Ok(super::plugin_panel_window_label(&window_id(
        plugin_id, overlay_id,
    )?))
}

/// The title the plugin gave its overlay, checked like other input from the page.
pub(super) fn window_title(title: &str) -> Result<String, String> {
    let title = title.trim();
    if title.chars().count() > TITLE_MAX_CHARS || title.chars().any(char::is_control) {
        return Err("Invalid overlay window title.".into());
    }
    Ok(title.to_owned())
}

/// Whether an open with `focus` makes the window key: only while ChemDraft is the active
/// application. An open without focus, or one that arrives while another program is in front,
/// shows the window and leaves the keyboard where it is.
pub(super) fn takes_keyboard(focus: bool, app_active: bool) -> bool {
    focus && app_active
}

/// What the first reveal does once the page has painted (or the fallback fired).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum FirstReveal {
    /// Quitting, or the document page reloaded since the open: the window stays hidden.
    Skip,
    /// A native prompt or number box is up: shown, without focus, when it ends.
    Defer,
    /// Shown now.
    Reveal,
}

pub(super) fn first_reveal(
    quitting: bool,
    document_reloaded: bool,
    suspended: bool,
) -> FirstReveal {
    if quitting || document_reloaded {
        FirstReveal::Skip
    } else if suspended {
        FirstReveal::Defer
    } else {
        FirstReveal::Reveal
    }
}

/// Where a chat window opens the first time, in the work area's logical units: right of the
/// document window when the whole window fits there, else left of it, else over the document
/// window's right edge, always inside the work area. The analysis-window placement with no
/// palettes to avoid gives exactly that order, so it is reused rather than copied.
pub(super) fn choose_overlay_window_position(
    main: ScreenRect,
    work_area: ScreenRect,
    width: f64,
    height: f64,
) -> (f64, f64) {
    super::choose_analysis_window_position(main, work_area, width, height, &[])
}

/// The first placement on the document window's display, at `size` (capped to the work area).
fn first_placement<R: Runtime>(
    app: &tauri::AppHandle<R>,
    size: (f64, f64),
) -> Option<panel_window_frame::Placement> {
    let main = app.get_webview_window(super::MAIN_WINDOW_LABEL)?;
    let monitor = super::monitor_query::current_monitor(&main)
        .ok()
        .flatten()?;
    let work_area = super::monitor_logical_work_area(&monitor);
    let width = size.0.min(work_area.width);
    let height = size.1.min(work_area.height);
    // The same units as `analysis_window_initial_position`: the document frame in its own scale.
    let scale = main.scale_factor().ok()?;
    let main_position = main.outer_position().ok()?.to_logical::<f64>(scale);
    let main_size = main.inner_size().ok()?.to_logical::<f64>(scale);
    let (x, y) = choose_overlay_window_position(
        ScreenRect::new(
            main_position.x,
            main_position.y,
            main_size.width,
            main_size.height,
        ),
        work_area,
        width,
        height,
    );
    let scale = monitor.scale_factor();
    let position = tauri::LogicalPosition::new(x, y).to_physical::<i32>(scale);
    let size = tauri::LogicalSize::new(width, height).to_physical::<u32>(scale);
    Some(panel_window_frame::Placement {
        position: (position.x, position.y),
        size: (size.width, size.height),
        scale,
    })
}

/// Size and placement of a new chat window: the remembered frame when a display still shows its
/// header, else the remembered size (or the default) at the first placement.
pub(super) fn initial_geometry<R: Runtime>(
    app: &tauri::AppHandle<R>,
    saved: Option<panel_window_frame::Frame>,
) -> (f64, f64, Option<panel_window_frame::Placement>) {
    let saved = saved.map(|frame| panel_window_frame::overlay_frame(&frame));
    let (width, height) = panel_window_frame::overlay_size(saved.as_ref());
    let placement = saved
        .as_ref()
        .and_then(|frame| super::plugin_panel_saved_placement(app, frame))
        .or_else(|| first_placement(app, (width, height)));
    (width, height, placement)
}

/// The placement for a hidden chat window whose live frame no display shows any more.
pub(super) fn fallback_placement<R: Runtime>(
    app: &tauri::AppHandle<R>,
    size: (f64, f64),
) -> Option<panel_window_frame::Placement> {
    first_placement(app, size)
}

/// The document page is loading: chat windows belong to the page that opened them, so hide them
/// (and let no pending first reveal or suspension restore show one again). The reloaded page opens
/// them again when the user asks.
pub(super) fn hide_all_for_document_load<R: Runtime>(app: &tauri::AppHandle<R>) {
    DOCUMENT_PAGE_EPOCH.fetch_add(1, Ordering::SeqCst);
    for (label, window) in app.webview_windows() {
        if !super::is_plugin_overlay_window_label(&label) {
            continue;
        }
        super::UTILITY_SUSPENSION
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .closed(&label);
        if let Err(error) = window.hide() {
            eprintln!("Could not hide ChemDraft overlay window {label}: {error}");
        }
    }
}

/// Main thread, once the new window is set up: reveal it after its page's first paint, or after
/// [`FIRST_PAINT_FALLBACK`] if that never comes.
pub(super) fn arm_first_reveal<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    request: super::OpenPluginPanelRequest,
) {
    let epoch = DOCUMENT_PAGE_EPOCH.load(Ordering::SeqCst);
    let focus = request._focus;
    super::first_paint::arm_first_paint_reveal_with(
        window,
        FIRST_PAINT_FALLBACK,
        move |window| {
            let mut state = super::UTILITY_SUSPENSION
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            match first_reveal(
                super::quit_in_progress(),
                DOCUMENT_PAGE_EPOCH.load(Ordering::SeqCst) != epoch,
                state.active(),
            ) {
                FirstReveal::Skip => Ok(()),
                FirstReveal::Defer => {
                    // The suspension's restore reveals it (restore_utility_in_document_group),
                    // never with focus.
                    let mut request = request;
                    request._focus = false;
                    state.defer_panel(window.label().to_owned(), request);
                    Ok(())
                }
                FirstReveal::Reveal => {
                    drop(state);
                    reveal(window, focus)
                }
            }
        },
        |window, trigger, result| {
            if let Err(error) = result {
                eprintln!(
                    "Could not show ChemDraft overlay window {} ({}): {error}",
                    window.label(),
                    trigger.name()
                );
            }
        },
    );
}

/// Main thread. Reveal an existing chat window for a new open. A window still waiting for its first
/// paint is left to that reveal, so it never shows blank.
pub(super) fn reveal_existing<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    focus: bool,
) -> Result<(), String> {
    if super::first_paint::waiting_for(window.label()) {
        return Ok(());
    }
    reveal(window, focus)
}

/// Main thread. Show the chat window above the document's other floating windows, and make it key
/// only when `focus` was asked for and ChemDraft is the active application.
///
/// macOS and Windows show it as a panel is shown (`reveal_plugin_panel`: `orderFront` without key,
/// or `SW_SHOWNOACTIVATE`) and then make it key through the same app-active gate as a palette's
/// input lease (`make_key_if_app_active`). Linux takes the keyboard as a dialog does
/// (`dialog_focus_linux::prepare_show`, then `set_focus`), and otherwise maps it without
/// activation as a panel.
pub(super) fn reveal<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    focus: bool,
) -> Result<(), String> {
    if super::quit_in_progress() {
        return Err(super::QUITTING_WINDOW_REFUSAL.into());
    }
    let take_keyboard = takes_keyboard(focus, super::foreground_belongs_to_app());
    #[cfg(target_os = "linux")]
    if take_keyboard {
        if let Some(main) = window
            .app_handle()
            .get_webview_window(super::MAIN_WINDOW_LABEL)
        {
            super::dialog_windows::focus_linux::prepare_show(window, &main);
        }
        window.show().map_err(|error| error.to_string())?;
        super::dialog_windows::raise_shown_window(
            window,
            super::dialog_windows::RaiseMode::AboveSiblings,
        );
        return window.set_focus().map_err(|error| error.to_string());
    }
    super::reveal_plugin_panel(window)?;
    #[cfg(any(target_os = "macos", windows))]
    if take_keyboard && super::make_key_if_app_active(window, true)? {
        let webview: &tauri::Webview<R> = window.as_ref();
        webview.set_focus().map_err(|error| error.to_string())?;
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    let _ = take_keyboard;
    Ok(())
}

/// Opens (or reveals) the native window of a plugin's open canvas overlay and returns its label.
/// Only the document window may call it. `focus` asks for the keyboard; it is granted only while
/// ChemDraft is the active application. Hide it with `hide_plugin_panel_from_main`; its native close
/// hides it and sends `chemdraft://plugin-panel-window-closed` with the label to the document.
#[tauri::command]
pub(super) async fn open_plugin_overlay_window(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    plugin_id: String,
    overlay_id: String,
    title: String,
    focus: bool,
) -> Result<String, String> {
    authorize_open(window.label())?;
    let id = window_id(&plugin_id, &overlay_id)?;
    let title = window_title(&title)?;
    let label = super::plugin_panel_window_label(&id);
    if focus {
        // Linux X11: the user time of the click that asked, before a cold build lets later input
        // through; the reveal asks for the keyboard with it (dialog_focus_linux.rs).
        super::utility_window::record_opening_user_time(&app, &label)?;
    }
    let request = super::OpenPluginPanelRequest::overlay(id, title, focus);
    let _creation = super::lock_window_creation()?;
    super::dispatch_plugin_panel_open(
        &super::UTILITY_SUSPENSION,
        request,
        super::quit_in_progress(),
        |request| super::build_or_show_plugin_panel(&app, request, false),
    )?;
    Ok(label)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        is_input_focus_window_label, is_plugin_overlay_window_label, is_plugin_panel_window_label,
        plugin_panel_window_label, validate_plugin_panel_focus_caller, ScreenRect,
    };

    fn is_tauri_label(label: &str) -> bool {
        // tauri-runtime's label rule: alphanumeric, `-`, `/`, `:` and `_`.
        label
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '/' | ':' | '_'))
    }

    #[test]
    fn overlay_labels_are_tauri_labels_and_panel_labels_of_their_own_kind() {
        let label = window_label("org.chemdraft.assistant", "overlay.assistant.chat").unwrap();
        assert_eq!(
            label,
            format!(
                "plugin-panel-v1o{}x{}",
                hex("org.chemdraft.assistant"),
                hex("overlay.assistant.chat")
            )
        );
        assert!(is_tauri_label(&label));
        assert!(is_plugin_panel_window_label(&label));
        assert!(is_plugin_overlay_window_label(&label));
        // Non-ASCII ids are hex-encoded like any other.
        let unicode = window_label("org.é", "overlay.ü.chat").unwrap();
        assert!(is_tauri_label(&unicode));
        assert!(is_plugin_overlay_window_label(&unicode));
    }

    #[test]
    fn overlay_labels_are_injective() {
        let pairs = [
            ("a", "bc"),
            ("ab", "c"),
            ("a.b", "c"),
            ("a", "b.c"),
            ("ax", "b"),
            ("a", "xb"),
            ("org.x", "overlay.x.chat"),
            ("org.x", "overlay.x.chat2"),
        ];
        let mut labels: Vec<String> = pairs
            .iter()
            .map(|(plugin, overlay)| window_label(plugin, overlay).unwrap())
            .collect();
        labels.sort();
        labels.dedup();
        assert_eq!(labels.len(), pairs.len());
        // The split is recoverable: the first `x` after `v1o` ends the plugin id.
        let id = window_id("ax", "b").unwrap();
        let (plugin, overlay) = id.strip_prefix("v1o").unwrap().split_once('x').unwrap();
        assert_eq!((plugin, overlay), (hex("ax").as_str(), hex("b").as_str()));
    }

    #[test]
    fn overlay_ids_and_titles_are_checked() {
        for (plugin, overlay) in [
            ("", "overlay.a.b"),
            ("org.a", ""),
            ("org.\u{7}", "overlay.a.b"),
            ("org.a", "overlay.a.b\n"),
        ] {
            assert!(
                window_id(plugin, overlay).is_err(),
                "{plugin:?} {overlay:?}"
            );
        }
        let long = "a".repeat(ID_MAX_BYTES + 1);
        assert!(window_id(&long, "overlay.a.b").is_err());
        assert!(window_id("org.a", &long).is_err());
        assert!(window_id(&"a".repeat(ID_MAX_BYTES), &"b".repeat(ID_MAX_BYTES)).is_ok());

        assert_eq!(window_title("  Assistant ").unwrap(), "Assistant");
        assert_eq!(window_title("").unwrap(), "");
        assert!(window_title("Assi\nstant").is_err());
        assert!(window_title(&"t".repeat(TITLE_MAX_CHARS + 1)).is_err());
    }

    #[test]
    fn no_panel_id_makes_an_overlay_label() {
        // The app's panel ids and every host-owned id stay panels.
        for panel_id in [
            "v1x6f7267x70616e656c",
            "panel.nmr.carbon",
            "analysis-inspector",
            "v1",
            "v1x",
            // Exactly the prefix: no overlay label is that short (both ids are non-empty).
            "v1o",
        ] {
            let label = plugin_panel_window_label(panel_id);
            assert!(is_plugin_panel_window_label(&label));
            assert!(!is_plugin_overlay_window_label(&label), "{panel_id}");
        }
        // A panel id that would land on an overlay label is refused before any window is built.
        for panel_id in ["v1o61x62", "v1o.x", "v1oanything"] {
            assert!(is_plugin_overlay_window_label(&plugin_panel_window_label(
                panel_id
            )));
            assert!(
                crate::refuse_overlay_panel_id(panel_id).is_err(),
                "{panel_id}"
            );
        }
        assert!(crate::refuse_overlay_panel_id("v1x61x62").is_ok());
        // The bare prefix is no window at all.
        assert!(!is_plugin_overlay_window_label(LABEL_PREFIX));
        assert!(!is_plugin_overlay_window_label("plugin-panel-"));
        assert!(!is_plugin_overlay_window_label("main"));
    }

    #[test]
    fn only_the_document_window_opens_an_overlay_window() {
        assert!(authorize_open("main").is_ok());
        let chat = window_label("org.a", "overlay.a.chat").unwrap();
        for caller in [
            "preferences",
            "toolset-core-main",
            "toolset-popover-core-art",
            "plugin-panel-v1x61x62",
            chat.as_str(),
            "dialog-main-export-1",
            "spin3d-debugger",
            "",
        ] {
            assert!(authorize_open(caller).is_err(), "{caller}");
        }
    }

    #[test]
    fn a_chat_window_is_never_part_of_the_panel_keyboard_lease() {
        let chat = window_label("org.a", "overlay.a.chat").unwrap();
        assert!(!is_input_focus_window_label(&chat));
        assert!(validate_plugin_panel_focus_caller(&chat).is_err());
        // Panels and palettes keep the lease exactly as before.
        let panel = plugin_panel_window_label("v1x61x62");
        assert!(is_input_focus_window_label(&panel));
        assert!(validate_plugin_panel_focus_caller(&panel).is_ok());
        assert!(is_input_focus_window_label("toolset-core-main"));
        assert!(!is_input_focus_window_label("toolset-popover"));
    }

    #[test]
    fn focus_is_taken_only_when_asked_for_and_chemdraft_is_active() {
        assert!(takes_keyboard(true, true));
        // Another program is in front: shown, keyboard left where it is.
        assert!(!takes_keyboard(true, false));
        assert!(!takes_keyboard(false, true));
        assert!(!takes_keyboard(false, false));
    }

    #[test]
    fn the_first_reveal_waits_for_prompts_and_never_follows_a_reload_or_quit() {
        assert_eq!(first_reveal(false, false, false), FirstReveal::Reveal);
        assert_eq!(first_reveal(false, false, true), FirstReveal::Defer);
        assert_eq!(first_reveal(false, true, false), FirstReveal::Skip);
        assert_eq!(first_reveal(false, true, true), FirstReveal::Skip);
        assert_eq!(first_reveal(true, false, false), FirstReveal::Skip);
        assert_eq!(first_reveal(true, false, true), FirstReveal::Skip);
    }

    // A 1440 x 875 work area under a 25 pt menu bar; the window is 390 x 540.
    const AREA: ScreenRect = ScreenRect {
        x: 0.0,
        y: 25.0,
        width: 1440.0,
        height: 875.0,
    };

    #[test]
    fn first_place_is_right_of_the_document_when_the_whole_window_fits() {
        let main = ScreenRect::new(100.0, 60.0, 900.0, 700.0);
        // 100 + 900 + 16 gap = 1016; 1016 + 390 = 1406 <= 1440. Below the document's title bar.
        assert_eq!(
            choose_overlay_window_position(main, AREA, 390.0, 540.0),
            (1016.0, 108.0)
        );
    }

    #[test]
    fn first_place_is_left_when_only_the_left_has_room() {
        let main = ScreenRect::new(500.0, 60.0, 900.0, 700.0);
        // Right: 1416 + 390 > 1440. Left: 500 - 390 - 16 = 94 >= 0.
        assert_eq!(
            choose_overlay_window_position(main, AREA, 390.0, 540.0),
            (94.0, 108.0)
        );
    }

    #[test]
    fn first_place_is_over_the_right_edge_inside_the_screen_when_neither_side_has_room() {
        let main = ScreenRect::new(0.0, 25.0, 1440.0, 875.0);
        let (x, y) = choose_overlay_window_position(main, AREA, 390.0, 540.0);
        // Inside the document, against its right edge, and wholly inside the work area.
        assert_eq!((x, y), (1440.0 - 390.0 - 16.0, 25.0 + 48.0));
        assert!(x >= AREA.x && x + 390.0 <= AREA.x + AREA.width);
        assert!(y >= AREA.y && y + 540.0 <= AREA.y + AREA.height);
        // A document low on the screen: pulled up so the whole window fits.
        let low = ScreenRect::new(0.0, 600.0, 1440.0, 300.0);
        let (_, y) = choose_overlay_window_position(low, AREA, 390.0, 540.0);
        assert_eq!(y, 25.0 + 875.0 - 540.0);
    }

    #[test]
    fn the_window_build_is_shared_with_panels_and_keyed_by_kind() {
        let lib = include_str!("lib.rs");
        let build = lib
            .split("fn build_or_show_plugin_panel<R: Runtime>(")
            .nth(1)
            .unwrap()
            .split("\nfn ")
            .next()
            .unwrap();
        // One builder: the route, focusability and minimum size come from the variant.
        assert!(build.contains(".focusable(request.kind.focusable())"));
        assert!(build.contains("request.kind.min_size()"));
        assert!(build.contains("plugin_overlay_window::ROUTE"));
        assert!(build.contains(".focused(false)"));
        assert!(build.contains(".accept_first_mouse(true)"));
        assert!(build.contains(".skip_taskbar(true)"));
        // A chat window gets a resize border without the lease's non-activating focus hooks.
        assert!(build.contains("panel_window::install_resize_border(&target)"));
        assert!(build.contains("plugin_overlay_window::arm_first_reveal("));
        assert_eq!(ROUTE, "/?window=pluginOverlay");
    }
}
