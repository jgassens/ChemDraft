//! The clipboard keeper. On Linux the clipboard holds no data, only which program owns it, so a copy
//! is gone when ChemDraft quits. As its last step, ChemDraft starts itself again with a hidden flag
//! and hands the copy to that process, which owns the clipboard until something else is copied.
//!
//! Steps, ChemDraft on the left, the keeper on the right, one byte each over its pipes:
//! offer ->, start GTK, `LOADED` <-, check it still owns the copy, `GO` ->, publish, `OWNED` <-.
//! The check asks the X server, and ChemDraft handles no GTK event meanwhile: on Debian some GLib
//! source is always ready, so the events never run out.
//! The keeper publishes only after `GO`; end of input before it means exit. ChemDraft kills it only
//! before `GO`, because after it the keeper may already own the copy. The whole hand-over in
//! ChemDraft takes 2 seconds at most, and a failure leaves the quit as it was.
//!
//! In a Wayland session ChemDraft hands over only while one of its windows is active. KWin tells an
//! X11 program of a copy made in a native Wayland program only when an X11 window is next active, so
//! a ChemDraft in the background may not know it lost the clipboard. The keeper learns of such a
//! copy the same way, so it can stay in memory until an X11 program is next used. There the windows
//! are hidden only after the hand-over, because KWin of Plasma 5 ignores a claim by an X11 program
//! while no X11 window is active. On plain X11 they are hidden first.
//!
//! The keeper shows no window, opens no app data, writes no file, takes no lock and claims no
//! D-Bus name. GDK ends it when the X11 connection closes. Native Wayland is not handled: the
//! hand-over needs an X11 display, which ChemDraft asks for at startup (`linux_startup`).

use std::cell::Cell;
use std::ffi::OsStr;
use std::io::{Read, Write};
use std::os::unix::process::CommandExt;
use std::panic;
use std::process::{Child, Stdio};
use std::rc::Rc;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use gtk::gdk;
use gtk::glib::prelude::ObjectExt;
use gtk::glib::translate::{from_glib_full, ToGlibPtr};
use gtk::prelude::WidgetExt;

use super::{publish, PreparedOffer, OWNING_OFFER, OWNING_PUBLISH};
use crate::clipboard_formats::linux_keeper as wire;

const FLAG: &str = "--chemdraft-keep-clipboard";
/// How often the keeper looks whether it still owns the clipboard.
const LOOK_EVERY: Duration = Duration::from_millis(250);
/// After losing the clipboard the keeper stays this long, so a large paste under way can finish.
const STAY_AFTER_LOSS: Duration = Duration::from_millis(2000);
/// How long a Wayland quit waits for a ChemDraft window to be active, after a dialog just closed.
const ACTIVE_WAIT: Duration = Duration::from_millis(300);
const ACTIVE_LOOK_EVERY: Duration = Duration::from_millis(20);

fn x11_display() -> Option<gdk::Display> {
    gdk::Display::default().filter(|display| display.type_().name() == "GdkX11Display")
}

fn read_byte(from: &mut impl Read) -> Option<u8> {
    let mut byte = [0u8; 1];
    from.read_exact(&mut byte).ok()?;
    Some(byte[0])
}

fn say(to: &mut impl Write, byte: u8) -> bool {
    to.write_all(&[byte]).and_then(|()| to.flush()).is_ok()
}

/// `main.rs` calls this before any Tauri, GTK or app code. `None`: not the keeper, start the app.
/// `Some(code)`: the keeper ran; exit with `code`.
pub(crate) fn requested() -> Option<i32> {
    if std::env::args_os().nth(1).as_deref() != Some(OsStr::new(FLAG)) {
        return None;
    }
    Some(keep())
}

/// The keeper process.
fn keep() -> i32 {
    let mut stdin = std::io::stdin().lock();
    let Ok(offer) = wire::read_offer(&mut stdin) else {
        return 1;
    };
    if gtk::init().is_err() || x11_display().is_none() || !say(&mut std::io::stdout(), wire::LOADED)
    {
        return 1;
    }
    if read_byte(&mut stdin) != Some(wire::GO) {
        return 0;
    }
    let offer = Rc::new(PreparedOffer {
        targets: offer.targets,
        payloads: offer.payloads,
    });
    if !publish(&offer) {
        return 1;
    }
    // ChemDraft may be gone by now: the copy stays either way.
    say(&mut std::io::stdout(), wire::OWNED);
    gtk::glib::timeout_add_local(LOOK_EVERY, || {
        if super::owns_clipboard() {
            return gtk::glib::ControlFlow::Continue;
        }
        gtk::glib::timeout_add_local_once(STAY_AFTER_LOSS, gtk::main_quit);
        gtk::glib::ControlFlow::Break
    });
    gtk::main();
    0
}

/// Whether the X server names a window of this process as the active one. GTK's `is_active` is out
/// of date here, because no events are handled.
fn own_window_active(display: &gdk::Display) -> bool {
    let screen = display.default_screen();
    // SAFETY: a live screen, on the main thread. The call returns a full reference or null, also
    // null for a window that is already destroyed (GDK traps that X error).
    let active: Option<gdk::Window> = unsafe {
        from_glib_full(gdk::ffi::gdk_screen_get_active_window(
            screen.to_glib_none().0,
        ))
    };
    // Another program's window comes back as a foreign one.
    active.is_some_and(|window| window.window_type() != gdk::WindowType::Foreign)
}

/// [`wire::may_hand_over`], asked again for up to [`ACTIVE_WAIT`].
fn wait_to_hand_over(
    display: &gdk::Display,
    wayland_display: Option<&OsStr>,
    started: Instant,
) -> bool {
    loop {
        if wire::may_hand_over(wayland_display, own_window_active(display)) {
            return true;
        }
        if started.elapsed() >= ACTIVE_WAIT {
            return false;
        }
        std::thread::sleep(ACTIVE_LOOK_EVERY);
    }
}

fn hide_windows(display: &gdk::Display) {
    for window in gtk::Window::list_toplevels() {
        window.hide();
    }
    display.flush();
}

/// The last step of `RunEvent::Exit`: keep the copy when ChemDraft still owns the clipboard on an
/// X11 display. Never panics, and never takes longer than [`wire::HAND_OVER_LIMIT`].
pub(crate) fn keep_copy_after_exit() {
    let _ = panic::catch_unwind(|| {
        let started = Instant::now();
        let number = OWNING_PUBLISH.with(Cell::get);
        let offer =
            OWNING_OFFER.with(|offer| offer.try_borrow().ok().and_then(|offer| offer.clone()));
        let Some(offer) = offer.filter(|_| number != 0) else {
            return;
        };
        let Some(display) = x11_display() else {
            return;
        };
        let wayland_display = std::env::var_os("WAYLAND_DISPLAY");
        // Asked before the windows are hidden.
        if !wait_to_hand_over(&display, wayland_display.as_deref(), started) {
            eprintln!("ChemDraft: the copy is not kept: ChemDraft was not the active program.");
            return;
        }
        let wayland = wire::is_wayland_session(wayland_display.as_deref());
        // On X11 the windows go first, so the quit never looks frozen while the keeper starts.
        if !wayland {
            hide_windows(&display);
        }
        if let Err(why) = hand_over(&display, &offer, number, started) {
            eprintln!("ChemDraft: the copy was not handed to the clipboard keeper: {why}");
        }
        if wayland {
            hide_windows(&display);
        }
    });
}

fn hand_over(
    display: &gdk::Display,
    offer: &PreparedOffer,
    number: u64,
    started: Instant,
) -> Result<(), String> {
    let frame = wire::encode(&offer.targets, &offer.payloads).map_err(|why| why.to_string())?;
    // `/proc/self/exe` still runs this build after a package update replaced the file.
    let mut command = crate::child_command("/proc/self/exe");
    command
        .arg0("chemdraft")
        .arg(FLAG)
        // Not the launch folder, which may be on a drive the user wants to remove.
        .current_dir("/")
        .env("GDK_BACKEND", "x11")
        .env("NO_AT_BRIDGE", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // SAFETY: the closure only calls setsid, which is async-signal-safe. A failure leaves the keeper
    // in ChemDraft's session, which only matters for a terminal's hang-up.
    unsafe {
        command.pre_exec(|| {
            libc::setsid();
            Ok(())
        })
    };
    let mut child = command.spawn().map_err(|why| format!("no start: {why}"))?;
    let result = talk(display, &mut child, frame, number, started);
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

/// The conversation with a started keeper. The pipes belong to a thread, so a stuck keeper or a
/// 25 MB picture cannot hold the main thread; the main thread only waits up to the limit.
fn talk(
    display: &gdk::Display,
    child: &mut Child,
    frame: Vec<u8>,
    number: u64,
    started: Instant,
) -> Result<(), String> {
    let (Some(mut stdin), Some(mut stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return Err("no pipes".into());
    };
    let (said_tx, said) = mpsc::channel::<u8>();
    let (go_tx, go_rx) = mpsc::channel::<()>();
    std::thread::Builder::new()
        .name("clipboard-keeper".into())
        .spawn(move || {
            let sent = stdin.write_all(&frame).and_then(|()| stdin.flush());
            if sent.is_err() || read_byte(&mut stdout) != Some(wire::LOADED) {
                return;
            }
            let _ = said_tx.send(wire::LOADED);
            // No `go` (the sender is dropped) ends the thread, and its stdin with it.
            if go_rx.recv().is_ok()
                && say(&mut stdin, wire::GO)
                && read_byte(&mut stdout) == Some(wire::OWNED)
            {
                let _ = said_tx.send(wire::OWNED);
            }
        })
        .map_err(|why| format!("no thread: {why}"))?;

    let wait_for = |step: u8| {
        let left = wire::HAND_OVER_LIMIT.saturating_sub(started.elapsed());
        match said.recv_timeout(left) {
            Ok(got) if got == step => Ok(()),
            Err(mpsc::RecvTimeoutError::Timeout) => Err("it took too long".to_string()),
            _ => Err("the keeper stopped".to_string()),
        }
    };
    wait_for(wire::LOADED)?;
    // A newer copy by another program shows only at the X server. It answers with a window only
    // when this process owns the clipboard.
    let server_says_ours = gdk::selection_owner_get_for_display(display, &gdk::SELECTION_CLIPBOARD)
        .is_some_and(|window| window.window_type() != gdk::WindowType::Foreign);
    let owning_now = OWNING_PUBLISH.with(Cell::get);
    if !wire::may_say_go(number, owning_now, server_says_ours, started.elapsed()) {
        return Err("another program copied meanwhile, or time was up".into());
    }
    go_tx.send(()).map_err(|_| "the keeper stopped")?;
    // From here the keeper may own the copy, so it is not killed: no error goes back.
    if let Err(why) = wait_for(wire::OWNED) {
        eprintln!("ChemDraft: the clipboard keeper did not confirm the copy: {why}");
    }
    Ok(())
}
