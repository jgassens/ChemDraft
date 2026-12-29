//! Files dropped from the system file manager onto the document window.
//!
//! Tauri emits `tauri://drag-drop` with wry's position, which on macOS is not the page's client
//! point. Tauri's title bar style `Visible` turns on a full-size content view, so the WKWebView's
//! frame extends under the title bar and WebKit insets the page by the obscured part
//! (`contentLayoutRect`). wry 0.55 reports `y = webview frame height - draggingLocation.y`: measured
//! from the top of the frame, title bar included, while CSS client coordinates start below the
//! inset. Every drop landed about one title bar below the pointer.
//!
//! The document window therefore listens to [`DOCUMENT_FILE_DROP_EVENT`] instead, sent from here
//! while the drop's window event is handled (on the main thread, after tauri-plugin-fs has added the
//! paths to its scope, which it does on `RunEvent::WindowEvent` before window listeners run). On
//! macOS the position is corrected by the live inset read from the window at that moment; elsewhere
//! it is passed on as wry reports it:
//!
//! - Windows: `ScreenToClient` on the webview's container window, a child placed at the top-left of
//!   the frame's client area; the window menu is in the non-client area (`SetMenu`), so physical
//!   pixels relative to the page. The web side divides by its device pixel ratio.
//! - Linux: GTK drag coordinates relative to the WebKitWebView widget, which sits below any menu bar
//!   in its own box; a client-side header bar is the window's title bar, outside the widget. These
//!   are logical pixels, CSS pixels at the default zoom.
//!
//! While a file is dragged over the page, [`DOCUMENT_FILE_DRAG_EVENT`] reports where, with the same
//! position, units and macOS correction as the drop: `over` for wry's enter and move (the first at
//! once, then at most one per [`DRAG_OVER_INTERVAL`], the latest held one sent when the interval
//! ends), and `end` once after its leave or drop (after the drop event, which is never held). Only a
//! drag whose enter carried a file path counts: macOS also reports dragged text and links.
//!
//! An `end` normally follows every `over`, but it depends on wry hearing of the leave or drop:
//!
//! - macOS: AppKit sends `draggingExited` or `performDragOperation`; no missing case is known.
//! - Windows: OLE's `DragLeave` and `Drop` come from the program the file is dragged from, so none
//!   arrives if that program dies during the drag.
//! - Linux: wry's leave comes from GTK's `drag-leave`, which may never come when the source program
//!   dies or a Wayland compositor abandons the offer. `linux_file_drop.rs` therefore also ends the
//!   drag at the next ordinary pointer input on any ChemDraft page.
//!
//! No timer ends a drag: a file held still sends no positions on Linux. Pointer events do not reach
//! a page during a drag, so the page recovers from a lost `end` by treating its next pointer event
//! as one.

use serde::Serialize;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The document window's drop event, used instead of `tauri://drag-drop`.
pub(crate) const DOCUMENT_FILE_DROP_EVENT: &str = "chemdraft://document-file-drop";

/// The document window's drag positions: `over` and `end`, never paths or file names.
pub(crate) const DOCUMENT_FILE_DRAG_EVENT: &str = "chemdraft://document-file-drag";

/// The shortest gap between two `over` payloads of one drag.
pub(crate) const DRAG_OVER_INTERVAL: Duration = Duration::from_millis(50);

/// How the payload's position is measured, relative to the page's top-left corner.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DropPositionUnits {
    /// CSS pixels (points on macOS, logical pixels on Linux): used as is.
    Css,
    /// Physical pixels (Windows): divided by the webview's device pixel ratio.
    Physical,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub(crate) struct DropPoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DocumentFileDropPayload {
    pub paths: Vec<PathBuf>,
    pub position: DropPoint,
    pub units: DropPositionUnits,
    /// The title-bar inset, in CSS pixels, already taken off `position.y` here (0 where none
    /// applies). The correction is made once, in Rust: the web side never applies another.
    pub top_inset_removed: f64,
}

/// A rectangle in AppKit window coordinates: points, origin at the window's bottom-left.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct WindowRect {
    pub y: f64,
    pub height: f64,
}

impl WindowRect {
    fn top(self) -> f64 {
        self.y + self.height
    }
}

/// The macOS geometry read at drop time, all in points.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct MacDropGeometry {
    /// The webview's frame height, which wry measured its `y` against.
    pub webview_frame_height: f64,
    /// The webview's bounds in window coordinates.
    pub webview_in_window: WindowRect,
    /// `NSWindow.contentLayoutRect`: the part of the window no title bar or toolbar covers.
    pub content_layout: WindowRect,
    /// Whether WebKit insets the page: a full-size content view under an opaque title bar.
    pub automatic_inset: bool,
}

/// The top inset WebKit gives the page: the part of the webview above the content layout rect, when
/// the content view is full size and the title bar is not transparent (WebKit's own rule for
/// `automaticallyAdjustsContentInsets`), else none.
pub(crate) fn mac_top_inset(geometry: &MacDropGeometry) -> f64 {
    if !geometry.automatic_inset {
        return 0.0;
    }
    let inset = geometry.webview_in_window.top() - geometry.content_layout.top();
    if inset.is_finite() {
        inset.max(0.0)
    } else {
        0.0
    }
}

/// wry's macOS `y` turned into the page's client `y`, and the inset taken off it. wry measured from
/// the top of a frame starting at the window's bottom edge; this undoes that, measures from the
/// webview's actual top edge, then removes the inset.
pub(crate) fn mac_client_y(wry_y: f64, geometry: &MacDropGeometry) -> (f64, f64) {
    let pointer_in_window = geometry.webview_frame_height - wry_y;
    let below_webview_top = geometry.webview_in_window.top() - pointer_in_window;
    let inset = mac_top_inset(geometry);
    (below_webview_top - inset, inset)
}

/// The payload for one drop. `mac` is the geometry read at drop time (macOS only; `None` leaves the
/// position as reported, as when the window could not be read).
pub(crate) fn document_drop_payload(
    paths: Vec<PathBuf>,
    position: (f64, f64),
    units: DropPositionUnits,
    mac: Option<&MacDropGeometry>,
) -> DocumentFileDropPayload {
    let (position, top_inset_removed) = page_point(position, mac);
    DocumentFileDropPayload {
        paths,
        position,
        units,
        top_inset_removed,
    }
}

/// wry's position made relative to the page, with the inset removed (macOS only).
fn page_point(position: (f64, f64), mac: Option<&MacDropGeometry>) -> (DropPoint, f64) {
    let (x, wry_y) = position;
    let (y, top_inset_removed) = match mac {
        Some(geometry) => mac_client_y(wry_y, geometry),
        None => (wry_y, 0.0),
    };
    (DropPoint { x, y }, top_inset_removed)
}

/// Windows reports physical pixels; macOS (points, corrected) and Linux CSS pixels.
fn platform_units() -> DropPositionUnits {
    if cfg!(windows) {
        DropPositionUnits::Physical
    } else {
        DropPositionUnits::Css
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DragPhase {
    /// A file is over the page (wry's enter or move).
    Over,
    /// It left, was dropped or was cancelled.
    End,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct DocumentFileDragPayload {
    pub phase: DragPhase,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<DropPoint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub units: Option<DropPositionUnits>,
}

/// An `over` payload, measured exactly as [`document_drop_payload`] measures a drop.
pub(crate) fn document_drag_over_payload(
    position: (f64, f64),
    units: DropPositionUnits,
    mac: Option<&MacDropGeometry>,
) -> DocumentFileDragPayload {
    DocumentFileDragPayload {
        phase: DragPhase::Over,
        position: Some(page_point(position, mac).0),
        units: Some(units),
    }
}

pub(crate) fn document_drag_end_payload() -> DocumentFileDragPayload {
    DocumentFileDragPayload {
        phase: DragPhase::End,
        position: None,
        units: None,
    }
}

/// What to do with one wry position.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum DragOverStep {
    /// Send it now.
    Send((f64, f64)),
    /// Send nothing now; when `flush` is set, call [`DragThrottle::flush`] with this generation after
    /// the delay (at most one call is outstanding for a drag).
    Hold { flush: Option<(u64, Duration)> },
}

/// One window's drag: whether an `over` is open and when the last one was sent. Pure, so the
/// timing is tested without a window.
#[derive(Debug, Default)]
pub(crate) struct DragThrottle {
    /// The drag's enter carried a file path. Its moves carry none, and on Windows wry reports the
    /// moves of a later drag without files, with no enter, once a file has been dragged in.
    files: bool,
    /// When the last `over` was sent; `None` when no `over` is open.
    last_sent: Option<Instant>,
    held: Option<(f64, f64)>,
    flush_scheduled: bool,
    /// Advances at each end, so a flush scheduled for an ended drag sends nothing.
    generation: u64,
}

impl DragThrottle {
    /// A drag entered the page with `paths` (a dragged link is not a rooted path).
    pub(crate) fn enter(
        &mut self,
        paths: &[PathBuf],
        position: (f64, f64),
        now: Instant,
    ) -> DragOverStep {
        self.files = paths.iter().any(|path| path.has_root());
        self.over(position, now)
    }

    pub(crate) fn over(&mut self, position: (f64, f64), now: Instant) -> DragOverStep {
        if !self.files {
            return DragOverStep::Hold { flush: None };
        }
        let wait = self.wait(now);
        if wait.is_zero() {
            return self.send(position, now);
        }
        self.held = Some(position);
        if self.flush_scheduled {
            return DragOverStep::Hold { flush: None };
        }
        self.flush_scheduled = true;
        DragOverStep::Hold {
            flush: Some((self.generation, wait)),
        }
    }

    /// A scheduled flush came due: the held position, or a further wait when a later position was
    /// sent meanwhile, or nothing when its drag has ended.
    pub(crate) fn flush(&mut self, generation: u64, now: Instant) -> DragOverStep {
        if generation != self.generation {
            return DragOverStep::Hold { flush: None };
        }
        self.flush_scheduled = false;
        match self.held {
            Some(position) => self.over(position, now),
            None => DragOverStep::Hold { flush: None },
        }
    }

    /// The drag left or was dropped. True when an `over` is open: send one `end`.
    pub(crate) fn end(&mut self) -> bool {
        self.files = false;
        self.close()
    }

    /// Pointer input reached the page, so its drag has ended. True as for [`Self::end`]. Should the
    /// drag report another position after all, that opens it again.
    pub(crate) fn close(&mut self) -> bool {
        let was_open = self.last_sent.is_some();
        *self = Self {
            files: self.files,
            generation: self.generation.wrapping_add(1),
            ..Self::default()
        };
        was_open
    }

    /// How long until the next `over` may be sent: no time for a drag's first.
    fn wait(&self, now: Instant) -> Duration {
        self.last_sent.map_or(Duration::ZERO, |last| {
            DRAG_OVER_INTERVAL.saturating_sub(now.saturating_duration_since(last))
        })
    }

    fn send(&mut self, position: (f64, f64), now: Instant) -> DragOverStep {
        self.last_sent = Some(now);
        self.held = None;
        DragOverStep::Send(position)
    }
}

/// The drag state of each document window and each chat window, by label.
#[derive(Default)]
pub(crate) struct DocumentDragState(Mutex<Vec<(String, DragThrottle)>>);

impl DocumentDragState {
    fn with<T>(&self, label: &str, action: impl FnOnce(&mut DragThrottle) -> T) -> T {
        let mut windows = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let index = match windows.iter().position(|(owner, _)| owner == label) {
            Some(index) => index,
            None => {
                windows.push((label.to_owned(), DragThrottle::default()));
                windows.len() - 1
            }
        };
        action(&mut windows[index].1)
    }
}

/// Sends a drop on the document window to its page. Called from the Builder's window-event handler,
/// which sees each drop once (the document webview is the window's content, so Tauri delivers its
/// drop as a window event only).
pub(crate) fn emit_document_drop<R: tauri::Runtime>(
    window: &tauri::Window<R>,
    paths: &[PathBuf],
    position: tauri::PhysicalPosition<f64>,
) {
    use tauri::Emitter;

    let units = platform_units();
    #[cfg(target_os = "macos")]
    let geometry = match mac_drop_geometry(window) {
        Ok(geometry) => Some(geometry),
        Err(error) => {
            eprintln!("Could not read the document window for a file drop: {error}");
            None
        }
    };
    #[cfg(not(target_os = "macos"))]
    let geometry: Option<MacDropGeometry> = None;
    let payload = document_drop_payload(
        paths.to_vec(),
        (position.x, position.y),
        units,
        geometry.as_ref(),
    );
    if let Err(error) = window.emit_to(window.label(), DOCUMENT_FILE_DROP_EVENT, payload) {
        eprintln!("Could not send a file drop to the document window: {error}");
    }
}

/// A file drag's enter, move or leave on the document window, from the same handler as the drop
/// (which ends the drag with [`end_document_drag`] after sending the drop).
pub(crate) fn on_document_drag<R: tauri::Runtime>(
    window: &tauri::Window<R>,
    event: &tauri::DragDropEvent,
) {
    use tauri::{DragDropEvent, Manager};

    let Some(state) = window.try_state::<DocumentDragState>() else {
        return;
    };
    let now = Instant::now();
    let step = match event {
        DragDropEvent::Enter { paths, position } => state.with(window.label(), |drag| {
            drag.enter(paths, (position.x, position.y), now)
        }),
        DragDropEvent::Over { position } => state.with(window.label(), |drag| {
            drag.over((position.x, position.y), now)
        }),
        DragDropEvent::Leave => return end_document_drag(window),
        _ => return,
    };
    take_drag_step(window, step);
}

/// Sends a position, or schedules the flush of a held one.
fn take_drag_step<R: tauri::Runtime>(window: &tauri::Window<R>, step: DragOverStep) {
    use tauri::Manager;

    let (generation, delay) = match step {
        DragOverStep::Send(position) => return emit_document_drag_over(window, position),
        DragOverStep::Hold { flush: None } => return,
        DragOverStep::Hold { flush: Some(flush) } => flush,
    };
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(delay).await;
        // On the main thread, in order with the window's drag events and the drop.
        let target = window.clone();
        let _ = target.run_on_main_thread(move || {
            let Some(state) = window.try_state::<DocumentDragState>() else {
                return;
            };
            let step = state.with(window.label(), |drag| {
                drag.flush(generation, Instant::now())
            });
            take_drag_step(&window, step);
        });
    });
}

/// The drag on the document window left or was dropped: sends `end` if an `over` is open.
pub(crate) fn end_document_drag<R: tauri::Runtime>(window: &tauri::Window<R>) {
    send_drag_end(window, window.label(), DragThrottle::end);
}

/// Ordinary pointer input on a ChemDraft page: sends the document page `end` if an `over` is still
/// open. Linux only (`linux_file_drop.rs`), where a drag's leave may never come.
#[cfg(target_os = "linux")]
pub(crate) fn close_document_drag<R: tauri::Runtime>(webview: &tauri::Webview<R>) {
    send_drag_end(webview, webview.label(), DragThrottle::close);
}

fn send_drag_end<R, E>(target: &E, label: &str, end: fn(&mut DragThrottle) -> bool)
where
    R: tauri::Runtime,
    E: tauri::Manager<R> + tauri::Emitter<R>,
{
    let Some(state) = target.try_state::<DocumentDragState>() else {
        return;
    };
    if state.with(label, end) {
        let payload = document_drag_end_payload();
        if let Err(error) = target.emit_to(label, DOCUMENT_FILE_DRAG_EVENT, payload) {
            eprintln!("Could not end a file drag on the document window: {error}");
        }
    }
}

// ---------------------------------------------------------------------------------------------------
// A plugin's chat window (plugin_overlay_window.rs). Files dropped anywhere on it are added to its
// request, but the chat's page never sees a path: the paths, and the drag's phase, go to the document
// window only, which keeps the request's files (overlayWindowBridge.ts). The chat's label is stamped
// here from the window the event came from, never taken from a page. tauri-plugin-fs adds dropped paths
// to its app-wide scope on the `RunEvent` for any window, this one included, before window listeners
// run, so the document can read them. The whole window is the target: no position is sent.

/// A drop on a chat window, for the document window: `{ sourceLabel, paths }`.
pub(crate) const CHAT_FILE_DROP_EVENT: &str = "chemdraft://plugin-overlay-file-drop";

/// A file drag over a chat window, for the document window: `{ sourceLabel, phase }`, never paths.
pub(crate) const CHAT_FILE_DRAG_EVENT: &str = "chemdraft://plugin-overlay-file-drag";

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatFileDropPayload {
    pub source_label: String,
    pub paths: Vec<PathBuf>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatFileDragPayload {
    pub source_label: String,
    pub phase: DragPhase,
}

/// The script that hands one chat event to the document window's page, and to no other page: it is
/// evaluated in that webview only, as a DOM event (the way the document's own publications reach a
/// chat window). None unless `label` is a chat window's.
pub(crate) fn chat_event_script(
    label: &str,
    event: &str,
    payload: &impl Serialize,
) -> Option<String> {
    if !crate::is_plugin_overlay_window_label(label) {
        return None;
    }
    let event = serde_json::to_string(event).ok()?;
    let payload = serde_json::to_string(&serde_json::to_string(payload).ok()?).ok()?;
    Some(format!(
        "window.dispatchEvent(new CustomEvent({event}, {{ detail: JSON.parse({payload}) }}));"
    ))
}

/// The drop script for `label`'s paths. None for any window but a chat window.
pub(crate) fn chat_drop_script(label: &str, paths: &[PathBuf]) -> Option<String> {
    let payload = ChatFileDropPayload {
        source_label: label.to_owned(),
        paths: paths.to_vec(),
    };
    chat_event_script(label, CHAT_FILE_DROP_EVENT, &payload)
}

/// The drag script for `label`'s phase. None for any window but a chat window.
pub(crate) fn chat_drag_script(label: &str, phase: DragPhase) -> Option<String> {
    let payload = ChatFileDragPayload {
        source_label: label.to_owned(),
        phase,
    };
    chat_event_script(label, CHAT_FILE_DRAG_EVENT, &payload)
}

/// Evaluates `script` in the document window's page.
fn send_to_document<R: tauri::Runtime>(app: &tauri::AppHandle<R>, script: Option<String>) {
    use tauri::Manager;

    let Some(script) = script else {
        return;
    };
    let Some(document) = app.get_webview_window(crate::MAIN_WINDOW_LABEL) else {
        return;
    };
    if let Err(error) = document.eval(script) {
        eprintln!("Could not send a chat window's file drop to the document window: {error}");
    }
}

/// A file drag's enter, leave or drop on a chat window, from the Builder's window-event handler. Its
/// moves are not needed (the whole window takes the drop), which also leaves out Windows' moves of a
/// later drag without files.
pub(crate) fn on_chat_drag<R: tauri::Runtime>(
    window: &tauri::Window<R>,
    event: &tauri::DragDropEvent,
) {
    use tauri::{DragDropEvent, Manager};

    let label = window.label();
    if !crate::is_plugin_overlay_window_label(label) {
        return;
    }
    match event {
        DragDropEvent::Enter { paths, position } => {
            let Some(state) = window.try_state::<DocumentDragState>() else {
                return;
            };
            let step = state.with(label, |drag| {
                drag.enter(paths, (position.x, position.y), Instant::now())
            });
            if matches!(step, DragOverStep::Send(_)) {
                send_to_document(
                    window.app_handle(),
                    chat_drag_script(label, DragPhase::Over),
                );
            }
        }
        DragDropEvent::Drop { paths, .. } => {
            send_to_document(window.app_handle(), chat_drop_script(label, paths));
            end_chat_drag(window.app_handle(), label, DragThrottle::end);
        }
        DragDropEvent::Leave => end_chat_drag(window.app_handle(), label, DragThrottle::end),
        _ => {}
    }
}

/// Ends the drag look of a chat window if its drag is open.
fn end_chat_drag<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    label: &str,
    end: fn(&mut DragThrottle) -> bool,
) {
    use tauri::Manager;

    let Some(state) = app.try_state::<DocumentDragState>() else {
        return;
    };
    if state.with(label, end) {
        send_to_document(app, chat_drag_script(label, DragPhase::End));
    }
}

/// Ordinary pointer input on a chat window's page: its drag has ended. Linux only
/// (`linux_file_drop.rs`), where a drag's leave may never come.
#[cfg(target_os = "linux")]
pub(crate) fn close_chat_drag<R: tauri::Runtime>(webview: &tauri::Webview<R>) {
    use tauri::Manager;

    end_chat_drag(webview.app_handle(), webview.label(), DragThrottle::close);
}

/// The geometry is read live for each `over` actually sent (a handful of AppKit getters); a held
/// position reads nothing. A failed read sends the position uncorrected, as the drop does, without
/// a log line per position.
fn emit_document_drag_over<R: tauri::Runtime>(window: &tauri::Window<R>, position: (f64, f64)) {
    use tauri::Emitter;

    #[cfg(target_os = "macos")]
    let geometry = mac_drop_geometry(window).ok();
    #[cfg(not(target_os = "macos"))]
    let geometry: Option<MacDropGeometry> = None;
    let payload = document_drag_over_payload(position, platform_units(), geometry.as_ref());
    if let Err(error) = window.emit_to(window.label(), DOCUMENT_FILE_DRAG_EVENT, payload) {
        eprintln!("Could not send a file drag position to the document window: {error}");
    }
}

/// The window's live geometry: whatever the title bar is now (none in full screen, taller with a tab
/// bar), after any resize or move to another display.
#[cfg(target_os = "macos")]
fn mac_drop_geometry<R: tauri::Runtime>(
    window: &tauri::Window<R>,
) -> Result<MacDropGeometry, String> {
    use objc2::{ClassType, MainThreadMarker};
    use objc2_app_kit::{NSView, NSWindow, NSWindowStyleMask};
    use objc2_foundation::NSObjectProtocol;
    use objc2_web_kit::WKWebView;

    MainThreadMarker::new().ok_or("A file drop is handled on the main thread.")?;
    let pointer = window.ns_window().map_err(|error| error.to_string())? as *mut NSWindow;
    // SAFETY: this live Tauri window owns the NSWindow and we are on the main thread.
    let native = unsafe { pointer.as_ref() }.ok_or("Could not access the document window.")?;
    let content = native
        .contentView()
        .ok_or("The document window has no content view.")?;
    // wry puts the WKWebView inside its own content view; the content view stands in if it is gone.
    let webview = content
        .subviews()
        .iter()
        .find(|view| view.isKindOfClass(WKWebView::class()));
    let view: &NSView = webview.as_deref().unwrap_or(&content);
    let in_window = view.convertRect_toView(view.bounds(), None);
    let layout = native.contentLayoutRect();
    Ok(MacDropGeometry {
        webview_frame_height: view.frame().size.height,
        webview_in_window: WindowRect {
            y: in_window.origin.y,
            height: in_window.size.height,
        },
        content_layout: WindowRect {
            y: layout.origin.y,
            height: layout.size.height,
        },
        automatic_inset: native
            .styleMask()
            .contains(NSWindowStyleMask::FullSizeContentView)
            && !native.titlebarAppearsTransparent(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 800-point-tall window whose webview fills a full-size content view under a 28-point title
    /// bar: wry's `y` is measured from the window top, the page starts 28 points lower.
    fn titled(height: f64, title_bar: f64) -> MacDropGeometry {
        MacDropGeometry {
            webview_frame_height: height,
            webview_in_window: WindowRect { y: 0.0, height },
            content_layout: WindowRect {
                y: 0.0,
                height: height - title_bar,
            },
            automatic_inset: true,
        }
    }

    #[test]
    fn full_size_content_view_under_a_title_bar_removes_the_live_inset() {
        assert_eq!(mac_client_y(128.0, &titled(800.0, 28.0)), (100.0, 28.0));
        // A tab bar makes the title area taller; the inset follows it.
        assert_eq!(mac_client_y(160.0, &titled(800.0, 60.0)), (100.0, 60.0));
    }

    #[test]
    fn full_screen_has_no_inset() {
        assert_eq!(mac_client_y(100.0, &titled(900.0, 0.0)), (100.0, 0.0));
    }

    #[test]
    fn a_content_view_below_the_title_bar_is_left_alone() {
        // Without a full-size content view the webview's frame is the page: wry is already right.
        let geometry = MacDropGeometry {
            webview_frame_height: 772.0,
            webview_in_window: WindowRect {
                y: 0.0,
                height: 772.0,
            },
            content_layout: WindowRect {
                y: 0.0,
                height: 772.0,
            },
            automatic_inset: false,
        };
        assert_eq!(mac_client_y(100.0, &geometry), (100.0, 0.0));
        // A transparent title bar or a non-full-size window: WebKit does not inset, nor do we.
        assert_eq!(
            mac_client_y(
                128.0,
                &MacDropGeometry {
                    automatic_inset: false,
                    ..titled(800.0, 28.0)
                }
            ),
            (128.0, 0.0)
        );
    }

    #[test]
    fn a_webview_smaller_than_the_content_measures_from_its_own_top() {
        // The webview starts 50 points above the window's bottom and stops 100 points below its
        // top, clear of the 28-point title bar: no inset, and wry's frame-based y is shifted.
        let geometry = MacDropGeometry {
            webview_frame_height: 650.0,
            webview_in_window: WindowRect {
                y: 50.0,
                height: 650.0,
            },
            content_layout: WindowRect {
                y: 0.0,
                height: 772.0,
            },
            automatic_inset: true,
        };
        // The pointer 200 points below the window top: wry reports 650 - (800 - 200) = 50.
        assert_eq!(mac_client_y(50.0, &geometry), (100.0, 0.0));
    }

    #[test]
    fn a_webview_larger_than_the_content_removes_only_its_covered_part() {
        // The webview reaches 10 points above the window's top edge (inside a taller frame).
        let geometry = MacDropGeometry {
            webview_frame_height: 810.0,
            webview_in_window: WindowRect {
                y: 0.0,
                height: 810.0,
            },
            content_layout: WindowRect {
                y: 0.0,
                height: 772.0,
            },
            automatic_inset: true,
        };
        // The pointer 128 points below the window top: wry reports 810 - (800 - 128) = 138.
        assert_eq!(mac_client_y(138.0, &geometry), (100.0, 38.0));
    }

    #[test]
    fn the_payload_carries_units_and_states_the_inset_it_removed() {
        let paths = vec![PathBuf::from("/Users/me/mol.png")];
        let mac = document_drop_payload(
            paths.clone(),
            (40.0, 128.0),
            DropPositionUnits::Css,
            Some(&titled(800.0, 28.0)),
        );
        assert_eq!(mac.position, DropPoint { x: 40.0, y: 100.0 });
        assert_eq!(mac.top_inset_removed, 28.0);
        let windows = document_drop_payload(
            paths.clone(),
            (80.0, 256.0),
            DropPositionUnits::Physical,
            None,
        );
        assert_eq!(windows.position, DropPoint { x: 80.0, y: 256.0 });
        assert_eq!(windows.top_inset_removed, 0.0);
        let json = serde_json::to_value(&windows).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "paths": ["/Users/me/mol.png"], "position": { "x": 80.0, "y": 256.0 },
                "units": "physical", "topInsetRemoved": 0.0
            })
        );
        let linux = document_drop_payload(paths, (3.0, 4.0), DropPositionUnits::Css, None);
        assert_eq!(serde_json::to_value(&linux).unwrap()["units"], "css");
    }

    #[test]
    fn a_non_finite_geometry_never_moves_the_point() {
        let geometry = MacDropGeometry {
            content_layout: WindowRect {
                y: f64::NAN,
                height: 0.0,
            },
            ..titled(800.0, 28.0)
        };
        assert_eq!(mac_top_inset(&geometry), 0.0);
    }

    /// Source text with every run of whitespace (line endings included) made one space, so the
    /// wiring checks below read the same on every host and checkout.
    fn squashed(source: &str) -> String {
        source.split_whitespace().collect::<Vec<_>>().join(" ")
    }

    /// The Builder's window-event handler: everything between `.on_window_event(` and `.setup(`.
    fn window_event_handler(lib: &str) -> &str {
        lib.split(".on_window_event(|window, event| {")
            .nth(1)
            .expect("the Builder's window-event handler")
            .split(" .setup(move |app| {")
            .next()
            .unwrap()
    }

    const DROP_ARM: &str = "WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) => { file_drop::emit_document_drop(window, paths, *position); file_drop::end_document_drag(window); }";

    #[test]
    fn the_document_window_alone_sends_each_drop_through_emit_document_drop() {
        let lib = squashed(include_str!("lib.rs"));
        let handler = window_event_handler(&lib);
        assert_eq!(
            handler.matches(DROP_ARM).count(),
            1,
            "one DragDrop Drop arm"
        );
        // Nothing else in the app sends the event, so a drop reaches the page once.
        assert_eq!(lib.matches("file_drop::emit_document_drop(").count(), 1);
        // The arm is inside the document window's branch, which returns before any other window's.
        let main_start = handler
            .find("if window.label() == MAIN_WINDOW_LABEL {")
            .expect("the document window's branch");
        let main_end = main_start
            + handler[main_start..]
                .find("_ => {} } return; }")
                .expect("the end of the document window's branch");
        let arm = handler.find(DROP_ARM).unwrap();
        assert!(main_start < arm && arm < main_end);
        assert_eq!(super::super::MAIN_WINDOW_LABEL, "main");
        // The geometry check ahead of the match takes only moves and resizes, never a drop.
        let drop = tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop {
            paths: vec![PathBuf::from("mol.png")],
            position: tauri::PhysicalPosition::new(1.0, 2.0),
        });
        assert!(!super::super::on_main_window_geometry_event_with(
            &super::super::QUIT,
            &drop,
            || panic!("a drop is not a geometry change")
        ));
        assert!(handler[main_start..arm]
            .contains("if on_main_window_geometry_event_with(&QUIT, event, || {"));
    }

    #[test]
    fn file_drop_reads_the_mac_geometry_live_at_each_drop() {
        let source = squashed(include_str!("file_drop.rs"));
        let emit = source
            .split("pub(crate) fn emit_document_drop<R: tauri::Runtime>(")
            .nth(1)
            .unwrap()
            .split("pub(crate) fn on_document_drag<R: tauri::Runtime>(")
            .next()
            .unwrap();
        assert!(emit.contains(
            "#[cfg(target_os = \"macos\")] let geometry = match mac_drop_geometry(window) {"
        ));
        assert!(emit.contains(
            "#[cfg(not(target_os = \"macos\"))] let geometry: Option<MacDropGeometry> = None;"
        ));
        assert!(emit.contains("geometry.as_ref(),"));
        assert!(emit.contains("let units = platform_units();"));
        assert!(source.contains("fn platform_units() -> DropPositionUnits { if cfg!(windows) { DropPositionUnits::Physical } else { DropPositionUnits::Css } }"));
        assert!(emit.contains("window.emit_to(window.label(), DOCUMENT_FILE_DROP_EVENT, payload)"));
        // Read from the window each time, never kept: the title bar changes with full screen and tabs.
        let read = source
            .split("fn mac_drop_geometry<R: tauri::Runtime>(")
            .nth(1)
            .unwrap()
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for live in [
            "window.ns_window()",
            "native.contentLayoutRect()",
            "native .styleMask()",
            "native.titlebarAppearsTransparent()",
        ] {
            assert!(
                read.contains(live),
                "mac_drop_geometry no longer reads {live}"
            );
        }
        let code = source.split("#[cfg(test)]").next().unwrap();
        for cache in ["static ", "OnceLock", "LazyLock", "thread_local!"] {
            assert!(!code.contains(cache), "file_drop.rs keeps state: {cache}");
        }
    }

    fn at(start: Instant, millis: u64) -> Instant {
        start + Duration::from_millis(millis)
    }

    fn file() -> Vec<PathBuf> {
        vec![PathBuf::from("/Users/me/mol.png")]
    }

    const NOTHING: DragOverStep = DragOverStep::Hold { flush: None };

    #[test]
    fn a_drag_position_is_the_drop_position_at_the_same_point() {
        let mac = titled(800.0, 28.0);
        for (units, geometry) in [
            (DropPositionUnits::Css, Some(&mac)), // macOS
            (DropPositionUnits::Physical, None),  // Windows
            (DropPositionUnits::Css, None),       // Linux
        ] {
            let drop = document_drop_payload(file(), (40.0, 128.0), units, geometry);
            let drag = document_drag_over_payload((40.0, 128.0), units, geometry);
            assert_eq!(drag.position, Some(drop.position));
            assert_eq!(drag.units, Some(drop.units));
        }
    }

    #[test]
    fn drag_payloads_carry_a_phase_and_a_position_and_no_paths() {
        let mac = titled(800.0, 28.0);
        let over = |units, mac: Option<&MacDropGeometry>| {
            serde_json::to_value(document_drag_over_payload((40.0, 128.0), units, mac)).unwrap()
        };
        assert_eq!(
            over(DropPositionUnits::Css, Some(&mac)),
            serde_json::json!({ "phase": "over", "position": { "x": 40.0, "y": 100.0 }, "units": "css" })
        );
        assert_eq!(
            over(DropPositionUnits::Physical, None),
            serde_json::json!({ "phase": "over", "position": { "x": 40.0, "y": 128.0 }, "units": "physical" })
        );
        assert_eq!(
            serde_json::to_value(document_drag_end_payload()).unwrap(),
            serde_json::json!({ "phase": "end" })
        );
    }

    #[test]
    fn drag_positions_are_sent_at_most_once_per_interval() {
        let start = Instant::now();
        let mut drag = DragThrottle::default();
        assert_eq!(
            drag.enter(&file(), (0.0, 0.0), start),
            DragOverStep::Send((0.0, 0.0))
        );
        // A move every 5 ms for 200 ms, with each flush run when it comes due.
        let mut sent = vec![(0, 0.0)];
        let mut due: Option<(u64, u64)> = None;
        for millis in 1..=200_u64 {
            let mut steps = Vec::new();
            if let Some((generation, _)) = due.filter(|(_, when)| *when == millis) {
                due = None;
                steps.push(drag.flush(generation, at(start, millis)));
            }
            if millis % 5 == 0 {
                steps.push(drag.over((millis as f64, 0.0), at(start, millis)));
            }
            for step in steps {
                match step {
                    DragOverStep::Send((x, _)) => sent.push((millis, x)),
                    DragOverStep::Hold { flush: Some(flush) } => {
                        assert!(due.is_none(), "one flush at a time");
                        due = Some((flush.0, millis + flush.1.as_millis() as u64));
                    }
                    DragOverStep::Hold { flush: None } => {}
                }
            }
        }
        // Each flush sends the latest position held, 5 ms old at most.
        assert_eq!(
            sent,
            [
                (0, 0.0),
                (50, 45.0),
                (100, 95.0),
                (150, 145.0),
                (200, 195.0)
            ]
        );
    }

    #[test]
    fn the_last_drag_position_is_sent_after_the_pointer_stops() {
        let start = Instant::now();
        let mut drag = DragThrottle::default();
        drag.enter(&file(), (1.0, 1.0), start);
        let step = drag.over((2.0, 2.0), at(start, 20));
        let wait = Duration::from_millis(30);
        assert_eq!(
            step,
            DragOverStep::Hold {
                flush: Some((0, wait))
            }
        );
        assert_eq!(drag.over((3.0, 3.0), at(start, 30)), NOTHING);
        assert_eq!(drag.flush(0, at(start, 50)), DragOverStep::Send((3.0, 3.0)));
        assert_eq!(drag.flush(0, at(start, 100)), NOTHING);
    }

    #[test]
    fn a_late_drag_flush_keeps_the_interval() {
        let start = Instant::now();
        let mut drag = DragThrottle::default();
        drag.enter(&file(), (1.0, 1.0), start);
        drag.over((2.0, 2.0), at(start, 10));
        // The flush due at 50 ms is late; a move is sent first and another held.
        assert_eq!(
            drag.over((3.0, 3.0), at(start, 60)),
            DragOverStep::Send((3.0, 3.0))
        );
        assert_eq!(drag.over((4.0, 4.0), at(start, 65)), NOTHING);
        let wait = Duration::from_millis(40);
        assert_eq!(
            drag.flush(0, at(start, 70)),
            DragOverStep::Hold {
                flush: Some((0, wait))
            }
        );
        assert_eq!(
            drag.flush(0, at(start, 110)),
            DragOverStep::Send((4.0, 4.0))
        );
    }

    #[test]
    fn a_drag_ends_once_and_its_held_position_is_never_sent_after() {
        let start = Instant::now();
        let mut drag = DragThrottle::default();
        assert!(!drag.end(), "no over, no end");
        drag.enter(&file(), (1.0, 1.0), start);
        drag.over((2.0, 2.0), at(start, 10));
        let ended = drag.generation;
        assert!(drag.end());
        assert!(!drag.end());
        assert_eq!(drag.flush(ended, at(start, 50)), NOTHING);
        // The next drag's first position goes at once, and the old flush does not touch it.
        assert_eq!(
            drag.enter(&file(), (5.0, 5.0), at(start, 20)),
            DragOverStep::Send((5.0, 5.0))
        );
        drag.over((6.0, 6.0), at(start, 30));
        assert_eq!(drag.flush(ended, at(start, 50)), NOTHING);
        assert!(drag.end());
    }

    #[test]
    fn a_drag_without_files_sends_nothing() {
        let start = Instant::now();
        let mut drag = DragThrottle::default();
        // Text on macOS; a link's address on Linux.
        for paths in [vec![], vec![PathBuf::from("https://example.org/mol.png")]] {
            assert_eq!(drag.enter(&paths, (1.0, 1.0), start), NOTHING);
            assert_eq!(drag.over((2.0, 2.0), at(start, 60)), NOTHING);
            assert!(!drag.end());
        }
        // Windows, after a file drag has ended: wry's moves of a later text drag, with no enter.
        drag.enter(&file(), (1.0, 1.0), start);
        assert!(drag.end());
        assert_eq!(drag.over((2.0, 2.0), at(start, 60)), NOTHING);
        assert!(!drag.end());
    }

    #[test]
    fn pointer_input_ends_a_drag_that_a_later_position_opens_again() {
        let start = Instant::now();
        let mut drag = DragThrottle::default();
        drag.enter(&file(), (1.0, 1.0), start);
        assert!(drag.close());
        assert!(!drag.close());
        assert_eq!(
            drag.over((2.0, 2.0), at(start, 10)),
            DragOverStep::Send((2.0, 2.0))
        );
        assert!(drag.end());
    }

    #[test]
    fn each_document_window_has_its_own_drag() {
        let start = Instant::now();
        let state = DocumentDragState::default();
        state.with("main", |drag| drag.enter(&file(), (1.0, 1.0), start));
        assert!(!state.with("other", DragThrottle::end));
        assert!(state.with("main", DragThrottle::end));
    }

    #[test]
    fn the_document_window_alone_reports_drags_and_the_page_knows_the_event() {
        let lib = squashed(include_str!("lib.rs"));
        let handler = window_event_handler(&lib);
        let drags = "WindowEvent::DragDrop(drag) => file_drop::on_document_drag(window, drag),";
        // After the drop's own arm, so a drop never reaches it.
        assert!(handler.find(DROP_ARM).unwrap() < handler.find(drags).unwrap());
        assert_eq!(lib.matches("file_drop::on_document_drag(").count(), 1);
        assert!(lib.contains(".manage(file_drop::DocumentDragState::default())"));
        let page = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../src/imageDrop/dropPosition.ts"
        ));
        for event in [DOCUMENT_FILE_DROP_EVENT, DOCUMENT_FILE_DRAG_EVENT] {
            assert!(page.contains(&format!("= \"{event}\";")), "{event}");
        }
    }

    const CHAT: &str = "plugin-panel-v1o61x63686174";

    /// The detail the document's page receives from a chat event script.
    fn script_detail(script: &str, event: &str) -> serde_json::Value {
        let prefix = format!(
            "window.dispatchEvent(new CustomEvent({}, {{ detail: JSON.parse(",
            serde_json::to_string(event).unwrap()
        );
        let inner = script
            .strip_prefix(&prefix)
            .and_then(|rest| rest.strip_suffix(") }));"))
            .expect("a DOM event dispatched in the page");
        let text: String = serde_json::from_str(inner).unwrap();
        serde_json::from_str(&text).unwrap()
    }

    #[test]
    fn a_chat_drop_goes_to_the_document_with_its_label() {
        let paths = vec![
            PathBuf::from("/Users/me/mol \"one\".png"),
            PathBuf::from("/tmp/</script>.pdf"),
        ];
        let script = chat_drop_script(CHAT, &paths).expect("a chat window's drop");
        assert_eq!(
            script_detail(&script, CHAT_FILE_DROP_EVENT),
            serde_json::json!({
                "sourceLabel": CHAT,
                "paths": ["/Users/me/mol \"one\".png", "/tmp/</script>.pdf"]
            })
        );
        let over = chat_drag_script(CHAT, DragPhase::Over).unwrap();
        assert_eq!(
            script_detail(&over, CHAT_FILE_DRAG_EVENT),
            serde_json::json!({ "sourceLabel": CHAT, "phase": "over" })
        );
        let end = chat_drag_script(CHAT, DragPhase::End).unwrap();
        assert_eq!(
            script_detail(&end, CHAT_FILE_DRAG_EVENT),
            serde_json::json!({ "sourceLabel": CHAT, "phase": "end" })
        );
        // A drag carries no path.
        assert!(!over.contains("/Users") && !end.contains("/Users"));
    }

    #[test]
    fn only_a_chat_window_sends_drops_to_the_document() {
        let paths = vec![PathBuf::from("/Users/me/mol.png")];
        for label in [
            "main",
            "plugin-panel-v1x61x62",
            "plugin-panel-v1o",
            "toolset-default",
            "dialog-x",
        ] {
            assert!(chat_drop_script(label, &paths).is_none(), "{label}");
            assert!(
                chat_drag_script(label, DragPhase::Over).is_none(),
                "{label}"
            );
        }
    }

    #[test]
    fn a_chat_drop_is_evaluated_in_the_document_window_only_and_never_reaches_the_chat() {
        let source = squashed(include_str!("file_drop.rs"));
        let code = source.split("#[cfg(test)]").next().unwrap();
        let send = code
            .split("fn send_to_document<R: tauri::Runtime>(")
            .nth(1)
            .unwrap()
            .split("pub(crate) fn on_chat_drag<R: tauri::Runtime>(")
            .next()
            .unwrap();
        assert!(send.contains("app.get_webview_window(crate::MAIN_WINDOW_LABEL)"));
        assert!(send.contains("document.eval(script)"));
        let chat = code
            .split("pub(crate) fn on_chat_drag<R: tauri::Runtime>(")
            .nth(1)
            .unwrap()
            .split("/// The geometry is read live")
            .next()
            .unwrap();
        // Nothing of the chat's goes out by an event any page could hear, nor to its own page.
        for leak in ["emit", "window.eval", "webview.eval"] {
            assert!(!chat.contains(leak), "on_chat_drag uses {leak}");
        }
        assert!(chat.contains("chat_drop_script(label, paths)"));
        assert!(chat.contains("let label = window.label();"));
        // lib.rs hands chat windows' drag events here, outside the document window's branch.
        let lib = squashed(include_str!("lib.rs"));
        let handler = window_event_handler(&lib);
        let arm = "if let WindowEvent::DragDrop(drag) = event { if is_plugin_overlay_window_label(window.label()) { file_drop::on_chat_drag(window, drag); } }";
        assert_eq!(handler.matches(arm).count(), 1);
        assert_eq!(lib.matches("file_drop::on_chat_drag(").count(), 1);
        let main_end = handler.find("_ => {} } return; }").unwrap();
        assert!(handler.find(arm).unwrap() > main_end);
        // The page listens for the same event names.
        let bridge = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../src/plugins/overlayWindowBridge.ts"
        ));
        for event in [CHAT_FILE_DROP_EVENT, CHAT_FILE_DRAG_EVENT] {
            assert!(bridge.contains(&format!("= \"{event}\";")), "{event}");
        }
    }

    #[test]
    fn a_chat_window_drag_has_its_own_state_and_ends_once() {
        let start = Instant::now();
        let state = DocumentDragState::default();
        assert_eq!(
            state.with(CHAT, |drag| drag.enter(&file(), (0.0, 0.0), start)),
            DragOverStep::Send((0.0, 0.0))
        );
        // The document window's drag is a different one.
        assert!(!state.with("main", DragThrottle::end));
        // Pointer input (Linux) or the leave ends it once.
        assert!(state.with(CHAT, DragThrottle::close));
        assert!(!state.with(CHAT, DragThrottle::end));
    }

    /// The inset rule (`automatic_inset`) assumes the document window's own title bar: no
    /// `titleBarStyle`, hidden title or transparent window from its config or its builder.
    #[test]
    fn file_drop_document_window_keeps_its_standard_title_bar() {
        for (name, config) in [
            ("tauri.conf.json", include_str!("../tauri.conf.json")),
            (
                "tauri.intel.conf.json",
                include_str!("../tauri.intel.conf.json"),
            ),
            (
                "tauri.windows.conf.json",
                include_str!("../tauri.windows.conf.json"),
            ),
            (
                "tauri.allusers.conf.json",
                include_str!("../tauri.allusers.conf.json"),
            ),
        ] {
            let config: serde_json::Value = serde_json::from_str(config).unwrap();
            let windows = config["app"]["windows"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            for window in windows {
                for key in ["titleBarStyle", "hiddenTitle", "transparent", "decorations"] {
                    assert!(window.get(key).is_none(), "{name}: a window sets {key}");
                }
            }
        }
        let lib = squashed(include_str!("lib.rs"));
        let create = lib
            .split("fn create_main_window<R: Runtime>(")
            .nth(1)
            .unwrap()
            .split(" fn ")
            .next()
            .unwrap();
        assert!(create.contains("WebviewWindowBuilder::from_config(app, config)"));
        for style in [
            "title_bar_style",
            "hidden_title",
            "transparent",
            "decorations",
        ] {
            assert!(!create.contains(style), "create_main_window sets {style}");
        }
        // The one title-bar style in lib.rs is the dialogs' own, and nothing restyles a live window.
        assert_eq!(
            lib.matches(".title_bar_style(").count(),
            lib.matches(".title_bar_style(dialog_windows::macos_dialog_title_bar_style())")
                .count()
        );
        assert!(!lib.contains("set_title_bar_style("));
        assert!(!lib.contains("setTitlebarAppearsTransparent"));
    }
}
