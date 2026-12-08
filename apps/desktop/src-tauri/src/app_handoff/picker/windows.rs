use super::{picker_title, wait_for_pick, Picked, SetupLifetime};
use crate::app_handoff::dialog_foreground;
use std::{
    cell::RefCell,
    collections::HashMap,
    ffi::OsString,
    os::windows::ffi::OsStringExt,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tauri::WebviewWindow;
use tokio::sync::oneshot;
use windows::{
    core::{w, HRESULT, PCWSTR},
    Win32::{
        Foundation::{ERROR_CANCELLED, HWND},
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_APARTMENTTHREADED,
        },
        UI::{
            Shell::{
                Common::COMDLG_FILTERSPEC, FOLDERID_Programs, FileOpenDialog, IFileOpenDialog,
                IShellItem, SHGetKnownFolderItem, FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM,
                FOS_NOCHANGEDIR, FOS_NODEREFERENCELINKS, FOS_PATHMUSTEXIST, KF_FLAG_DEFAULT,
                SIGDN_FILESYSPATH,
            },
            WindowsAndMessaging::{KillTimer, SetTimer},
        },
    },
};

const CANCELLED: HRESULT = HRESULT::from_win32(ERROR_CANCELLED.0);

thread_local! {
    // A modal dialog dispatches timer callbacks on the same STA that owns the COM object.
    static ACTIVE: RefCell<HashMap<usize, (IFileOpenDialog, Arc<AtomicBool>)>> = RefCell::default();
}

struct DismissTimer(usize);

impl DismissTimer {
    fn start(dialog: &IFileOpenDialog, dismissed: Arc<AtomicBool>) -> windows::core::Result<Self> {
        // Windows assigns a timer ID when no HWND is supplied.
        let id = unsafe { SetTimer(None, 0, 100, Some(dismiss_if_requested)) };
        if id == 0 {
            return Err(windows::core::Error::from_win32());
        }
        ACTIVE.with_borrow_mut(|active| active.insert(id, (dialog.clone(), dismissed)));
        Ok(Self(id))
    }
}

impl Drop for DismissTimer {
    fn drop(&mut self) {
        let _ = unsafe { KillTimer(None, self.0) };
        ACTIVE.with_borrow_mut(|active| active.remove(&self.0));
    }
}

unsafe extern "system" fn dismiss_if_requested(_: HWND, _: u32, id: usize, _: u32) {
    let dialog = ACTIVE.with_borrow(|active| {
        active
            .get(&id)
            .filter(|(_, dismissed)| dismissed.load(Ordering::Acquire))
            .map(|(dialog, _)| dialog.clone())
    });
    if let Some(dialog) = dialog {
        let _ = unsafe { dialog.Close(CANCELLED) };
    }
}

struct ComApartment;

impl Drop for ComApartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn pick(
    owner: HWND,
    title: &str,
    dismissed: Arc<AtomicBool>,
    setup_picker: bool,
) -> windows::core::Result<Option<PathBuf>> {
    // Called on the document window's UI thread. COM objects are released before the apartment.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let _apartment = ComApartment;
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        let title: Vec<u16> = title.encode_utf16().chain(Some(0)).collect();
        dialog.SetTitle(PCWSTR(title.as_ptr()))?;
        dialog.SetFileTypes(&[COMDLG_FILTERSPEC {
            pszName: w!("Applications (*.exe)"),
            pszSpec: w!("*.exe"),
        }])?;
        // Keep shortcuts intact so identity validation can reject them.
        dialog.SetOptions(
            dialog.GetOptions()?
                | FOS_FORCEFILESYSTEM
                | FOS_FILEMUSTEXIST
                | FOS_PATHMUSTEXIST
                | FOS_NOCHANGEDIR
                | FOS_NODEREFERENCELINKS,
        )?;
        if let Ok(programs) =
            SHGetKnownFolderItem::<IShellItem>(&FOLDERID_Programs, KF_FLAG_DEFAULT, None)
        {
            let _ = dialog.SetDefaultFolder(&programs);
        }
        let dismissal = DismissTimer::start(&dialog, dismissed.clone())?;
        if dismissed.load(Ordering::Acquire) {
            return Ok(None);
        }
        // The system picker owns the modal foreground transition from its document window.
        if setup_picker && !dialog_foreground::activate_owner(owner.0) {
            dialog_foreground::flash_owner(owner.0);
        }
        let result = dialog.Show(Some(owner));
        drop(dismissal);
        if let Err(error) = result {
            return if error.code() == CANCELLED {
                Ok(None)
            } else {
                Err(error)
            };
        }
        let path = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let selected = PathBuf::from(OsString::from_wide(path.as_wide()));
        CoTaskMemFree(Some(path.0.cast()));
        Ok(Some(selected))
    }
}

pub(super) async fn platform_pick(
    window: &WebviewWindow,
    purpose: String,
    setup: Option<SetupLifetime>,
) -> Picked {
    let (tx, rx) = oneshot::channel();
    let dismissed = Arc::new(AtomicBool::new(false));
    let presented = dismissed.clone();
    let owner = window.clone();
    let setup_picker = setup.is_some();
    window
        .run_on_main_thread(move || {
            if tx.is_closed() || presented.load(Ordering::Acquire) {
                return;
            }
            let picked = owner
                .hwnd()
                .map_err(|_| "The native app picker has no document owner.")
                .and_then(|owner| {
                    pick(
                        HWND(owner.0),
                        &picker_title(&purpose),
                        presented,
                        setup_picker,
                    )
                    .map_err(|_| "The native app picker could not open.")
                });
            let _ = tx.send(picked.map_err(String::from));
        })
        .map_err(|error| error.to_string())?;
    wait_for_pick(rx, setup, || {
        dismissed.store(true, Ordering::Release);
    })
    .await
}
