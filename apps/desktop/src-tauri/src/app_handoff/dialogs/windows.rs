use super::{
    parse_native_answer,
    windows_template::{template, REMEMBER, WARNING_ICON},
    Answer, NativeAnswer, NativePrompt, Platform,
};
use crate::app_handoff::dialog_foreground;
use std::{
    cell::Cell,
    ptr::{null, null_mut},
    sync::{Arc, Mutex},
    thread,
};
use tauri::WebviewWindow;
use tokio::sync::watch;
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        HiDpi::{
            GetDpiForWindow, GetSystemMetricsForDpi, GetWindowDpiAwarenessContext,
            SetThreadDpiAwarenessContext,
        },
        Input::KeyboardAndMouse::SetFocus,
        WindowsAndMessaging::*,
    },
};

// DialogBox disables the owner until it returns. Serialize our boxes so one cannot re-enable
// the document while another still needs it disabled. Only dialog workers take this lock.
static MODAL: Mutex<()> = Mutex::new(());
const ACTIVATE_DIALOG: u32 = WM_APP + 1;

pub(super) fn show(
    window: &WebviewWindow,
    prompt: NativePrompt,
    invalidated: watch::Receiver<bool>,
    answer: Answer,
) -> Result<impl FnOnce(), String> {
    let owner = window.clone();
    let hwnd = Arc::new(Mutex::new(0usize));
    let published = hwnd.clone();
    // DialogBox runs its own message loop. Running it from a tao event handler would prevent
    // tao from dispatching further events until the dialog closes.
    thread::Builder::new()
        .name("app-handoff-confirmation".into())
        .spawn(move || {
            let result = show_modal(&owner, prompt, published, invalidated);
            let _ = answer.send(result);
        })
        .map_err(|error| format!("Could not start the app handoff confirmation: {error}"))?;
    Ok(move || {
        let hwnd = hwnd.lock().unwrap();
        if *hwnd != 0 {
            // WM_NCDESTROY clears this under the same lock, so it cannot target a later dialog.
            unsafe { PostMessageW(*hwnd as HWND, WM_CLOSE, 0, 0) };
        }
    })
}

fn show_modal(
    owner: &WebviewWindow,
    prompt: NativePrompt,
    hwnd: Arc<Mutex<usize>>,
    invalidated: watch::Receiver<bool>,
) -> Result<NativeAnswer, String> {
    let _modal = MODAL.lock().unwrap();
    if *invalidated.borrow() {
        return Ok(NativeAnswer::default());
    }
    let parent = owner
        .hwnd()
        .map_err(|_| "The confirmation has no document window.")?
        .0
        .cast();
    if *invalidated.borrow() {
        return Ok(NativeAnswer::default());
    }
    let dialog = Dialog {
        hwnd,
        invalidated,
        checkbox: Cell::new(None),
    };
    let template = template(&prompt);
    // The template is DWORD-aligned. The modal call owns the HWND on this thread and borrows
    // the template and dialog state through WM_NCDESTROY.
    let result = unsafe {
        SetThreadDpiAwarenessContext(GetWindowDpiAwarenessContext(parent));
        dialog_foreground::activate_owner(parent);
        DialogBoxIndirectParamW(
            GetModuleHandleW(null()),
            template.as_ptr().cast(),
            parent,
            Some(dialog_proc),
            (&dialog as *const Dialog) as LPARAM,
        )
    };
    if result == -1 {
        Err("Windows could not open the app handoff confirmation.".into())
    } else {
        Ok(parse_native_answer(
            Platform::Windows,
            result,
            dialog.checkbox.get(),
        ))
    }
}

struct Dialog {
    hwnd: Arc<Mutex<usize>>,
    invalidated: watch::Receiver<bool>,
    checkbox: Cell<Option<isize>>,
}

fn set_warning_icon(hwnd: HWND, dpi: u32) {
    // System icons require LR_SHARED. Windows owns the returned handle.
    unsafe {
        let icon = LoadImageW(
            null_mut(),
            IDI_WARNING,
            IMAGE_ICON,
            GetSystemMetricsForDpi(SM_CXICON, dpi),
            GetSystemMetricsForDpi(SM_CYICON, dpi),
            LR_SHARED,
        );
        if !icon.is_null() {
            let control = GetDlgItem(hwnd, WARNING_ICON.into());
            SendMessageW(control, STM_SETICON, icon as WPARAM, 0);
        }
    }
}

unsafe extern "system" fn dialog_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> isize {
    match message {
        WM_INITDIALOG => {
            let dialog = unsafe { &*(lparam as *const Dialog) };
            unsafe { SetWindowLongPtrW(hwnd, GWLP_USERDATA, lparam) };
            *dialog.hwnd.lock().unwrap() = hwnd as usize;
            if *dialog.invalidated.borrow() {
                unsafe { EndDialog(hwnd, IDCANCEL as isize) };
            } else {
                set_warning_icon(hwnd, unsafe { GetDpiForWindow(hwnd) });
                unsafe {
                    let checkbox = GetDlgItem(hwnd, REMEMBER.into());
                    if !checkbox.is_null() {
                        SendMessageW(checkbox, BM_SETCHECK, 0, 0);
                    }
                    SetFocus(GetDlgItem(hwnd, IDCANCEL));
                }
                // Focus the dialog after DialogBox has made it visible.
                unsafe { PostMessageW(hwnd, ACTIVATE_DIALOG, 0, 0) };
            }
            0 // The dialog procedure chose the initial focus.
        }
        ACTIVATE_DIALOG => {
            let data = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) };
            let owner = unsafe { GetWindow(hwnd, GW_OWNER) };
            if data != 0
                && !owner.is_null()
                && !*unsafe { &*(data as *const Dialog) }.invalidated.borrow()
                && !dialog_foreground::try_activate(hwnd)
            {
                dialog_foreground::flash_owner(owner);
            }
            1
        }
        WM_COMMAND if (wparam >> 16) as u32 == BN_CLICKED => {
            let id = (wparam & 0xffff) as i32;
            if matches!(id, IDOK | IDCANCEL) {
                let data = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) };
                if data != 0 {
                    let dialog = unsafe { &*(data as *const Dialog) };
                    let checkbox = unsafe { GetDlgItem(hwnd, REMEMBER.into()) };
                    if !checkbox.is_null() {
                        dialog
                            .checkbox
                            .set(Some(unsafe { SendMessageW(checkbox, BM_GETCHECK, 0, 0) }));
                    }
                }
                unsafe { EndDialog(hwnd, id as isize) };
                return 1;
            }
            0
        }
        WM_CLOSE => {
            unsafe { EndDialog(hwnd, IDCANCEL as isize) };
            1
        }
        WM_DPICHANGED => {
            let data = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) };
            if data != 0 {
                set_warning_icon(hwnd, (wparam & 0xffff) as u32);
            }
            0 // Let the dialog manager scale and position the controls.
        }
        WM_NCDESTROY => {
            let data = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) };
            if data != 0 {
                let dialog = unsafe { &*(data as *const Dialog) };
                *dialog.hwnd.lock().unwrap() = 0;
            }
            0
        }
        _ => 0,
    }
}
