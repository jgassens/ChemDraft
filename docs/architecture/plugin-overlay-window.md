# Plugin overlay window (native side)

A plugin's canvas overlay is an icon in the drawing that opens into a prompt box. On the desktop the
open box is its own native window, so the user can drag it anywhere, onto another display too
(AGENTS.md §12). The icon stays in the drawing, and the web build keeps the box in the page. This page
covers the Rust side (`apps/desktop/src-tauri/src/plugin_overlay_window.rs`), the page
(`/?window=pluginOverlay`, `apps/desktop/src/plugins/PluginOverlayWindow.tsx`) and the messages between
it and the document window (`apps/desktop/src/plugins/overlayWindowBridge.ts`). Files in the window come in
a later step: until then the window takes none (`attachments` is left undefined there).

## Opening

`open_plugin_overlay_window(pluginId, overlayId, title, focus, fromPlugin)` returns the window label. Only the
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
  an open that a prompt, number box or minimize deferred. The page acknowledges only once it has drawn
  the first complete state, so the window never appears empty. A window built hidden gets no animation
  frames on macOS and Linux and need not report itself hidden there, so each of the two frames
  `ackFirstPaint` waits for is also given up after 50 ms (`firstPaintEnvironment`); the content is in the
  DOM by then.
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
window the document hid never comes back by itself. The first reveal takes REQUESTS and then the
suspension (the order `forget` takes them in) and holds both over its decision and its deferral
(`decide_first_reveal`), so a hide can never fall between the two and be lost; it calls into the window
system only before or after. A build, a reopen or a resumed deferred open
acts only while its open is still the latest (`take_over`). An open that comes while the window
still waits for its first paint takes the pending reveal over, with its own `focus`. An open without
focus keeps the keyboard wish of the open it supersedes while that one is still valid, timed from
when that one was asked for: the icon's click asks for the keyboard and the plugin's opener then calls
`overlays.open` without focus, and the window must still get the keyboard. A hide, a close or a document
load in between removes the earlier open and its wish; a deferred open drops it. This also
covers the reloaded page that reopens a window the old page opened. The restore pass after a prompt
leaves a chat window that still waits for its first paint alone (`restore_leaves_to_first_reveal`): an
open during the prompt enrols the existing window in that pass, which would otherwise show it blank.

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
- A plugin's own `overlays.open({ focus: true })` (`fromPlugin`) asks for the keyboard only while the
  document window or this chat window is the focused window at that moment
  (`open_asks_for_keyboard`): never from a dialog, Preferences, a palette or another program. The icon's
  click is not checked this way.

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

## The page

`App.tsx` routes `?window=pluginOverlay&windowId=…` to `PluginOverlayWindow`, on the desktop only and
loaded lazily, so the web build never loads it. The page fills the window with the same
`PluginOverlayChat` and classes as the box in the page (`.plugin-canvas-overlay[data-window="true"]`
removes the box's own border, corner and shadow; light and dark come from the same tokens). There are no
resize edges, docking, clamping or composition guard: the native window has its own edges, and typing
in it never reaches the drawing. Dragging the header moves the native window, as in plugin panels; its
double click does nothing.

- **Draft.** The draft lives in the page, which a hide keeps; a copy in sessionStorage
  (`chemdraft:overlay-draft:<windowId>`) survives a reload of the page. A quit loses it, as before.
- **Undo and Redo.** The text box undoes its own typing; with an untouched box they go to the drawing
  through the panels' shortcut route (`chemdraft://plugin-panel-shortcut`), because this window has no
  toolset command grant.
- **The chat's own keys** (`overlayChatKeys` in `PluginOverlayWindow.tsx`, the one place the rule lives),
  on every platform: Copy, Cut, Paste and Select All in every form (their bound shortcut, Cmd/Ctrl+C, X,
  V, A, Ctrl/Shift+Insert, and the menu) belong to the chat window and never reach the drawing. So do
  plain keys (no Cmd or Ctrl), arrows, Delete, Backspace, Enter, Tab and Escape. The rule is the chat's
  configuration of the panels' shortcut bridge (`installPluginPanelInputFocus`'s `keepsKey`); plugin panel
  windows pass none and are unchanged.
- **The menu bar.** When the chat window is key, Rust sends the text-editing menu commands to it
  (`menu_command_target_label`): on macOS Cut, Copy and Paste go to its first responder, on Linux to its
  web view, and Select All arrives as a command in the page. With no field focused, Select All selects the
  conversation instead of being forwarded to the drawing; Undo and Redo are forwarded as above. Windows has
  no menu outside the document window.
- **Other Cmd/Ctrl shortcuts** behave as in a plugin panel window (with its focus granted at once, since
  the chat window is outside the panel lease).
- **Minus and Escape** hide the window at once (`hide_plugin_panel_window`) and send `collapse`. Escape
  does this also with nothing in the chat focused, never during text composition, and on a focused list it
  only leaves the list (closing it if it is open), so one Escape never both closes a list and collapses
  the chat.

## The messages

Both ends are in `overlayWindowBridge.ts`; every message is checked on arrival.

- **Document → chat** (`chemdraft://plugin-overlay-state`): private publications through
  `open_plugin_panel_window`, evaluated only in the target window. Each carries `epoch` (new for each
  document page load) and `revision` (+1 per message and window label, for as long as the document page
  lives: a plugin disabled and enabled again, or uninstalled and installed again, goes on from the
  revision its hidden page already has). The first message after an open, and the answer to a request
  for everything, is complete; later ones carry only the parts that changed: status, transcript, content,
  and the rest (overlay title and icon, panel title and link, request running, Stop command, document key,
  draft restore, initialization error). The rest leaves the icon out unless the icon itself changed. At
  most one every 50 ms, none while the window is not open, and one on its way at a time: what changes
  meanwhile is sent, newest only, once that one is through. An open's window is shown only after the
  state messages before it are through.
- **The keyboard wish.** An open that asked for the keyboard sets a wish on the host's window record, and
  every complete message carries `focus` until one that answered the page's request for everything has
  carried it: the first open's own message is published before the page exists and is lost. An open
  without focus leaves the wish alone; closing the window drops it. The page puts the keyboard in the
  text box when a message with `focus` arrives.
- **Chat → document**: `chemdraft://plugin-overlay-action` (send, buttons, both lists, header actions,
  Stop, collapse, open panel, draft restored), each with an id, and `chemdraft://plugin-overlay-sync`
  ("send me everything"), both through `plugin_panel_event_forward`, which stamps the caller's label.
  The document accepts them only from the label of a registered overlay, and only with its current
  epoch; every check stays in `dispatchOverlayAction`. Every action is answered with its id
  (`chemdraft://plugin-overlay-result`), also on an error, straight to the window: an answer never waits
  behind state messages. Send and the first list are answered when the plugin accepts them, and the chat
  gives up after 10 s, keeping the draft; a button is answered when its command ends, with no limit.
  Every action carries `sentAt`, when the chat sent it. The document refuses a Send or a first-list pick
  that arrives after the chat's limit has passed ("This message reached ChemDraft after the chat had
  stopped waiting, so it was not sent. Send it again."), so it never runs twice. An answer that the
  document accepted just before the limit and that arrives after it clears the draft if it is unchanged,
  and the error with it.
- **Rust lists.** Only a chat window may forward the two overlay events, and it may not forward the
  panel events (`plugin-panel-request`, `-rerun`, `-closed`, `analysis-window-action`, nor
  `plugin_panel_action_forward`); it shares the shortcut bridge and the command catalog request. The
  document may publish only the two overlay events into a chat window, and never them into a panel.
- **Repair.** A chat that sees a gap in `revision`, or a part of another epoch, asks for everything. On
  load or reload the page asks too. A complete message of a new epoch ends the actions still waiting
  for the old page. There is no other recovery.
- **Draft restore.** The document sends a restore with a token. The chat applies it by the composer's
  rule (never over text typed meanwhile) and reports the token and whether it went in; the document
  clears that restore only if the token is still the one offered. Typing drops an offered restore
  once. A repeated or old token does nothing.

## The document's end

`useOverlayWindows` (MainWindow) loads the bridge on the desktop only and runs one `OverlayWindowHost`.
The icon stays in the drawing: a click opens the window, or brings an open one to the front, with the
keyboard in its text box, and runs the plugin's opener while the overlay has no content, as before. The
plugin's `overlays.open` opens the window, with the keyboard only if it asked for it, no text edit is
open in the drawing, and the document window or this chat window is focused (Rust checks the last). Collapse and a native close mark it closed and give the keyboard back to the
drawing; an overlay that goes away (plugin disabled or uninstalled) hides its window. The box in the page
is never drawn on the desktop, and the plugin cannot tell any of this apart from the box.

## Known limitations

- A crash of the chat window's web process is not recovered (recovery covers the document only).
- Screen readers announce live regions reliably only in the focused window.
- On Linux, a shortcut pressed in the chat window with no field focused is forwarded only after a click
  in the window (the panels' rule); with the text box focused, shortcuts stay with the box as in a panel.
- WKWebView hover feedback in a chat window that is not the key window is not fed (panels get a native
  pointer feed; the chat window, which becomes key on a click, does not).
