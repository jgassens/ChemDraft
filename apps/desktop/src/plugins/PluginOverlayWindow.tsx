/**
 * A plugin's open chat box as its own native window (`/?window=pluginOverlay&windowId=…`, built by
 * `open_plugin_overlay_window`). The page fills the window: the header (dragging it moves the window), the
 * conversation and the composer, drawn by the same `PluginOverlayChat` and classes as the box in the page.
 * It holds no plugin code and no document: its state comes from the document window over
 * `overlayWindowBridge`, and every action goes back there. Only the desktop loads it (App.tsx).
 *
 * Files: the document window keeps the request's files. The chat shows their snapshot through a remote port
 * (`remoteOverlayAttachmentsPort`) and asks the document for every change: the + button opens the system's file
 * window there, a paste that holds files or needs the native clipboard is read there (its text comes back and is
 * typed in here), and a file dropped anywhere on this window goes from Rust to the document.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from "react";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";
import type { AssistantFileKind } from "../assistantFiles/assistantFileTypes";
import { insertPastedText } from "../assistantFiles/attachmentPaste";
import type { OverlayAttachmentsSnapshot } from "../assistantFiles/overlayAttachments";
import { remoteOverlayAttachmentsPort, type RemoteOverlayAttachmentsPort } from "../assistantFiles/overlayAttachmentsPort";
import { installBrowserReloadGuard } from "../browserReloadGuard";
import { installSecondaryWindowEditHistory, stripForcedDocumentHistorySuffix } from "../editHistoryRouting";
import { ackFirstPaint, type FirstPaintEnvironment } from "../firstPaint";
import { setOverlayWindowTakesFiles } from "../imageDrop/windowDropOptions";
import { detectDesktopShortcutPlatform } from "../keyboardShortcuts";
import { startPaletteWindowDrag } from "../window-manager";
import { OverlayWindowClient, parseOverlayWindowId, tauriOverlayChatTransport, type OverlayChatTransport } from "./overlayWindowBridge";
import { forwardPluginPanelShortcut } from "./panelShortcutForward";
import { hideCurrentPanelWindow } from "./panelWindowControls";
import { installPluginPanelInputFocus } from "./pluginPanelInputFocus";
import { PluginOverlayChat } from "./PluginOverlayChat";

/** How long one awaited animation frame may take before the acknowledgement goes on without it. */
const FRAME_WAIT_MS = 50;

/**
 * A window built hidden gets no animation frames on macOS (WebKit) or Linux (WebKitGTK), and its page need not
 * report itself hidden there, so `ackFirstPaint` could wait for frames that never come and the window would
 * only appear at Rust's 5 s fallback. Each frame is therefore also given up after 50 ms: the content is in the
 * DOM by then, so the first frame drawn when the window is shown already contains it.
 */
export function firstPaintEnvironment(page: Pick<Window, "requestAnimationFrame" | "setTimeout"> = window): FirstPaintEnvironment {
  return {
    document: typeof document === "undefined" ? undefined : document,
    requestAnimationFrame: callback => {
      let ran = false;
      const run = () => { if (!ran) { ran = true; callback(); } };
      if (typeof page.requestAnimationFrame === "function") page.requestAnimationFrame(run);
      page.setTimeout(run, FRAME_WAIT_MS);
    }
  };
}

/** Copy, Cut, Paste and Select All, however they are bound: the chat window's own, never the drawing's. */
const CHAT_COMMANDS = new Set(["clipboard.copy", "clipboard.cut", "clipboard.paste", "edit.selectAll"]);
/** Never the drawing's from the chat window, with or without Cmd or Ctrl. */
const CHAT_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Delete", "Backspace", "Enter", "Tab", "Escape"]);

/**
 * The chat window's keys, on every platform: the one rule for its shortcut bridge (the panels' bridge, which plugin
 * panel windows keep unchanged) and its menu commands. Copy, Cut, Paste and Select All in every form (their bound
 * shortcut, the system chords Cmd/Ctrl+C, X, V, A and Ctrl/Shift+Insert, the menu) belong to the chat window; so do
 * plain keys (no Cmd or Ctrl), arrows, Delete, Backspace, Enter, Tab and Escape. Undo and Redo keep their route
 * (the text box's own undo, or the drawing's history from an untouched box), and other Cmd/Ctrl shortcuts go to the
 * drawing as from a panel window.
 */
export const overlayChatKeys = {
  keepsCommand: (commandId: string | undefined) => commandId !== undefined && CHAT_COMMANDS.has(commandId),
  keepsKey(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">, commandId: string | undefined): boolean {
    if (overlayChatKeys.keepsCommand(commandId) || (!event.ctrlKey && !event.metaKey) || CHAT_KEYS.has(event.key)) return true;
    return isSystemEditChord(event);
  }
};

/** The system's own Copy, Cut, Paste and Select All chords: Cmd/Ctrl+C, X, V, A with neither Shift nor Alt, and
 * Ctrl/Shift+Insert and Shift+Delete. With Alt or Shift a C, X, V or A is another shortcut (Ctrl+Alt+C goes to the
 * drawing as from a panel window). */
export function isSystemEditChord(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): boolean {
  if (event.altKey) return false;
  const key = event.key.toLowerCase();
  if (["c", "x", "v", "a"].includes(key)) return (event.ctrlKey || event.metaKey) && !event.shiftKey;
  return (key === "insert" && (event.ctrlKey || event.metaKey || event.shiftKey)) || (key === "delete" && event.shiftKey);
}

type ControlChord = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> &
  Partial<Pick<KeyboardEvent, "getModifierState">>;

/**
 * Whether a key pressed in a field of the chat may be a user's own shortcut there at all. Typing stays the field's:
 * a key without Cmd or Ctrl (a plain letter, Shift and a letter, Enter), the text box's own keys (arrows, Enter, Tab,
 * Delete, Backspace, Escape) with any modifier, and on Windows and Linux AltGr, which arrives as Ctrl and Alt together
 * or as the AltGraph modifier and types a character on many layouts.
 */
export function isChatControlChord(event: ControlChord, platform: ShortcutPlatform): boolean {
  if (!event.ctrlKey && !event.metaKey) return false;
  if (CHAT_KEYS.has(event.key)) return false;
  return platform === "macos" || !((event.ctrlKey && event.altKey) || event.getModifierState?.("AltGraph") === true);
}

/**
 * A user's own shortcut for Paste, Copy, Cut or Select All, pressed in the chat's text box (or another field): the
 * chat carries it out, as the document window does for its own fields; the system chords stay the web view's own,
 * and so does typing (`isChatControlChord`). Paste asks the document to read the clipboard natively, through the
 * files' port when the overlay takes files.
 */
export function overlayControlCommand(
  paste: (field: HTMLTextAreaElement) => void, doc: Document = document,
  platform: ShortcutPlatform = detectDesktopShortcutPlatform()
) {
  return (event: ControlChord, commandId: string, control: HTMLElement): boolean => {
    if (!CHAT_COMMANDS.has(commandId) || isSystemEditChord(event) || !isChatControlChord(event, platform)) return false;
    if (commandId === "clipboard.paste") {
      if (!(control instanceof HTMLTextAreaElement)) return false;
      paste(control);
    } else if (commandId === "edit.selectAll") {
      if (control instanceof HTMLTextAreaElement || control instanceof HTMLInputElement) control.select();
      else return false;
    } else doc.execCommand(commandId === "clipboard.cut" ? "cut" : "copy");
    return true;
  };
}

const NO_FILES: OverlayAttachmentsSnapshot = Object.freeze({ items: [], notAdded: [], notAddedCount: 0, refusals: [], dropping: false });
/** Pointer events do not reach a page during a drag, so one means a drag over the window has ended. */
const POINTER_EVENTS = ["pointermove", "pointerdown", "pointerup", "pointerover"] as const;

/** Select All with nothing to type in: the conversation's text, never the drawing. */
function selectConversation(doc: Document) {
  const conversation = doc.querySelector(".plugin-canvas-overlay-conversation");
  if (conversation) doc.getSelection()?.selectAllChildren(conversation);
}

const draftKey = (windowId: string) => `chemdraft:overlay-draft:${windowId}`;

function readDraft(windowId: string): string {
  try { return window.sessionStorage.getItem(draftKey(windowId)) ?? ""; } catch { return ""; }
}

function writeDraft(windowId: string, draft: string) {
  try {
    if (draft) window.sessionStorage.setItem(draftKey(windowId), draft);
    else window.sessionStorage.removeItem(draftKey(windowId));
  } catch { /* A copy only: the draft itself lives in the page while the window is hidden. */ }
}

export function PluginOverlayWindow({ windowId, transport, acknowledgeFirstPaint = () => void ackFirstPaint(firstPaintEnvironment()),
  forwardShortcut = forwardPluginPanelShortcut, hideWindow = hideCurrentPanelWindow }: {
  windowId: string;
  transport?: OverlayChatTransport;
  acknowledgeFirstPaint?: () => void;
  forwardShortcut?: typeof forwardPluginPanelShortcut;
  hideWindow?: () => Promise<void>;
}) {
  const identity = useMemo(() => parseOverlayWindowId(windowId), [windowId]);
  const [client] = useState(() => identity && new OverlayWindowClient(identity, transport ?? tauriOverlayChatTransport()));
  const state = useSyncExternalStore(client?.subscribe ?? (() => () => undefined), () => client?.getState());
  const [initialDraft] = useState(() => readDraft(windowId));
  const forwardRef = useRef(forwardShortcut);
  forwardRef.current = forwardShortcut;

  useEffect(() => client?.start(), [client]);
  // The document's files of this overlay, through a port the chat cannot tell from the page's.
  const kindsKey = state?.attachments ? JSON.stringify(state.attachments.kinds) : undefined;
  const port = useMemo((): RemoteOverlayAttachmentsPort | undefined => client && kindsKey !== undefined ? remoteOverlayAttachmentsPort({
    kinds: JSON.parse(kindsKey) as AssistantFileKind[],
    getSnapshot: () => client.getState()?.attachments?.snapshot ?? NO_FILES,
    subscribe: client.subscribe,
    request: client.filesRequest
  }) : undefined, [client, kindsKey]);
  const portRef = useRef(port);
  portRef.current = port;
  // The page's own drop guard (main.tsx) answers a file drag as the document page does while this overlay takes files.
  const takesFiles = kindsKey !== undefined;
  useEffect(() => {
    setOverlayWindowTakesFiles(takesFiles);
    return () => setOverlayWindowTakesFiles(false);
  }, [takesFiles]);
  // A drag whose end was lost leaves no drop look behind: the next pointer input on this window ends it.
  useEffect(() => {
    const end = () => portRef.current?.endDrag();
    for (const type of POINTER_EVENTS) window.addEventListener(type, end, { capture: true, passive: true });
    return () => { for (const type of POINTER_EVENTS) window.removeEventListener(type, end, true); };
  }, []);
  useEffect(() => {
    document.documentElement.classList.add("palette-window-html");
    document.body.classList.add("palette-window-body");
    return () => {
      document.documentElement.classList.remove("palette-window-html");
      document.body.classList.remove("palette-window-body");
    };
  }, []);
  useEffect(() => installBrowserReloadGuard(), []);
  // Undo and Redo: the text box undoes its own typing; an untouched box hands them to the drawing, by the
  // panels' shortcut route (this window has no toolset command grant). Edit > Select All with no field focused
  // arrives here too, and stays in the chat (`overlayChatKeys`).
  useEffect(() => installSecondaryWindowEditHistory({
    forwardToMain: forwarded => {
      const commandId = stripForcedDocumentHistorySuffix(forwarded);
      if (overlayChatKeys.keepsCommand(commandId)) selectConversation(document);
      else return forwardRef.current(commandId);
    }
  }), []);
  // Other Cmd/Ctrl shortcuts behave as in a plugin panel window; the chat's own keys never leave it
  // (`overlayChatKeys`). The chat window is an ordinary key window, outside the panels' input lease: its focus is
  // granted at once and no native lease events come.
  useEffect(() => installPluginPanelInputFocus(document.body, async editing => editing, undefined, async () => () => undefined,
    undefined, undefined, { keepsKey: overlayChatKeys.keepsKey, controlCommand: overlayControlCommand(field => {
      if (portRef.current) portRef.current.pasteFromClipboard(field);
      // An overlay without files: the document reads the clipboard's text.
      else if (client) void client.filesRequest({ op: "paste" }).then(answer => {
        if (answer.ok && answer.text !== undefined) insertPastedText(field, { kind: "text", text: answer.text });
      });
    }) }), [client]);
  // Escape collapses the chat, also with nothing in it focused (the chat's own handler covers its parts), and
  // never during text composition. On a focused list it only leaves the list (closing it if it is open), as in a
  // panel, so one Escape never both closes a list and collapses the chat.
  const collapseRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      const target = event.target instanceof Element ? event.target : null;
      if (target instanceof HTMLSelectElement) {
        event.stopPropagation();
        target.blur();
      } else if (!target?.closest(".plugin-canvas-overlay")) collapseRef.current();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, []);

  // Shown only once the first complete state is drawn, so the window never appears empty.
  const acknowledged = useRef(false);
  useEffect(() => {
    if (!state || acknowledged.current) return;
    acknowledged.current = true;
    acknowledgeFirstPaint();
  }, [state, acknowledgeFirstPaint]);
  // An open that asked for the keyboard puts it in the text box.
  useEffect(() => {
    if (state?.focusRevision === undefined) return;
    document.querySelector<HTMLTextAreaElement>(".plugin-canvas-overlay-composer textarea")?.focus({ preventScroll: true });
  }, [state?.focusRevision]);

  if (!client || !state) return null;
  const { rest } = state;
  const collapse = () => {
    // The window hides itself at once; the document marks it closed and gives the keyboard back to the drawing.
    void hideWindow().catch(() => undefined);
    void client.action({ kind: "collapse" });
  };
  collapseRef.current = collapse;
  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.isPrimary === false || (event.target as Element).closest("button")) return;
    event.preventDefault();
    void startPaletteWindowDrag(event.clientX, event.clientY).catch(() => undefined);
  };
  return <div className="plugin-canvas-overlay" data-expanded="true" data-window="true">
    <div className="plugin-canvas-overlay-chat">
      <PluginOverlayChat overlay={rest.overlay} expanded status={state.status}
        statusSource={client} transcriptSource={client} contentSource={client}
        onAction={request => client.action({ kind: "request", request })}
        initializationError={rest.initializationError}
        onOpenPanel={rest.panelLink ? () => void client.action({ kind: "openPanel" }) : undefined}
        panelTitle={rest.panelTitle}
        onCollapse={collapse}
        onStop={rest.requestPending ? () => void client.action({ kind: "stop" }) : undefined}
        stopCommandId={rest.stopCommandId}
        documentKey={rest.documentKey}
        attachments={port}
        header={{ onPointerDown: startDrag, onDoubleClick: () => undefined }}
        initialDraft={initialDraft} onDraftValue={draft => writeDraft(windowId, draft)}
        onDraftRestored={client.draftRestored} />
    </div>
  </div>;
}
