# Plugin overlay window

A plugin's canvas overlay is an icon in the drawing that opens into a prompt box. On the desktop the
open box is its own native window, so the user can drag it anywhere, onto another display too
(AGENTS.md §12). The icon stays in the drawing, and the web build keeps the box in the page. This page
covers the Rust side (`apps/desktop/src-tauri/src/plugin_overlay_window.rs`), the page
(`/?window=pluginOverlay`, `apps/desktop/src/plugins/PluginOverlayWindow.tsx`) and the messages between
it and the document window (`apps/desktop/src/plugins/overlayWindowBridge.ts`). The request's files stay in the
document window (see [Files](#files)), and drawings the assistant places freely keep clear of the window (see
[Drawings beside the window](#drawings-beside-the-window)). A plugin sees no difference: the API is the same
for the window and the box in the page.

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
`overlays.open` without focus, and the window must still get the keyboard. When the open it supersedes was already
carried out with focus, the new open may take the keyboard from its start, so a first reveal that fires between
the new open's command and its `take_over` still takes it. A hide, a close or a document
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
- canvas occlusion: a shown chat window covers the canvas (`document_canvas_occlusion`), so inserts keep clear of
  it and the rotate and stretch boxes hide it while it lies over them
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
  (`chemdraft:overlay-draft:<windowId>`) survives a reload of the page. A quit loses it.
- **Undo and Redo.** The text box undoes its own typing; with an untouched box they go to the drawing
  through the panels' shortcut route (`chemdraft://plugin-panel-shortcut`), because this window has no
  toolset command grant.
- **The chat's own keys** (`overlayChatKeys` in `PluginOverlayWindow.tsx`, the one place the rule lives),
  on every platform: Copy, Cut, Paste and Select All in every form (their bound shortcut, Cmd/Ctrl+C, X,
  V, A without Shift or Alt, Ctrl/Shift+Insert, and the menu) belong to the chat window and never reach the
  drawing; with Alt or Shift those letters are other shortcuts and go to the drawing as from a panel window
  (Ctrl+Alt+C, Ctrl+Alt+Shift+V). So do
  plain keys (no Cmd or Ctrl), arrows, Delete, Backspace, Enter, Tab and Escape. The rule is the chat's
  configuration of the panels' shortcut bridge (`installPluginPanelInputFocus`'s `keepsKey`); plugin panel
  windows pass none and are unchanged.
- **The menu bar.** On macOS the menu bar is app-wide: when the chat window is key, Rust sends the text-editing
  menu commands to it (`menu_command_target_label`): Cut, Copy and Paste go to its first responder, and Select All
  arrives as a command in the page. With no field focused, Select All selects the conversation instead of being
  forwarded to the drawing; Undo and Redo are forwarded as above. On Windows and Linux the menu bar belongs to the
  document window only, so its items are not a way to act in the chat there.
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
  every complete message carries `focus` until a living page has it: the page acknowledges a message with
  `focus` (`focusTaken` with its revision, which ends the wish only if that message came after the open that
  set it), or a message answering the page's request for everything carried it (the first open's own message is
  published before the page exists and is lost). So an open without focus, and a resync after a lost message,
  never move the keyboard once it has been carried. An open without focus leaves the wish alone; closing the
  window drops it. The page puts the keyboard in the text box when a message with `focus` arrives.
- **Lost publications.** A state message, an open or a hide that has not returned after 4 s
  (`OVERLAY_PUBLISH_TIMEOUT_MS`) is taken as lost: a complete state follows (while the window is open) and later
  messages, opens and hides go on, so one stuck call never stops the window's updates. A record removed while a
  state message was on its way (plugin disabled) publishes nothing more and carries out no queued open.
- **Chat → document**: `chemdraft://plugin-overlay-action` (send, buttons, both lists, header actions,
  Stop, collapse, open panel, draft restored, the keyboard wish taken, files), each with an id, and `chemdraft://plugin-overlay-sync`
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
  panel events (`plugin-panel-request`, `-rerun`, `-closed`, `analysis-window-action`, the 3D Workshop
  panel's `workshop3d-panel-action` and `workshop3d-panel-request`, nor `plugin_panel_action_forward`); it
  shares the shortcut bridge and the command catalog request. The document may publish only the two
  overlay events into a chat window (so never a panel's report, action result, `analysis-window-snapshot`
  or `workshop3d-panel-snapshot`), and never them into a panel.
- **Repair.** A chat that sees a gap in `revision`, or a part of another epoch, asks for everything. On
  load or reload the page asks too. A complete message of a new epoch ends the actions still waiting
  for the old page. There is no other recovery.
- **Draft restore.** The document sends a restore with a token. The chat applies it by the composer's
  rule (never over text typed meanwhile) and reports the token and whether it went in; the document
  clears that restore only if the token is still the one offered. Typing drops an offered restore
  once. A repeated or old token does nothing.

## Files

The document window keeps the request's files: `OverlayAttachments` in the plugin runtime's
`OverlayAttachmentRegistry`, which reads each file and the clipboard and has every limit and refusal it has for
the box in the page. One request can reach 20 MiB, so no file bytes go to the chat window, and no path or
clipboard content goes to it or to any other window, except the text a paste found (a pasted file copy's paths
included: they stay in the document window).

- **The snapshot.** The state message has one more part, `attachments`: the accepted kinds and the store's
  snapshot field by field (names, kinds, states, the small `data:image/` previews, the notices, why Send waits,
  and the drop look), or `null` for an overlay that takes no files. The host follows the store and sends the
  part only when it changed (compared as text, skipped while the store's snapshot is the same object).
- **The port.** The chat uses an `OverlayAttachmentsPort` as the box in the page does; in the window it is
  `remoteOverlayAttachmentsPort` (`assistantFiles/overlayAttachmentsPort.ts`), made from the bridge, and
  `PluginOverlayChat` cannot tell the two apart. Every change is an action (`files`): `pick`, `remove`,
  `dismissNotice` (sent only while there is a notice, once per snapshot, though typing calls it on every key),
  `paste` and `dropEnd`. A draft restore's files follow the token the chat reports (`draftRestored`), as in the page;
  the port's own `finishRestore` does nothing. `addFiles` (file contents from the browser's file input) belongs
  to the web build only.
- **The + button.** The document calls `pickAttachmentSources`, the system's file window, which tauri-plugin-dialog
  parents to the calling window: the document window. While it is up the utility suspension hides the chat
  window with the palettes, as for every native file window, on macOS (a sheet on the document window), Windows
  (owned by the document window) and Linux (the GTK chooser Rust parents to the document window). When it closes the
  suspension shows the chat window again, and the host opens it once more with focus (only if it is still open),
  so the keyboard is back in its text box. The answer has no time limit; files chosen after the window was closed
  are kept and are there when it opens again.
- **Drops.** Tauri's own drag-and-drop handler takes a file dragged over the chat window, so the page never
  navigates and the drawing never sees it. Rust's window-event handler sends a chat label's drag phase and drop
  (`file_drop::on_chat_drag`) to the document window only, as a DOM event evaluated in that page
  (`chemdraft://plugin-overlay-file-drag` `{ sourceLabel, phase }` and `chemdraft://plugin-overlay-file-drop`
  `{ sourceLabel, paths }`), with the label stamped from the window the event came from. None of ChemDraft's own
  events that another page could listen to carries them. (Tauri itself also emits `tauri://drag-drop` with the paths
  for the chat window, as for every window, and it reaches listeners for any target in every page; no ChemDraft
  page listens for it.) tauri-plugin-fs adds dropped paths to its
  app-wide scope on the `RunEvent` for every window, before the window listeners run, so the document can read
  them. The document accepts a drop or a drag only for a registered overlay that takes files, then adds the
  paths through `nativeAttachmentSource`; the whole window is the drop target and shows the same "Drop to add to
  your request" look. A lost drag end leaves no look behind: the chat sends `dropEnd` at its next pointer input
  (pointer events do not reach a page during a drag), the document's own pointer input clears every overlay's
  look, and on Linux pointer input on the chat's webview ends its drag in Rust too.
- **Linux.** WebKitGTK refuses a file drag on a page that does not accept it, so the chat webview gets the
  document page's acceptance (`linux_file_drop::install_chat`: COPY once wry has the file list, and the keeper).
  For the document page's miss watch it is another window, as `install_elsewhere` treats one: reaching it cancels
  a pending miss, crossing it is remembered, and pointer input on it ends the page's drag. Its file motion opens
  the native-Wayland pass-through as the page's does; a miss on the chat is logged only. The four palette kinds keep
  the handling they have without a chat window. The chat page's own drop guard (`main.tsx`, `windowDropOptions`) answers a file drag in its DOM as the
  document page does, "copy", while its overlay takes files (the page reports that from its state), and "none"
  otherwise: on WebKitGTK that answer reaches the drag's source.
- **Paste.** The decision stays `attachmentPasteDecision`, made in the chat (`takeAttachmentPaste`). Ordinary text
  is the web view's own paste into the text box. For "files" and "native" the chat sends `paste`; the document
  reads the clipboard natively (`readNativeAttachmentPaste`): files and refusals go to the store, text comes back in
  the answer (`text`) and is typed in at the caret (`insertPastedText`), only while the text box is still its page's
  active element and that page has the focus (`document.hasFocus()`: the active element stays the text box when the
  user clicks into the drawing or another program). Send stays held from the paste until that text is in the box or
  the paste failed (`Wait until the clipboard has been read.`), not only until the document's read ends. The answer's 10 s limit covers the whole
  way; a late answer is dropped and the notice says the clipboard could not be read in time. Pastes land in order.
- **A file copy.** Files copied in Finder, Explorer or a Linux file manager are added as dropped files: the paste
  event in the chat window carries no files a page there could read, so the document asks Rust for the system
  clipboard's file list inside the same read and the same 10 s limit, and adds the files through the store, several
  at once and in order, with its every limit, name rule and refusal. Two commands in
  `src-tauri/src/clipboard_files.rs`, both the document window's only: their capability
  (`capabilities/clipboard-file-paste.json`) is for `main`, and Rust also checks the caller's label before anything
  else. Neither takes a path from any page.
  - `read_clipboard_file_paths` reads the list when the document asks, for a paste in the document window or in a
    plugin's chat window whose window is open (the chat's host refuses a paste request from a chat whose window is
    not open). Rust does not check which window is focused: on Windows `is_focused` is false while the keyboard is
    in the web view, so it would refuse every honest paste there. It allows nothing. It answers `{ list, entries }`: a number, and
    for each path whether it is a `file`, a `folder` or `missing` (gone, or the system would not say). Rust keeps
    the paths under that number; a new read drops the list kept before, and a read that a newer one overtook keeps
    nothing, so a read the page gave up on leaves nothing a later paste could mix up.
  - `grant_clipboard_files(list, positions)` takes that number and positions in the list, never a path, and allows
    exactly the files there that are still regular files, each by itself (`allow_file`, by its resolved path), as
    tauri-plugin-fs allows a dropped file. A folder is never allowed. The list is used up by the call, refused or not; an old or unknown number
    is refused.

  The document asks for the grant only after it has decided that the paste is files (not text or a picture), and only
  for the entries it is about to add (`filesToAllow`): files, never a folder or a missing path, of a kind the store
  takes, in order, no more than the count limit leaves room for. Every entry still goes to the store in order: a folder
  is refused with the dropped folder's sentence without being examined (Rust said what it is), a kind the store does
  not take with its sentence, a missing file with the reader's. Every entry after the room counted at the grant is used
  up is refused at once with the count limit's sentence and never waits for a place, so no file gets a place freed
  later without having been allowed (drops and the + button wait for a place). A file Rust did
  not allow is still added; its read then works only where the document window's own file permissions reach. The list
  is read in the paste's queued step, after the earlier pastes are applied, so each paste grants from the list it read.

  The grant goes into tauri-plugin-fs's app-wide scope until the app quits, as a dropped or opened file does (that
  scope is shared by every window with file permissions and every file command). There is no simpler way in this code
  for the document to read a file outside its own permissions: dropped files reach the same scope through
  tauri-plugin-fs, and an opened document through `allow_opened_document_in_scope`, so the grant is narrowed to the
  files being added instead.

  Both commands are asynchronous on every platform. Only taking the list off the clipboard runs on the main thread,
  where the system needs it (`run_on_main_thread` and a channel); every question to the disk (what each path is,
  resolving a file reference URL, resolving a path before it is allowed) runs on a detached thread, so a network
  volume that does not answer freezes no window and quitting never waits for it. At most four such threads may be
  unfinished at once; past that a command fails at once (the page shows its existing sentence), so pastes from a dead
  volume do not pile up stuck threads. `allow_file` resolves the path on disk again while it holds the fs scope's lock,
  which every file command and a drop on the main thread wait for. The grant therefore resolves the path
  (`canonicalize`) and checks that it is a regular file first, on its thread and without the lock, and allows only
  then: the lookup under the lock is one the system has just answered. That leaves a very short moment, not none, in
  which a volume that dies would hold the lock.
  - macOS: the `public.file-url` of every pasteboard item, on the main thread. A file reference URL
    (`file:///.file/id=…`) asks the file system for the path of a file id, so `NSURL.filePathURL`, a thread-safe
    Foundation call, resolves it off the main thread. A reference whose file is gone is left out.
  - Windows: `CF_HDROP`, the UTF-16 `DROPFILES` list (an ANSI one through `DragQueryFileW`), all of it off the main
    thread (the Win32 clipboard is opened per thread). The payload reader reports `CF_HDROP` among the types, so text
    beside a file list is decided as on macOS and Linux.
  - Linux: through GTK's clipboard on X11 and Wayland, `text/uri-list`, else `x-special/gnome-copied-files`, else
    `application/x-kde4-urilist`, on the main thread. Target names are read with `target_names`, which survives a
    foreign owner's atoms.

  Only local `file:` URLs count. Another scheme, a fragment, a broken percent code or an encoded NUL is left out. Unlike
  GLib's `g_filename_from_uri`, a host other than none or `localhost` is left out (GLib returns it beside the path),
  and an encoded slash (`%2F`) is decoded into a slash, so it separates parts of the path (GLib refuses that URL).

  Nothing reaches the chat page, the plugin or another window but `{ kind: "files" }`. The list is read only when the
  payload may be a file copy: text beside a file list type (`public.file-url`, `CF_HDROP`, `text/uri-list`, GNOME's
  or KDE's list) or a `file:` URL item, or a clipboard that would otherwise be refused. Text, pictures and both
  together keep their decisions. With text beside the list, the copy is files when every listed path's name (or path) is
  a whole line of the text; other lines are tolerated beside a file list type, because macOS leaves a gone or renamed
  file out of the list while its name stays in the text. So "see a.png" beside a.png is text, and text that is a `file:`
  address is text, unless a file manager's mark (GNOME's or KDE's list; Dolphin under X11 writes only KDE's) shows the
  address is the copy's own: with every line a `file:` address, the copy is files only when each address names a listed
  file, and otherwise (a file on another host left out of the list) it is refused whole, never typed. With text blank, a
  picture still wins. If the list cannot be read, or nothing is left of the copy (a Finder copy whose files are all
  gone, or a copy whose text is only its file URLs' names), the notice is "Nothing on the clipboard can be pasted here.
  To add a file, use + or drag it onto this window." and never types the names. The document reads the payload first and
  the file list after it, so a clipboard that changes between the two reads gives the newer file list or none.
- **Every way to paste.** Cmd/Ctrl+V and Shift+Insert are the web view's own paste. On macOS Edit > Paste goes to
  the chat window's first responder (`menu_command_target_label`); on Windows and Linux the menu bar belongs to the
  document window only, so Edit > Paste is not a way to paste into the chat there. The text box has no context
  menu, as the box in the page had none (every utility window suppresses the web view's own). Each of these raises
  a paste event in the text box. A user's own shortcut for Paste, Copy, Cut or Select All, pressed in the text box,
  is carried out by the chat (`overlayControlCommand`, through the panels' shortcut bridge's `controlCommand`, which
  plugin panels do not pass; the bridge resolves the chord alone, since the shortcut engine ignores keys typed in a
  field): Paste asks the document as above, a file copy included (a chat without files gets
  the clipboard's text), Copy and Cut use the web view's own commands, Select All selects the text box. Typing stays the
  text box's (`isChatControlChord`): a shortcut without Cmd or Ctrl (a plain letter, Shift and a letter, Enter), one on
  the text box's own keys (arrows, Enter, Tab, Delete, Backspace, Escape), and on Windows and Linux AltGr (Ctrl and Alt
  together, or the AltGraph modifier) is never carried out as one of these commands. None of
  these reaches the document window: the chat keeps its clipboard commands from the shortcut bridge, and
  MainWindow's paste command only runs for a command of its own window, whose focused field it reads.
  That command, for an overlay text box in the document page, is the same route (`pasteNativeAttachment`, which calls
  `readNativeAttachmentPaste`), so Edit > Paste and a custom Paste shortcut there add a file copy too, and keep every
  other decision. The web build has no file list (`readClipboardFileList` answers nothing without asking anything),
  so it keeps the existing sentence.
- **Closing and reloading.** Closing the chat window loses nothing: the store lives in the document, and files
  still being read are there when the window opens again. A reload of the chat page asks for everything and gets
  the snapshot again; a reload of the document window drops its files with its page.

## Drawings beside the window

A chat window floats over the page, so a drawing could land under the window of the assistant that made it. Every
insert that chooses its own spot therefore reads the same occlusion as a template insert, and the shown chat windows
are in it with the dialogs and panels (toolbars are not: an insert may go under one).

- **Templates and recognised pictures** (`insertTemplateToTab`, the recognition accept path in `MainWindow.tsx`) read
  `readCanvasOcclusion` once and move the inserted group to free space in the visible page with
  `placeInsertedObjectsInFreeSpace`, never growing the page; a group anchored to existing content stays.
- **The assistant's tools.** The tool context has `getCoveredRects(tabId)`
  (`AssistantToolContext`, given by the history port in `MainWindow.tsx` and passed on by `createPluginRuntime`; the
  compatibility tool catalog reads it for the tab its request document was captured on). It answers only for the
  active tab on the desktop: it takes `readCanvasOcclusion`, refuses a reading with `positionsKnown: false` (native
  Wayland, a running suspension, an unreadable window), and turns the windows into page coordinates with
  `pageOcclusionRects` from the page element's place and the zoom taken after the reading. `readCoveredRects` in
  `assistant/writeBuilder.ts` calls it once per write, just before the spot is chosen, and gives up after
  `COVERED_READING_LIMIT_MS` (300 ms); a failure, a late answer or no answer means no windows.
- **Where it counts.** Only where the tool chooses the spot freely: `insert_structures`, `insert_reaction`,
  `insert_text` without `relativeTo`, `insert_table` without `besideObjectId`, `edit_structure` with
  `keepPosition: false` and `move_objects` with `arrange`. A place beside an object, an exact move (`to.by`) and a
  kept position are never read for and stay where they are asked for, also under a window.
- **Softly** (`clearOfWindows`). The spot of today is chosen first, exactly as without windows. If it lies under
  none of the windows, it stays. Otherwise the whole result, every cell of the call in its arrangement, is moved as
  one block to the spot nearest to it that the drawings and the windows leave clear inside the visible part of the
  page's content, always 56 px (`ASSISTANT_GAP`) clear of the other drawings and 12 px (`RELATIVE_GAP`) clear of the windows, which the user can move (`choosePlacement` with `RELATIVE_GAP` and the drawings' rects grown by the difference, never the closer fallbacks). That spot is used only when there is one and every moved object's ink (`pageFitObjectVisualBounds`)
  lies inside the visible page; otherwise the spot of today is used. A spot of today that already needs a larger
  page is kept as it is. So a window never sends a drawing out of view, never grows the page, never brings the
  page-size question and never makes a write fail.
- **What stays.** The write is built at its final place, so the ids and positions every later call reads are those
  of the final place, and the next call of the same answer finds the drawing where it is. Undo, the stale-document,
  scope and page-growth checks, and other plugins' inserts are unchanged. Nothing in the plugin API changes.

## The document's end

`useOverlayWindows` (MainWindow) loads the bridge on the desktop only and runs one `OverlayWindowHost`.
The icon stays in the drawing: a click opens the window, or brings an open one to the front, with the
keyboard in its text box, and runs the plugin's opener while the overlay has no content, as the box in the page does. The
plugin's `overlays.open` opens the window, with the keyboard only if it asked for it, no text edit is
open in the drawing (an open rotate or stretch box does not count: the open ends it first), and the document window or this chat window is focused (Rust checks the last). Collapse and a native close mark it closed and give the keyboard back to the
drawing; an overlay that goes away (plugin disabled or uninstalled) hides its window. The box in the page
is never drawn on the desktop, and the plugin cannot tell any of this apart from the box.

## Known limitations

- A crash of the chat window's web process is not recovered (recovery covers the document only).
- Screen readers announce live regions reliably only in the focused window.
- On Linux, a shortcut pressed in the chat window with no field focused is forwarded only after a click
  in the window (the panels' rule); with the text box focused, shortcuts stay with the box as in a panel.
- A palette or panel above the chat window takes a drop there (refused), as over the page; on native Wayland the
  palettes let it through.
- WKWebView hover feedback in a chat window that is not the key window is not fed (panels get a native
  pointer feed; the chat window, which becomes key on a click, does not).
