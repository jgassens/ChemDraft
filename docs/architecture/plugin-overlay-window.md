# Plugin overlay window (native side)

A plugin's canvas overlay is an icon in the drawing that opens into a prompt box. On the desktop the
open box is its own native window, so the user can drag it anywhere, onto another display too
(AGENTS.md §12). The icon stays in the drawing, and the web build keeps the box in the page. This page
covers the Rust side (`apps/desktop/src-tauri/src/plugin_overlay_window.rs`). The page itself,
`/?window=pluginOverlay`, and its messages come in a later step.

## Opening

`open_plugin_overlay_window(pluginId, overlayId, title, focus)` returns the window label. Only the
document window may call it. The capability is `capabilities/plugin-overlay-window.json`, and the
command also checks the caller.

- **Label.** Rust makes the label: `plugin-panel-v1o<hex plugin id>x<hex overlay id>`, using
  lowercase UTF-8 hex. Two different id pairs never give the same label, and every character is one
  Tauri allows. `open_plugin_panel_window` refuses a panel id whose label would start with
  `plugin-panel-v1o`, so a panel can never take this label.
- **Page.** `/?window=pluginOverlay&windowId=<label without plugin-panel->`.
- **Build.** The window is built by `build_or_show_plugin_panel` as `PluginPanelWindowKind::Chat`.
  It shares the panel builder: undecorated, resizable, with a shadow and no taskbar entry, owned by
  the document on Windows and Linux and a child window on macOS. It is `focusable(true)`,
  `focused(false)` and `accept_first_mouse(true)`, with a least size of 320 × 320. It is also
  `minimizable(false)` and `maximizable(false)`, because Windows minimized or maximized it on
  Win+Down and Win+Up and it did not come back. Only the caption-button styles go: Windows
  `WS_MINIMIZEBOX` and `WS_MAXIMIZEBOX`, and macOS `Miniaturizable` and the zoom button. The resize
  edges come from `resizable(true)` (Windows `WS_SIZEBOX`, which Tauri's undecorated resize border
  checks, and macOS `Resizable`). GTK ignores both settings. A reveal still un-minimizes a window
  that was minimized by other means, without activating it (`SW_SHOWNOACTIVATE` on Windows).
- **First reveal.** Every first open stays hidden until its page calls `ackFirstPaint()`, including
  an open that a prompt, number box or minimize deferred.
  `capabilities/plugin-overlay-first-paint.json` grants `window_first_paint` to
  `plugin-panel-v1o*` only. If the page never acknowledges, a 5 s fallback shows the window anyway.
  The reveal is for the latest open of the label at that moment (see below), and does nothing if
  ChemDraft is quitting or no open is the latest request. While a native prompt or number box is up,
  or a restore is still waiting for the document window, it hands the window to the suspension,
  which shows it without focus when that ends. If the suspension is only finishing the restore pass
  that built the window, the reveal shows it at once.

## The latest request

What is pending for a chat window belongs to the latest request for its label
(`plugin_overlay_window::Requests`): the first reveal, an open deferred by the suspension, and a
suspension restore. Each of these is a new request:

- an open (the command takes an id before it waits for the creation lock)
- a hide from the document (`hide_plugin_panel_from_main`, which acts before it looks the window up,
  so a first open still being built or deferred is cancelled too)
- a native close and the window's own close control
- a document page load (`hide_all_for_document_load`)

A hide, close or load removes the label's open (`forget`) and takes it out of the suspension, so a
window the document hid never comes back by itself. A build, a reopen or a resumed deferred open
acts only while its open is still the latest (`take_over`). An open that comes while the window
still waits for its first paint takes the pending reveal over, with its own `focus`. This also
covers the reloaded page that reopens a window the old page opened.

## Place and size

The first open puts the window right of the document window if the whole window fits there in the
display's work area. Otherwise it goes left of the document window, and failing that over the
document window's right edge, inside the work area. The default size is 390 × 540.

After that the window keeps its own remembered frame, under `pluginOverlays` in the toolset layout
file, separate from `pluginPanels`. That frame is saved on move, resize and close. A remembered place
that no display shows well enough to grab the header is not used: the window opens at the first
placement, at its remembered size. There is no greatest size except the display's.

## Focus

A panel is non-activating and takes the keyboard only through the panel input lease. The chat window
is an ordinary key window instead. `is_plugin_overlay_window_label` is the one test for where the two
differ:

| Place | Panel | Chat window |
|---|---|---|
| Creation | `focusable(false)` | `focusable(true)` |
| Reveal (`reveal_plugin_panel`) | `set_focusable(false)` after the show | left focusable |
| Input lease (`is_input_focus_window_label`) | yes | no: `register_/set_plugin_panel_input_focus` refuse it |
| Page load | lease reset, `set_focusable(false)` | nothing |
| macOS `configure_analysis_window_traits` | `NonactivatingPanel` added | not added |
| Windows | `WS_EX_NOACTIVATE` and focus subclass (`install_input_focus`) | resize border only (`install_resize_border`) |
| Linux forwarded shortcuts | need the lease's confirmed focus | need only the focused window |

The `focus` argument decides what an open does with the keyboard:

- With `focus: true`, the window becomes key only while ChemDraft is already the active
  application. It never brings ChemDraft in front of another program.
  - On macOS and Windows this goes through `make_key_if_app_active`, the gate the palette input lease
    uses: `makeKeyWindow` while `NSApp.isActive`, or `SetActiveWindow` while the foreground window
    belongs to ChemDraft.
  - On Linux the window takes the keyboard the way a dialog does: the click's user time is recorded
    at the open, then `dialog_focus_linux::prepare_show` runs and `set_focus` follows. All of this
    happens only while a ChemDraft window has toplevel focus.
- With `focus: false`, the window is shown the way a panel is shown and the keyboard stays where it
  was.

The first reveal can come long after the open (a cold page, the fallback), so it takes the keyboard
only if all of these hold (`first_reveal_takes_keyboard`):

- the open asked for focus and was not deferred
- ChemDraft is active
- the document window is the focused window at that moment, not a dialog or another ChemDraft
  window the user has moved to
- at most 2 s have passed since the open was asked for

Otherwise the window is shown without focus. Reopening a window that has already painted is
immediate and uses `focus` as above. Restores and deferred opens after a prompt, a number box or a
minimize never take focus.

## Lists it joins through the `plugin-panel-` prefix

The window is in all of these lists automatically:

- the utility suspension (prompts, number boxes, minimize)
- canvas occlusion: a shown chat window covers the canvas
- macOS child-window parenting and its re-attachment when the document gets focus
- native close: hidden, with `chemdraft://plugin-panel-window-closed` sent to the document with the
  label. While quitting, the window is destroyed instead. For a chat window this is also a new
  request (see above).
- utility stacking and screen-capture hiding
- the panel capabilities, including `hide_plugin_panel_window` for its own close control
- `hide_plugin_panel_from_main`, so the document can hide it (for a chat window, also a new request)

A document page load hides every chat window and cancels whatever was pending for any of them.
