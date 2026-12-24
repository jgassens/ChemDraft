//! Rounded plugin and analysis panels, without changing other window types.
//!
//! On macOS, wry 0.55.1 replaces the window content view with its own
//! WryWebViewParent, an NSView with a drawRect: override that holds the web view.
//! Its layer clips the contents to a 12-point arc and supplies an opaque
//! first-frame fill and border. The window is clear and non-opaque so its
//! corners remain clear. A borderless window has a shadow by default; this
//! module relies on it and invalidates it after relevant window notifications.
//! Keep the fill in place before clearing the window to avoid unpainted gaps.
//!
//! On Windows, DWM is asked for rounded corners; older systems may leave them
//! square. Linux panels stay square. Failures are logged without blocking the
//! panel from opening. Preserve resizing, placement, focus and window ordering.

use tauri::{Runtime, WebviewWindow};

#[cfg(any(target_os = "macos", test))]
use tauri::window::Color;

#[cfg(any(target_os = "macos", test))]
use crate::palette_first_paint::PANEL_BACKGROUND;

/// Outer corner radius, in points on macOS (`CALayer.cornerRadius`).
#[cfg(any(target_os = "macos", test))]
pub(crate) const CORNER_RADIUS: f64 = 12.0;

/// Border thickness, in points on macOS: one logical pixel. The layer's border is drawn inside its
/// bounds, so it covers the page's own outermost pixel, and being points it needs no update when
/// the panel moves to a screen of another scale.
#[cfg(any(target_os = "macos", test))]
pub(crate) const BORDER_WIDTH: f64 = 1.0;

/// `--cd-border-subtle` in `App.css`.
#[cfg(any(target_os = "macos", test))]
pub(crate) const BORDER_COLOR: Color = Color(0xd2, 0xd8, 0xdc, 0xff);

/// `DWMWA_WINDOW_CORNER_PREFERENCE` (dwmapi.h).
#[cfg(any(windows, test))]
const CORNER_PREFERENCE_ATTRIBUTE: u32 = 33;

/// `DWMWCP_ROUND`: the system's own corner radius.
#[cfg(any(windows, test))]
const CORNER_PREFERENCE_ROUND: i32 = 2;

/// What the system answered to the corner request.
#[cfg(any(windows, test))]
#[derive(Debug, PartialEq, Eq)]
enum CornerRequest {
    Applied,
    /// The system does not know the attribute: Windows 10.
    Unsupported,
    Refused(i32),
}

#[cfg(any(windows, test))]
fn corner_request_result(hresult: i32) -> CornerRequest {
    /// `E_INVALIDARG`.
    const INVALID_ARGUMENT: i32 = 0x8007_0057_u32 as i32;
    match hresult {
        0 => CornerRequest::Applied,
        INVALID_ARGUMENT => CornerRequest::Unsupported,
        other => CornerRequest::Refused(other),
    }
}

/// A color as the four unit-interval channels AppKit takes.
#[cfg(any(target_os = "macos", test))]
fn unit_rgba(Color(red, green, blue, alpha): Color) -> [f64; 4] {
    [red, green, blue, alpha].map(|channel| f64::from(channel) / 255.0)
}

/// Gives a freshly built panel its shape. Main thread only, after the window is built and its
/// style is configured and before it is revealed. Called by the plugin panel builder and nowhere
/// else. Returns nothing: a failure is logged here, never passed on, so the panel opens square.
pub(crate) fn apply<R: Runtime>(window: &WebviewWindow<R>) {
    if let Err(error) = apply_native(window) {
        log::warn!("Panel {} keeps its square corners: {error}", window.label());
    }
}

#[cfg(target_os = "macos")]
fn apply_native<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    macos::apply(window)
}

#[cfg(windows)]
fn apply_native<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    win32::apply(window)
}

// Linux: panels stay square; rounding a GTK window needs transparency, which this change leaves out.
#[cfg(not(any(target_os = "macos", windows)))]
fn apply_native<R: Runtime>(_window: &WebviewWindow<R>) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "macos")]
mod macos {
    use std::{cell::RefCell, collections::HashMap, ptr::NonNull};

    use block2::RcBlock;
    use objc2::{
        encode::{Encoding, RefEncode},
        msg_send,
        rc::Retained,
        runtime::{AnyObject, Bool, ProtocolObject},
        ClassType, MainThreadMarker,
    };
    use objc2_app_kit::{
        NSColor, NSWindow, NSWindowDidChangeBackingPropertiesNotification,
        NSWindowDidChangeOcclusionStateNotification, NSWindowDidChangeScreenNotification,
        NSWindowDidEndLiveResizeNotification, NSWindowDidResizeNotification,
        NSWindowWillCloseNotification,
    };
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSObjectProtocol};
    use tauri::{window::Color, Runtime, WebviewWindow};

    use super::{unit_rgba, BORDER_COLOR, BORDER_WIDTH, CORNER_RADIUS, PANEL_BACKGROUND};

    /// The pointee of a `CGColorRef`, so that message sends carry the encoding AppKit declares
    /// (`^{CGColor=}`), which objc2 checks in debug builds.
    #[repr(C)]
    struct CGColor {
        _opaque: [u8; 0],
    }

    // SAFETY: `CGColor` is only ever used behind a pointer, as Core Graphics declares it.
    unsafe impl RefEncode for CGColor {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("CGColor", &[]));
    }

    /// The window's notifications after which its shadow no longer matches its shape.
    fn shadow_notifications() -> [&'static objc2_foundation::NSNotificationName; 5] {
        // SAFETY: AppKit's constant notification names.
        unsafe {
            [
                NSWindowDidResizeNotification,
                NSWindowDidEndLiveResizeNotification,
                NSWindowDidChangeBackingPropertiesNotification,
                NSWindowDidChangeScreenNotification,
                NSWindowDidChangeOcclusionStateNotification,
            ]
        }
    }

    /// Removes the shadow observers of one panel when dropped.
    struct Observers(Vec<Retained<ProtocolObject<dyn NSObjectProtocol>>>);

    impl Drop for Observers {
        fn drop(&mut self) {
            let center = NSNotificationCenter::defaultCenter();
            for token in self.0.drain(..) {
                unsafe { center.removeObserver((*token).as_ref()) };
            }
        }
    }

    thread_local! {
        static OBSERVERS: RefCell<HashMap<String, Observers>> = RefCell::default();
    }

    fn forget(label: &str) {
        // Drop outside the map's borrow: removing an observer may call back into AppKit.
        let observers = OBSERVERS.with(|observers| observers.borrow_mut().remove(label));
        drop(observers);
    }

    pub(super) fn apply<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
        MainThreadMarker::new().ok_or("The panel shape is set on the main thread.")?;
        let pointer = window.ns_window().map_err(|error| error.to_string())? as *const NSWindow;
        // SAFETY: the live panel owns its NSWindow and this runs on the main thread.
        let native =
            unsafe { pointer.as_ref() }.ok_or("Could not access the native panel window.")?;
        let content = native
            .contentView()
            .ok_or("The panel window has no content view.")?;
        // The wry parent needs a layer to clip its subviews.
        content.setWantsLayer(true);
        // SAFETY: `layer` is a public NSView property.
        let layer: Option<Retained<AnyObject>> = unsafe { msg_send![&*content, layer] };
        let layer = layer.ok_or("The panel content view has no layer.")?;
        // The layer first, the window last: a window made clear without the rounded fill behind
        // its web view would show the desktop wherever the page has not painted.
        // SAFETY: the layer of a view is a CALayer.
        unsafe { style_layer(&layer) };
        native.setOpaque(false);
        native.setBackgroundColor(Some(&NSColor::clearColor()));
        observe_shadow(window.label(), native);
        native.invalidateShadow();
        Ok(())
    }

    /// The layer half of the shape.
    ///
    /// # Safety
    ///
    /// `layer` must be a `CALayer`.
    unsafe fn style_layer(layer: &AnyObject) {
        let fill = srgb(PANEL_BACKGROUND);
        let border = srgb(BORDER_COLOR);
        let _: () = msg_send![layer, setCornerRadius: CORNER_RADIUS];
        let _: () = msg_send![layer, setMasksToBounds: Bool::YES];
        let _: () = msg_send![layer, setBorderWidth: BORDER_WIDTH];
        let _: () = msg_send![layer, setBorderColor: cg_color(&border)];
        let _: () = msg_send![layer, setBackgroundColor: cg_color(&fill)];
    }

    fn srgb(color: Color) -> Retained<NSColor> {
        let [red, green, blue, alpha] = unit_rgba(color);
        // SAFETY: a class method taking four CGFloat channels.
        unsafe {
            msg_send![NSColor::class(), colorWithSRGBRed: red, green: green, blue: blue, alpha: alpha]
        }
    }

    /// The color's `CGColor`, owned by `color`: valid while `color` lives, and copied by a layer
    /// that is given it.
    fn cg_color(color: &NSColor) -> *const CGColor {
        // SAFETY: a public NSColor property.
        unsafe { msg_send![color, CGColor] }
    }

    /// Recompute the panel's shadow after each notification that can change its shape, and drop
    /// the observers with the window.
    fn observe_shadow(label: &str, panel: &NSWindow) {
        forget(label);
        let center = NSNotificationCenter::defaultCenter();
        let invalidate = RcBlock::new(|notification: NonNull<NSNotification>| {
            // SAFETY: AppKit passes a live notification for the duration of the call.
            let notification = unsafe { notification.as_ref() };
            if let Some(object) = notification.object() {
                if let Some(window) = object.downcast_ref::<NSWindow>() {
                    window.invalidateShadow();
                }
            }
        });
        let mut tokens = Vec::new();
        for name in shadow_notifications() {
            // SAFETY: the block only reads its notification, on the posting (main) thread.
            tokens.push(unsafe {
                center.addObserverForName_object_queue_usingBlock(
                    Some(name),
                    Some(panel),
                    None,
                    &invalidate,
                )
            });
        }
        let closing = label.to_owned();
        let closed = RcBlock::new(move |_: NonNull<NSNotification>| forget(&closing));
        // SAFETY: as above; the observers are removed before the window goes.
        tokens.push(unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(NSWindowWillCloseNotification),
                Some(panel),
                None,
                &closed,
            )
        });
        OBSERVERS.with(|observers| {
            observers
                .borrow_mut()
                .insert(label.to_owned(), Observers(tokens))
        });
    }

    /// A layer that is not in any window needs no main thread, so the layer half of the shape is
    /// tested on a bare `CALayer` and read back through the same public getters.
    #[cfg(test)]
    mod tests {
        use super::*;
        use objc2::runtime::AnyClass;

        fn new_layer() -> Retained<AnyObject> {
            let class = AnyClass::get(c"CALayer").expect("QuartzCore is linked with AppKit");
            unsafe { msg_send![class, layer] }
        }

        /// The sRGB channels of a layer color property, read back through `NSColor`.
        fn channels(layer: &AnyObject, getter: &str) -> [f64; 4] {
            let color: *const CGColor = match getter {
                "borderColor" => unsafe { msg_send![layer, borderColor] },
                "backgroundColor" => unsafe { msg_send![layer, backgroundColor] },
                other => panic!("{other}"),
            };
            assert!(!color.is_null(), "{getter} is set");
            let color: Retained<NSColor> =
                unsafe { msg_send![NSColor::class(), colorWithCGColor: color] };
            unsafe {
                [
                    msg_send![&*color, redComponent],
                    msg_send![&*color, greenComponent],
                    msg_send![&*color, blueComponent],
                    msg_send![&*color, alphaComponent],
                ]
            }
        }

        fn assert_close(actual: [f64; 4], expected: [f64; 4]) {
            for (actual, expected) in actual.into_iter().zip(expected) {
                assert!((actual - expected).abs() < 1e-6, "{actual} vs {expected}");
            }
        }

        #[test]
        fn the_layer_gets_the_radius_the_mask_the_border_and_the_first_frame_fill() {
            let layer = new_layer();
            unsafe { style_layer(&layer) };
            let radius: f64 = unsafe { msg_send![&*layer, cornerRadius] };
            let masks: Bool = unsafe { msg_send![&*layer, masksToBounds] };
            let width: f64 = unsafe { msg_send![&*layer, borderWidth] };
            assert_eq!(radius, 12.0);
            assert!(masks.as_bool(), "the web view must be clipped by the arc");
            assert_eq!(width, 1.0);
            assert_close(
                channels(&layer, "borderColor"),
                [210.0 / 255.0, 216.0 / 255.0, 220.0 / 255.0, 1.0],
            );
            // The fill is the panel family's first-frame color, opaque, so that the rounded shape
            // and not its corners holds it.
            assert_close(
                channels(&layer, "backgroundColor"),
                [238.0 / 255.0, 241.0 / 255.0, 239.0 / 255.0, 1.0],
            );
        }

        #[test]
        fn styling_a_layer_twice_leaves_the_same_shape() {
            let layer = new_layer();
            unsafe {
                style_layer(&layer);
                style_layer(&layer);
            }
            let radius: f64 = unsafe { msg_send![&*layer, cornerRadius] };
            assert_eq!(radius, 12.0);
            assert_close(
                channels(&layer, "borderColor"),
                [210.0 / 255.0, 216.0 / 255.0, 220.0 / 255.0, 1.0],
            );
        }
    }
}

#[cfg(windows)]
mod win32 {
    use tauri::{Runtime, WebviewWindow};
    use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;

    use super::{
        corner_request_result, CornerRequest, CORNER_PREFERENCE_ATTRIBUTE, CORNER_PREFERENCE_ROUND,
    };

    pub(super) fn apply<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
        let hwnd = window.hwnd().map_err(|error| error.to_string())?.0;
        let preference = CORNER_PREFERENCE_ROUND;
        // SAFETY: `hwnd` is the live panel's window, and the attribute takes a four-byte
        // `DWM_WINDOW_CORNER_PREFERENCE` that outlives the call.
        let result = unsafe {
            DwmSetWindowAttribute(
                hwnd,
                CORNER_PREFERENCE_ATTRIBUTE,
                (&raw const preference).cast(),
                std::mem::size_of_val(&preference) as u32,
            )
        };
        match corner_request_result(result) {
            CornerRequest::Applied => Ok(()),
            CornerRequest::Unsupported => {
                log::debug!(
                    "Panel {} keeps its square corners: this Windows does not know the corner \
                     preference",
                    window.label()
                );
                Ok(())
            }
            CornerRequest::Refused(code) => Err(format!(
                "DwmSetWindowAttribute refused the corner preference ({code:#010x})"
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_shape_is_twelve_points_with_a_one_pixel_border_in_the_subtle_border_color() {
        assert_eq!(CORNER_RADIUS, 12.0);
        assert_eq!(BORDER_WIDTH, 1.0);
        let css = include_str!("../../src/App.css");
        let Color(red, green, blue, alpha) = BORDER_COLOR;
        assert!(css.contains(&format!(
            "--cd-border-subtle: #{red:02x}{green:02x}{blue:02x};"
        )));
        assert_eq!(alpha, 0xff);
        // The fill under the web view is the panel family's own first-frame color, opaque.
        assert_eq!(PANEL_BACKGROUND.3, 0xff);
    }

    #[test]
    fn colors_reach_appkit_as_unit_channels() {
        assert_eq!(unit_rgba(Color(0, 0, 0, 0)), [0.0; 4]);
        assert_eq!(unit_rgba(Color(255, 255, 255, 255)), [1.0; 4]);
        let [red, green, blue, alpha] = unit_rgba(Color(0xd2, 0xd8, 0xdc, 0x80));
        assert_eq!(red, 210.0 / 255.0);
        assert_eq!(green, 216.0 / 255.0);
        assert_eq!(blue, 220.0 / 255.0);
        assert_eq!(alpha, 128.0 / 255.0);
    }

    #[test]
    fn the_corner_request_names_the_system_attribute_and_ignores_an_older_systems_refusal() {
        // dwmapi.h: DWMWA_WINDOW_CORNER_PREFERENCE and DWMWCP_ROUND.
        assert_eq!(CORNER_PREFERENCE_ATTRIBUTE, 33);
        assert_eq!(CORNER_PREFERENCE_ROUND, 2);
        assert_eq!(corner_request_result(0), CornerRequest::Applied);
        // Windows 10 does not know the attribute: E_INVALIDARG, not a failure to report.
        assert_eq!(
            corner_request_result(0x8007_0057_u32 as i32),
            CornerRequest::Unsupported
        );
        // Anything else is a real refusal and carries its code (E_FAIL here).
        assert_eq!(
            corner_request_result(0x8000_4005_u32 as i32),
            CornerRequest::Refused(0x8000_4005_u32 as i32)
        );
    }

    #[cfg(windows)]
    #[test]
    fn the_corner_request_constants_are_the_windows_sys_ones() {
        use windows_sys::Win32::Graphics::Dwm::{DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND};
        assert_eq!(
            CORNER_PREFERENCE_ATTRIBUTE,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32
        );
        assert_eq!(CORNER_PREFERENCE_ROUND, DWMWCP_ROUND);
    }
}
