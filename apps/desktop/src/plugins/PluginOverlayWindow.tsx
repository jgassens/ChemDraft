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
  // panels' shortcut route (this window has no toolset command grant).
  useEffect(() => installSecondaryWindowEditHistory({
    forwardToMain: commandId => forwardRef.current(stripForcedDocumentHistorySuffix(commandId))
  }), []);
  // Other shortcuts behave as in a plugin panel window. The chat window is an ordinary key window, outside the
  // panels' input lease: its focus is granted at once and no native lease events come.
  useEffect(() => installPluginPanelInputFocus(document.body, async editing => editing, undefined, async () => () => undefined), []);
  // Escape belongs to the chat (it collapses): the shortcut bridge above skips a handled key, so it never also
  // reaches the drawing as a command.
  useEffect(() => {
    const claimEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) event.preventDefault();
    };
    window.addEventListener("keydown", claimEscape, true);
    return () => window.removeEventListener("keydown", claimEscape, true);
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
