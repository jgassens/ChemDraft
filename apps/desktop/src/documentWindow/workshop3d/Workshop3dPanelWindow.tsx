import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";
import { detectDesktopShortcutPlatform } from "../../keyboardShortcuts";
import { installPluginPanelInputFocus, listenPanelDeactivation } from "../../plugins/pluginPanelInputFocus";
import { installPluginPanelPointerFeed } from "../../plugins/pluginPanelPointerFeed";
import { hideCurrentPanelWindow } from "../../plugins/panelWindowControls";
import { notifyPluginPanelClosed, pluginPanelWindowId } from "../../plugins/panelBridge";
import { startPaletteWindowDrag } from "../../window-manager";
import {
  listenForWorkshop3dPanelSnapshots, requestWorkshop3dPanelSnapshot, restartWorkshop3dPanelActions, sendWorkshop3dPanelAction,
  workshop3dPanelActionsSent,
  WORKSHOP3D_PANEL_IDENTITY, type Workshop3dPanelAction, type Workshop3dPanelSnapshot
} from "./panelBridge";
import { Workshop3dPanelControls, WORKSHOP3D_PANEL_STORE_EVENT } from "./Workshop3dPanel";

/** How long closing waits for the panel's last actions to be sent: never longer, so closing never hangs. */
export const WORKSHOP3D_PANEL_CLOSE_WAIT_MS = 500;

/** A messenger only: the document window owns the model, selection, settings and history. */
export function Workshop3dPanelWindow({ platform = detectDesktopShortcutPlatform() }: { platform?: ShortcutPlatform } = {}) {
  const [snapshot, setSnapshot] = useState<Workshop3dPanelSnapshot>();
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const dragPointer = useRef<number | undefined>(undefined);
  /** Whether this page has asked for a state yet. */
  const asked = useRef(false);
  // No control here holds a selection worth keeping, so Undo, Redo and Save on a slider or list mean the drawing.
  // Edit ▸ Undo and Redo from the menu are forwarded by App's SecondaryWindowEditHistory.
  useEffect(() => installPluginPanelInputFocus(document.body, undefined, platform, undefined, undefined, undefined,
    { nonTextControlShortcuts: true }), [platform]);
  // The window lost activation natively (another app, a click away): what a slider holds is stored.
  useEffect(() => listenPanelDeactivation(() => { window.dispatchEvent(new Event(WORKSHOP3D_PANEL_STORE_EVENT)); }), []);
  useEffect(() => installPluginPanelPointerFeed(pluginPanelWindowId(
    WORKSHOP3D_PANEL_IDENTITY.pluginId, WORKSHOP3D_PANEL_IDENTITY.panelId)), []);
  useEffect(() => {
    document.documentElement.classList.add("palette-window-html");
    document.body.classList.add("palette-window-body");
    return () => {
      document.documentElement.classList.remove("palette-window-html");
      document.body.classList.remove("palette-window-body");
    };
  }, []);
  useEffect(() => {
    const request = () => {
      // The first ask says "new page" (0) even when a state the document published unasked came first: only that
      // answer drops a preview the old page left and starts its stores anew.
      const after = asked.current ? snapshotRef.current?.revision ?? 0 : 0;
      asked.current = true;
      void requestWorkshop3dPanelSnapshot(after).catch(() => undefined);
    };
    const visible = () => { if (!document.hidden) request(); };
    const subscription = listenForWorkshop3dPanelSnapshots(next => {
      const current = snapshotRef.current;
      // A late state of an older opening: the panel has been opened anew since.
      if (current && (next.state.opened ?? 0) < (current.state.opened ?? 0)) return;
      // The opening first: a reloaded document may publish a revision it published before.
      if (current && current.state.opened === next.state.opened) {
        if (current.revision > next.revision) {
          void requestWorkshop3dPanelSnapshot(current.revision).catch(() => undefined);
          return;
        }
        if (current.revision === next.revision) return;
      } else if (current) {
        // Opened anew: what waits to be sent is dropped, and a send that never returned holds up nothing.
        restartWorkshop3dPanelActions();
      }
      snapshotRef.current = next;
      setSnapshot(next);
    });
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    void subscription.ready.then(request).catch(() => undefined);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible);
      subscription();
    };
  }, []);
  const close = useCallback(() => {
    window.dispatchEvent(new Event(WORKSHOP3D_PANEL_STORE_EVENT));
    const opened = snapshotRef.current?.state.opened;
    // The last setting reaches the document before the closing, which would store a preview still drawn there.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>(resolve => { timer = setTimeout(resolve, WORKSHOP3D_PANEL_CLOSE_WAIT_MS); });
    void Promise.race([workshop3dPanelActionsSent(), waited]).then(() => {
      clearTimeout(timer);
      // Opened anew while it waited: the document shows the panel again, and it stays.
      if (snapshotRef.current?.state.opened !== opened) return;
      void notifyPluginPanelClosed(WORKSHOP3D_PANEL_IDENTITY).catch(() => undefined);
      void hideCurrentPanelWindow().catch(() => undefined);
    });
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [close]);
  const action = useCallback((action: Workshop3dPanelAction) => {
    void sendWorkshop3dPanelAction(action).catch(() => undefined);
  }, []);
  const endDrag = (event: PointerEvent) => {
    if (dragPointer.current !== event.pointerId) return;
    dragPointer.current = undefined;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  return (
    <aside className="plugin-panel-shell workshop3d-native-shell" aria-label="3D Workshop" data-workshop3d-panel="native">
      <div className="palette-title plugin-panel-window-title" data-palette-title-drag-surface="true"
        onPointerDown={event => {
          if (event.button !== 0 || event.isPrimary === false || (event.target as Element).closest("button")) return;
          event.preventDefault();
          dragPointer.current = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
          void startPaletteWindowDrag(event.clientX, event.clientY).catch(() => undefined);
        }} onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
        <button type="button" className="palette-close-button" title="Close 3D Workshop" aria-label="Close 3D Workshop" onClick={close} />
        <span className="palette-title-label">3D Workshop</span>
      </div>
      <div className="workshop3d-native-content">
        {snapshot ? <Workshop3dPanelControls state={snapshot.state} onAction={action} /> : <p className="workshop3d-hint">Opening 3D Workshop…</p>}
      </div>
    </aside>
  );
}
