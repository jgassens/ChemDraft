//! Keep a new window hidden until its page has painted, so the native surface is never seen
//! before the page's first frame (a dark or blank WebView2 rectangle on Windows).
//!
//! Generic: nothing here knows what kind of window it is handling. A caller
//!
//! 1. passes its builder through [`hidden_until_first_paint`] (hidden, with a first-frame
//!    background) and builds it,
//! 2. calls [`arm_first_paint_fallback_with`] on the built
//!    window on the main thread once it is set up,
//! 3. and lets the page call `ackFirstPaint()` (`src/firstPaint.ts`), which invokes
//!    [`window_first_paint`].
//!
//! Whichever comes first, the page's acknowledgement or the fallback timer, shows the window;
//! later ones do nothing. An acknowledgement that arrives before the window is armed (a cached
//! page can paint before the caller finishes setting the window up) is remembered for that label
//! and consumed by the arm, which then shows the window at once and schedules no fallback. A
//! remembered acknowledgement is dropped when its window is closed or destroyed.
//!
//! The window is shown with `show()` only, never focused: a window built `focused(false)` keeps
//! that on its first show (tao shows it with `SW_SHOWNOACTIVATE` on Windows), so palettes and
//! popovers never take focus or activate. A caller that does want focus (an editor the user just
//! opened) takes it in its own `after_show` hook.
//!
//! macOS: tao's `show()` is `makeKeyAndOrderFront`, so a window revealed here becomes key there.
//! A macOS utility that must not take key status keeps its own non-activating reveal (such as
//! `restore_utility_window` in `lib.rs`) rather than this one, or hands that reveal to
//! [`arm_first_paint_reveal_with`], which runs it in place of `show()` (a plugin overlay window,
//! `plugin_overlay_window.rs`).
//!
//! Each window that uses this needs `allow-window-first-paint` in its capability.

use std::any::Any;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tauri::window::Color;
use tauri::{Manager, Runtime, WebviewWindow, WebviewWindowBuilder, WindowEvent};

/// The one builder step: hidden, with `background` as the first frame (the window and the
/// webview). Every other setting the caller made (focus, owner or parent, taskbar, position,
/// size, decorations) is left exactly as it was.
#[cfg_attr(not(windows), allow(dead_code))] // only Windows palettes use it so far
pub fn hidden_until_first_paint<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    background: Color,
) -> WebviewWindowBuilder<'a, R, M> {
    builder
        .visible(false)
        .background_color(first_frame_background(background))
}

/// What the window layer and the webview receive as the first frame.
///
/// Windows: tao fills the client area with it on `WM_ERASEBKGND` (ignoring alpha) and wry hands it
/// to WebView2 as the controller's `DefaultBackgroundColor`, which accepts only alpha 0
/// (transparent) or opaque and treats anything in between as opaque. Say so explicitly, so the
/// window layer and the webview agree. Elsewhere the color passes through unchanged (on macOS only
/// the window layer uses it; WKWebView has no default background to set).
fn first_frame_background(color: Color) -> Color {
    #[cfg(windows)]
    {
        let Color(red, green, blue, alpha) = color;
        if alpha != 0 {
            return Color(red, green, blue, 0xff);
        }
        color
    }
    #[cfg(not(windows))]
    {
        color
    }
}

/// Registers a window built with [`hidden_until_first_paint`] as waiting for its first paint and
/// shows it after `timeout` if the page has not acknowledged by then. Call it on the main thread,
/// once per window. If the page already acknowledged (before this arm), the window is revealed
/// here, at once, and no fallback is scheduled.
///
/// Two hooks run once, on the main thread, at the reveal:
/// `before_show` may decline it (the window stays hidden and its error goes to `after_show`), and
/// `after_show` receives what triggered the reveal ([`FirstPaintTrigger`]) and the result of
/// `show()`. Neither runs if the window is destroyed first;
/// both are dropped then.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn arm_first_paint_fallback_with<R: Runtime>(
    window: &WebviewWindow<R>,
    timeout: Duration,
    before_show: impl FnOnce(&WebviewWindow<R>) -> Result<(), String> + Send + 'static,
    after_show: impl FnOnce(&WebviewWindow<R>, FirstPaintTrigger, Result<(), String>) + Send + 'static,
) {
    arm_hooks_with_fallback(window, timeout, Hooks::new(before_show, after_show));
}

/// [`arm_first_paint_fallback_with`] for a window that shows itself its own way: `reveal` runs in
/// place of `show()`, once, on the main thread, at the page's acknowledgement or the fallback,
/// whichever comes first. It may also leave the window hidden (returning `Ok`), for a reveal that is
/// no longer wanted. `after_show` receives its result.
pub fn arm_first_paint_reveal_with<R: Runtime>(
    window: &WebviewWindow<R>,
    timeout: Duration,
    reveal: impl FnOnce(&WebviewWindow<R>) -> Result<(), String> + Send + 'static,
    after_show: impl FnOnce(&WebviewWindow<R>, FirstPaintTrigger, Result<(), String>) + Send + 'static,
) {
    arm_hooks_with_fallback(
        window,
        timeout,
        Hooks::new(|_| Ok(()), after_show).revealed_by(reveal),
    );
}

/// Whether the window `label` is armed and still waiting for its first paint. Main thread.
pub fn waiting_for(label: &str) -> bool {
    waiting().contains_key(label)
}

fn arm_hooks_with_fallback<R: Runtime>(
    window: &WebviewWindow<R>,
    timeout: Duration,
    hooks: Hooks<WebviewWindow<R>>,
) {
    let (generation, revealed) = arm_and_consume_early_ack(window, hooks);
    if revealed {
        return;
    }
    let label = window.label().to_owned();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            forget(&label, generation);
        }
    });
    let fallback = window.clone();
    schedule(timeout, move || {
        let target = fallback.clone();
        let _ = fallback.run_on_main_thread(move || {
            reveal(&target, Some(generation), FirstPaintTrigger::Fallback);
        });
    });
}

/// Shows `window` now if it is still waiting for its first paint, running its hooks. Returns
/// whether this call showed it; `false` (and nothing done) when it was already shown or was never
/// armed. Main thread.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn show_after_first_paint<R: Runtime>(window: &WebviewWindow<R>) -> bool {
    reveal(window, None, FirstPaintTrigger::Acknowledged)
}

/// What revealed a window waiting for its first paint.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FirstPaintTrigger {
    /// The page acknowledged its first paint (before or after the arm).
    Acknowledged,
    /// The page had not acknowledged when the fallback timer fired.
    Fallback,
}

impl FirstPaintTrigger {
    /// A short name for logs: `ack` or `fallback`.
    #[cfg_attr(not(windows), allow(dead_code))] // only Windows palettes log their reveal trigger
    pub fn name(self) -> &'static str {
        match self {
            Self::Acknowledged => "ack",
            Self::Fallback => "fallback",
        }
    }
}

/// The page has painted: shows the window that sent this, and only that window (there is no label
/// argument). Idempotent: once the window has been shown, by this or by the fallback, it does
/// nothing, and a window that was never armed is never shown by it. An acknowledgement that finds
/// nothing armed is remembered until the window is armed (which consumes it), closed or destroyed.
#[tauri::command]
pub fn window_first_paint(window: WebviewWindow) -> Result<(), String> {
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            if !show_after_first_paint(&target) {
                remember_early_ack(&target);
                let label = target.label().to_owned();
                target.on_window_event(move |event| {
                    if matches!(
                        event,
                        WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
                    ) {
                        forget_early_ack(&label);
                    }
                });
            }
        })
        .map_err(|error| error.to_string())
}

/// The part of a window this module touches, so the reveal logic is testable without a runtime.
trait PaintedWindow: 'static {
    fn label(&self) -> &str;
    fn show(&self) -> Result<(), String>;
}

impl<R: Runtime> PaintedWindow for WebviewWindow<R> {
    fn label(&self) -> &str {
        WebviewWindow::label(self)
    }

    fn show(&self) -> Result<(), String> {
        WebviewWindow::show(self).map_err(|error| error.to_string())
    }
}

type BeforeShow<W> = Box<dyn FnOnce(&W) -> Result<(), String> + Send>;
type Show<W> = Box<dyn FnOnce(&W) -> Result<(), String> + Send>;
type AfterShow<W> = Box<dyn FnOnce(&W, FirstPaintTrigger, Result<(), String>) + Send>;

struct Hooks<W> {
    before_show: BeforeShow<W>,
    /// Runs in place of `show()` when set ([`arm_first_paint_reveal_with`]).
    show: Option<Show<W>>,
    after_show: AfterShow<W>,
}

impl<W> Hooks<W> {
    fn new(
        before_show: impl FnOnce(&W) -> Result<(), String> + Send + 'static,
        after_show: impl FnOnce(&W, FirstPaintTrigger, Result<(), String>) + Send + 'static,
    ) -> Self {
        Self {
            before_show: Box::new(before_show),
            show: None,
            after_show: Box::new(after_show),
        }
    }

    fn revealed_by(mut self, show: impl FnOnce(&W) -> Result<(), String> + Send + 'static) -> Self {
        self.show = Some(Box::new(show));
        self
    }
}

/// A waiting window. `generation` tells a re-created window with the same label apart from the
/// one a stale fallback timer or `Destroyed` event belongs to.
struct Waiting {
    generation: u64,
    hooks: Box<dyn Any + Send>,
}

static WAITING: Mutex<BTreeMap<String, Waiting>> = Mutex::new(BTreeMap::new());
static GENERATION: AtomicU64 = AtomicU64::new(0);
/// Labels whose page acknowledged its first paint while nothing was armed for them.
static EARLY_ACKS: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

fn waiting() -> MutexGuard<'static, BTreeMap<String, Waiting>> {
    WAITING.lock().unwrap_or_else(PoisonError::into_inner)
}

fn early_acks() -> MutexGuard<'static, BTreeSet<String>> {
    EARLY_ACKS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// An acknowledgement that found nothing armed: remembered for the arm that follows. Main thread,
/// like the arm, so an acknowledgement and an arm of the same window cannot interleave.
fn remember_early_ack<W: PaintedWindow>(window: &W) {
    early_acks().insert(window.label().to_owned());
}

fn forget_early_ack(label: &str) {
    early_acks().remove(label);
}

/// [`arm`], then the reveal at once if the page already acknowledged. Returns the generation and
/// whether the window was revealed here.
fn arm_and_consume_early_ack<W: PaintedWindow>(window: &W, hooks: Hooks<W>) -> (u64, bool) {
    let generation = arm(window, hooks);
    let painted = early_acks().remove(window.label());
    (
        generation,
        painted && reveal(window, Some(generation), FirstPaintTrigger::Acknowledged),
    )
}

fn arm<W: PaintedWindow>(window: &W, hooks: Hooks<W>) -> u64 {
    let generation = GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
    let replaced = waiting().insert(
        window.label().to_owned(),
        Waiting {
            generation,
            hooks: Box::new(hooks),
        },
    );
    drop(replaced); // outside the lock: dropping hooks may drop what they captured
    generation
}

/// Removes the entry for `label` if it is still the one armed as `generation`.
fn forget(label: &str, generation: u64) {
    let removed = {
        let mut waiting = waiting();
        match waiting.get(label) {
            Some(entry) if entry.generation == generation => waiting.remove(label),
            _ => None,
        }
    };
    drop(removed);
}

/// The one reveal: takes the window's entry (only if `generation` matches, when given), then runs
/// `before_show`, `show()` and `after_show` (told `trigger`) with the lock released. At most once
/// per arm.
fn reveal<W: PaintedWindow>(
    window: &W,
    generation: Option<u64>,
    trigger: FirstPaintTrigger,
) -> bool {
    let taken = {
        let mut waiting = waiting();
        match waiting.get(window.label()) {
            Some(entry) if generation.is_none_or(|g| g == entry.generation) => {
                waiting.remove(window.label())
            }
            _ => None,
        }
    };
    let Some(Ok(hooks)) = taken.map(|entry| entry.hooks.downcast::<Hooks<W>>()) else {
        return false;
    };
    let Hooks {
        before_show,
        show,
        after_show,
    } = *hooks;
    let result = before_show(window).and_then(|()| match show {
        Some(show) => show(window),
        None => window.show(),
    });
    after_show(window, trigger, result);
    true
}

fn schedule(timeout: Duration, fire: impl FnOnce() + Send + 'static) {
    std::thread::spawn(move || {
        std::thread::sleep(timeout);
        fire();
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;

    /// A window that counts its shows. Labels are unique per test: the registry is process-wide.
    struct Fake {
        label: String,
        shows: Arc<AtomicUsize>,
    }

    impl Fake {
        fn new(label: &str) -> Self {
            Self {
                label: format!("first-paint-test-{label}"),
                shows: Arc::default(),
            }
        }
        fn shows(&self) -> usize {
            self.shows.load(Ordering::SeqCst)
        }
    }

    impl PaintedWindow for Fake {
        fn label(&self) -> &str {
            &self.label
        }
        fn show(&self) -> Result<(), String> {
            self.shows.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
    }

    const ACK: FirstPaintTrigger = FirstPaintTrigger::Acknowledged;
    const FALLBACK: FirstPaintTrigger = FirstPaintTrigger::Fallback;

    fn plain() -> Hooks<Fake> {
        Hooks::new(|_| Ok(()), |_, _, _| {})
    }

    /// Function body from `source`, from `signature` to its closing brace at column 0.
    fn body<'a>(source: &'a str, signature: &str) -> &'a str {
        let start = source
            .find(signature)
            .unwrap_or_else(|| panic!("{signature}"));
        let rest = &source[start..];
        &rest[..rest.find("\n}\n").unwrap()]
    }

    fn code_only(source: &str) -> String {
        source
            .lines()
            .filter(|line| !line.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn method_calls(code: &str) -> Vec<&str> {
        code.match_indices('.')
            .filter_map(|(index, _)| {
                let rest = &code[index + 1..];
                let name = &rest[..rest
                    .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                    .unwrap_or(rest.len())];
                (!name.is_empty() && rest[name.len()..].starts_with('(')).then_some(name)
            })
            .collect()
    }

    #[test]
    fn first_paint_builder_step_only_hides_and_sets_the_background() {
        let source = include_str!("first_paint.rs");
        let step = code_only(body(source, "pub fn hidden_until_first_paint<"));
        let step = &step[step.find("{\n").unwrap()..];
        // Focus, owner/parent, taskbar and every other caller setting pass through untouched.
        assert_eq!(method_calls(step), ["visible", "background_color"]);
        assert!(step.contains(".visible(false)"));
        assert!(step.contains(".background_color(first_frame_background(background))"));
    }

    #[test]
    fn first_paint_never_focuses_and_shows_only_through_one_reveal() {
        let source = include_str!("first_paint.rs");
        let code = code_only(&source[..source.find("#[cfg(test)]\nmod tests").unwrap()]);
        for forbidden in [
            "set_focus(",
            ".focused(",
            "skip_taskbar",
            ".parent(",
            ".owner(",
            "set_always_on_top",
            "unminimize(",
        ] {
            assert!(
                !code.contains(forbidden),
                "first_paint.rs calls {forbidden}"
            );
        }
        // The command takes the invoking window and nothing else: no label to aim it elsewhere.
        let command = body(source, "pub fn window_first_paint(");
        assert!(command.starts_with("pub fn window_first_paint(window: WebviewWindow) ->"));
        assert!(command.contains("if !show_after_first_paint(&target) {"));
        assert!(command.contains("remember_early_ack(&target);"));
        let dropped = &command[command.find("on_window_event").unwrap()..];
        assert!(dropped.contains("WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed"));
        assert!(dropped.contains("forget_early_ack(&label);"));
        // The arm consumes an early acknowledgement and then schedules no fallback.
        assert!(
            body(source, "pub fn arm_first_paint_fallback_with<").contains(
                "arm_hooks_with_fallback(window, timeout, Hooks::new(before_show, after_show));"
            )
        );
        let armed = body(source, "fn arm_hooks_with_fallback<");
        let consumed = armed.find("arm_and_consume_early_ack(").unwrap();
        let returned = armed.find("if revealed {\n        return;\n    }").unwrap();
        assert!(consumed < returned && returned < armed.find("schedule(").unwrap());
        assert!(armed.contains("reveal(&target, Some(generation), FirstPaintTrigger::Fallback);"));
        assert!(body(source, "pub fn show_after_first_paint<")
            .contains("reveal(window, None, FirstPaintTrigger::Acknowledged)"));
        assert!(!command.contains("get_webview_window"));
        assert!(!code.contains("get_webview_window"));
        // The only `show()` is the reveal's own.
        assert_eq!(code.matches("window.show()").count(), 1);
        assert!(body(source, "fn reveal<").contains("window.show()"));
    }

    #[test]
    fn an_own_reveal_runs_in_place_of_show_once_and_only_after_the_paint() {
        let window = Fake::new("own-reveal");
        let revealed = Arc::new(AtomicUsize::new(0));
        let results = Arc::new(Mutex::new(Vec::new()));
        let count = Arc::clone(&revealed);
        let seen = Arc::clone(&results);
        arm(
            &window,
            Hooks::new(
                |_| Ok(()),
                move |_, trigger, result| {
                    seen.lock().unwrap().push((trigger, result));
                },
            )
            .revealed_by(move |_| {
                count.fetch_add(1, Ordering::SeqCst);
                Ok(())
            }),
        );
        assert!(waiting_for(&window.label));
        assert_eq!(revealed.load(Ordering::SeqCst), 0);
        assert!(reveal(&window, None, ACK));
        assert!(!waiting_for(&window.label));
        // The own reveal ran, and tao's show() did not.
        assert_eq!((revealed.load(Ordering::SeqCst), window.shows()), (1, 0));
        assert_eq!(*results.lock().unwrap(), [(ACK, Ok(()))]);
        // The fallback after it does nothing.
        assert!(!reveal(&window, None, FALLBACK));
        assert_eq!(revealed.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn first_paint_reveal_shows_only_the_calling_window_once() {
        let calling = Fake::new("calling");
        let other = Fake::new("other");
        arm(&calling, plain());
        arm(&other, plain());
        assert!(reveal(&calling, None, ACK));
        assert_eq!((calling.shows(), other.shows()), (1, 0));
        // Idempotent: a second acknowledgement, and the fallback after it, do nothing.
        assert!(!reveal(&calling, None, ACK));
        assert_eq!(calling.shows(), 1);
        assert!(reveal(&other, None, ACK));
        assert_eq!((calling.shows(), other.shows()), (1, 1));
        // A window that was never armed (hidden on purpose, say) is never shown by it.
        let unarmed = Fake::new("unarmed");
        assert!(!reveal(&unarmed, None, ACK));
        assert_eq!(unarmed.shows(), 0);
    }

    #[test]
    fn first_paint_fallback_shows_a_window_the_page_never_acknowledged() {
        let window = Arc::new(Fake::new("fallback"));
        let generation = arm(&*window, plain());
        let (fired, done) = std::sync::mpsc::channel();
        let target = Arc::clone(&window);
        schedule(Duration::from_millis(20), move || {
            fired
                .send(reveal(&*target, Some(generation), FALLBACK))
                .unwrap();
        });
        assert_eq!(done.recv_timeout(Duration::from_secs(5)), Ok(true));
        assert_eq!(window.shows(), 1);
        assert!(
            !reveal(&*window, None, ACK),
            "the page's late acknowledgement"
        );
        assert_eq!(window.shows(), 1);
    }

    #[test]
    fn first_paint_fallback_is_a_no_op_once_shown_or_for_a_recreated_window() {
        let window = Fake::new("stale");
        let first = arm(&window, plain());
        assert!(reveal(&window, None, ACK));
        assert!(
            !reveal(&window, Some(first), FALLBACK),
            "fallback after the page acknowledged"
        );
        // The same label re-created: the old window's timer and Destroyed event leave it alone.
        let second = arm(&window, plain());
        assert!(!reveal(&window, Some(first), FALLBACK));
        forget(&window.label, first);
        assert_eq!(window.shows(), 1);
        assert!(reveal(&window, Some(second), FALLBACK));
        assert_eq!(window.shows(), 2);
    }

    #[test]
    fn first_paint_hooks_run_once_around_the_show_and_may_decline_it() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let window = Fake::new("hooks");
        let (before, after) = (Arc::clone(&calls), Arc::clone(&calls));
        arm(
            &window,
            Hooks::new(
                move |w: &Fake| {
                    before.lock().unwrap().push(format!("before {}", w.shows()));
                    Ok(())
                },
                move |w: &Fake, trigger, result| {
                    after
                        .lock()
                        .unwrap()
                        .push(format!("after {} {trigger:?} {result:?}", w.shows()));
                },
            ),
        );
        assert!(reveal(&window, None, ACK));
        assert!(!reveal(&window, None, ACK));
        assert_eq!(
            *calls.lock().unwrap(),
            ["before 0", "after 1 Acknowledged Ok(())"]
        );

        let declined = Fake::new("declined");
        let (sent, result) = std::sync::mpsc::channel();
        arm(
            &declined,
            Hooks::new(
                |_| Err("closing".into()),
                move |_, _, outcome| sent.send(outcome).unwrap(),
            ),
        );
        assert!(reveal(&declined, None, ACK));
        assert_eq!(result.recv(), Ok(Err("closing".to_string())));
        assert_eq!(declined.shows(), 0);
    }

    #[test]
    fn first_paint_destroyed_window_drops_its_hooks_unrun() {
        let window = Fake::new("destroyed");
        let (sent, result) = std::sync::mpsc::channel::<Result<(), String>>();
        let generation = arm(
            &window,
            Hooks::new(|_| Ok(()), move |_, _, outcome| sent.send(outcome).unwrap()),
        );
        forget(&window.label, generation);
        assert!(result.recv().is_err(), "hooks dropped without running");
        assert!(!reveal(&window, None, ACK));
        assert_eq!(window.shows(), 0);
    }

    /// The page acknowledges before the window is armed, as `window_first_paint` does it.
    fn early_ack(window: &Fake) {
        assert!(!reveal(window, None, ACK), "nothing armed yet");
        remember_early_ack(window);
    }

    #[test]
    fn first_paint_ack_before_arm_reveals_at_the_arm_and_skips_the_fallback() {
        let window = Fake::new("early");
        early_ack(&window);
        assert_eq!(window.shows(), 0, "never shown before it is armed");
        let (generation, revealed) = arm_and_consume_early_ack(&window, plain());
        assert!(revealed);
        assert_eq!(window.shows(), 1);
        // The fallback, had one been scheduled, and a repeated acknowledgement do nothing.
        assert!(!reveal(&window, Some(generation), FALLBACK));
        assert!(!reveal(&window, None, ACK));
        assert_eq!(window.shows(), 1);
        // Consumed: the next arm of this label waits for its own acknowledgement.
        let (next, revealed) = arm_and_consume_early_ack(&window, plain());
        assert!(!revealed);
        assert_eq!(window.shows(), 1);
        assert!(reveal(&window, Some(next), FALLBACK));
        assert_eq!(window.shows(), 2);
    }

    #[test]
    fn first_paint_ack_before_arm_runs_the_hooks_and_may_be_declined() {
        let window = Fake::new("early-declined");
        early_ack(&window);
        let (sent, result) = std::sync::mpsc::channel();
        let (_, revealed) = arm_and_consume_early_ack(
            &window,
            Hooks::new(
                |_| Err("closed".into()),
                move |_, trigger, outcome| sent.send((trigger, outcome)).unwrap(),
            ),
        );
        assert!(revealed, "the reveal ran (and was declined)");
        // An acknowledgement consumed at the arm is still the page's acknowledgement.
        assert_eq!(result.recv(), Ok((ACK, Err("closed".to_string()))));
        assert_eq!(window.shows(), 0);
    }

    #[test]
    fn first_paint_early_ack_is_dropped_when_its_window_closes_or_is_destroyed() {
        let window = Fake::new("early-closed");
        early_ack(&window);
        forget_early_ack(&window.label);
        let (generation, revealed) = arm_and_consume_early_ack(&window, plain());
        assert!(!revealed);
        assert_eq!(window.shows(), 0);
        // Only the fallback or a fresh acknowledgement shows it now.
        assert!(reveal(&window, Some(generation), FALLBACK));
        assert_eq!(window.shows(), 1);
        assert!(!early_acks().contains(&window.label));
    }

    #[test]
    fn first_paint_background_is_opaque_on_windows_and_unchanged_elsewhere() {
        let translucent = Color(1, 2, 3, 0x80);
        let transparent = Color(1, 2, 3, 0);
        assert_eq!(first_frame_background(transparent), transparent);
        if cfg!(windows) {
            assert_eq!(first_frame_background(translucent), Color(1, 2, 3, 0xff));
        } else {
            assert_eq!(first_frame_background(translucent), translucent);
        }
    }

    #[test]
    fn first_paint_command_is_registered_permitted_and_granted_only_to_palette_and_overlay_windows()
    {
        let lib = include_str!("lib.rs");
        let handler = &lib[lib.find("generate_handler![").unwrap()..];
        let handler = &handler[..handler.find("\n        ])").unwrap()];
        assert!(handler.contains("\n            first_paint::window_first_paint,\n"));
        assert!(include_str!("../build.rs").contains("\"window_first_paint\","));
        let permission = include_str!("../permissions/autogenerated/window_first_paint.toml");
        assert!(permission.contains("identifier = \"allow-window-first-paint\""));
        assert!(permission.contains("commands.allow = [\"window_first_paint\"]"));

        let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut holders = Vec::new();
        for entry in std::fs::read_dir(directory).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_some_and(|e| e == "json") {
                let text = std::fs::read_to_string(&path).unwrap();
                let json: serde_json::Value = serde_json::from_str(&text).unwrap();
                let grants = json["permissions"].as_array().unwrap().iter().any(|p| {
                    p.as_str().or_else(|| p["identifier"].as_str())
                        == Some("allow-window-first-paint")
                });
                if grants {
                    holders.push((
                        json["identifier"].as_str().unwrap().to_owned(),
                        json["windows"].clone(),
                    ));
                }
            }
        }
        holders.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(
            holders,
            [
                // Plugin overlay windows (plugin_overlay_window.rs), on every platform, and no
                // other panel.
                (
                    "plugin-overlay-first-paint".to_owned(),
                    serde_json::json!(["plugin-panel-v1o*"])
                ),
                (
                    "toolset-first-paint".to_owned(),
                    serde_json::json!([
                        "toolset-core-*",
                        "toolset-plugin-*",
                        "toolset-user-*",
                        "toolset-popover-*",
                        "toolset-tooltip"
                    ])
                )
            ]
        );
    }
}
