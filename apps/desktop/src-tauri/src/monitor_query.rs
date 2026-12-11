//! Monitor lookups that are safe from any thread.
//!
//! Tauri builds each `tauri::Monitor` on the thread that asks for it, and on Linux that reads the
//! monitor's work area from the X server (`gdk_monitor_get_workarea`, an `XGetWindowProperty`).
//! GTK and Xlib belong to the main thread. From an async command (a tokio worker) the read races
//! the main loop's own X requests, and with libX11 older than 1.8 (Ubuntu 22.04) the app aborts
//! with "[xcb] Unknown request in queue while dequeuing" a moment after its palettes open.
//!
//! Two guards:
//! - [`init_xlib_threads`] makes Xlib itself thread-safe, as libX11 1.8 and later do on their own.
//! - Every monitor lookup goes through this module, which runs it on the main thread on Linux.
//!   Other platforms call Tauri directly, as before. `clippy.toml` (`disallowed-methods`) keeps
//!   direct calls out of the rest of the crate.
//!
//! The webview's own `currentMonitor()`/`availableMonitors()` run as async plugin commands, so the
//! frontend asks [`current_window_logical_work_area`] and [`monitor_logical_bounds_at`] instead.

use serde::Serialize;
use tauri::{AppHandle, Manager, Monitor, Runtime};

/// Make Xlib safe to call from more than one thread. Must run before any other Xlib call, so
/// `run()` calls it first. libX11 1.8 and later do this by themselves; calling it again is a no-op.
#[cfg(target_os = "linux")]
pub(crate) fn init_xlib_threads() {
    #[link(name = "X11")]
    extern "C" {
        fn XInitThreads() -> std::os::raw::c_int;
    }
    // SAFETY: XInitThreads takes no arguments and only sets up Xlib's internal locks. It runs
    // before GTK opens a display, as Xlib requires.
    if unsafe { XInitThreads() } == 0 {
        eprintln!("ChemDraft: XInitThreads failed; X11 calls from worker threads are not safe");
    }
}

/// Run `query` on the main thread and wait for its answer. Runs it in place when already there
/// (setup, sync commands, event handlers), so a main-thread caller cannot deadlock on itself.
#[cfg(target_os = "linux")]
fn on_main_thread<R: Runtime, T: Send + 'static>(
    app: &AppHandle<R>,
    query: impl FnOnce() -> tauri::Result<T> + Send + 'static,
) -> tauri::Result<T> {
    if gtk::is_initialized_main_thread() {
        return query();
    }
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let _ = sender.send(query());
    })?;
    // When the event loop has stopped, the task is dropped unrun, which drops the sender.
    receiver
        .recv()
        .map_err(|_| tauri::Error::FailedToReceiveMessage)?
}

#[cfg(not(target_os = "linux"))]
fn on_main_thread<R: Runtime, T: Send + 'static>(
    _app: &AppHandle<R>,
    query: impl FnOnce() -> tauri::Result<T> + Send + 'static,
) -> tauri::Result<T> {
    query()
}

/// A window whose current monitor can be asked for.
pub(crate) trait MonitorWindow<R: Runtime>: Manager<R> + Clone + Send + 'static {
    fn current_monitor_in_place(&self) -> tauri::Result<Option<Monitor>>;
}

impl<R: Runtime> MonitorWindow<R> for tauri::Window<R> {
    #[allow(clippy::disallowed_methods)]
    fn current_monitor_in_place(&self) -> tauri::Result<Option<Monitor>> {
        self.current_monitor()
    }
}

impl<R: Runtime> MonitorWindow<R> for tauri::WebviewWindow<R> {
    #[allow(clippy::disallowed_methods)]
    fn current_monitor_in_place(&self) -> tauri::Result<Option<Monitor>> {
        self.current_monitor()
    }
}

/// Every attached monitor.
#[allow(clippy::disallowed_methods)]
pub(crate) fn available_monitors<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Vec<Monitor>> {
    let handle = app.clone();
    on_main_thread(app, move || handle.available_monitors())
}

/// The system's primary monitor.
#[allow(clippy::disallowed_methods)]
pub(crate) fn primary_monitor<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Option<Monitor>> {
    let handle = app.clone();
    on_main_thread(app, move || handle.primary_monitor())
}

/// The monitor `window` is on.
pub(crate) fn current_monitor<R: Runtime, W: MonitorWindow<R>>(
    window: &W,
) -> tauri::Result<Option<Monitor>> {
    let window_on_main = window.clone();
    on_main_thread(window.app_handle(), move || {
        window_on_main.current_monitor_in_place()
    })
}

/// A rectangle in global logical (scale-independent) coordinates, as the frontend uses them.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub(crate) struct LogicalBounds {
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
}

/// The parts of a `tauri::Monitor` the bounds below use, so they can be tested without one.
#[derive(Clone, Copy, Debug, PartialEq)]
struct MonitorGeometry {
    scale: f64,
    position: (f64, f64),
    size: (f64, f64),
    work_position: (f64, f64),
    work_size: (f64, f64),
}

impl MonitorGeometry {
    fn of(monitor: &Monitor) -> Self {
        let area = monitor.work_area();
        Self {
            scale: monitor.scale_factor(),
            position: (monitor.position().x as f64, monitor.position().y as f64),
            size: (monitor.size().width as f64, monitor.size().height as f64),
            work_position: (area.position.x as f64, area.position.y as f64),
            work_size: (area.size.width as f64, area.size.height as f64),
        }
    }

    fn scale(&self) -> f64 {
        if self.scale > 0.0 {
            self.scale
        } else {
            1.0
        }
    }

    fn divided(position: (f64, f64), size: (f64, f64), divisor: f64) -> LogicalBounds {
        let (left, top) = (position.0 / divisor, position.1 / divisor);
        LogicalBounds {
            left,
            top,
            right: left + size.0 / divisor,
            bottom: top + size.1 / divisor,
        }
    }

    /// The work area (without taskbar, panels or Dock), divided by the monitor's own scale.
    fn logical_work_area(&self) -> LogicalBounds {
        Self::divided(self.work_position, self.work_size, self.scale())
    }

    /// The whole monitor, divided by its own scale.
    #[cfg(test)]
    fn logical_bounds(&self) -> LogicalBounds {
        Self::divided(self.position, self.size, self.scale())
    }
}

/// macOS lays every display out in one space of points, and Tauri's "physical" frames there are
/// those points times each display's own scale, so dividing a display by its own scale is what
/// puts all of them, and every window, back in that one space. Windows (and X11) lay the displays
/// out in physical pixels, so one shared divisor keeps them side by side; dividing each by its own
/// scale makes a 150% display beside a 100% one overlap it or leave a gap.
#[cfg(target_os = "macos")]
const DESKTOP_IN_POINTS: bool = true;
#[cfg(not(target_os = "macos"))]
const DESKTOP_IN_POINTS: bool = false;

/// The coordinate space a point is given in, and the monitor areas are reported in.
#[derive(Clone, Copy, Debug, PartialEq)]
enum PointSpace {
    /// ChemDraft's global logical space: each monitor divided by its own scale. One-to-one on
    /// macOS; on Windows mixed scales overlap or leave gaps, so a point is unambiguous only with
    /// the scale of the window it was measured in (see [`physical_point_for_global`], which
    /// converts it back to physical pixels with the same monitor choice as the work-area query).
    Global,
    /// The calling window's own logical space, the one `window_logical_position` reports in and
    /// its client coordinates add to: its physical position divided by its scale. On Windows that
    /// is the physical desktop divided by the window's scale, so it holds every monitor without
    /// overlap; on macOS it is the shared space of points (`DESKTOP_IN_POINTS`).
    Window { scale: f64, desktop_in_points: bool },
}

impl PointSpace {
    /// What a monitor's physical geometry is divided by to land in this space.
    fn divisor(self, monitor: &MonitorGeometry) -> f64 {
        match self {
            PointSpace::Window {
                scale,
                desktop_in_points: false,
            } if scale > 0.0 => scale,
            PointSpace::Window {
                desktop_in_points: false,
                ..
            } => 1.0,
            PointSpace::Global
            | PointSpace::Window {
                desktop_in_points: true,
                ..
            } => monitor.scale(),
        }
    }
}

/// The monitor under a point: its whole bounds (the same four fields as before, at the top level,
/// so callers that clamp to the full monitor keep working) and its work area, which leaves out the
/// Dock and menu bar on macOS and the taskbar on Windows. Both come from the same `tauri::Monitor`
/// on every platform, so neither side needs platform code here.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MonitorLogicalArea {
    #[serde(flatten)]
    bounds: LogicalBounds,
    work_area: LogicalBounds,
    /// How many units of the reported space one logical pixel on this monitor spans: 1 in the
    /// global space and on macOS; on Windows, in a window's space, this monitor's scale over the
    /// window's (a native menu 200 px tall on a 150% monitor spans 300 units of a 100% window).
    units_per_logical_pixel: f64,
    /// The monitor's own scale factor. A Windows popover sized in device pixels spans those
    /// pixels divided by this in the global space, so placement needs it to keep the window inside
    /// the work area (see `placePopoverWindow` in the frontend).
    scale: f64,
    /// The CALLING window's visible-frame insets ([`VisibleFrameInsets`]), so a popover can keep
    /// its visible frame, not its outer rectangle or its content, inside the work area.
    #[serde(skip_serializing_if = "Option::is_none")]
    window_frame: Option<VisibleFrameInsets>,
}

/// The first monitor whose whole bounds, in `space`, contain the point (x, y) given in `space`.
/// The whole bounds decide, so a point over the Dock or taskbar still finds its monitor.
fn area_containing(
    monitors: &[MonitorGeometry],
    x: f64,
    y: f64,
    space: PointSpace,
) -> Option<MonitorLogicalArea> {
    area_containing_at_scale(monitors, x, y, space, None)
}

/// [`area_containing`], preferring the monitor at `preferred_scale` where several contain the point.
///
/// Global-logical bounds are each monitor's physical frame divided by its own scale, so on
/// mixed-DPI setups they overlap: a 150% display right of a 100% primary at physical x = 1920
/// spans logical 1280..3840, inside the primary's 0..1920. `preferred_scale` is the scale factor
/// of the window the point was measured in (its outer position divided by that scale, plus its
/// own logical offsets), making (x * scale, y * scale) that window's physical pixel. Among the
/// monitors whose global bounds contain the point, the one at that scale is the one whose physical
/// frame holds that pixel, and two monitors at one scale never overlap, so it is unambiguous.
///
/// Only the global space overlaps, so a window space ignores the preference. Without one (or with
/// one that is not finite and positive), or when no containing monitor has it (the point lies off
/// the measuring window's monitor), the first monitor containing the point, as before.
fn area_containing_at_scale(
    monitors: &[MonitorGeometry],
    x: f64,
    y: f64,
    space: PointSpace,
    preferred_scale: Option<f64>,
) -> Option<MonitorLogicalArea> {
    let mut containing = monitors
        .iter()
        .map(|monitor| {
            let divisor = space.divisor(monitor);
            MonitorLogicalArea {
                bounds: MonitorGeometry::divided(monitor.position, monitor.size, divisor),
                work_area: MonitorGeometry::divided(
                    monitor.work_position,
                    monitor.work_size,
                    divisor,
                ),
                units_per_logical_pixel: monitor.scale() / divisor,
                scale: monitor.scale(),
                window_frame: None,
            }
        })
        .filter(|area| {
            let b = area.bounds;
            x >= b.left && x < b.right && y >= b.top && y < b.bottom
        });
    let first = containing.next()?;
    let preferred_scale = match space {
        PointSpace::Global => preferred_scale.filter(|scale| scale.is_finite() && *scale > 0.0),
        PointSpace::Window { .. } => None,
    };
    let Some(preferred_scale) = preferred_scale else {
        return Some(first);
    };
    // Scales are read from different native calls; compare them with some slack.
    let at_scale = |area: &MonitorLogicalArea| (area.scale - preferred_scale).abs() < 0.01;
    if at_scale(&first) {
        return Some(first);
    }
    Some(containing.find(at_scale).unwrap_or(first))
}

/// The physical pixel of the global logical point (x, y) measured in a window at
/// `measuring_scale`: the point times the scale of the monitor that contains it, choosing among
/// overlapping monitors the one at the measuring scale exactly as the work-area query does
/// ([`area_containing_at_scale`]), so a window moved to a clamped point lands on the monitor whose
/// work area clamped it. A point on no monitor (a gap between mixed-scale displays, or off every
/// display) converts with the measuring scale itself when it is finite and positive, else 1.
///
/// On one monitor, or with every monitor at one scale, the containing monitor is unique and this
/// is (x * scale, y * scale), as before; on macOS global bounds never overlap.
fn physical_point_for_global(
    monitors: &[MonitorGeometry],
    x: f64,
    y: f64,
    measuring_scale: f64,
) -> (f64, f64) {
    let scale = area_containing_at_scale(monitors, x, y, PointSpace::Global, Some(measuring_scale))
        .map(|area| area.scale)
        .unwrap_or(if measuring_scale.is_finite() && measuring_scale > 0.0 {
            measuring_scale
        } else {
            1.0
        });
    (x * scale, y * scale)
}

/// Convert a point in ChemDraft's global logical space (see [`PointSpace::Global`]) to physical
/// pixels with the attached monitors (see [`physical_point_for_global`]). `measuring_scale` is the
/// scale of the window the point was measured in: a popover's or tooltip's owner, not the window
/// being moved, whose own scale is that of the monitor it was last shown on.
pub(crate) fn global_logical_to_physical<R: Runtime>(
    app: &AppHandle<R>,
    x: f64,
    y: f64,
    measuring_scale: f64,
) -> (f64, f64) {
    let geometry: Vec<MonitorGeometry> = available_monitors(app)
        .unwrap_or_default()
        .iter()
        .map(MonitorGeometry::of)
        .collect();
    physical_point_for_global(&geometry, x, y, measuring_scale)
}

#[cfg(test)]
fn logical_area_containing(
    monitors: &[MonitorGeometry],
    x: f64,
    y: f64,
) -> Option<MonitorLogicalArea> {
    area_containing(monitors, x, y, PointSpace::Global)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WindowLogicalWorkArea {
    #[serde(flatten)]
    bounds: LogicalBounds,
    physical_height: u32,
}

/// The calling window's monitor work area in logical coordinates, with its physical height.
/// `None` when there is no monitor.
#[tauri::command]
pub(crate) fn current_window_logical_work_area(
    window: tauri::WebviewWindow,
) -> Option<WindowLogicalWorkArea> {
    let monitor = current_monitor(&window).ok().flatten()?;
    Some(WindowLogicalWorkArea {
        bounds: MonitorGeometry::of(&monitor).logical_work_area(),
        physical_height: monitor.work_area().size.height,
    })
}

/// The scale factor of the window a toolset popover's anchor was measured in: its owner
/// (`toolset_popover_owner_label` in lib.rs), the palette that owns `toolset_id` (every palette
/// opens its popovers under its own toolset id), else the document window (the canvas's
/// bond-stereo popover has no palette).
pub(crate) fn popover_owner_scale<R: Runtime>(app: &AppHandle<R>, toolset_id: &str) -> Option<f64> {
    let owner = crate::toolset_popover_owner_label(toolset_id, |label| {
        app.get_webview_window(label).is_some()
    });
    app.get_webview_window(&owner)?.scale_factor().ok()
}

/// The logical bounds and work area of the monitor under the logical point (x, y), if any, with
/// that monitor's scale. With `window_space`, the point and the answer are in the calling window's
/// own logical space (its `window_logical_position` plus client coordinates), which stays
/// one-to-one with the desktop when the monitors' scales differ; otherwise in the global logical
/// space. With `toolset_id` (a popover's) in the global space, the point was measured in that
/// popover's owner window, whose scale picks the right monitor where mixed-DPI global bounds
/// overlap (see [`area_containing_at_scale`]); the window space never overlaps and ignores it.
/// The answer also carries the calling window's visible-frame insets (`windowFrame`), for the
/// popovers that place themselves.
#[tauri::command]
pub(crate) fn monitor_logical_bounds_at(
    window: tauri::WebviewWindow,
    x: f64,
    y: f64,
    window_space: Option<bool>,
    toolset_id: Option<String>,
) -> Option<MonitorLogicalArea> {
    let space = if window_space.unwrap_or(false) {
        PointSpace::Window {
            scale: window.scale_factor().ok()?,
            desktop_in_points: DESKTOP_IN_POINTS,
        }
    } else {
        PointSpace::Global
    };
    let app = window.app_handle();
    let monitors = available_monitors(app).ok()?;
    let geometry: Vec<MonitorGeometry> = monitors.iter().map(MonitorGeometry::of).collect();
    let area = match (space, toolset_id.as_deref()) {
        (PointSpace::Global, Some(toolset_id)) => {
            area_containing_at_scale(&geometry, x, y, space, popover_owner_scale(app, toolset_id))
        }
        _ => area_containing(&geometry, x, y, space),
    }?;
    Some(MonitorLogicalArea {
        window_frame: window_visible_frame(&window),
        ..area
    })
}

/// Where a window's VISIBLE frame sits relative to the position it is placed at and the content
/// (client) size it is given, in the window's logical units (physical pixels over its scale):
/// placed at (x, y) with content size (w, h), its visible frame spans
/// `x + left .. x + left + w + right` and `y + top .. y + top + h + bottom`.
///
/// On Windows a window's position is its OUTER rectangle, which includes an invisible resize
/// border (about 11 px at 200%), and the visible border adds a few pixels around the content: a
/// popover clamped by its content size alone ended 15 px past the work area's right edge. The
/// popovers subtract these when they clamp (`placePopoverWindow` in the frontend). Borderless
/// macOS and Linux windows report all zeros.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub(crate) struct VisibleFrameInsets {
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
}

impl VisibleFrameInsets {
    /// The four insets as (left, top, right, bottom), the order `document_window_frame` takes.
    #[cfg(not(target_os = "linux"))]
    pub(crate) fn sides(self) -> (f64, f64, f64, f64) {
        (self.left, self.top, self.right, self.bottom)
    }
}

/// A rectangle in physical desktop pixels, right and bottom exclusive.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PhysicalRect {
    left: i64,
    top: i64,
    right: i64,
    bottom: i64,
}

impl PhysicalRect {
    fn width(&self) -> i64 {
        self.right - self.left
    }

    fn height(&self) -> i64 {
        self.bottom - self.top
    }

    fn contains(&self, other: &PhysicalRect) -> bool {
        other.left >= self.left
            && other.top >= self.top
            && other.right <= self.right
            && other.bottom <= self.bottom
    }
}

/// The physical insets of one frame style (see [`VisibleFrameInsets`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PhysicalFrameInsets {
    left: i64,
    top: i64,
    right: i64,
    bottom: i64,
}

impl PhysicalFrameInsets {
    /// The visible frame measured against the outer rectangle and the client size.
    fn measured(outer: PhysicalRect, client: (i64, i64), visible: PhysicalRect) -> Self {
        Self {
            left: visible.left - outer.left,
            top: visible.top - outer.top,
            right: visible.width() - client.0,
            bottom: visible.height() - client.1,
        }
    }

    fn logical(self, scale: f64) -> VisibleFrameInsets {
        let scale = if scale.is_finite() && scale > 0.0 {
            scale
        } else {
            1.0
        };
        VisibleFrameInsets {
            left: self.left as f64 / scale,
            top: self.top as f64 / scale,
            right: self.right as f64 / scale,
            bottom: self.bottom as f64 / scale,
        }
    }
}

/// Frames of the same style at the same DPI have the same insets: the scale, and how much larger
/// the outer rectangle is than the client area.
type FrameStyleKey = (u64, i64, i64);

/// The last exact reading per frame style. DWM may report a hidden (prewarmed, never shown) window's
/// frame as its whole outer rectangle; a popover's first placement then uses the exact insets an
/// earlier window of the same style had, when there was one.
static MEASURED_FRAMES: std::sync::Mutex<Vec<(FrameStyleKey, PhysicalFrameInsets)>> =
    std::sync::Mutex::new(Vec::new());

/// The insets of a window with this `outer` rectangle and `client` size whose visible frame the
/// platform reports as `visible` (None: no such report, as on macOS and Linux). Without a usable
/// report the whole outer rectangle counts as visible, which keeps the visible frame inside
/// wherever the outer one is. `known` holds earlier exact readings (see [`MEASURED_FRAMES`]).
fn resolve_frame_insets(
    outer: PhysicalRect,
    client: (i64, i64),
    visible: Option<PhysicalRect>,
    scale: f64,
    known: &mut Vec<(FrameStyleKey, PhysicalFrameInsets)>,
) -> PhysicalFrameInsets {
    let key = (
        scale.to_bits(),
        outer.width() - client.0,
        outer.height() - client.1,
    );
    let whole = PhysicalFrameInsets::measured(outer, client, outer);
    let usable = visible
        .filter(|visible| visible.width() > 0 && visible.height() > 0 && outer.contains(visible));
    match usable {
        // Strictly inside the outer rectangle: an exact reading. Remember it for this style.
        Some(visible) if visible != outer => {
            let insets = PhysicalFrameInsets::measured(outer, client, visible);
            known.retain(|(style, _)| *style != key);
            known.push((key, insets));
            insets
        }
        _ => known
            .iter()
            .find(|(style, _)| *style == key)
            .map(|(_, insets)| *insets)
            .unwrap_or(whole),
    }
}

/// The window's visible frame on Windows: DWM's extended frame bounds, which leave out the
/// invisible resize border that `GetWindowRect` (Tauri's outer position and size) includes.
#[cfg(windows)]
fn platform_visible_frame<R: Runtime>(window: &tauri::WebviewWindow<R>) -> Option<PhysicalRect> {
    use windows_sys::Win32::Foundation::{HWND, RECT};
    // dwmapi is a system library every Windows build links already (Tao uses it); windows-sys
    // exposes it only behind a feature this crate does not enable.
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(
            hwnd: HWND,
            attribute: u32,
            value: *mut core::ffi::c_void,
            size: u32,
        ) -> i32;
    }
    const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
    let hwnd = window.hwnd().ok()?.0 as HWND;
    let mut rect = RECT::default();
    // SAFETY: a read of a live window's attribute into a RECT of the size passed.
    let status = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&mut rect as *mut RECT).cast(),
            std::mem::size_of::<RECT>() as u32,
        )
    };
    (status >= 0).then_some(PhysicalRect {
        left: rect.left.into(),
        top: rect.top.into(),
        right: rect.right.into(),
        bottom: rect.bottom.into(),
    })
}

/// macOS and Linux draw these borderless windows without a separate frame: the outer rectangle is
/// what is visible.
#[cfg(not(windows))]
fn platform_visible_frame<R: Runtime>(_window: &tauri::WebviewWindow<R>) -> Option<PhysicalRect> {
    None
}

/// The calling window's [`VisibleFrameInsets`], read natively. `None` when the window's geometry
/// cannot be read.
pub(crate) fn window_visible_frame<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
) -> Option<VisibleFrameInsets> {
    let scale = window.scale_factor().ok()?;
    let position = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    let client = window.inner_size().ok()?;
    let outer = PhysicalRect {
        left: position.x.into(),
        top: position.y.into(),
        right: i64::from(position.x) + i64::from(size.width),
        bottom: i64::from(position.y) + i64::from(size.height),
    };
    let visible = platform_visible_frame(window);
    let mut known = MEASURED_FRAMES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let insets = resolve_frame_insets(
        outer,
        (client.width.into(), client.height.into()),
        visible,
        scale,
        &mut known,
    );
    Some(insets.logical(scale))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(scale: f64, x: f64, y: f64, width: f64, height: f64) -> MonitorGeometry {
        MonitorGeometry {
            scale,
            position: (x, y),
            size: (width, height),
            work_position: (x, y + 24.0 * scale),
            work_size: (width, height - 64.0 * scale),
        }
    }

    #[test]
    fn work_area_uses_the_monitor_scale() {
        for scale in [1.0, 1.5, 2.0] {
            let left_screen = monitor(scale, -1920.0 * scale, 0.0, 1920.0 * scale, 1080.0 * scale);
            assert_eq!(
                left_screen.logical_work_area(),
                LogicalBounds {
                    left: -1920.0,
                    top: 24.0,
                    right: 0.0,
                    bottom: 1040.0
                }
            );
        }
    }

    #[test]
    fn a_zero_scale_counts_as_one() {
        let broken = monitor(0.0, 0.0, 0.0, 800.0, 600.0);
        assert_eq!(broken.logical_bounds().right, 800.0);
    }

    #[test]
    fn finds_the_monitor_under_a_point() {
        let monitors = [
            monitor(1.0, 0.0, 0.0, 1920.0, 1080.0),
            monitor(2.0, 3840.0, 0.0, 5120.0, 2880.0),
        ];
        let right = logical_area_containing(&monitors, 2000.0, 100.0)
            .unwrap()
            .bounds;
        assert_eq!(
            (right.left, right.right, right.bottom),
            (1920.0, 4480.0, 1440.0)
        );
        let left = logical_area_containing(&monitors, 0.0, 0.0).unwrap().bounds;
        assert_eq!(left.right, 1920.0);
        // Right and bottom edges belong to the next monitor, as in the frontend's old check.
        assert_eq!(
            logical_area_containing(&monitors, 1920.0, 10.0)
                .unwrap()
                .bounds
                .left,
            1920.0
        );
        assert_eq!(logical_area_containing(&monitors, 9000.0, 0.0), None);
        assert_eq!(logical_area_containing(&[], 0.0, 0.0), None);
    }

    #[test]
    fn the_monitor_under_a_point_reports_its_work_area_in_its_own_scale() {
        let monitors = [
            monitor(1.0, 0.0, 0.0, 1920.0, 1080.0),
            monitor(2.0, 3840.0, 0.0, 5120.0, 2880.0),
        ];
        // A point over the second monitor's Dock/taskbar strip still finds that monitor.
        let area = logical_area_containing(&monitors, 2000.0, 1430.0).unwrap();
        assert_eq!(
            area.work_area,
            LogicalBounds {
                left: 1920.0,
                top: 24.0,
                right: 4480.0,
                bottom: 1400.0
            }
        );
        assert_eq!(area.bounds.bottom, 1440.0);
    }

    #[test]
    fn work_area_at_a_point_is_that_monitors_work_area_and_scale() {
        // A 150% laptop panel left of a 100% primary, each with a top bar and a bottom taskbar.
        let monitors = [
            monitor(1.0, 0.0, 0.0, 1920.0, 1080.0),
            monitor(1.5, -3456.0, 0.0, 3456.0, 2160.0),
        ];
        let at =
            |x: f64, y: f64| area_containing_at_scale(&monitors, x, y, PointSpace::Global, None);
        let left = at(-100.0, 1430.0).unwrap();
        assert_eq!(
            (left.work_area, left.scale),
            (
                LogicalBounds {
                    left: -2304.0,
                    top: 24.0,
                    right: 0.0,
                    bottom: 1400.0
                },
                1.5
            )
        );
        // The same point read as the whole monitor.
        assert_eq!(left.bounds.bottom, 1440.0);
        let primary = at(10.0, 10.0).unwrap();
        assert_eq!((primary.work_area.bottom, primary.scale), (1040.0, 1.0));
        assert_eq!(at(5000.0, 0.0), None);
    }

    #[test]
    fn overlapping_mixed_dpi_bounds_pick_the_monitor_at_the_measuring_scale() {
        // A 150% display right of a 100% primary: its logical bounds (1280..3840) start inside
        // the primary's (0..1920), so logical x = 1600 lies on both.
        let monitors = [
            monitor(1.0, 0.0, 0.0, 1920.0, 1080.0),
            monitor(1.5, 1920.0, 0.0, 3840.0, 2160.0),
        ];
        let at = |x: f64, y: f64, scale: Option<f64>| {
            area_containing_at_scale(&monitors, x, y, PointSpace::Global, scale).unwrap()
        };
        // Measured in a palette on the 150% display: physical x 2400, the secondary.
        let secondary = at(1600.0, 500.0, Some(1.5));
        assert_eq!(
            (secondary.work_area, secondary.scale),
            (
                LogicalBounds {
                    left: 1280.0,
                    top: 24.0,
                    right: 3840.0,
                    bottom: 1400.0
                },
                1.5
            )
        );
        // A scale that differs in its last digits still matches.
        assert_eq!(at(1600.0, 500.0, Some(1.500_000_1)).scale, 1.5);
        // Measured in a window on the primary: physical x 1600, the primary.
        let primary = at(1600.0, 500.0, Some(1.0));
        assert_eq!((primary.work_area.right, primary.scale), (1920.0, 1.0));
        // Outside the overlap only one monitor contains the point, whatever the scale.
        assert_eq!(at(2500.0, 500.0, Some(1.0)).scale, 1.5);
        // No scale (or a nonsense one): the first match, as before.
        for scale in [None, Some(0.0), Some(f64::NAN), Some(2.0)] {
            assert_eq!(at(1600.0, 500.0, scale).scale, 1.0);
        }
        // `area_containing` keeps the first match.
        assert_eq!(
            area_containing(&monitors, 1600.0, 500.0, PointSpace::Global),
            Some(at(1600.0, 500.0, None))
        );
    }

    #[test]
    fn same_scale_monitors_ignore_the_scale() {
        let monitors = [
            monitor(1.5, 0.0, 0.0, 2880.0, 1620.0),
            monitor(1.5, 2880.0, 0.0, 2880.0, 1620.0),
        ];
        for scale in [None, Some(1.5), Some(1.0)] {
            let at = |x: f64| {
                area_containing_at_scale(&monitors, x, 10.0, PointSpace::Global, scale)
                    .unwrap()
                    .bounds
            };
            assert_eq!(at(1919.0).right, 1920.0);
            assert_eq!(at(1920.0).left, 1920.0);
        }
    }

    #[test]
    fn a_window_space_ignores_a_preferred_scale() {
        // The physical desktop of the Windows case above, seen from a 100% window: nothing
        // overlaps, so a preference for 1.5 changes neither the divisor, the units nor the match.
        let monitors = [
            monitor(1.0, 0.0, 0.0, 1920.0, 1080.0),
            monitor(1.5, 1920.0, 0.0, 3840.0, 2160.0),
        ];
        let space = window_space(1.0, false);
        for (x, y) in [(1600.0, 500.0), (1900.0, 100.0), (2000.0, 1500.0)] {
            assert_eq!(
                area_containing_at_scale(&monitors, x, y, space, Some(1.5)),
                area_containing(&monitors, x, y, space)
            );
        }
        let own = area_containing_at_scale(&monitors, 1600.0, 500.0, space, Some(1.5)).unwrap();
        assert_eq!(
            (own.bounds.right, own.units_per_logical_pixel, own.scale),
            (1920.0, 1.0, 1.0)
        );
        let other = area_containing_at_scale(&monitors, 2000.0, 1500.0, space, Some(1.0)).unwrap();
        assert_eq!(
            (
                other.work_area.left,
                other.units_per_logical_pixel,
                other.scale
            ),
            (1920.0, 1.5, 1.5)
        );
    }

    #[test]
    fn the_monitor_area_keeps_the_bounds_at_the_top_level_and_adds_the_work_area() {
        let area =
            logical_area_containing(&[monitor(1.0, 0.0, 0.0, 800.0, 600.0)], 1.0, 1.0).unwrap();
        assert_eq!(
            serde_json::to_value(area).unwrap(),
            serde_json::json!({
                "left": 0.0, "top": 0.0, "right": 800.0, "bottom": 600.0,
                "workArea": { "left": 0.0, "top": 24.0, "right": 800.0, "bottom": 560.0 },
                "unitsPerLogicalPixel": 1.0,
                "scale": 1.0
            })
        );
    }

    #[test]
    fn the_monitor_area_reports_the_scale_of_the_monitor_under_the_point() {
        // A 200% primary (2880x1306 physical, a 96 px taskbar) and a 100% monitor to its LEFT,
        // at a negative origin.
        let primary = MonitorGeometry {
            scale: 2.0,
            position: (0.0, 0.0),
            size: (2880.0, 1306.0),
            work_position: (0.0, 0.0),
            work_size: (2880.0, 1210.0),
        };
        let left = monitor(1.0, -1920.0, 0.0, 1920.0, 1080.0);
        let monitors = [primary, left];
        let area = logical_area_containing(&monitors, 400.0, 300.0).unwrap();
        assert_eq!(area.scale, 2.0);
        assert_eq!(
            area.work_area,
            LogicalBounds {
                left: 0.0,
                top: 0.0,
                right: 1440.0,
                bottom: 605.0
            }
        );
        let area = logical_area_containing(&monitors, -100.0, 300.0).unwrap();
        assert_eq!(area.scale, 1.0);
        assert_eq!((area.work_area.left, area.work_area.right), (-1920.0, 0.0));
        // The scale stays the monitor's own in a window's space too.
        let area = area_containing(&monitors, 400.0, 300.0, window_space(1.0, false)).unwrap();
        assert_eq!((area.scale, area.units_per_logical_pixel), (2.0, 2.0));
        let broken = monitor(0.0, 0.0, 0.0, 800.0, 600.0);
        assert_eq!(
            logical_area_containing(&[broken], 1.0, 1.0).unwrap().scale,
            1.0
        );
    }

    fn window_space(scale: f64, desktop_in_points: bool) -> PointSpace {
        PointSpace::Window {
            scale,
            desktop_in_points,
        }
    }

    #[test]
    fn a_windows_pointer_on_a_150_percent_monitor_beside_a_100_percent_window_finds_that_monitor() {
        // Physical desktop: a 100% 1920x1080 primary, and a 150% 3840x2160 monitor to its right.
        let monitors = [
            monitor(1.0, 0.0, 0.0, 1920.0, 1080.0),
            monitor(1.5, 1920.0, 0.0, 3840.0, 2160.0),
        ];
        // The window is on the 100% monitor, so its space is the physical desktop. The pointer is
        // low on the 150% monitor, at physical (2000, 1500).
        let space = window_space(1.0, false);
        let area = area_containing(&monitors, 2000.0, 1500.0, space).unwrap();
        assert_eq!(
            area.work_area,
            LogicalBounds {
                left: 1920.0,
                top: 36.0,
                right: 5760.0,
                bottom: 2100.0
            }
        );
        assert_eq!(area.units_per_logical_pixel, 1.5);
        // Each monitor divided by its own scale puts the 150% one at logical 1280..3840 x 0..1440,
        // which misses the pointer altogether.
        assert_eq!(logical_area_containing(&monitors, 2000.0, 1500.0), None);
        // A pointer just left of the boundary stays on the 100% monitor.
        let own = area_containing(&monitors, 1900.0, 100.0, space).unwrap();
        assert_eq!(own.bounds.right, 1920.0);
        assert_eq!(own.units_per_logical_pixel, 1.0);
    }

    #[test]
    fn a_windows_window_at_150_percent_reports_a_100_percent_neighbour_in_its_own_space() {
        let monitors = [
            monitor(1.5, 0.0, 0.0, 2880.0, 1620.0),
            monitor(1.0, 2880.0, 0.0, 1920.0, 1080.0),
        ];
        // Physical (3000, 100) is (2000, 66.7) in the 150% window's space. Each monitor divided by
        // its own scale would leave a gap there (1920..2880) and find nothing.
        let space = window_space(1.5, false);
        let area = area_containing(&monitors, 2000.0, 100.0 / 1.5, space).unwrap();
        assert_eq!((area.bounds.left, area.bounds.right), (1920.0, 3200.0));
        assert!((area.units_per_logical_pixel - 1.0 / 1.5).abs() < 1e-12);
        assert_eq!(
            logical_area_containing(&monitors, 2000.0, 100.0 / 1.5),
            None
        );
    }

    #[test]
    fn a_macos_window_space_is_the_shared_space_of_points() {
        // A 200% Retina panel (1440x900 points) and a 100% display to its right at point 1440.
        let monitors = [
            monitor(2.0, 0.0, 0.0, 2880.0, 1800.0),
            monitor(1.0, 1440.0, 0.0, 1920.0, 1080.0),
        ];
        for window_scale in [1.0, 2.0] {
            let space = window_space(window_scale, true);
            let area = area_containing(&monitors, 1500.0, 1000.0, space).unwrap();
            assert_eq!(
                area.work_area,
                LogicalBounds {
                    left: 1440.0,
                    top: 24.0,
                    right: 3360.0,
                    bottom: 1040.0
                }
            );
            assert_eq!(area.units_per_logical_pixel, 1.0);
            assert_eq!(
                Some(area),
                logical_area_containing(&monitors, 1500.0, 1000.0)
            );
        }
    }

    #[test]
    fn a_zero_window_scale_counts_as_one() {
        let monitors = [monitor(1.0, 0.0, 0.0, 800.0, 600.0)];
        let area = area_containing(&monitors, 10.0, 10.0, window_space(0.0, false)).unwrap();
        assert_eq!(area.bounds.right, 800.0);
    }

    fn rect(left: i64, top: i64, right: i64, bottom: i64) -> PhysicalRect {
        PhysicalRect {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn the_windows_frame_measured_at_200_percent_gives_the_visible_insets() {
        // The Text-150 ring flyout at 200%: GetWindowRect 296x285 at x 3034, client 270x270, DWM
        // visible frame 3045..3319 (top and bottom assumed 1 px and 4 px past the client).
        let outer = rect(3034, 100, 3330, 385);
        let visible = rect(3045, 101, 3319, 375);
        let mut known = Vec::new();
        let insets = resolve_frame_insets(outer, (270, 270), Some(visible), 2.0, &mut known);
        assert_eq!(
            insets,
            PhysicalFrameInsets {
                left: 11,
                top: 1,
                right: 4,
                bottom: 4
            }
        );
        assert_eq!(
            insets.logical(2.0),
            VisibleFrameInsets {
                left: 5.5,
                top: 0.5,
                right: 2.0,
                bottom: 2.0
            }
        );
        // Placed at x with content width 270, the visible frame is x + 11 .. x + 11 + 270 + 4.
        assert_eq!(3034 + insets.left, visible.left);
        assert_eq!(3034 + insets.left + 270 + insets.right, visible.right);
    }

    #[test]
    fn without_a_visible_frame_the_whole_outer_rectangle_counts() {
        let outer = rect(0, 0, 296, 285);
        let mut known = Vec::new();
        let whole = PhysicalFrameInsets {
            left: 0,
            top: 0,
            right: 26,
            bottom: 15,
        };
        assert_eq!(
            resolve_frame_insets(outer, (270, 270), None, 2.0, &mut known),
            whole
        );
        // A report that is the outer rectangle, empty, or outside it says nothing more.
        for visible in [outer, rect(5, 5, 5, 5), rect(-1, 0, 290, 280)] {
            assert_eq!(
                resolve_frame_insets(outer, (270, 270), Some(visible), 2.0, &mut known),
                whole
            );
        }
        assert!(known.is_empty());
        // macOS and Linux borderless windows: outer and client agree, no insets at all.
        assert_eq!(
            resolve_frame_insets(rect(10, 10, 110, 60), (100, 50), None, 2.0, &mut known)
                .logical(2.0),
            VisibleFrameInsets {
                left: 0.0,
                top: 0.0,
                right: 0.0,
                bottom: 0.0
            }
        );
    }

    #[test]
    fn the_monitor_area_reports_the_calling_windows_frame_when_it_has_one() {
        let area =
            logical_area_containing(&[monitor(2.0, 0.0, 0.0, 3304.0, 2074.0)], 1.0, 1.0).unwrap();
        let frame = PhysicalFrameInsets {
            left: 11,
            top: 1,
            right: 4,
            bottom: 4,
        }
        .logical(2.0);
        let value = serde_json::to_value(MonitorLogicalArea {
            window_frame: Some(frame),
            ..area
        })
        .unwrap();
        assert_eq!(
            value["windowFrame"],
            serde_json::json!({ "left": 5.5, "top": 0.5, "right": 2.0, "bottom": 2.0 })
        );
    }

    #[test]
    fn a_hidden_window_uses_the_last_exact_reading_of_its_frame_style() {
        let mut known = Vec::new();
        let exact = resolve_frame_insets(
            rect(3034, 100, 3330, 385),
            (270, 270),
            Some(rect(3045, 101, 3319, 375)),
            2.0,
            &mut known,
        );
        // Another window of the same style, hidden, whose DWM frame is its outer rectangle.
        let hidden = rect(0, 0, 956, 945);
        assert_eq!(
            resolve_frame_insets(hidden, (930, 930), Some(hidden), 2.0, &mut known),
            exact
        );
        // A different scale is a different style: the whole outer rectangle stands.
        assert_eq!(
            resolve_frame_insets(hidden, (930, 930), Some(hidden), 2.5, &mut known).left,
            0
        );
    }

    #[test]
    fn mixed_dpi_move_uses_the_owners_monitor_where_a_150_percent_display_overlaps_from_the_right()
    {
        // 100% primary at the origin; 150% display to its right from physical x = 1920, whose
        // global logical frame (1280..3200) overlaps the primary's (0..1920).
        let monitors = [
            monitor(1.0, 0.0, 0.0, 1920.0, 1080.0),
            monitor(1.5, 1920.0, 0.0, 2880.0, 1620.0),
        ];
        // Measured in a window on the 150% display, the point is that display's pixel...
        assert_eq!(
            physical_point_for_global(&monitors, 1600.0, 100.0, 1.5),
            (2400.0, 150.0)
        );
        // ...and measured on the primary, the primary's.
        assert_eq!(
            physical_point_for_global(&monitors, 1600.0, 100.0, 1.0),
            (1600.0, 100.0)
        );
        // The Effect picker clamped above the 150% display's taskbar lands there, whatever scale
        // the popover window itself was last shown at: its 187-point frame ends at that
        // display's work-area bottom.
        assert_eq!(
            physical_point_for_global(&monitors, 1600.0, 853.0, 1.5),
            (2400.0, 1279.5)
        );
        let work = monitors[1];
        assert_eq!(
            physical_point_for_global(&monitors, 1600.0, 853.0 + 187.0, 1.5).1,
            work.work_position.1 + work.work_size.1
        );
        assert_eq!(work.work_position.1 + work.work_size.1, 1560.0);
    }

    #[test]
    fn mixed_dpi_move_with_the_150_percent_display_first_has_a_gap_not_an_overlap() {
        // 150% display at the origin (logical 0..1920); 100% display from physical x = 2880
        // (logical 2880..4800): the logical frames leave a gap.
        let monitors = [
            monitor(1.5, 0.0, 0.0, 2880.0, 1620.0),
            monitor(1.0, 2880.0, 0.0, 1920.0, 1080.0),
        ];
        assert_eq!(
            physical_point_for_global(&monitors, 1000.0, 100.0, 1.0),
            (1500.0, 150.0)
        );
        assert_eq!(
            physical_point_for_global(&monitors, 3000.0, 100.0, 1.5),
            (3000.0, 100.0)
        );
        // In the gap no monitor contains the point: the measuring scale converts it.
        assert_eq!(
            physical_point_for_global(&monitors, 2000.0, 100.0, 1.5),
            (3000.0, 150.0)
        );
    }

    #[test]
    fn mixed_dpi_move_uses_the_owners_monitor_where_a_150_percent_display_overlaps_from_below() {
        // 150% display below a 100% primary from physical y = 1080: logical 720..1800 overlaps
        // the primary's 0..1080.
        let monitors = [
            monitor(1.0, 0.0, 0.0, 1920.0, 1080.0),
            monitor(1.5, 0.0, 1080.0, 2880.0, 1620.0),
        ];
        assert_eq!(
            physical_point_for_global(&monitors, 100.0, 900.0, 1.5),
            (150.0, 1350.0)
        );
        assert_eq!(
            physical_point_for_global(&monitors, 100.0, 900.0, 1.0),
            (100.0, 900.0)
        );
    }

    #[test]
    fn mixed_dpi_move_keeps_the_200_percent_cases() {
        // 150% laptop at the origin (logical 0..1920); 100% display to its right from physical
        // x = 2880 (logical 2880..4800). The logical frames do not overlap.
        let disjoint = [
            monitor(1.5, 0.0, 0.0, 2880.0, 1800.0),
            monitor(1.0, 2880.0, 0.0, 1920.0, 1080.0),
        ];
        // The measuring scale does not matter once only one monitor contains the point.
        assert_eq!(
            physical_point_for_global(&disjoint, 1000.0, 100.0, 1.0),
            (1500.0, 150.0)
        );
        assert_eq!(
            physical_point_for_global(&disjoint, 3000.0, 100.0, 1.5),
            (3000.0, 100.0)
        );

        // 100% primary at the origin; 200% display to its right from physical x = 1920, whose
        // logical frame (960..2880) overlaps the primary's (0..1920).
        let monitors = [
            monitor(1.0, 0.0, 0.0, 1920.0, 1080.0),
            monitor(2.0, 1920.0, 0.0, 3840.0, 2160.0),
        ];
        // Inside the overlap the measuring window's display wins: a palette at physical
        // x = 2400 on the 200% display reports logical 1200 and must stay there...
        assert_eq!(
            physical_point_for_global(&monitors, 1200.0, 100.0, 2.0),
            (2400.0, 200.0)
        );
        // ...while a window on the primary at logical 1200 stays on the primary.
        assert_eq!(
            physical_point_for_global(&monitors, 1200.0, 100.0, 1.0),
            (1200.0, 100.0)
        );
        // Outside the overlap only one monitor contains the point, whatever the measuring scale.
        assert_eq!(
            physical_point_for_global(&monitors, 500.0, 100.0, 2.0),
            (500.0, 100.0)
        );
        assert_eq!(
            physical_point_for_global(&monitors, 2400.0, 100.0, 1.0),
            (4800.0, 200.0)
        );
        // Off every monitor: the measuring scale.
        assert_eq!(
            physical_point_for_global(&monitors, -50.0, -50.0, 1.5),
            (-75.0, -75.0)
        );
    }

    #[test]
    fn mixed_dpi_move_off_every_monitor_uses_the_measuring_scale() {
        let monitors = [
            monitor(1.0, 0.0, 0.0, 1920.0, 1080.0),
            monitor(1.5, 1920.0, 0.0, 2880.0, 1620.0),
        ];
        assert_eq!(
            physical_point_for_global(&monitors, -50.0, -50.0, 1.5),
            (-75.0, -75.0)
        );
        // A measuring scale that is not finite and positive counts as 1.
        assert_eq!(
            physical_point_for_global(&monitors, -50.0, -50.0, 0.0),
            (-50.0, -50.0)
        );
        assert_eq!(
            physical_point_for_global(&monitors, -50.0, -50.0, f64::NAN),
            (-50.0, -50.0)
        );
    }
}
