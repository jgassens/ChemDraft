use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};

static SYSTEM_PICK_ACTIVE: AtomicBool = AtomicBool::new(false);

struct SystemPickGuard;

impl SystemPickGuard {
    fn acquire() -> Option<Self> {
        SYSTEM_PICK_ACTIVE
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for SystemPickGuard {
    fn drop(&mut self) {
        SYSTEM_PICK_ACTIVE.store(false, Ordering::Release);
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
#[cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]
pub(crate) enum PickColorOutcome {
    Picked { hex: String },
    Cancelled,
    Failed { message: String },
}

fn failed(message: impl Into<String>) -> PickColorOutcome {
    PickColorOutcome::Failed {
        message: message.into(),
    }
}

fn is_custom_color_dialog_label(label: &str) -> bool {
    label
        .strip_prefix("dialog-main-customColor-")
        .is_some_and(|slot| !slot.is_empty() && slot.bytes().all(|byte| byte.is_ascii_digit()))
}

#[cfg(any(target_os = "macos", target_os = "linux", test))]
fn hex_from_unit_rgb(red: f64, green: f64, blue: f64) -> Option<String> {
    if ![red, green, blue]
        .iter()
        .all(|value| value.is_finite() && (0.0..=1.0).contains(value))
    {
        return None;
    }
    let channel = |value: f64| (value * 255.0).round() as u8;
    Some(format!(
        "#{:02x}{:02x}{:02x}",
        channel(red),
        channel(green),
        channel(blue)
    ))
}

#[tauri::command]
pub(crate) async fn pick_screen_color(
    _app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> PickColorOutcome {
    if !is_custom_color_dialog_label(window.label()) {
        return failed("The system color picker is only available from the Custom Color dialog.");
    }
    let Some(_guard) = SystemPickGuard::acquire() else {
        return failed("Another color pick is still open.");
    };
    #[cfg(target_os = "macos")]
    {
        pick_macos(_app).await.unwrap_or_else(failed)
    }
    #[cfg(target_os = "linux")]
    {
        pick_linux(window).await.unwrap_or_else(failed)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        failed("This platform's color picker is the webview EyeDropper.")
    }
}

#[cfg(target_os = "macos")]
async fn pick_macos(app: tauri::AppHandle) -> Result<PickColorOutcome, String> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSColor, NSColorSampler, NSColorSpace};
    use std::sync::Mutex;
    use tokio::sync::oneshot;

    let (sender, receiver) = oneshot::channel::<Result<PickColorOutcome, String>>();
    let sender = Mutex::new(Some(sender));
    app.run_on_main_thread(move || {
        let Some(_marker) = MainThreadMarker::new() else {
            if let Some(sender) = sender.lock().ok().and_then(|mut slot| slot.take()) {
                let _ = sender.send(Err(
                    "The system color picker could not start on the main thread.".to_string(),
                ));
            }
            return;
        };
        let handler = block2::RcBlock::new(move |color: *mut NSColor| {
            let outcome = match unsafe { color.as_ref() } {
                None => Ok(PickColorOutcome::Cancelled),
                Some(color) => match color.colorUsingColorSpace(&NSColorSpace::sRGBColorSpace()) {
                    Some(srgb) => {
                        let (red, green, blue) = (
                            srgb.redComponent(),
                            srgb.greenComponent(),
                            srgb.blueComponent(),
                        );
                        hex_from_unit_rgb(red, green, blue)
                            .map(|hex| PickColorOutcome::Picked { hex })
                            .ok_or_else(|| {
                                "The picked color could not be converted to sRGB.".to_string()
                            })
                    }
                    None => Err("The picked color could not be converted to sRGB.".to_string()),
                },
            };
            if let Some(sender) = sender.lock().ok().and_then(|mut slot| slot.take()) {
                let _ = sender.send(outcome);
            }
        });
        let sampler = NSColorSampler::new();
        // SAFETY: AppKit is on the main thread and supplies either a valid color or nil on Esc.
        unsafe { sampler.showSamplerWithSelectionHandler(&handler) };
    })
    .map_err(|error| format!("The system color picker could not start: {error}"))?;

    receiver
        .await
        .map_err(|_| "The system color picker closed without an answer.".to_string())?
}

#[cfg(target_os = "linux")]
const PORTAL_NAME: &str = "org.freedesktop.portal.Desktop";

#[cfg(target_os = "linux")]
async fn close_portal_request(connection: &zbus::Connection, path: &str) {
    if let Ok(request) = zbus::Proxy::new(
        connection,
        PORTAL_NAME,
        path,
        "org.freedesktop.portal.Request",
    )
    .await
    {
        let _ = request
            .call_with_flags::<_, _, ()>("Close", zbus::proxy::MethodFlags::NoAutoStart.into(), &())
            .await;
    }
}

#[cfg(target_os = "linux")]
async fn pick_linux(window: tauri::WebviewWindow) -> Result<PickColorOutcome, String> {
    use futures_lite::StreamExt;
    use std::{collections::HashMap, time::Duration};
    use zbus::zvariant::{OwnedObjectPath, Value};
    use zbus::{Connection, Proxy};

    let mut connection = None;
    let mut request_path = None;
    let outcome = tokio::select! {
        result = async {
            let mut random = [0_u8; 16];
            getrandom::fill(&mut random)
                .map_err(|_| "The system color picker could not start securely.".to_string())?;
            let token = format!("chemdraft_pick_color_{}", random.iter().map(|byte| format!("{byte:02x}")).collect::<String>());
            let bus = Connection::session().await
                .map_err(|_| "The desktop portal is unavailable: no session bus.".to_string())?;
            connection = Some(bus.clone());
            let sender = bus.unique_name()
                .ok_or_else(|| "The desktop portal is unavailable: no bus name.".to_string())?
                .as_str().trim_start_matches(':').replace('.', "_");
            let expected_path = format!("/org/freedesktop/portal/desktop/request/{sender}/{token}");
            request_path = Some(expected_path.clone());

            // SignalStream queues an early response while PickColor is returning its handle.
            let request = Proxy::new(&bus, PORTAL_NAME, expected_path.as_str(), "org.freedesktop.portal.Request").await
                .map_err(|error| format!("The desktop portal is unavailable: {error}"))?;
            let mut responses = request.receive_signal("Response").await
                .map_err(|error| format!("The desktop portal is unavailable: {error}"))?;
            let portal = Proxy::new(&bus, PORTAL_NAME, "/org/freedesktop/portal/desktop", "org.freedesktop.portal.Screenshot").await
                .map_err(|error| format!("The desktop portal is unavailable: {error}"))?;
            let mut options: HashMap<&str, Value> = HashMap::new();
            options.insert("handle_token", Value::from(token.as_str()));
            // There is no portal parent identifier for this utility window; an empty parent is accepted.
            let handle: OwnedObjectPath = portal.call("PickColor", &("", options)).await
                .map_err(|error| format!("The desktop portal refused the color pick: {error}"))?;
            request_path = Some(handle.to_string());
            if handle.as_str() != expected_path {
                return Err("The desktop portal returned an unexpected request handle.".to_string());
            }
            match responses.next().await {
                Some(message) => portal_message_outcome(&message),
                None => Err("The desktop portal closed before returning a color.".to_string()),
            }
        } => result,
        _ = tokio::time::sleep(Duration::from_secs(120)) => {
            Err("The desktop's color picker didn't answer.".to_string())
        },
        _ = async {
            while window.is_visible().unwrap_or(false) {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        } => Ok(PickColorOutcome::Cancelled),
    };
    if let (Some(connection), Some(path)) = (connection, request_path) {
        let _ = tokio::time::timeout(
            Duration::from_secs(1),
            close_portal_request(&connection, &path),
        )
        .await;
    }
    outcome
}

#[cfg(target_os = "linux")]
fn portal_message_outcome(message: &zbus::Message) -> Result<PickColorOutcome, String> {
    use std::collections::HashMap;
    use zbus::zvariant::OwnedValue;
    let (response, results): (u32, HashMap<String, OwnedValue>) = message
        .body()
        .deserialize()
        .map_err(|_| "The desktop portal sent an unreadable answer.".to_string())?;
    portal_outcome(
        response,
        results.get("color").and_then(unit_rgb_from_portal_value),
    )
}

#[cfg(target_os = "linux")]
fn unit_rgb_from_portal_value(value: &zbus::zvariant::OwnedValue) -> Option<(f64, f64, f64)> {
    use zbus::zvariant::Value;
    let Value::Structure(structure) = &**value else {
        return None;
    };
    match structure.fields() {
        [Value::F64(red), Value::F64(green), Value::F64(blue)] => Some((*red, *green, *blue)),
        _ => None,
    }
}

#[cfg(any(target_os = "linux", test))]
fn portal_outcome(
    response: u32,
    color: Option<(f64, f64, f64)>,
) -> Result<PickColorOutcome, String> {
    match response {
        0 => color
            .and_then(|(red, green, blue)| hex_from_unit_rgb(red, green, blue))
            .map(|hex| PickColorOutcome::Picked { hex })
            .ok_or_else(|| "The desktop portal returned no usable color.".to_string()),
        // KDE also reports some backend failures as response 1; the protocol cannot distinguish them.
        1 => Ok(PickColorOutcome::Cancelled),
        other => Err(format!(
            "The desktop portal ended the color pick without a color (response {other})."
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caller_must_be_a_custom_color_dialog() {
        assert!(is_custom_color_dialog_label("dialog-main-customColor-1"));
        assert!(is_custom_color_dialog_label("dialog-main-customColor-42"));
        for label in [
            "main",
            "dialog-main-customColor-",
            "dialog-main-customColor-x",
            "dialog-main-customColor-1x",
            "dialog-main-pageSize-1",
        ] {
            assert!(!is_custom_color_dialog_label(label), "{label}");
        }
    }

    #[test]
    fn srgb_channels_round_to_hex() {
        assert_eq!(hex_from_unit_rgb(0.2, 0.4, 0.6).as_deref(), Some("#336699"));
        assert_eq!(hex_from_unit_rgb(0.0, 0.0, 0.0).as_deref(), Some("#000000"));
        assert_eq!(hex_from_unit_rgb(1.0, 1.0, 1.0).as_deref(), Some("#ffffff"));
    }

    #[test]
    fn portal_replies_distinguish_color_cancel_and_failure() {
        assert_eq!(
            portal_outcome(0, Some((0.2, 0.4, 0.6))),
            Ok(PickColorOutcome::Picked {
                hex: "#336699".to_string()
            })
        );
        assert_eq!(portal_outcome(1, None), Ok(PickColorOutcome::Cancelled));
        for response in [2, 3, u32::MAX] {
            assert!(matches!(
                portal_outcome(response, None),
                Err(message) if message.contains("without a color")
            ));
        }
    }

    #[test]
    fn malformed_portal_colors_fail_instead_of_being_clamped() {
        for color in [
            None,
            Some((-0.1, 0.4, 0.6)),
            Some((0.2, 1.1, 0.6)),
            Some((0.2, 0.4, f64::NAN)),
            Some((f64::INFINITY, 0.4, 0.6)),
        ] {
            assert!(portal_outcome(0, color).is_err(), "{color:?}");
        }
    }

    #[test]
    fn system_pick_guard_is_exclusive_and_releases_on_drop() {
        let first = SystemPickGuard::acquire().unwrap();
        assert!(SystemPickGuard::acquire().is_none());
        drop(first);
        assert!(SystemPickGuard::acquire().is_some());
    }

    #[test]
    fn outcome_serializes_with_a_stable_status_and_reason() {
        assert_eq!(
            serde_json::to_value(PickColorOutcome::Picked {
                hex: "#336699".to_string()
            })
            .unwrap(),
            serde_json::json!({"status": "picked", "hex": "#336699"})
        );
        assert_eq!(
            serde_json::to_value(PickColorOutcome::Cancelled).unwrap(),
            serde_json::json!({"status": "cancelled"})
        );
        assert_eq!(
            serde_json::to_value(failed("no portal")).unwrap(),
            serde_json::json!({"status": "failed", "message": "no portal"})
        );
    }
}
