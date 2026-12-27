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
//!
//! One rule decides what may still show a chat window: whatever is pending for it (its first
//! reveal, a deferred open, a suspension restore) belongs to the latest request for its label
//! ([`Requests`]). Every open, every hide from the document, every native close and every document
//! load is a new request, so a window the document hid never comes back by itself.

use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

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

/// How long after its open was asked for a first reveal may still take the keyboard. A later
/// reveal (a slow page, the fallback) shows the window without focus.
pub(super) const FIRST_REVEAL_FOCUS_LIMIT: Duration = Duration::from_secs(2);

/// The latest open of a chat window, kept while it is still the latest request for its label.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Open {
    pub(super) id: u64,
    /// Whether this open may take the keyboard. False until the open is carried out without a
    /// deferral ([`Requests::take_over`]), so a deferred open never takes it; an open that keeps the
    /// wish of an earlier open already carried out starts with that one's (see [`Requests::open`]).
    pub(super) focus: bool,
    /// When the keyboard was asked for, for [`FIRST_REVEAL_FOCUS_LIMIT`]: by this open, or by the
    /// earlier open whose wish it keeps (see `wants_focus`). Without a wish, when this open was
    /// asked for (the command).
    pub(super) asked_at: Instant,
    /// This open asked for the keyboard, or it keeps the wish of the open it superseded: an open
    /// without focus (the plugin's opener calling `overlays.open` right after the icon's click)
    /// must not take the keyboard away from the icon's open while that is still valid. A hide, a
    /// native close or a document load in between removes the earlier open, and its wish with it.
    pub(super) wants_focus: bool,
}

/// The latest request for each chat window label. An open records an [`Open`] with a new id; a hide
/// from the document, a native close or a document load removes it. A pending first reveal, a
/// deferred open or a suspension restore acts only while its open is still the latest, so anything
/// a later request superseded does nothing.
pub(super) struct Requests {
    next: u64,
    latest: BTreeMap<String, Open>,
}

impl Requests {
    pub(super) const fn new() -> Self {
        Self {
            next: 0,
            latest: BTreeMap::new(),
        }
    }

    /// An open was asked for, with `focus` or without: it is now the latest request for `label`.
    /// An open without focus keeps the wish of the open it supersedes, if that one had one. A wish
    /// that the superseded open had already carried out (its `focus`) stays carried out until this
    /// open's own `take_over`, so a first reveal that fires in between still takes the keyboard.
    /// Returns its id.
    pub(super) fn open(&mut self, label: &str, now: Instant, focus: bool) -> u64 {
        self.next += 1;
        let earlier = self
            .latest
            .get(label)
            .filter(|open| open.wants_focus)
            .map(|open| (open.asked_at, open.focus));
        let (wants_focus, asked_at, carried) = match earlier {
            Some((_, carried)) if focus => (true, now, carried),
            None if focus => (true, now, false),
            Some((asked_at, carried)) => (true, asked_at, carried),
            None => (false, now, false),
        };
        let open = Open {
            id: self.next,
            focus: carried,
            asked_at,
            wants_focus,
        };
        self.latest.insert(label.to_owned(), open);
        open.id
    }

    /// A hide from the document or a native close: no open is pending for `label` any more.
    pub(super) fn cancel(&mut self, label: &str) {
        self.latest.remove(label);
    }

    /// A document load: no open is pending for any label. Returns the labels that had one.
    pub(super) fn cancel_all(&mut self) -> Vec<String> {
        std::mem::take(&mut self.latest).into_keys().collect()
    }

    pub(super) fn latest(&self, label: &str) -> Option<Open> {
        self.latest.get(label).copied()
    }

    /// The open `id` is being carried out (built, reopened or resumed). Whether it is still the
    /// latest request for `label`; if it is, it now asks for the keyboard when it wants it (its own
    /// wish or the one it kept) and is not `deferred`. A deferred open drops the wish. A first
    /// reveal still pending for the window reads the latest open when it fires, so this also hands
    /// that reveal over.
    pub(super) fn take_over(&mut self, label: &str, id: u64, deferred: bool) -> bool {
        match self.latest.get_mut(label) {
            Some(open) if open.id == id => {
                open.wants_focus &= !deferred;
                open.focus = open.wants_focus;
                true
            }
            _ => false,
        }
    }
}

static REQUESTS: Mutex<Requests> = Mutex::new(Requests::new());

fn requests() -> MutexGuard<'static, Requests> {
    REQUESTS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The command: a new open for `label`, the latest request for it from now on. Returns its id.
fn new_open(label: &str, focus: bool) -> u64 {
    requests().open(label, Instant::now(), focus)
}

/// Whether the open `request` is still the latest for its window; if so it now asks for the focus
/// it asked for at the command (or kept from the open it superseded), or none when it was deferred
/// (`restoring`).
pub(super) fn take_over(request: &super::OpenPluginPanelRequest, restoring: bool) -> bool {
    requests().take_over(
        &super::plugin_panel_window_label(&request.panel_id),
        request.overlay_request,
        restoring,
    )
}

/// A hide from the document or a native close of the chat window `label`: a new request, so
/// nothing pending for it (first reveal, deferred open, suspension restore) shows it again.
pub(super) fn forget(label: &str) {
    requests().cancel(label);
    super::UTILITY_SUSPENSION
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .closed(label);
}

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

/// Whether an open asks for the keyboard at all. The icon's click (in the document window) does when
/// it asked. A plugin's `overlays.open({ focus: true })` does only while the document window or this
/// chat window is the focused window (`window_focused`, read only then): never from a dialog,
/// Preferences, a palette or another program, as the first reveal (`first_reveal_takes_keyboard`).
pub(super) fn open_asks_for_keyboard(
    focus: bool,
    from_plugin: bool,
    window_focused: impl FnOnce() -> bool,
) -> bool {
    focus && (!from_plugin || window_focused())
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
    /// Quitting, or no open is the latest request any more (hidden by the document, closed, or the
    /// document page loaded): the window stays hidden.
    Skip,
    /// A native prompt or number box is up, or a restore is waiting for the document window: the
    /// suspension shows it, without focus, when that ends.
    Defer(Open),
    /// Shown now, for this open.
    Reveal(Open),
}

/// `latest` is the latest open for the window, if any. `prompt` is a native prompt or number box
/// being up; `restoring` a suspension still restoring; `owner_ready` the document window shown,
/// not minimized and (macOS) ChemDraft active, which is what a restore waits for. A suspension that
/// is only restoring while the owner is ready is the restore pass that built this window: it shows
/// it now rather than enrolling it in a pass that has already run.
pub(super) fn first_reveal(
    quitting: bool,
    latest: Option<Open>,
    prompt: bool,
    restoring: bool,
    owner_ready: bool,
) -> FirstReveal {
    match latest {
        _ if quitting => FirstReveal::Skip,
        None => FirstReveal::Skip,
        Some(open) if prompt || (restoring && !owner_ready) => FirstReveal::Defer(open),
        Some(open) => FirstReveal::Reveal(open),
    }
}

/// Whether a first reveal takes the keyboard: its open asked for it (and was not deferred),
/// ChemDraft is the active application, the document window is the focused window now (not the
/// drawing's dialog or another ChemDraft window the user moved to), and at most
/// [`FIRST_REVEAL_FOCUS_LIMIT`] has passed since the open was asked for.
pub(super) fn first_reveal_takes_keyboard(
    open: Open,
    app_active: bool,
    document_focused: bool,
    now: Instant,
) -> bool {
    takes_keyboard(open.focus, app_active)
        && document_focused
        && now.saturating_duration_since(open.asked_at) <= FIRST_REVEAL_FOCUS_LIMIT
}

/// The first reveal's decision, and its deferral to the suspension when a prompt is up. REQUESTS and then
/// UTILITY_SUSPENSION (the order `forget` takes them in) are held over both, so a hide from the document
/// either comes first (the decision is Skip) or after the deferral (and `forget` removes it): never between
/// the two, where it would be lost. Nothing here calls into the window system.
pub(super) fn decide_first_reveal(
    requests: &Mutex<Requests>,
    suspension: &Mutex<super::utility_suspension::UtilitySuspension>,
    label: &str,
    quitting: bool,
    owner_ready: bool,
    mut request: super::OpenPluginPanelRequest,
) -> FirstReveal {
    let requests = requests.lock().unwrap_or_else(PoisonError::into_inner);
    let mut state = suspension.lock().unwrap_or_else(PoisonError::into_inner);
    let decision = first_reveal(
        quitting,
        requests.latest(label),
        state.prompt_active(),
        state.active(),
        owner_ready,
    );
    if let FirstReveal::Defer(open) = decision {
        // The suspension's resume reveals it (Reopen::Restore), never with focus.
        request.overlay_request = open.id;
        request._focus = false;
        state.defer_panel(label.to_owned(), request);
    }
    decision
}

/// Whether the suspension's restore pass leaves `label` alone for its first reveal: a chat window that still
/// waits for its first paint. An open that came during a native prompt enrols an existing window in the
/// restore, which would otherwise show it before its page has painted, blank. The first reveal shows it, for
/// the latest open.
pub(super) fn restore_leaves_to_first_reveal(label: &str, waiting_for_first_paint: bool) -> bool {
    waiting_for_first_paint && super::is_plugin_overlay_window_label(label)
}

/// What an open does for a chat window that already exists.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Reopen {
    /// A later request superseded this open, or the window still waits for its first paint (that
    /// reveal shows it, for the latest open): nothing now.
    Nothing,
    /// A deferred open resumed after a suspension: shown through the suspension's restore.
    Restore,
    /// Shown now.
    Reveal,
}

pub(super) fn reopen_action(
    latest: bool,
    waiting_for_first_paint: bool,
    restoring: bool,
) -> Reopen {
    if !latest || waiting_for_first_paint {
        Reopen::Nothing
    } else if restoring {
        Reopen::Restore
    } else {
        Reopen::Reveal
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

/// The document page is loading: chat windows belong to the page that opened them, so hide them.
/// A new request for every label, so no pending first reveal, deferred open or suspension restore
/// shows one again. The reloaded page opens them again when the user asks.
pub(super) fn hide_all_for_document_load<R: Runtime>(app: &tauri::AppHandle<R>) {
    let mut labels = requests().cancel_all();
    let windows: Vec<_> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| super::is_plugin_overlay_window_label(label))
        .collect();
    labels.extend(windows.iter().map(|(label, _)| label.clone()));
    {
        let mut state = super::UTILITY_SUSPENSION
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        for label in &labels {
            state.closed(label);
        }
    }
    for (label, window) in windows {
        if let Err(error) = window.hide() {
            eprintln!("Could not hide ChemDraft overlay window {label}: {error}");
        }
    }
}

/// Whether the document window is shown, not minimized and (macOS) ChemDraft active: what a
/// suspension restore waits for (`restore_utility_in_document_group`).
fn owner_ready<R: Runtime>(app: &tauri::AppHandle<R>) -> bool {
    app.get_webview_window(super::MAIN_WINDOW_LABEL)
        .is_some_and(|main| {
            main.is_visible().unwrap_or(false) && !main.is_minimized().unwrap_or(true)
        })
        && (!cfg!(target_os = "macos") || super::foreground_belongs_to_app())
}

fn document_focused<R: Runtime>(app: &tauri::AppHandle<R>) -> bool {
    window_focused(app, super::MAIN_WINDOW_LABEL)
}

fn window_focused<R: Runtime>(app: &tauri::AppHandle<R>, label: &str) -> bool {
    app.get_webview_window(label)
        .is_some_and(|window| window.is_focused().unwrap_or(false))
}

/// Main thread, once a new window is set up, deferred or not: reveal it after its page's first
/// paint, or after [`FIRST_PAINT_FALLBACK`] if that never comes, for the latest open of its label
/// at that moment (an open that came meanwhile takes the reveal over, with its own focus).
pub(super) fn arm_first_reveal<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    request: super::OpenPluginPanelRequest,
) {
    super::first_paint::arm_first_paint_reveal_with(
        window,
        FIRST_PAINT_FALLBACK,
        move |window| {
            let app = window.app_handle();
            // Read before any lock is taken: no call into the window system while one is held.
            let owner_ready = owner_ready(app);
            match decide_first_reveal(
                &REQUESTS,
                &super::UTILITY_SUSPENSION,
                window.label(),
                super::quit_in_progress(),
                owner_ready,
                request,
            ) {
                FirstReveal::Skip | FirstReveal::Defer(_) => Ok(()),
                FirstReveal::Reveal(open) => {
                    let keyboard = first_reveal_takes_keyboard(
                        open,
                        super::foreground_belongs_to_app(),
                        document_focused(app),
                        Instant::now(),
                    );
                    reveal(window, keyboard)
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

/// Main thread. An open (or a resumed deferred open) for a chat window that already exists. A
/// superseded open does nothing; a window still waiting for its first paint is left to that reveal,
/// which this open has taken over, so it never shows blank; reopening a painted window is immediate.
pub(super) fn reopen<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    request: &super::OpenPluginPanelRequest,
    restoring: bool,
) -> Result<(), String> {
    match reopen_action(
        take_over(request, restoring),
        super::first_paint::waiting_for(window.label()),
        restoring,
    ) {
        Reopen::Nothing => Ok(()),
        Reopen::Restore => super::restore_utility_in_document_group(window),
        Reopen::Reveal => {
            // Read and recover the frame just before revealing it. A separate placement task could
            // apply old coordinates after another reveal or move.
            super::recover_hidden_plugin_panel_frame(window, Some(request))?;
            reveal(window, request._focus)
        }
    }
}

/// Main thread. Show the chat window above the document's other floating windows, and make it key
/// only when `focus` was asked for and ChemDraft is the active application. A window minimized
/// anyway (it is built without a minimize or maximize capability) is restored first, without
/// activation.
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
    if window.is_minimized().unwrap_or(false) {
        unminimize_without_activation(window)?;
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

/// Main thread. Windows: `SW_SHOWNOACTIVATE` restores a minimized window to its last frame without
/// activating it (Tao's `unminimize` is `SW_RESTORE`, which activates). Elsewhere Tao's
/// `unminimize` (macOS `deminiaturize:`, GTK `deiconify`); the chat window has no minimize
/// capability there either, so this only meets a window minimized by other means.
fn unminimize_without_activation<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
        let hwnd = window.hwnd().map_err(|error| error.to_string())?.0;
        // The return value is the previous visibility, not success.
        unsafe { ShowWindow(hwnd, SW_SHOWNOACTIVATE) };
        Ok(())
    }
    #[cfg(not(windows))]
    {
        window.unminimize().map_err(|error| error.to_string())
    }
}

/// Opens (or reveals) the native window of a plugin's open canvas overlay and returns its label.
/// Only the document window may call it. `focus` asks for the keyboard; it is granted only while
/// ChemDraft is the active application. `from_plugin` marks the plugin's own `overlays.open`, which
/// may ask for it only while the document window or this chat window is focused
/// ([`open_asks_for_keyboard`]); the icon's click is not. Hide it with `hide_plugin_panel_from_main`; its native close
/// hides it and sends `chemdraft://plugin-panel-window-closed` with the label to the document.
#[tauri::command]
pub(super) async fn open_plugin_overlay_window(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    plugin_id: String,
    overlay_id: String,
    title: String,
    focus: bool,
    from_plugin: bool,
) -> Result<String, String> {
    authorize_open(window.label())?;
    let id = window_id(&plugin_id, &overlay_id)?;
    let title = window_title(&title)?;
    let label = super::plugin_panel_window_label(&id);
    let focus = open_asks_for_keyboard(focus, from_plugin, || {
        document_focused(&app) || window_focused(&app, &label)
    });
    // The latest request for this label from now on, counted from when it was asked for.
    let request_id = new_open(&label, focus);
    if focus {
        // Linux X11: the user time of the click that asked, before a cold build lets later input
        // through; the reveal asks for the keyboard with it (dialog_focus_linux.rs).
        super::utility_window::record_opening_user_time(&app, &label)?;
    }
    let request = super::OpenPluginPanelRequest::overlay(id, title, focus, request_id);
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

    fn overlay_request(label: &str, id: u64) -> crate::OpenPluginPanelRequest {
        let window_id = label.strip_prefix("plugin-panel-").unwrap().to_owned();
        crate::OpenPluginPanelRequest::overlay(window_id, "Chat".into(), true, id)
    }

    #[test]
    fn a_first_reveal_deferred_by_a_prompt_is_cancelled_by_a_later_hide() {
        let label = window_label("a", "chat").unwrap();
        let requests = Mutex::new(Requests::new());
        let suspension = Mutex::new(crate::utility_suspension::UtilitySuspension::default());
        suspension.lock().unwrap().begin([], None);
        let id = requests.lock().unwrap().open(&label, Instant::now(), true);
        let decision = decide_first_reveal(
            &requests,
            &suspension,
            &label,
            false,
            true,
            overlay_request(&label, id),
        );
        assert!(matches!(decision, FirstReveal::Defer(open) if open.id == id));
        assert!(suspension.lock().unwrap().has_deferred_panel(&label));
        // The hide (`forget`): REQUESTS, then the suspension.
        requests.lock().unwrap().cancel(&label);
        suspension.lock().unwrap().closed(&label);
        assert!(!suspension.lock().unwrap().has_deferred_panel(&label));
        // A hide that came first leaves nothing to defer.
        let decision = decide_first_reveal(
            &requests,
            &suspension,
            &label,
            false,
            true,
            overlay_request(&label, id),
        );
        assert_eq!(decision, FirstReveal::Skip);
        assert!(!suspension.lock().unwrap().has_deferred_panel(&label));
    }

    #[test]
    fn a_hide_cannot_fall_between_the_first_reveal_decision_and_its_deferral() {
        let label = window_label("a", "chat").unwrap();
        let requests = std::sync::Arc::new(Mutex::new(Requests::new()));
        let suspension = std::sync::Arc::new(Mutex::new(
            crate::utility_suspension::UtilitySuspension::default(),
        ));
        suspension.lock().unwrap().begin([], None);
        let id = requests.lock().unwrap().open(&label, Instant::now(), true);
        // The decision holds REQUESTS until it has deferred: a hide waiting for REQUESTS comes after the
        // deferral and removes it.
        let held = suspension.lock().unwrap();
        let reveal = {
            let (requests, suspension, label) =
                (requests.clone(), suspension.clone(), label.clone());
            std::thread::spawn(move || {
                decide_first_reveal(
                    &requests,
                    &suspension,
                    &label,
                    false,
                    true,
                    overlay_request(&label, id),
                )
            })
        };
        // Fails rather than hangs: a decision that never takes REQUESTS, or releases it before the
        // suspension's lock is free (where it would wait with REQUESTS released), is reported.
        let deadline = Instant::now() + Duration::from_secs(10);
        while requests.try_lock().is_ok() {
            if Instant::now() > deadline {
                drop(held);
                let _ = reveal.join();
                panic!("the first reveal's decision never held REQUESTS while it waited");
            }
            std::thread::yield_now();
        }
        std::thread::sleep(Duration::from_millis(50));
        let released_early = requests.try_lock().is_ok();
        drop(held);
        assert!(
            !released_early,
            "the decision released REQUESTS before it had deferred"
        );
        let decision = reveal.join().unwrap();
        requests.lock().unwrap().cancel(&label);
        suspension.lock().unwrap().closed(&label);
        assert!(matches!(decision, FirstReveal::Defer(_)));
        assert!(!suspension.lock().unwrap().has_deferred_panel(&label));
    }

    #[test]
    fn the_restore_pass_leaves_a_chat_window_waiting_for_its_first_paint_to_that_reveal() {
        let chat = window_label("a", "chat").unwrap();
        let panel = plugin_panel_window_label("v1x61x62");
        assert!(restore_leaves_to_first_reveal(&chat, true));
        assert!(!restore_leaves_to_first_reveal(&chat, false));
        assert!(!restore_leaves_to_first_reveal(&panel, true));
        assert!(!restore_leaves_to_first_reveal("toolset-core-main", true));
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

    const CHAT: &str = "plugin-panel-v1o61x62";

    fn chat_request(id: u64, focus: bool) -> crate::OpenPluginPanelRequest {
        crate::OpenPluginPanelRequest::overlay("v1o61x62".into(), "Chat".into(), focus, id)
    }

    /// The first reveal as `arm_first_reveal` decides it, with the document window ready.
    fn fires(
        requests: &Requests,
        state: &crate::utility_suspension::UtilitySuspension,
    ) -> FirstReveal {
        first_reveal(
            false,
            requests.latest(CHAT),
            state.prompt_active(),
            state.active(),
            true,
        )
    }

    #[test]
    fn the_first_reveal_waits_for_prompts_and_never_follows_a_quit() {
        let open = Open {
            id: 1,
            focus: true,
            asked_at: Instant::now(),
            wants_focus: true,
        };
        let some = Some(open);
        assert_eq!(
            first_reveal(false, some, false, false, true),
            FirstReveal::Reveal(open)
        );
        assert_eq!(
            first_reveal(false, some, true, true, true),
            FirstReveal::Defer(open)
        );
        // Only restoring, with the owner not ready yet: the restore's retry shows it.
        assert_eq!(
            first_reveal(false, some, false, true, false),
            FirstReveal::Defer(open)
        );
        // Only restoring with the owner ready: the pass that built it; shown now (a deferral here
        // would join a pass that already ran and leave the window hidden).
        assert_eq!(
            first_reveal(false, some, false, true, true),
            FirstReveal::Reveal(open)
        );
        // No open is the latest request: hidden by the document, closed, or a document load.
        for (prompt, restoring) in [(false, false), (true, true), (false, true)] {
            assert_eq!(
                first_reveal(false, None, prompt, restoring, true),
                FirstReveal::Skip
            );
        }
        assert_eq!(
            first_reveal(true, some, false, false, true),
            FirstReveal::Skip
        );
        assert_eq!(
            first_reveal(true, some, true, true, true),
            FirstReveal::Skip
        );
    }

    #[test]
    fn a_hide_during_the_first_paint_wait_keeps_the_window_hidden() {
        let mut requests = Requests::new();
        let state = crate::utility_suspension::UtilitySuspension::default();
        let id = requests.open(CHAT, Instant::now(), true);
        assert!(requests.take_over(CHAT, id, false));
        assert!(matches!(fires(&requests, &state), FirstReveal::Reveal(_)));
        // The document hides it (or it is closed) before the page paints.
        requests.cancel(CHAT);
        assert_eq!(fires(&requests, &state), FirstReveal::Skip);
        // The open being built when the hide came builds nothing.
        assert!(!requests.take_over(CHAT, id, false));
        // A later open owns the window again.
        let again = requests.open(CHAT, Instant::now(), true);
        assert!(again > id);
        assert!(matches!(fires(&requests, &state), FirstReveal::Reveal(open) if open.id == again));
    }

    #[test]
    fn a_hide_while_suspended_cancels_the_deferred_open_and_the_restore() {
        let mut requests = Requests::new();
        let suspension =
            std::sync::Mutex::new(crate::utility_suspension::UtilitySuspension::default());
        suspension.lock().unwrap().begin([], None);
        // An open during a prompt is deferred; a shown chat window the prompt hid awaits restore.
        let id = requests.open(CHAT, Instant::now(), true);
        crate::dispatch_plugin_panel_open(&suspension, chat_request(id, true), false, |_| {
            panic!("a deferred open builds nothing during the prompt")
        })
        .unwrap();
        assert!(suspension.lock().unwrap().has_deferred_panel(CHAT));
        // The first reveal of a window still painting defers too.
        assert!(matches!(
            fires(&requests, &suspension.lock().unwrap()),
            FirstReveal::Defer(_)
        ));
        // The document hides it: `forget`, which is these two.
        requests.cancel(CHAT);
        suspension.lock().unwrap().closed(CHAT);
        assert!(!suspension.lock().unwrap().needs_restore(CHAT));
        assert_eq!(
            fires(&requests, &suspension.lock().unwrap()),
            FirstReveal::Skip
        );
        suspension.lock().unwrap().release(false);
        crate::resume_deferred_plugin_panels(
            &suspension,
            || false,
            |_| panic!("a hidden chat window is never built or restored after the prompt"),
        )
        .unwrap();
        // Even a deferred request that outlived the hide is stale at the build.
        assert!(!requests.take_over(CHAT, id, true));
        assert_eq!(reopen_action(false, false, true), Reopen::Nothing);
        assert!(!suspension.lock().unwrap().active());
    }

    #[test]
    fn a_chat_open_is_held_while_the_windows_are_hidden_and_built_at_once_after_the_restore() {
        let mut requests = Requests::new();
        let suspension =
            std::sync::Mutex::new(crate::utility_suspension::UtilitySuspension::default());
        suspension.lock().unwrap().begin([], None);
        // Asked for while the windows are hidden: held back, never built.
        let held = requests.open(CHAT, Instant::now(), true);
        crate::dispatch_plugin_panel_open(&suspension, chat_request(held, true), false, |_| {
            panic!("a chat open asked for while the windows are hidden builds nothing")
        })
        .unwrap();
        assert!(suspension.lock().unwrap().has_deferred_panel(CHAT));
        // Released, but the restore is not finished: still held back.
        suspension.lock().unwrap().release(false);
        let waiting = requests.open(CHAT, Instant::now(), true);
        crate::dispatch_plugin_panel_open(&suspension, chat_request(waiting, true), false, |_| {
            panic!("a chat open asked for before the restore finished builds nothing")
        })
        .unwrap();
        // The restore finishes by building what was held (the latest of the two, without the keyboard).
        suspension.lock().unwrap().start_restore();
        let mut resumed = 0;
        crate::resume_deferred_plugin_panels(
            &suspension,
            || false,
            |request| {
                assert_eq!(request.overlay_request, waiting);
                assert!(!request._focus, "a resumed open never takes the keyboard");
                resumed += 1;
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(resumed, 0, "the restore transaction is still running");
        suspension.lock().unwrap().finish_restore();
        crate::resume_deferred_plugin_panels(
            &suspension,
            || false,
            |request| {
                assert_eq!(request.overlay_request, waiting);
                assert!(!request._focus, "a resumed open never takes the keyboard");
                resumed += 1;
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(resumed, 1);
        assert!(!suspension.lock().unwrap().active());
        // The same open asked for after the restore is built at once, with its wish kept.
        let id = requests.open(CHAT, Instant::now(), true);
        let mut builds = 0;
        crate::dispatch_plugin_panel_open(&suspension, chat_request(id, true), false, |request| {
            assert_eq!(request.overlay_request, id);
            assert!(request._focus, "the open still asks for the keyboard");
            builds += 1;
            Ok(())
        })
        .unwrap();
        assert_eq!(builds, 1);
        assert!(requests.take_over(CHAT, id, false));
        let open = requests.latest(CHAT).unwrap();
        assert!(open.wants_focus && open.focus);
    }

    #[test]
    fn a_deferred_first_open_waits_for_its_first_paint_and_shows_without_focus() {
        let mut requests = Requests::new();
        let mut state = crate::utility_suspension::UtilitySuspension::default();
        let id = requests.open(CHAT, Instant::now(), true);
        // Until the open is carried out without a deferral it never takes the keyboard.
        assert!(!requests.latest(CHAT).unwrap().focus);
        // Resumed after the prompt (`restoring`): still the latest, asks for no focus, and keeps no
        // wish for a later open to inherit.
        assert!(requests.take_over(CHAT, id, true));
        assert!(!requests.latest(CHAT).unwrap().wants_focus);
        // A resumed window still waiting for its first paint is left to that reveal.
        assert_eq!(reopen_action(true, true, true), Reopen::Nothing);
        assert_eq!(reopen_action(true, false, true), Reopen::Restore);
        // The page paints while the resume pass is still restoring: shown now, without focus.
        state.begin([], None);
        state.release(false);
        assert!(state.active() && !state.prompt_active());
        let FirstReveal::Reveal(open) = fires(&requests, &state) else {
            panic!("shown by the pass that built it");
        };
        assert!(!first_reveal_takes_keyboard(
            open,
            true,
            true,
            open.asked_at
        ));
    }

    #[test]
    fn an_open_after_a_reload_takes_the_pending_first_reveal_over() {
        let mut requests = Requests::new();
        let state = crate::utility_suspension::UtilitySuspension::default();
        let before = Instant::now();
        let old = requests.open(CHAT, before, true);
        assert!(requests.take_over(CHAT, old, false));
        // The document page reloads while the window waits for its first paint.
        assert_eq!(requests.cancel_all(), vec![CHAT.to_owned()]);
        assert_eq!(fires(&requests, &state), FirstReveal::Skip);
        // The reloaded page opens it again, with focus, before the old reveal fires.
        let asked = before + Duration::from_millis(300);
        let new = requests.open(CHAT, asked, true);
        // The open finds the window waiting and leaves it to the pending reveal, having taken it
        // over with its own focus...
        assert!(requests.take_over(CHAT, new, false));
        assert_eq!(reopen_action(true, true, false), Reopen::Nothing);
        // ...which then shows it for the new open, timed from when that open was asked for.
        assert_eq!(
            fires(&requests, &state),
            FirstReveal::Reveal(Open {
                id: new,
                focus: true,
                asked_at: asked,
                wants_focus: true,
            })
        );
        // The open asked for before the reload does nothing any more.
        assert!(!requests.take_over(CHAT, old, false));
    }

    #[test]
    fn an_open_without_focus_keeps_the_keyboard_wish_of_a_still_valid_earlier_open() {
        let mut requests = Requests::new();
        let state = crate::utility_suspension::UtilitySuspension::default();
        let clicked = Instant::now();
        // The icon's click asks for the keyboard; its opener command calls `overlays.open` without
        // focus before the first open is carried out, so that one builds nothing...
        let icon = requests.open(CHAT, clicked, true);
        let opener = requests.open(CHAT, clicked + Duration::from_millis(80), false);
        assert!(!requests.take_over(CHAT, icon, false));
        // ...and the second, which takes the pending first reveal over, keeps the icon's wish,
        // timed from the click.
        assert!(requests.take_over(CHAT, opener, false));
        let FirstReveal::Reveal(open) = fires(&requests, &state) else {
            panic!("the window is shown");
        };
        assert_eq!(open.id, opener);
        assert!(open.focus && open.asked_at == clicked);
        assert!(first_reveal_takes_keyboard(
            open,
            true,
            true,
            clicked + Duration::from_millis(900)
        ));
        // A third open without focus still keeps it.
        let third = requests.open(CHAT, clicked + Duration::from_millis(200), false);
        assert!(requests.take_over(CHAT, third, false));
        assert!(requests.latest(CHAT).unwrap().focus);
    }

    #[test]
    fn a_first_reveal_between_a_second_open_and_its_take_over_keeps_the_keyboard() {
        let mut requests = Requests::new();
        let state = crate::utility_suspension::UtilitySuspension::default();
        let clicked = Instant::now();
        // The icon's open is carried out with focus while the page is still painting...
        let icon = requests.open(CHAT, clicked, true);
        assert!(requests.take_over(CHAT, icon, false));
        // ...then the plugin's opener opens it again without focus, and the first paint arrives
        // before that second open's take_over: the reveal still takes the keyboard.
        let opener = requests.open(CHAT, clicked + Duration::from_millis(80), false);
        let FirstReveal::Reveal(open) = fires(&requests, &state) else {
            panic!("the window is shown");
        };
        assert_eq!(open.id, opener);
        assert!(open.focus && open.asked_at == clicked);
        assert!(first_reveal_takes_keyboard(
            open,
            true,
            true,
            clicked + Duration::from_millis(300)
        ));
        // A second open with focus of its own keeps the carried focus too, timed from itself.
        let again = requests.open(CHAT, clicked + Duration::from_millis(120), true);
        let latest = requests.latest(CHAT).unwrap();
        assert!(latest.id == again && latest.focus);
        // Deferred after all: no keyboard, and no wish handed on.
        assert!(requests.take_over(CHAT, again, true));
        assert!(!requests.latest(CHAT).unwrap().focus);
        // An open that superseded an open which was never carried out takes nothing early.
        let mut fresh = Requests::new();
        fresh.open(CHAT, clicked, true);
        fresh.open(CHAT, clicked, false);
        assert!(!fresh.latest(CHAT).unwrap().focus);
    }

    #[test]
    fn a_hide_or_a_deferral_between_two_opens_drops_the_keyboard_wish() {
        let mut requests = Requests::new();
        let now = Instant::now();
        requests.open(CHAT, now, true);
        // The document hid it (or it was closed, or the page loaded): the wish went with it.
        requests.cancel(CHAT);
        let later = requests.open(CHAT, now, false);
        assert!(requests.take_over(CHAT, later, false));
        assert!(!requests.latest(CHAT).unwrap().focus);
        requests.open(CHAT, now, true);
        assert_eq!(requests.cancel_all(), vec![CHAT.to_owned()]);
        let after_load = requests.open(CHAT, now, false);
        assert!(requests.take_over(CHAT, after_load, false));
        assert!(!requests.latest(CHAT).unwrap().focus);
        // A deferred open never takes the keyboard, nor hands a wish on.
        let deferred = requests.open(CHAT, now, true);
        assert!(requests.take_over(CHAT, deferred, true));
        let next = requests.open(CHAT, now, false);
        assert!(requests.take_over(CHAT, next, false));
        assert!(!requests.latest(CHAT).unwrap().focus);
    }

    #[test]
    fn a_plugin_open_asks_for_the_keyboard_only_from_the_document_or_its_own_chat_window() {
        // The icon's click: as asked, without looking at which window is focused.
        assert!(open_asks_for_keyboard(true, false, || panic!(
            "the icon's click reads no focus"
        )));
        assert!(!open_asks_for_keyboard(false, false, || true));
        // The plugin's open: only while the document window or this chat window is focused, never
        // from a dialog, Preferences, a palette or another program.
        assert!(open_asks_for_keyboard(true, true, || true));
        assert!(!open_asks_for_keyboard(true, true, || false));
        assert!(!open_asks_for_keyboard(false, true, || panic!(
            "an open without focus reads no focus"
        )));
    }

    #[test]
    fn a_late_first_reveal_never_takes_the_keyboard_from_the_drawing_or_a_dialog() {
        let asked_at = Instant::now();
        let open = Open {
            id: 1,
            focus: true,
            asked_at,
            wants_focus: true,
        };
        let soon = asked_at + Duration::from_millis(400);
        // The document window is focused, ChemDraft active, within 2 s: the keyboard moves.
        assert!(first_reveal_takes_keyboard(open, true, true, soon));
        assert!(first_reveal_takes_keyboard(
            open,
            true,
            true,
            asked_at + FIRST_REVEAL_FOCUS_LIMIT
        ));
        // The user moved to another ChemDraft window (a dialog, a palette's field): shown only.
        assert!(!first_reveal_takes_keyboard(open, true, false, soon));
        // After 2 s (a slow page, the fallback): shown only.
        assert!(!first_reveal_takes_keyboard(
            open,
            true,
            true,
            asked_at + FIRST_REVEAL_FOCUS_LIMIT + Duration::from_millis(1)
        ));
        assert!(!first_reveal_takes_keyboard(
            open,
            true,
            true,
            asked_at + FIRST_PAINT_FALLBACK
        ));
        // Another program in front, or no focus asked for: shown only.
        assert!(!first_reveal_takes_keyboard(open, false, true, soon));
        let unfocused = Open {
            focus: false,
            ..open
        };
        assert!(!first_reveal_takes_keyboard(unfocused, true, true, soon));
        // Reopening a painted window stays immediate, with the focus asked for.
        assert_eq!(reopen_action(true, false, false), Reopen::Reveal);
    }

    fn body<'a>(source: &'a str, signature: &str) -> &'a str {
        source
            .split(signature)
            .nth(1)
            .unwrap_or_else(|| panic!("{signature}"))
            .split("\n}\n")
            .next()
            .unwrap()
    }

    fn before(code: &str, first: &str, second: &str) -> bool {
        match (code.find(first), code.find(second)) {
            (Some(a), Some(b)) => a < b,
            _ => panic!("{first:?} or {second:?} missing"),
        }
    }

    #[test]
    fn the_real_paths_go_through_the_latest_request() {
        let source = include_str!("plugin_overlay_window.rs");
        let command = body(source, "pub(super) async fn open_plugin_overlay_window(");
        // The request is made when the open is asked for, before waiting for the creation lock.
        assert!(before(
            command,
            "new_open(&label, focus)",
            "lock_window_creation()"
        ));
        assert!(command.contains("OpenPluginPanelRequest::overlay(id, title, focus, request_id)"));
        // A plugin's open asks for the keyboard only from the document or its own window.
        assert!(before(
            command,
            "open_asks_for_keyboard(focus, from_plugin,",
            "new_open(&label, focus)"
        ));
        let armed = body(source, "pub(super) fn arm_first_reveal<");
        // The window system is asked before the locks are taken.
        assert!(before(armed, "owner_ready(app)", "decide_first_reveal("));
        assert!(armed.contains("&REQUESTS,") && armed.contains("&super::UTILITY_SUSPENSION,"));
        assert!(armed.contains("first_reveal_takes_keyboard("));
        assert!(armed.contains("document_focused(app)"));
        assert!(!armed.contains("reveal(window, open.focus)"));
        let decide = body(source, "pub(super) fn decide_first_reveal(");
        // REQUESTS, then the suspension, both held over the decision and the deferral.
        assert!(before(decide, "requests.lock()", "suspension.lock()"));
        assert!(decide.contains("requests.latest(label)"));
        assert!(decide.contains("state.prompt_active()"));
        assert!(before(
            decide,
            "request._focus = false;",
            "state.defer_panel("
        ));
        assert!(!decide.contains("drop("));
        // The restore pass leaves a chat window waiting for its first paint to that reveal.
        let lib = include_str!("lib.rs");
        let restore = body(lib, "fn restore_utility_labels<");
        assert!(before(
            restore,
            "plugin_overlay_window::restore_leaves_to_first_reveal(",
            "restore_utility_in_document_group(&window)"
        ));
        let reopen = body(source, "pub(super) fn reopen<");
        assert!(reopen.contains("take_over(request, restoring)"));
        assert!(reopen.contains("super::first_paint::waiting_for(window.label())"));
        let forget = body(source, "pub(super) fn forget(");
        assert!(forget.contains("requests().cancel(label)") && forget.contains(".closed(label)"));
        let load = body(source, "pub(super) fn hide_all_for_document_load<");
        assert!(before(
            load,
            "requests().cancel_all()",
            "state.closed(label)"
        ));
        let reveal = body(source, "pub(super) fn reveal<");
        assert!(before(
            reveal,
            "unminimize_without_activation(window)",
            "reveal_plugin_panel"
        ));

        let controls = include_str!("panel_window_controls.rs");
        let from_main = body(controls, "pub(super) async fn hide_plugin_panel_from_main(");
        // Before the lookup: a first open still being built or deferred has no window yet.
        assert!(before(
            from_main,
            "plugin_overlay_window::forget(&label)",
            "get_webview_window(&app, &label)"
        ));
        let own_close = body(controls, "pub(super) async fn hide_plugin_panel_window(");
        assert!(own_close.contains("plugin_overlay_window::forget(window.label())"));

        let lib = include_str!("lib.rs");
        assert!(lib.contains(
            "if is_plugin_overlay_window_label(window.label())\n                && matches!(\n                    event,\n                    WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed\n                )\n            {\n                plugin_overlay_window::forget(window.label());"
        ));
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
        // An existing chat window goes through `reopen`, a new one only while its open is latest.
        assert!(build.contains("plugin_overlay_window::reopen(&target, &request, restoring)"));
        assert!(build.contains("!plugin_overlay_window::take_over(&request, restoring)"));
        // Every first open, deferred or not, waits for its first paint: the chat branch comes before
        // the `restoring` branch that shows a deferred report at once.
        let tail = build.split(".and_then(|result| result);").nth(1).unwrap();
        let chat = tail
            .find("plugin_overlay_window::arm_first_reveal(")
            .unwrap();
        let restoring = tail.find("} else if restoring {").unwrap();
        assert!(chat < restoring);
        // No minimize or maximize for a chat window; still resizable.
        assert!(build.contains(".resizable(true)"));
        assert!(build.contains(".minimizable(request.kind.minimizable_and_maximizable())"));
        assert!(build.contains(".maximizable(request.kind.minimizable_and_maximizable())"));
        assert!(!crate::PluginPanelWindowKind::Chat.minimizable_and_maximizable());
        assert!(crate::PluginPanelWindowKind::Report.minimizable_and_maximizable());
        assert_eq!(ROUTE, "/?window=pluginOverlay");
    }
}
