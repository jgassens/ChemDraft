use std::collections::BTreeMap;

use tauri::ipc::Origin;
use tauri::utils::{
    acl::{capability::Capability, manifest::Manifest, resolved::Resolved},
    platform::Target,
};

fn assert_shipped_access(label: &str, commands: &[&str], allowed: bool) {
    // These are the build.rs outputs consumed by generate_context!(), including every app
    // capability and the locked core/plugin manifests. Resolve them exactly as Tauri does,
    // without a display or a second generate_context!() (which duplicates macOS plist symbols).
    let acl: BTreeMap<String, Manifest> = serde_json::from_str(include_str!(concat!(
        env!("OUT_DIR"),
        "/acl-manifests.json"
    )))
    .expect("generated permission manifests");
    let capabilities: BTreeMap<String, Capability> =
        serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/capabilities.json")))
            .expect("generated app capabilities");
    let resolved =
        Resolved::resolve(&acl, capabilities, Target::current()).expect("resolve shipped ACL");
    let authority = tauri::runtime_authority!(acl, resolved);
    for command in commands {
        assert_eq!(
            authority
                .resolve_access(command, label, label, &Origin::Local)
                .is_some(),
            allowed,
            "shipped ACL: {label} access to {command} must be {allowed}"
        );
    }
}

#[test]
fn main_can_emit_panel_snapshots_and_replies() {
    // Tauri 2.11.2 applies denies by origin, ignoring their capability's window patterns.
    // A panel-only deny therefore breaks main too; checking strings or window globs misses it.
    assert_shipped_access("main", &["plugin:event|emit", "plugin:event|emit_to"], true);
}

#[test]
fn panels_cannot_bypass_authenticated_forwarders_with_event_emission() {
    assert_shipped_access(
        "plugin-panel-x",
        &["plugin:event|emit", "plugin:event|emit_to"],
        false,
    );
}

#[test]
fn panels_can_forward_requests_and_subscribe_to_replies() {
    assert_shipped_access(
        "plugin-panel-x",
        &[
            "plugin_panel_action_forward",
            "plugin_panel_event_forward",
            "plugin:event|listen",
            "plugin:event|unlisten",
        ],
        true,
    );
}

#[test]
fn only_the_document_window_can_hide_panels_on_their_behalf() {
    let command = ["hide_plugin_panel_from_main"];
    assert_shipped_access("main", &command, true);
    for label in [
        "plugin-panel-x",
        "preferences",
        "toolset-core-main",
        "dialog-main-engineInstall-1",
        "toolset-popover-core-art",
        "toolset-tooltip",
        "spin3d-debugger",
    ] {
        assert_shipped_access(label, &command, false);
    }
    let capability: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/plugin-panel-hide.json")).unwrap();
    assert_eq!(capability["windows"], serde_json::json!(["main"]));
    assert_eq!(
        capability["permissions"],
        serde_json::json!(["allow-hide-plugin-panel-from-main"])
    );
}

#[test]
fn only_panels_can_control_their_native_window_state() {
    let controls = ["set_plugin_panel_full_size", "hide_plugin_panel_window"];
    assert_shipped_access("plugin-panel-x", &controls, true);
    for label in [
        "main",
        "preferences",
        "toolset-core-main",
        "dialog-export",
        "spin3d-debugger",
    ] {
        assert_shipped_access(label, &controls, false);
    }
    let capability: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/plugin-panel.json")).unwrap();
    let permissions: Vec<_> = capability["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().unwrap())
        .collect();
    assert_eq!(
        permissions,
        vec![
            "core:app:default",
            "core:path:default",
            "core:image:default",
            "core:resources:default",
            "core:event:allow-listen",
            "core:event:allow-unlisten",
            "allow-plugin-panel-action-forward",
            "allow-plugin-panel-event-forward",
            "allow-register-plugin-panel-input-focus",
            "allow-set-plugin-panel-input-focus",
            "allow-set-plugin-panel-full-size",
            "allow-hide-plugin-panel-window",
        ]
    );
    assert_shipped_access(
        "plugin-panel-x",
        &[
            "plugin:fs|write_file",
            "plugin:dialog|open",
            "plugin:dialog|save",
            "plugin:dialog|message",
            "read_clipboard_payload",
            "write_clipboard_items",
            "replace_clipboard_copy",
            "write_clipboard_text_items",
            "write_clipboard_image",
            "open_plugin_panel_window",
            "plugin:window|get_all_windows",
            "plugin:window|hide",
            "plugin:window|set_position",
            "plugin:window|set_size",
            "plugin:window|outer_position",
            "plugin:window|scale_factor",
            "plugin:window|start_dragging",
            "plugin:window|close",
            "plugin:window|set_focus",
            "plugin:window|maximize",
            "plugin:webview|get_all_webviews",
        ],
        false,
    );
}

#[test]
fn only_the_document_window_can_open_overlay_windows() {
    let command = ["open_plugin_overlay_window"];
    assert_shipped_access("main", &command, true);
    for label in [
        "plugin-panel-x",
        "plugin-panel-v1o61x62",
        "preferences",
        "toolset-core-main",
        "toolset-popover-core-art",
        "toolset-tooltip",
        "dialog-main-engineInstall-1",
        "spin3d-debugger",
    ] {
        assert_shipped_access(label, &command, false);
    }
    let capability: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/plugin-overlay-window.json")).unwrap();
    assert_eq!(capability["windows"], serde_json::json!(["main"]));
    assert_eq!(
        capability["permissions"],
        serde_json::json!(["allow-open-plugin-overlay-window"])
    );
}

#[test]
fn only_the_document_window_can_read_the_clipboard_file_list() {
    // Listing and allowing the listed files: the document's only, each command also checking the
    // caller's label (clipboard_files.rs `authorize`).
    let command = ["read_clipboard_file_paths", "grant_clipboard_files"];
    assert_shipped_access("main", &command, true);
    for label in [
        "plugin-panel-x",
        "plugin-panel-v1o61x62",
        "preferences",
        "toolset-core-main",
        "toolset-popover-core-art",
        "toolset-tooltip",
        "dialog-main-engineInstall-1",
        "file-warnings",
        "spin3d-debugger",
    ] {
        assert_shipped_access(label, &command, false);
    }
    let capability: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/clipboard-file-paste.json")).unwrap();
    assert_eq!(capability["windows"], serde_json::json!(["main"]));
    assert_eq!(
        capability["permissions"],
        serde_json::json!([
            "allow-read-clipboard-file-paths",
            "allow-grant-clipboard-files"
        ])
    );
    // No other capability grants either.
    for file in std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities")).unwrap() {
        let path = file.unwrap().path();
        if path.file_name().unwrap() != "clipboard-file-paste.json"
            && path
                .extension()
                .is_some_and(|extension| extension == "json")
        {
            let text = std::fs::read_to_string(&path).unwrap();
            assert!(
                !text.contains("read-clipboard-file-paths")
                    && !text.contains("grant-clipboard-files"),
                "{path:?}"
            );
        }
    }
}

#[test]
fn an_overlay_window_keeps_the_panel_grants_and_adds_only_its_first_paint() {
    let chat = "plugin-panel-v1o61x62";
    // Its own close control, the authenticated forwarders and listeners, as any panel.
    assert_shipped_access(
        chat,
        &[
            "hide_plugin_panel_window",
            "plugin_panel_action_forward",
            "plugin_panel_event_forward",
            "plugin:event|listen",
            "plugin:event|unlisten",
            "window_first_paint",
        ],
        true,
    );
    // The document hides it on its behalf with the panel command.
    assert_shipped_access("main", &["hide_plugin_panel_from_main"], true);
    // No emission, clipboard, generic window control or opening of windows.
    assert_shipped_access(
        chat,
        &[
            "plugin:event|emit",
            "plugin:event|emit_to",
            "open_plugin_panel_window",
            "open_plugin_overlay_window",
            "hide_plugin_panel_from_main",
            "read_clipboard_payload",
            "read_clipboard_file_paths",
            "grant_clipboard_files",
            "plugin:window|set_focus",
            "plugin:window|show",
            "plugin:window|set_position",
            "route_toolset_command",
        ],
        false,
    );
    // Other panels do not get the first-paint reveal.
    assert_shipped_access("plugin-panel-v1x61x62", &["window_first_paint"], false);
    let capability: serde_json::Value = serde_json::from_str(include_str!(
        "../capabilities/plugin-overlay-first-paint.json"
    ))
    .unwrap();
    assert_eq!(
        capability["windows"],
        serde_json::json!(["plugin-panel-v1o*"])
    );
    assert_eq!(
        capability["permissions"],
        serde_json::json!(["allow-window-first-paint"])
    );
}
