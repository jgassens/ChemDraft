import { createElement, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { isDesktopRuntime } from "../../window-manager";
import {
  hidePluginPanelWindow, listenForNativePanelWindowCloses, listenForPluginPanelCloses, openPluginPanelWindow,
  pluginPanelWindowLabel
} from "../../plugins/panelBridge";
import { WEB_DEMO } from "../../webDemo/flag";
import {
  listenForWorkshop3dPanelActions, listenForWorkshop3dPanelRequests, publishWorkshop3dPanelSnapshot,
  WORKSHOP3D_PANEL_IDENTITY, type Workshop3dPanelAction, type Workshop3dPanelTargetState
} from "./panelBridge";
import { Workshop3dBrowserPanel } from "./Workshop3dPanel";
import type { Workshop3dController } from "./useWorkshop3d";

export interface UseWorkshop3dPanelOptions {
  workshop: Workshop3dController;
  tabId: string;
  setStatus(message: string): void;
}

/** Open state lives beside the tab's controller; closing it never ends or changes the model. */
export function useWorkshop3dPanel(options: UseWorkshop3dPanelOptions): {
  browserPanel: ReactNode;
  command(): void;
  close(): void;
} {
  const [open, setOpen] = useState(false);
  const latest = useRef(options);
  latest.current = options;
  const openRef = useRef(open);
  openRef.current = open;
  const opening = useRef(0);
  const revision = useRef(0);
  const frame = useRef<number | undefined>(undefined);
  const sent = useRef<Workshop3dPanelTargetState | undefined>(undefined);
  const drag = useRef<{ workshop: Workshop3dController; tabId: string; moleculeId: string } | undefined>(undefined);

  const endDrag = useCallback(() => {
    const current = drag.current;
    drag.current = undefined;
    current?.workshop.panel.endSetting(current.moleculeId);
  }, []);

  const close = useCallback(() => {
    opening.current += 1;
    openRef.current = false;
    setOpen(false);
    endDrag();
    if (frame.current !== undefined) {
      window.cancelAnimationFrame(frame.current);
      frame.current = undefined;
    }
    if (isDesktopRuntime()) void hidePluginPanelWindow(WORKSHOP3D_PANEL_IDENTITY.pluginId, WORKSHOP3D_PANEL_IDENTITY.panelId).catch(() => undefined);
  }, [endDrag]);

  const publish = useCallback((force = false) => {
    if (!openRef.current) return;
    if (frame.current !== undefined) {
      window.cancelAnimationFrame(frame.current);
      frame.current = undefined;
    }
    const state: Workshop3dPanelTargetState = { ...latest.current.workshop.panel.snapshot(), tabId: latest.current.tabId };
    if (!force && sent.current && samePanelState(sent.current, state)) return;
    sent.current = state;
    void publishWorkshop3dPanelSnapshot({ revision: ++revision.current, state }).catch(() => undefined);
  }, []);
  const publishRef = useRef(publish);
  publishRef.current = publish;

  const queue = useCallback(() => {
    if (frame.current !== undefined || !openRef.current) return;
    frame.current = window.requestAnimationFrame(() => {
      frame.current = undefined;
      publishRef.current();
    });
  }, []);

  const action = useCallback((action: Workshop3dPanelAction, sourceLabel?: string) => {
    if (isDesktopRuntime() && sourceLabel !== pluginPanelWindowLabel(WORKSHOP3D_PANEL_IDENTITY)) return;
    if (!openRef.current) {
      // A detached window can outlive its document window; its next message retires the stale panel.
      close();
      return;
    }
    const { workshop, tabId } = latest.current;
    if (action.tabId !== tabId || action.moleculeId !== workshop.panel.snapshot().selectedId) {
      publishRef.current(true);
      return;
    }
    const id = action.moleculeId;
    switch (action.kind) {
      case "show": workshop.panel.setShow(id, action.show); break;
      case "setting": workshop.panel.setSetting(id, action.key, action.value as never); break;
      case "settingPhase":
        if (action.phase === "begin") {
          if (drag.current && (drag.current.workshop !== workshop || drag.current.moleculeId !== id)) endDrag();
          workshop.panel.beginSetting(id);
          drag.current = { workshop, tabId, moleculeId: id };
        } else {
          workshop.panel.endSetting(id);
          if (drag.current?.workshop === workshop && drag.current.moleculeId === id) drag.current = undefined;
        }
        break;
      case "size": workshop.panel.setSize(id, action.size); break;
      case "renew": workshop.panel.renew(id); break;
    }
  }, [close, endDrag]);
  const actionRef = useRef(action);
  actionRef.current = action;

  useEffect(() => {
    if (WEB_DEMO || !isDesktopRuntime()) return;
    const workshop = options.workshop;
    const actions = listenForWorkshop3dPanelActions((next, source) => actionRef.current(next, source));
    const requests = listenForWorkshop3dPanelRequests(request => {
      if (!openRef.current) {
        close();
        return;
      }
      // The detached window may have survived a document reload with a higher counter.
      revision.current = Math.max(revision.current, request.after);
      publishRef.current(true);
    });
    const isMine = (identity: { pluginId: string; panelId: string }) =>
      identity.pluginId === WORKSHOP3D_PANEL_IDENTITY.pluginId && identity.panelId === WORKSHOP3D_PANEL_IDENTITY.panelId;
    const closed = listenForPluginPanelCloses(identity => { if (isMine(identity)) close(); });
    const nativeClosed = listenForNativePanelWindowCloses(identity => { if (isMine(identity)) close(); });
    const unsubscribe = workshop.subscribe(queue);
    return () => {
      actions(); requests(); closed(); nativeClosed(); unsubscribe();
      if (frame.current !== undefined) {
        window.cancelAnimationFrame(frame.current);
        frame.current = undefined;
      }
    };
  }, [close, options.workshop, queue]);

  useEffect(() => endDrag, [endDrag, options.workshop]);
  useEffect(() => {
    sent.current = undefined;
    endDrag();
    publishRef.current(true);
  }, [endDrag, options.tabId]);

  useEffect(() => {
    if (!open || !isDesktopRuntime() || WEB_DEMO) return;
    const generation = ++opening.current;
    sent.current = undefined;
    void openPluginPanelWindow({ ...WORKSHOP3D_PANEL_IDENTITY, title: "3D Workshop", width: 256, height: 650, focus: false })
      .then(() => { if (generation === opening.current) publishRef.current(true); })
      .catch((error: unknown) => {
        if (generation !== opening.current) return;
        openRef.current = false;
        setOpen(false);
        latest.current.setStatus(`3D Workshop panel could not open: ${error instanceof Error ? error.message : String(error)}`);
      });
  }, [open]);

  const command = useCallback(() => {
    if (WEB_DEMO) return;
    const workshop = latest.current.workshop;
    const state = workshop.panel.snapshot();
    if (openRef.current && state.live.phase !== "2d") {
      close();
      return;
    }
    if (!state.selectedId) {
      workshop.open();
      return;
    }
    if (state.modelStatus === "none" || state.modelStatus === "current") workshop.open();
    sent.current = undefined;
    openRef.current = true;
    setOpen(true);
  }, [close]);

  const browserPanel = open && !isDesktopRuntime() && !WEB_DEMO
    ? createElement(BrowserPanel, { workshop: options.workshop, tabId: options.tabId, action, close })
    : null;
  return { browserPanel, command, close };
}

function BrowserPanel({ workshop, tabId, action, close }: {
  workshop: Workshop3dController; tabId: string;
  action(action: Workshop3dPanelAction): void; close(): void;
}) {
  const state = useSyncExternalStore(workshop.subscribe, workshop.panel.snapshot, workshop.panel.snapshot);
  return createElement(Workshop3dBrowserPanel, { state: { ...state, tabId }, onAction: action, onClose: close });
}

function samePanelState(a: Workshop3dPanelTargetState, b: Workshop3dPanelTargetState): boolean {
  return a.tabId === b.tabId && a.selectedId === b.selectedId && a.size === b.size && a.show === b.show &&
    a.modelStatus === b.modelStatus && a.modelReason === b.modelReason && a.status === b.status &&
    a.selectToolActive === b.selectToolActive &&
    a.live.phase === b.live.phase && a.live.pullRefused === b.live.pullRefused &&
    a.live.renewing === b.live.renewing && a.live.displayOnly === b.live.displayOnly &&
    sameFields(a.settings, b.settings);
}

function sameFields(a: object, b: object): boolean {
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every(key => Object.is(left[key], right[key]));
}
