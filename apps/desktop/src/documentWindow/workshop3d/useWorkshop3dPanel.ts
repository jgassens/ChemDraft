import { createElement, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { isDesktopRuntime } from "../../window-manager";
import {
  hidePluginPanelWindow, listenForNativePanelWindowCloses, listenForPluginPanelCloses, openPluginPanelWindow,
  pluginPanelWindowLabel
} from "../../plugins/panelBridge";
import { WEB_DEMO } from "../../webDemo/flag";
import {
  listenForWorkshop3dPanelActions, listenForWorkshop3dPanelRequests, publishWorkshop3dPanelSnapshot,
  WORKSHOP3D_PANEL_IDENTITY, type Workshop3dPanelAction
} from "./panelBridge";
import { Workshop3dBrowserPanel } from "./Workshop3dPanel";
import type { Workshop3dController, Workshop3dPanelState } from "./useWorkshop3d";

export interface UseWorkshop3dPanelOptions {
  workshop: Workshop3dController;
  tabId: string;
  status: string;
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

  const close = useCallback(() => {
    opening.current += 1;
    setOpen(false);
    if (isDesktopRuntime()) void hidePluginPanelWindow(WORKSHOP3D_PANEL_IDENTITY.pluginId, WORKSHOP3D_PANEL_IDENTITY.panelId).catch(() => undefined);
  }, []);

  const action = useCallback((action: Workshop3dPanelAction, sourceLabel?: string) => {
    if (isDesktopRuntime() && sourceLabel !== pluginPanelWindowLabel(WORKSHOP3D_PANEL_IDENTITY)) return;
    const workshop = latest.current.workshop;
    const id = workshop.panel.snapshot().selectedId;
    switch (action.kind) {
      case "show": if (id) workshop.panel.setShow(id, action.show); break;
      case "setting": workshop.panel.setSetting(action.key, action.value as never); break;
      case "settingPhase": if (action.phase === "begin") workshop.panel.beginSetting(); else workshop.panel.endSetting(); break;
      case "size": workshop.panel.setSize(action.size); break;
      case "renew": if (id) workshop.panel.renew(id); break;
    }
  }, []);
  const actionRef = useRef(action);
  actionRef.current = action;

  useEffect(() => {
    if (WEB_DEMO) return;
    const actions = listenForWorkshop3dPanelActions((action, source) => actionRef.current(action, source));
    const closed = listenForPluginPanelCloses(identity => {
      if (identity.pluginId === WORKSHOP3D_PANEL_IDENTITY.pluginId && identity.panelId === WORKSHOP3D_PANEL_IDENTITY.panelId) close();
    });
    const nativeClosed = listenForNativePanelWindowCloses(identity => {
      if (identity.pluginId === WORKSHOP3D_PANEL_IDENTITY.pluginId && identity.panelId === WORKSHOP3D_PANEL_IDENTITY.panelId) close();
    });
    return () => { actions(); closed(); nativeClosed(); };
  }, [close]);

  useEffect(() => {
    if (!open || !isDesktopRuntime() || WEB_DEMO) return;
    const generation = ++opening.current;
    void openPluginPanelWindow({ ...WORKSHOP3D_PANEL_IDENTITY, title: "3D Workshop", width: 256, height: 650, focus: false })
      .catch((error: unknown) => {
        if (generation !== opening.current) return;
        setOpen(false);
        latest.current.setStatus(`3D Workshop panel could not open: ${error instanceof Error ? error.message : String(error)}`);
      });
  }, [open]);

  useEffect(() => {
    if (WEB_DEMO) return;
    let frame: number | undefined;
    let revision = 0;
    const publish = () => {
      frame = undefined;
      if (!openRef.current) return;
      const state = panelStateWithStatus(latest.current.workshop.panel.snapshot(), latest.current.status);
      void publishWorkshop3dPanelSnapshot({ revision: ++revision, state }).catch(() => undefined);
    };
    const queue = () => {
      if (frame !== undefined || !openRef.current) return;
      frame = window.requestAnimationFrame(publish);
    };
    const unsubscribe = latest.current.workshop.subscribe(queue);
    const requests = listenForWorkshop3dPanelRequests(publish);
    queue();
    return () => {
      unsubscribe();
      requests();
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [open, options.workshop, options.tabId, options.status]);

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
    setOpen(true);
  }, [close]);

  const browserPanel = open && !isDesktopRuntime() && !WEB_DEMO
    ? createElement(BrowserPanel, { workshop: options.workshop, status: options.status, action, close })
    : null;
  return { browserPanel, command, close };
}

function BrowserPanel({ workshop, status, action, close }: {
  workshop: Workshop3dController; status: string;
  action(action: Workshop3dPanelAction): void; close(): void;
}) {
  const state = useSyncExternalStore(workshop.subscribe, workshop.panel.snapshot, workshop.panel.snapshot);
  return createElement(Workshop3dBrowserPanel, { state: panelStateWithStatus(state, status), onAction: action, onClose: close });
}

function panelStateWithStatus(state: Workshop3dPanelState, status: string): Workshop3dPanelState {
  const relevant = /(?:\bundo\b|\bredo\b|\bundid\b|\bredid\b|3d|shape|model|atom)/i.test(status) ? status : undefined;
  return relevant && relevant !== state.status ? { ...state, status: relevant } : state;
}
