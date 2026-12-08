use super::{command_line::Platform, identity};
use std::path::PathBuf;
use std::time::Duration;
use std::time::Instant;
use tauri::WebviewWindow;
use tokio::sync::oneshot;

#[cfg(windows)]
#[path = "picker/windows.rs"]
mod windows_picker;
#[cfg(windows)]
use windows_picker::platform_pick;

pub(super) const TIMED_OUT: &str = "The app picker timed out.";
const SETUP_PICKER_TIMEOUT: Duration = Duration::from_secs(240);
#[cfg(any(target_os = "macos", windows, test))]
const DISMISS_GRACE: Duration = Duration::from_secs(2);
type Picked = Result<Option<PathBuf>, String>;
pub(super) type SetupLifetime = (oneshot::Receiver<()>, Instant);

#[cfg(target_os = "macos")]
type Answer = oneshot::Sender<Picked>;

#[cfg(target_os = "macos")]
#[derive(Default)]
struct PickerWindow {
    handle: Option<usize>,
    dismissed: bool,
}

pub(super) async fn while_armed<T>(
    arm: &super::arming::Arm,
    pick: impl FnOnce(SetupLifetime) -> T,
) -> Picked
where
    T: std::future::Future<Output = Picked>,
{
    let mut ended = arm.cancellation();
    let (cancel, cancelled) = oneshot::channel();
    let choice = pick((cancelled, arm.deadline()));
    tokio::pin!(choice);
    tokio::select! {
        biased;
        _ = async { let _ = ended.wait_for(|invalid| *invalid).await; } => {
            drop(cancel);
            // Drive the native dismissal to completion, even when an answer races it.
            let _ = choice.await;
            Err("The app handoff invocation ended while choosing an app.".into())
        }
        result = &mut choice => result,
    }
}

pub(super) fn setup_lifetime((cancel, deadline): SetupLifetime) -> SetupLifetime {
    (cancel, deadline.min(Instant::now() + SETUP_PICKER_TIMEOUT))
}

pub(super) async fn pick(
    window: &WebviewWindow,
    platform: Platform,
    purpose: String,
    setup: Option<SetupLifetime>,
) -> Picked {
    let picked = platform_pick(window, purpose, setup).await?;
    if picked
        .as_ref()
        .is_some_and(|path| !identity::valid_pick(platform, path))
    {
        return Err(match platform {
            Platform::Mac => "Choose the destination's .app bundle.",
            Platform::Windows => "Choose the destination's .exe file in its install folder. Shortcuts and scripts are unsupported.",
        }.into());
    }
    Ok(picked)
}

#[cfg(any(target_os = "macos", windows, test))]
pub(super) async fn wait_for_pick(
    mut answer: oneshot::Receiver<Picked>,
    setup: Option<SetupLifetime>,
    dismiss: impl FnOnce(),
) -> Picked {
    if let Some((mut cancelled, deadline)) = setup {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let error = tokio::select! {
            biased;
            _ = &mut cancelled => "This app chooser does not belong to an active plugin setup.",
            _ = tokio::time::sleep(remaining) => TIMED_OUT,
            result = &mut answer => return result.map_err(|_| "The app picker closed unexpectedly.")?,
        };
        // Give the platform time to close. A choice racing with dismissal is discarded.
        dismiss();
        let _ = tokio::time::timeout(DISMISS_GRACE, &mut answer).await;
        return Err(error.into());
    }
    answer
        .await
        .map_err(|_| "The app picker closed unexpectedly.")?
}

#[cfg(target_os = "macos")]
async fn platform_pick(
    window: &WebviewWindow,
    purpose: String,
    setup: Option<SetupLifetime>,
) -> Picked {
    use block2::RcBlock;
    use objc2::{rc::Retained, MainThreadMarker};
    use objc2_app_kit::{NSModalResponseCancel, NSModalResponseOK, NSOpenPanel, NSWindow};
    use objc2_foundation::{NSArray, NSString, NSURL};
    use std::{
        cell::RefCell,
        sync::{Arc, Mutex},
    };

    let (tx, rx) = tokio::sync::oneshot::channel();
    let picker = Arc::new(Mutex::new(PickerWindow::default()));
    let presented = picker.clone();
    let owner = window.clone();
    let setup_picker = setup.is_some();
    window
        .run_on_main_thread(move || {
            let (Some(main), Ok(raw_owner)) = (MainThreadMarker::new(), owner.ns_window()) else {
                let _ = tx.send(Err("The native app picker has no document owner.".into()));
                return;
            };
            // The document and panel are AppKit windows on the main thread.
            let owner = unsafe { &*raw_owner.cast::<NSWindow>() };
            let panel = NSOpenPanel::openPanel(main);
            panel.setMessage(Some(&NSString::from_str(&picker_title(&purpose))));
            panel.setDirectoryURL(Some(&NSURL::fileURLWithPath_isDirectory(
                &NSString::from_str("/Applications"),
                true,
            )));
            panel.setCanChooseFiles(true);
            panel.setCanChooseDirectories(false);
            // Match the existing file dialog's extension filter without adding another framework.
            #[allow(deprecated)]
            panel.setAllowedFileTypes(Some(&NSArray::from_retained_slice(&[NSString::from_str(
                "app",
            )])));
            {
                let mut state = presented.lock().unwrap();
                if state.dismissed {
                    let _ = tx.send(Ok(None));
                    return;
                }
                state.handle = Some(Retained::as_ptr(&panel) as usize);
            }
            let answer: RefCell<Option<Answer>> = RefCell::new(Some(tx));
            let picked_panel = panel.clone();
            let completed = RcBlock::new(move |response| {
                presented.lock().unwrap().handle = None;
                picked_panel.orderOut(None);
                let result = if response == NSModalResponseOK {
                    picked_panel
                        .URL()
                        .and_then(|url| url.path())
                        .map(|path| Some(PathBuf::from(path.to_string())))
                        .ok_or_else(|| "Choose a local .app bundle.".into())
                } else if response == NSModalResponseCancel {
                    Ok(None)
                } else {
                    Err("The native app picker could not open.".into())
                };
                if let Some(answer) = answer.borrow_mut().take() {
                    let _ = answer.send(result);
                }
            });
            if setup_picker {
                super::dialog_foreground::activate_owner(main, owner);
            }
            panel.beginSheetModalForWindow_completionHandler(owner, &completed);
            if setup_picker {
                super::dialog_foreground::order_sheet_front(owner, &panel);
            }
        })
        .map_err(|error| error.to_string())?;
    wait_for_pick(rx, setup, || {
        picker.lock().unwrap().dismissed = true;
        let owner = window.clone();
        let _ = window.run_on_main_thread(move || {
            let id = picker.lock().unwrap().handle;
            if let (Some(id), Ok(raw_owner)) = (id, owner.ns_window()) {
                let owner = unsafe { &*raw_owner.cast::<NSWindow>() };
                // Match this picker among the visible and queued sheets.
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
    .await
}

#[cfg(any(target_os = "macos", windows))]
fn picker_title(purpose: &str) -> String {
    if purpose.is_empty() {
        "Choose an app".into()
    } else {
        format!("Choose an app — {purpose}")
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
async fn platform_pick(
    _window: &WebviewWindow,
    _purpose: String,
    _setup: Option<SetupLifetime>,
) -> Picked {
    Err("The handoff app picker is available on macOS and Windows.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_choice_that_wins_the_deadline_is_returned_without_dismissing() {
        let (_setup, cancelled) = oneshot::channel();
        let (answer, reply) = oneshot::channel();
        let choice = PathBuf::from("Chosen app");
        answer.send(Ok(Some(choice.clone()))).unwrap();
        let picked = wait_for_pick(
            reply,
            Some((cancelled, Instant::now() + Duration::from_secs(60))),
            || {
                panic!("picker dismissed after a choice");
            },
        )
        .await
        .unwrap();
        assert_eq!(picked, Some(choice));
    }

    #[tokio::test]
    async fn a_picker_that_never_acknowledges_dismissal_still_times_out() {
        let (_setup, cancelled) = oneshot::channel();
        let (_answer, reply) = oneshot::channel();
        let dismissed = std::cell::Cell::new(false);
        let picked = tokio::time::timeout(
            DISMISS_GRACE + Duration::from_secs(5),
            wait_for_pick(reply, Some((cancelled, Instant::now())), || {
                dismissed.set(true)
            }),
        )
        .await
        .unwrap();
        assert!(dismissed.get());
        assert!(picked.unwrap_err().contains("The app picker timed out"));
    }
}
