//! The Linux popup menu, built and tracked with GTK directly. Muda's popup measures the page's
//! point from the window instead of the web view, lets the opening button's release close the menu
//! and keeps that release from the page, whose next click is then ignored.
use super::release::{OpeningRelease, ReleaseAnswer};
use super::PopupItem;
use gtk::gdk;
use gtk::glib::{self, translate::*};
use gtk::prelude::*;
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Instant;
use webkit2gtk::WebView;

/// One open menu. The menu's handlers own the session and the session owns the menu, which keeps
/// both alive while it is open; `close` takes the menu out and destroys it, ending the cycle.
struct Session {
    menu: RefCell<Option<gtk::Menu>>,
    choose: Box<dyn Fn(&str)>,
    ended: RefCell<Option<Box<dyn FnOnce()>>>,
    deactivated: Cell<bool>,
    release: RefCell<OpeningRelease>,
    opened: Instant,
    asker: glib::WeakRef<WebView>,
}

impl Session {
    fn chosen(&self, id: &str) {
        (self.choose)(id);
        // Space activates a check row without closing its menu. Otherwise it is closed already.
        let menu = self.menu.borrow().clone();
        if let Some(menu) = menu {
            menu.deactivate();
        }
    }

    fn close(&self) -> Option<Box<dyn FnOnce()>> {
        if let Some(menu) = self.menu.take() {
            // SAFETY: the menu is hidden, and nothing uses it or its rows after this.
            unsafe { menu.destroy() };
        }
        self.ended.take()
    }
}

/// Opens a menu presented by `document` and returns while it is open. `at` is a point in the
/// document's web view; None opens at the pointer. `asker` is the web view the right-click was in.
/// `choose` gets the chosen row's id, then `ended` runs once, however the menu ends. After an
/// error neither is called.
pub(super) fn open(
    document: &WebView,
    asker: &WebView,
    at: Option<(f64, f64)>,
    items: &[PopupItem],
    choose: impl Fn(&str) + 'static,
    ended: impl FnOnce() + 'static,
) -> Result<(), String> {
    let toplevel = document
        .toplevel()
        .ok_or("The document window is unavailable")?;
    let window = toplevel
        .window()
        .ok_or("The document window is not on the screen")?;
    let pointer = window
        .display()
        .default_seat()
        .and_then(|seat| seat.pointer())
        .ok_or("There is no pointer to open a menu with")?;
    let (x, y) = match at {
        // The web view sits below the menu bar.
        Some((x, y)) => document
            .translate_coordinates(&toplevel, x.round() as i32, y.round() as i32)
            .ok_or("The document's web view is not on the screen")?,
        None => {
            let (_, x, y, _) = window.device_position(&pointer);
            (x, y)
        }
    };

    let menu = gtk::Menu::new();
    let threshold = menu
        .settings()
        .map_or(8, |settings| settings.gtk_dnd_drag_threshold());
    let (_, pointer_x, pointer_y) = pointer.position_double();
    let session = Rc::new(Session {
        menu: RefCell::new(Some(menu.clone())),
        choose: Box::new(choose),
        ended: RefCell::new(Some(Box::new(ended))),
        deactivated: Cell::new(false),
        release: RefCell::new(OpeningRelease::new(
            (pointer_x, pointer_y),
            f64::from(threshold),
        )),
        opened: Instant::now(),
        asker: asker.downgrade(),
    });
    fill(&menu, items, &session);
    let ending = session.clone();
    menu.connect_deactivate(move |_| {
        ending.deactivated.set(true);
        // GTK deactivates the menu before it activates the chosen row.
        let ending = ending.clone();
        glib::idle_add_local_once(move || {
            if let Some(ended) = ending.close() {
                ended();
            }
        });
    });

    // GTK takes the pointer to grab from this event. Its button stays 0, so GTK treats the next
    // press as the menu's first. Its time stays 0 too: with a real time GTK ignores any click
    // released within half a second of opening until it has seen one release itself, and the
    // opening release may be stopped before GTK sees it. `OpeningRelease` keeps that half second.
    let mut trigger = gdk::Event::new(gdk::EventType::ButtonPress);
    trigger.set_device(Some(&pointer));
    menu.popup_at_rect(
        &window,
        &gdk::Rectangle::new(x, y, 0, 0),
        gdk::Gravity::NorthWest,
        gdk::Gravity::NorthWest,
        Some(&trigger),
    );
    // Without its grab GTK returns with the menu still hidden and emits nothing, ever.
    if !menu.is_visible() && !session.deactivated.get() {
        drop(session.close());
        return Err("GTK could not open the menu".into());
    }
    Ok(())
}

fn fill(menu: &gtk::Menu, items: &[PopupItem], session: &Rc<Session>) {
    watch_buttons(menu, session);
    for item in items {
        let row: gtk::MenuItem = match item {
            PopupItem::Separator => gtk::SeparatorMenuItem::new().upcast(),
            PopupItem::Item {
                id,
                text,
                enabled,
                checked,
            } => {
                let row: gtk::MenuItem = match checked {
                    Some(checked) => {
                        let row = gtk::CheckMenuItem::with_label(&literal(text));
                        row.set_active(*checked);
                        row.upcast()
                    }
                    None => gtk::MenuItem::with_label(&literal(text)),
                };
                row.set_sensitive(*enabled);
                // Connected last: set_active emits "activate" itself.
                let (id, session) = (id.clone(), session.clone());
                row.connect_activate(move |_| session.chosen(&id));
                row
            }
            PopupItem::Submenu {
                text,
                enabled,
                items,
            } => {
                let submenu = gtk::Menu::new();
                fill(&submenu, items, session);
                let row = gtk::MenuItem::with_label(&literal(text));
                row.set_submenu(Some(&submenu));
                row.set_sensitive(*enabled);
                row
            }
        };
        // Rows only: a visible menu is how `open` knows that GTK opened it.
        row.show();
        menu.append(&row);
    }
}

/// Item texts are escaped for muda's '&' mnemonics. `with_label` rows have no mnemonics, so an
/// underscore needs nothing.
fn literal(text: &str) -> String {
    text.replace("&&", "&")
}

fn watch_buttons(menu: &gtk::Menu, session: &Rc<Session>) {
    let pressed = session.clone();
    menu.connect_button_press_event(move |_, event| {
        pressed.release.borrow_mut().pressed(event.button());
        glib::Propagation::Proceed
    });
    let released = session.clone();
    menu.connect_button_release_event(move |_, event| {
        let answer = released.release.borrow_mut().released(
            event.button(),
            event.root(),
            released.opened.elapsed(),
            on_choosable_row(event),
        );
        if answer != ReleaseAnswer::LeaveToGtk {
            if let Some(asker) = released.asker.upgrade() {
                hand_back(&asker, event);
            }
        }
        (answer == ReleaseAnswer::ForwardAndKeepOpen).into()
    });
}

/// Whether the pointer is over the selected item of the menu that item is in, and that item opens no
/// submenu. That menu is not always the one that got the event: an open submenu gets the releases
/// over its parent's rows too. A submenu's row chooses nothing, and a quick release there would make
/// GTK cancel the submenu's delayed opening.
fn on_choosable_row(event: &gdk::EventButton) -> bool {
    let row = gtk::event_widget(&mut event.clone())
        .and_then(|widget| widget.ancestor(gtk::MenuItem::static_type()))
        .and_then(|row| row.downcast::<gtk::MenuItem>().ok());
    let Some(row) = row else {
        return false;
    };
    let menu = row
        .parent()
        .and_then(|parent| parent.downcast::<gtk::MenuShell>().ok());
    row.submenu().is_none()
        && menu.is_some_and(|menu| menu.selected_item().as_ref() == Some(row.upcast_ref()))
}

/// Gives the page the release the menu's grab took from it. Without it WebKit believes the right
/// button is still down and reports the next click as a pointer move.
fn hand_back(web_view: &WebView, event: &gdk::EventButton) {
    let Some(window) = web_view.window() else {
        return;
    };
    let (_, left, top) = window.origin();
    let (x_root, y_root) = event.root();
    let mut copy = event.clone();
    let raw = copy.as_mut();
    raw.x = x_root - f64::from(left);
    raw.y = y_root - f64::from(top);
    // SAFETY: the copied event owns one reference to its window. It gets a new one to the web
    // view's window, and the old one is released here.
    unsafe {
        let previous = std::mem::replace(&mut raw.window, window.to_glib_full());
        drop(from_glib_full::<_, Option<gdk::Window>>(previous));
    }
    // Straight to the widget: GTK's normal routing would send it to the menu's grab.
    web_view.event(&copy);
}

#[cfg(test)]
mod tests {
    use super::literal;

    #[test]
    fn row_texts_are_shown_as_written() {
        for text in ["Copy & export", "A && B", "a_b", "&&&", "Plain"] {
            assert_eq!(literal(&text.replace('&', "&&")), text);
        }
    }
}
