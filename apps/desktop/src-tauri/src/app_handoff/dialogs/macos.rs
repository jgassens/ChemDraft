use super::{parse_native_answer, Answer, NativeAnswer, NativePrompt, Platform, REMEMBER_LABEL};
use crate::app_handoff::dialog_foreground;
use block2::RcBlock;
use objc2::{rc::Retained, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSAlert, NSAlertStyle, NSAutoresizingMaskOptions, NSBorderType, NSModalResponseCancel,
    NSScrollView, NSTextView, NSWindow,
};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use std::{
    cell::RefCell,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
};
use tauri::WebviewWindow;
use tokio::sync::watch;

pub(super) fn show(
    window: &WebviewWindow,
    prompt: NativePrompt,
    invalidated: watch::Receiver<bool>,
    answer: Answer,
) -> Result<impl FnOnce(), String> {
    let owner = window.clone();
    let sheet_id = Arc::new(AtomicUsize::new(0));
    let presented = sheet_id.clone();
    window
        .run_on_main_thread(move || {
            if *invalidated.borrow() {
                let _ = answer.send(Ok(NativeAnswer::default()));
                return;
            }
            let (Some(main), Ok(raw_owner)) = (MainThreadMarker::new(), owner.ns_window()) else {
                let _ = answer.send(Err("The confirmation has no document window.".into()));
                return;
            };
            // Tauri provides the NSWindow for this document on the main thread.
            let owner = unsafe { &*raw_owner.cast::<NSWindow>() };
            let alert = NSAlert::new(main);
            alert.setAlertStyle(NSAlertStyle::Warning);
            alert.setMessageText(&NSString::from_str(&prompt.title));
            alert.setInformativeText(&NSString::from_str(&prompt.message));
            let allow = alert.addButtonWithTitle(&NSString::from_str(prompt.allow));
            let cancel = alert.addButtonWithTitle(&NSString::from_str("Cancel"));
            allow.setKeyEquivalent(&NSString::from_str(""));
            cancel.setKeyEquivalent(&NSString::from_str("\u{1b}"));
            let remember = if prompt.remember {
                alert.setShowsSuppressionButton(true);
                alert.suppressionButton().inspect(|button| {
                    button.setTitle(&NSString::from_str(REMEMBER_LABEL));
                    button.setState(0);
                })
            } else {
                None
            };
            if !prompt.details.is_empty() {
                add_details(&alert, main, &prompt.details);
            }
            let sheet = alert.window();
            presented.store(Retained::as_ptr(&sheet) as usize, Ordering::Relaxed);
            let answer = RefCell::new(Some(answer));
            let retained_alert = alert.clone();
            let completed = RcBlock::new(move |response| {
                // Keep the alert alive through the sheet's completion callback.
                let _alert = &retained_alert;
                presented.store(0, Ordering::Relaxed);
                if let Some(answer) = answer.borrow_mut().take() {
                    let checkbox = remember.as_ref().map(|button| button.state());
                    let _ = answer.send(Ok(parse_native_answer(Platform::Mac, response, checkbox)));
                }
            });
            dialog_foreground::activate_owner(main, owner);
            alert.beginSheetModalForWindow_completionHandler(owner, Some(&completed));
            dialog_foreground::order_sheet_front(owner, &sheet);
        })
        .map_err(|error| error.to_string())?;
    let window = window.clone();
    Ok(move || {
        let owner = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(raw_owner) = owner.ns_window() {
                let owner = unsafe { &*raw_owner.cast::<NSWindow>() };
                let id = sheet_id.load(Ordering::Relaxed);
                // AppKit documents NSWindow.sheets as presented sheets followed by queued
                // sheets. Match this sheet by identity so ending it also removes it from the queue.
                if let Some(sheet) = owner
                    .sheets()
                    .to_vec()
                    .into_iter()
                    .find(|sheet| Retained::as_ptr(sheet) as usize == id)
                {
                    owner.endSheet_returnCode(&sheet, NSModalResponseCancel);
                }
            }
        });
    })
}

fn add_details(alert: &NSAlert, main: MainThreadMarker, details: &str) {
    let scroll = scrolling_details(main, details);
    alert.setAccessoryView(Some(&scroll));
    alert.layout();
    let excess = alert.window().frame().size.height - 460.0;
    if excess > 0.0 {
        // Allow for AppKit's wrapping, including wide glyphs in names and paths.
        let size = scroll.frame().size;
        scroll.setFrameSize(NSSize::new(size.width, (size.height - excess).max(60.0)));
        alert.layout();
    }
}

fn scrolling_details(main: MainThreadMarker, details: &str) -> Retained<NSScrollView> {
    let origin = NSPoint::new(0.0, 0.0);
    let scroll = NSScrollView::initWithFrame(
        NSScrollView::alloc(main),
        NSRect::new(origin, NSSize::new(386.0, 172.0)),
    );
    scroll.setBorderType(NSBorderType::BezelBorder);
    scroll.setHasVerticalScroller(true);
    scroll.setAutohidesScrollers(true);
    let size = scroll.contentSize();
    let text = NSTextView::initWithFrame(NSTextView::alloc(main), NSRect::new(origin, size));
    text.setEditable(false);
    text.setSelectable(true);
    text.setMaxSize(NSSize::new(size.width, f64::MAX));
    text.setVerticallyResizable(true);
    text.setHorizontallyResizable(false);
    text.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable);
    // This view owns its text system, which is used only on the main thread.
    if let Some(container) = unsafe { text.textContainer() } {
        container.setContainerSize(NSSize::new(size.width, f64::MAX));
        container.setWidthTracksTextView(true);
    }
    text.setString(&NSString::from_str(&format!("Details\n\n{details}")));
    scroll.setDocumentView(Some(&text));
    scroll
}
