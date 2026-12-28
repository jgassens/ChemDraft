//! Read-only geometry for placing inserts around ChemDraft's document-owned dialogs and panels, and
//! for telling whether a floating window of any kind lies over a box that is drawn in the page.

use serde::Serialize;
use tauri::Manager;

#[derive(Clone, Copy, Debug, Serialize)]
pub(crate) struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CanvasOcclusion {
    document_frame: Rect,
    webview_offset: (f64, f64),
    screen_units_per_css_pixel: f64,
    /// The document window's client area (`inner_size`), in the same desktop units as the frame.
    /// The page is measured against it: a number box compares it with `window.innerWidth` and
    /// `innerHeight` to find the page's own position and scale, which are not the client origin and
    /// the window scale where GTK draws the menu bar inside the client area or WebKitGTK and WebView2
    /// draw more pixels per CSS pixel than the window scale says. Inserts ignore it.
    client_size: (f64, f64),
    covering_rects: Vec<Rect>,
    /// False when `covering_rects` cannot be trusted for an overlap test (native Wayland gives no
    /// window positions; a running suspension has hidden the windows; a shown window could not be
    /// read). A caller that must not miss a covering window treats the page as covered then.
    /// Inserts ignore it.
    positions_known: bool,
}

fn authorize(label: &str) -> Result<(), String> {
    if super::is_document_window(label) {
        Ok(())
    } else {
        Err("Only the document window can read canvas occlusion geometry".into())
    }
}

fn covers_canvas(label: &str, visible: bool, minimized: bool) -> bool {
    visible
        && !minimized
        && (super::dialog_windows::is_dialog_label(label)
            || super::is_plugin_panel_window_label(label))
}

/// A window the utility suspension would hide: what covers a box drawn in the page. Inserts do not
/// use it, because an insert may go under a toolbar (`covers_canvas`).
fn hidden_by_suspension(label: &str, visible: bool, minimized: bool) -> bool {
    visible && !minimized && super::is_suspended_utility_label(label)
}

/// `include_toolbars` is the box's question (every window the suspension hides); without it the
/// reading is the insert's (dialogs and panels only), exactly as before.
fn reported(label: &str, visible: bool, minimized: bool, include_toolbars: bool) -> bool {
    if include_toolbars {
        hidden_by_suspension(label, visible, minimized)
    } else {
        covers_canvas(label, visible, minimized)
    }
}

/// Not asking for toolbars is the default, so every caller that existed before reads as before.
fn wants_toolbars(include_toolbars: Option<bool>) -> bool {
    include_toolbars.unwrap_or(false)
}

/// Whether the rectangles can be trusted for an overlap test. A native Wayland compositor does not
/// tell a client where its windows are, and a failed probe counts as Wayland. While a suspension
/// runs, the floating windows are hidden and a hidden window's frame is not measured, so a reading
/// would find nothing under the box. A window that is shown but whose frame could not be read may
/// be the one that covers it.
fn positions_known(
    native_wayland: Result<bool, String>,
    suspended: bool,
    unreadable_window: bool,
) -> bool {
    !native_wayland.unwrap_or(true) && !suspended && !unreadable_window
}

// Tao's macOS physical coordinates are desktop points multiplied by EACH window's backing
// scale. Divide each frame by its own scale to recover a common desktop point space. Windows
// uses one physical desktop coordinate space already: dividing global positions there breaks
// mixed-DPI overlap detection. CSS-local conversion uses the DOCUMENT's scale in either case.
fn screen_unit_scale(macos: bool, backing_scale: f64) -> f64 {
    if macos {
        backing_scale
    } else {
        1.0
    }
}

#[tauri::command]
pub(crate) fn document_canvas_occlusion(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    include_toolbars: Option<bool>,
) -> Result<CanvasOcclusion, String> {
    authorize(window.label())?;
    let include_toolbars = wants_toolbars(include_toolbars);
    let read_error =
        |error: tauri::Error| format!("Could not read canvas window geometry: {error}");
    let scale = window.scale_factor().map_err(read_error)?;
    let unit = screen_unit_scale(cfg!(target_os = "macos"), scale);
    let outer = window.outer_position().map_err(read_error)?;
    let inner = window.inner_position().map_err(read_error)?;
    let size = window.outer_size().map_err(read_error)?;
    let client = window.inner_size().map_err(read_error)?;
    let mut covering_rects = Vec::new();
    let mut unreadable_window = false;
    for candidate in app.webview_windows().into_values() {
        if !reported(
            candidate.label(),
            candidate.is_visible().unwrap_or(false),
            candidate.is_minimized().unwrap_or(true),
            include_toolbars,
        ) {
            continue;
        }
        // A utility can close between enumeration and sampling; an insert treats it as no longer
        // covering the page. A box in the page cannot tell that from a window it cannot read, so
        // `positions_known` says so and the box counts as covered.
        let (Ok(position), Ok(size), Ok(scale)) = (
            candidate.outer_position(),
            candidate.outer_size(),
            candidate.scale_factor(),
        ) else {
            unreadable_window = true;
            continue;
        };
        let unit = screen_unit_scale(cfg!(target_os = "macos"), scale);
        covering_rects.push(Rect {
            x: f64::from(position.x) / unit,
            y: f64::from(position.y) / unit,
            width: f64::from(size.width) / unit,
            height: f64::from(size.height) / unit,
        });
    }
    // The suspension lock is taken and dropped inside `utility_windows_suspended`, never held across
    // a window call.
    let known = positions_known(
        super::utility_window::uses_native_wayland(&app),
        super::utility_windows_suspended(),
        unreadable_window,
    );
    Ok(CanvasOcclusion {
        document_frame: Rect {
            x: f64::from(outer.x) / unit,
            y: f64::from(outer.y) / unit,
            width: f64::from(size.width) / unit,
            height: f64::from(size.height) / unit,
        },
        webview_offset: (
            (f64::from(inner.x) - f64::from(outer.x)) / unit,
            (f64::from(inner.y) - f64::from(outer.y)) / unit,
        ),
        screen_units_per_css_pixel: scale / unit,
        client_size: (
            f64::from(client.width) / unit,
            f64::from(client.height) / unit,
        ),
        covering_rects,
        positions_known: known,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_main_can_read_and_only_visible_dialogs_and_panels_cover() {
        assert!(authorize("main").is_ok());
        for label in [
            "preferences",
            "dialog-main-structureTemplates-0",
            "plugin-panel-proposals",
        ] {
            assert!(authorize(label).is_err());
            assert!(covers_canvas(label, true, false));
            assert!(!covers_canvas(label, false, false));
            assert!(!covers_canvas(label, true, true));
        }
        for label in [
            "main",
            "toolset-core-main",
            "toolset-tooltip",
            "dialog-main-forged-0",
        ] {
            assert!(!covers_canvas(label, true, false));
        }
    }

    #[test]
    fn a_shown_plugin_overlay_window_covers_the_canvas_for_inserts_and_boxes() {
        let chat = crate::plugin_overlay_window::window_label("org.chemdraft.a", "overlay.a.chat")
            .unwrap();
        assert!(authorize(&chat).is_err());
        for include_toolbars in [false, true] {
            assert!(reported(&chat, true, false, include_toolbars));
            // Hidden (closed, or hidden by a prompt) or minimized: it covers nothing.
            assert!(!reported(&chat, false, false, include_toolbars));
            assert!(!reported(&chat, true, true, include_toolbars));
        }
        // A number box under it hides it with the other floating windows and brings it back.
        assert!(crate::is_suspended_utility_label(&chat));
    }

    #[test]
    fn a_box_in_the_page_is_covered_by_every_window_the_suspension_hides() {
        // The box's reading counts toolbars, flyouts, the tooltip, dialogs and plugin panels.
        for label in [
            "toolset-core-main",
            "toolset-core-rings",
            "toolset-popover-core-main",
            "toolset-tooltip",
            "preferences",
            "dialog-main-structureTemplates-0",
            "plugin-panel-proposals",
        ] {
            assert!(reported(label, true, false, true), "{label}");
            // Hidden or minimized windows cover nothing, whichever question is asked.
            assert!(!reported(label, false, false, true), "{label}");
            assert!(!reported(label, true, true, true), "{label}");
        }
        // The document window and a forged dialog label are not floating windows.
        for label in ["main", "dialog-main-forged-0"] {
            assert!(!reported(label, true, false, true), "{label}");
        }
    }

    #[test]
    fn inserts_still_ignore_toolbars() {
        // Asking for nothing in particular is the insert's reading.
        assert!(!wants_toolbars(None));
        assert!(!wants_toolbars(Some(false)));
        assert!(wants_toolbars(Some(true)));
        for label in [
            "toolset-core-main",
            "toolset-popover-core-main",
            "toolset-tooltip",
        ] {
            assert!(
                !reported(label, true, false, wants_toolbars(None)),
                "{label}"
            );
            assert!(reported(label, true, false, true), "{label}");
        }
        for label in ["dialog-main-structureTemplates-0", "plugin-panel-proposals"] {
            assert!(
                reported(label, true, false, wants_toolbars(None)),
                "{label}"
            );
        }
    }

    #[test]
    fn positions_are_unknown_on_wayland_under_a_suspension_or_with_an_unreadable_window() {
        assert!(positions_known(Ok(false), false, false));
        assert!(!positions_known(Ok(true), false, false));
        assert!(!positions_known(Ok(false), true, false));
        assert!(!positions_known(Ok(true), true, false));
        // A failed Wayland probe counts as Wayland.
        assert!(!positions_known(Err("probe failed".into()), false, false));
        // So does a shown window whose frame could not be read.
        assert!(!positions_known(Ok(false), false, true));
    }

    #[test]
    fn mixed_dpi_frames_share_one_desktop_space_on_both_platforms() {
        // The same desktop point (1100) reported from two differently scaled windows.
        for scale in [1.0, 1.5, 2.0] {
            assert_eq!(1100.0 * scale / screen_unit_scale(true, scale), 1100.0);
            assert_eq!(2200.0 / screen_unit_scale(false, scale), 2200.0);
            assert_eq!(scale / screen_unit_scale(true, scale), 1.0);
            assert_eq!(scale / screen_unit_scale(false, scale), scale);
        }
    }

    #[test]
    fn the_reading_carries_the_clients_size_beside_the_numbers_inserts_use() {
        let reading = serde_json::to_value(CanvasOcclusion {
            document_frame: Rect {
                x: 100.0,
                y: 50.0,
                width: 1000.0,
                height: 800.0,
            },
            webview_offset: (1.0, 28.0),
            screen_units_per_css_pixel: 1.5,
            client_size: (998.0, 770.0),
            covering_rects: Vec::new(),
            positions_known: true,
        })
        .unwrap();
        assert_eq!(reading["clientSize"], serde_json::json!([998.0, 770.0]));
        assert_eq!(reading["webviewOffset"], serde_json::json!([1.0, 28.0]));
        assert_eq!(reading["screenUnitsPerCssPixel"], serde_json::json!(1.5));
        assert_eq!(reading["documentFrame"]["width"], serde_json::json!(1000.0));
    }

    #[test]
    fn geometry_capability_is_main_only() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/canvas-occlusion.json")).unwrap();
        assert_eq!(capability["windows"], serde_json::json!(["main"]));
        assert_eq!(
            capability["permissions"],
            serde_json::json!(["allow-document-canvas-occlusion"])
        );
    }
}
