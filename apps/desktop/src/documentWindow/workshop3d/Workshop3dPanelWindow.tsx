import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { installPluginPanelInputFocus } from "../../plugins/pluginPanelInputFocus";
import { hideCurrentPanelWindow } from "../../plugins/panelWindowControls";
import { notifyPluginPanelClosed } from "../../plugins/panelBridge";
import { startPaletteWindowDrag } from "../../window-manager";
import {
  listenForWorkshop3dPanelSnapshots, requestWorkshop3dPanelSnapshot, sendWorkshop3dPanelAction,
  WORKSHOP3D_PANEL_IDENTITY, type Workshop3dPanelAction, type Workshop3dPanelSnapshot
} from "./panelBridge";
import { Workshop3dPanelControls } from "./Workshop3dPanel";

/** A messenger only: the document window owns the model, selection, settings and history. */
export function Workshop3dPanelWindow() {
  const [snapshot, setSnapshot] = useState<Workshop3dPanelSnapshot>();
  const dragPointer = useRef<number | undefined>(undefined);
  useEffect(() => installPluginPanelInputFocus(document.body), []);
  useEffect(() => {
    document.documentElement.classList.add("palette-window-html");
    document.body.classList.add("palette-window-body");
    return () => {
      document.documentElement.classList.remove("palette-window-html");
      document.body.classList.remove("palette-window-body");
    };
  }, []);
  useEffect(() => {
    const subscription = listenForWorkshop3dPanelSnapshots(next => {
      setSnapshot(current => current && current.revision > next.revision ? current : next);
    });
    void subscription.ready.then(() => requestWorkshop3dPanelSnapshot()).catch(() => undefined);
    return subscription;
  }, []);
  const close = useCallback(() => {
    void notifyPluginPanelClosed(WORKSHOP3D_PANEL_IDENTITY).catch(() => undefined);
    void hideCurrentPanelWindow().catch(() => undefined);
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
