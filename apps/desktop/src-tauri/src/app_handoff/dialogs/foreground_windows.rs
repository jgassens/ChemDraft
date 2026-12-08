use windows_sys::Win32::{
    Foundation::HWND,
    System::Threading::GetCurrentProcessId,
    UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, FlashWindowEx, GetForegroundWindow, IsIconic,
        SetForegroundWindow, ShowWindowAsync, FLASHWINFO, FLASHW_ALL, SW_RESTORE,
    },
};

pub(super) fn activate_owner(owner: HWND) -> bool {
    unsafe {
        if IsIconic(owner) != 0 {
            ShowWindowAsync(owner, SW_RESTORE);
        }
        // Preserve foreground permission across the handoff to the modal dialog when Windows
        // grants it. Only ChemDraft's process is eligible through this call.
        AllowSetForegroundWindow(GetCurrentProcessId());
    }
    try_activate(owner)
}

pub(super) fn try_activate(window: HWND) -> bool {
    unsafe { GetForegroundWindow() == window || SetForegroundWindow(window) != 0 }
}

pub(super) fn flash_owner(owner: HWND) {
    // Windows may deny foreground access while the companion owns it. Alert the user through
    // the document's taskbar button, where Windows can also reveal the owned modal on click.
    unsafe {
        FlashWindowEx(&FLASHWINFO {
            cbSize: size_of::<FLASHWINFO>() as u32,
            hwnd: owner,
            dwFlags: FLASHW_ALL,
            uCount: 3,
            dwTimeout: 0,
        });
    }
}
