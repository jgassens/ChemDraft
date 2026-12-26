/**
 * A plugin's open chat box as its own native window (`/?window=pluginOverlay&windowId=…`, built by
 * `open_plugin_overlay_window`). The page fills the window: the header (dragging it moves the window), the
 * conversation and the composer, drawn by the same `PluginOverlayChat` and classes as the box in the page.
 * It holds no plugin code and no document: its state comes from the document window over
 * `overlayWindowBridge`, and every action goes back there. Only the desktop loads it (App.tsx).
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from "react";
import { installBrowserReloadGuard } from "../browserReloadGuard";
import { installSecondaryWindowEditHistory, stripForcedDocumentHistorySuffix } from "../editHistoryRouting";
import { ackFirstPaint, type FirstPaintEnvironment } from "../firstPaint";
import { startPaletteWindowDrag } from "../window-manager";
import { forwardOverlayShortcut, OverlayWindowClient, parseOverlayWindowId, tauriOverlayChatTransport, type OverlayChatTransport } from "./overlayWindowBridge";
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
  keepsKey(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey">, commandId: string | undefined): boolean {
    if (overlayChatKeys.keepsCommand(commandId) || (!event.ctrlKey && !event.metaKey) || CHAT_KEYS.has(event.key)) return true;
    return ["c", "x", "v", "a", "insert"].includes(event.key.toLowerCase());
  }
};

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
  forwardShortcut = forwardOverlayShortcut, hideWindow = hideCurrentPanelWindow }: {
  windowId: string;
  transport?: OverlayChatTransport;
  acknowledgeFirstPaint?: () => void;
  forwardShortcut?: typeof forwardOverlayShortcut;
  hideWindow?: () => Promise<void>;
}) {
  const identity = useMemo(() => parseOverlayWindowId(windowId), [windowId]);
  const [client] = useState(() => identity && new OverlayWindowClient(identity, transport ?? tauriOverlayChatTransport()));
  const state = useSyncExternalStore(client?.subscribe ?? (() => () => undefined), () => client?.getState());
  const [initialDraft] = useState(() => readDraft(windowId));
  const forwardRef = useRef(forwardShortcut);
  forwardRef.current = forwardShortcut;

  useEffect(() => client?.start(), [client]);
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
    undefined, undefined, overlayChatKeys.keepsKey), []);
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
        // Files come in the next step (drop, paste and the file window through the document): none yet here.
        attachments={undefined}
        header={{ onPointerDown: startDrag, onDoubleClick: () => undefined }}
        initialDraft={initialDraft} onDraftValue={draft => writeDraft(windowId, draft)}
        onDraftRestored={client.draftRestored} />
    </div>
  </div>;
}
