use objc2::MainThreadMarker;
use objc2_app_kit::{NSApplication, NSWindow};

pub(super) fn activate_owner(main: MainThreadMarker, owner: &NSWindow) {
    #[allow(deprecated)] // Keep support for the older macOS versions we ship for.
    NSApplication::sharedApplication(main).activateIgnoringOtherApps(true);
    if owner.isMiniaturized() {
        owner.deminiaturize(None);
    }
    owner.makeKeyAndOrderFront(None);
    owner.orderFrontRegardless();
}

pub(super) fn order_sheet_front(owner: &NSWindow, sheet: &NSWindow) {
    // AppKit may queue the sheet behind another modal. Only order it once attached.
    if owner
        .attachedSheet()
        .is_some_and(|attached| std::ptr::eq(&*attached, sheet))
    {
        sheet.orderFrontRegardless();
    }
}
