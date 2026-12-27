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
  /**
   * Runs Draw 3D View on molecule `id`, which the action named as selected in tab `tabId`: the drawer checks both again
   * against the newest document, which may not have been drawn yet.
   */
  drawView(id: string, tabId: string): void;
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
  /**
   * Numbers the openings, so that a panel shown again drops what a slider kept while it was hidden. From the clock: a
   * reloaded document window never repeats a number a surviving panel has seen.
   */
  const openings = useRef(Date.now());
  /** The highest slider store this opening has dealt with: the panel knows its own answer by it, not by a value. */
  const handled = useRef(0);
  const revision = useRef(0);
  const frame = useRef<number | undefined>(undefined);
  const sent = useRef<Workshop3dPanelTargetState | undefined>(undefined);

  const close = useCallback(() => {
    opening.current += 1;
    openRef.current = false;
    setOpen(false);
    // A native window hidden in mid-drag may never hear the slider let go.
    latest.current.workshop.panel.storePreview();
    if (frame.current !== undefined) {
      window.cancelAnimationFrame(frame.current);
      frame.current = undefined;
    }
    if (isDesktopRuntime()) void hidePluginPanelWindow(WORKSHOP3D_PANEL_IDENTITY.pluginId, WORKSHOP3D_PANEL_IDENTITY.panelId).catch(() => undefined);
  }, []);

  const publish = useCallback((force = false) => {
    if (!openRef.current) return;
    if (frame.current !== undefined) {
      window.cancelAnimationFrame(frame.current);
      frame.current = undefined;
    }
    const state: Workshop3dPanelTargetState = {
      ...latest.current.workshop.panel.snapshot(), tabId: latest.current.tabId, opened: openings.current, handled: handled.current
    };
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
    const desktop = isDesktopRuntime();
    if (desktop && sourceLabel !== pluginPanelWindowLabel(WORKSHOP3D_PANEL_IDENTITY)) return;
    if (!openRef.current) {
      // A detached window can outlive its document window; its next message retires the stale panel.
      close();
      return;
    }
    // Sent before the panel was opened anew (a send that took long): the panel holds nothing of it any more.
    if (desktop && action.opened !== openings.current) {
      publishRef.current(true);
      return;
    }
    const seq = action.kind === "setting" ? action.seq : undefined;
    if (seq !== undefined) handled.current = Math.max(handled.current, seq);
    const { workshop, tabId } = latest.current;
    if (action.tabId !== tabId || action.moleculeId !== workshop.panel.snapshot().selectedId) {
      publishRef.current(true);
      return;
    }
    const id = action.moleculeId;
    switch (action.kind) {
      case "show": workshop.panel.setShow(id, action.show); break;
      case "setting": workshop.panel.setSetting(id, action.key, action.value as never, action.from as never); break;
      case "preview": workshop.panel.preview(id, action.key, action.value, action.from); break;
      case "size": workshop.panel.setSize(id, action.size); break;
      case "renew": workshop.panel.renew(id); break;
      case "drawView": latest.current.drawView(id, tabId); break;
    }
    // The state that names the store holds its result: the live model takes a setting at once, also while it waits.
    if (seq !== undefined) publishRef.current();
  }, [close]);
  const actionRef = useRef(action);
  actionRef.current = action;

  // Attached once: listeners attached anew at a tab change lose what arrives in between. They read the Workshop now shown.
  useEffect(() => {
    if (WEB_DEMO || !isDesktopRuntime()) return;
    const actions = listenForWorkshop3dPanelActions((next, source) => actionRef.current(next, source));
    const requests = listenForWorkshop3dPanelRequests(request => {
      if (!openRef.current) {
        close();
        return;
      }
      // A panel new or reloaded holds no slider: a preview it left behind would be drawn as if it were stored. It is a
      // new opening, so an action its page of before still sends is ignored, and its stores count from 1 again.
      if (request.after === 0) {
        latest.current.workshop.panel.dropPreview();
        openings.current += 1;
        handled.current = 0;
      }
      // A panel that has the newest state needs no copy, which would only end what it shows as sent.
      if (request.after !== 0 && request.after === revision.current) return;
      // The detached window may have survived a document reload with a higher counter.
      revision.current = Math.max(revision.current, request.after);
      publishRef.current(true);
    });
    const isMine = (identity: { pluginId: string; panelId: string }) =>
      identity.pluginId === WORKSHOP3D_PANEL_IDENTITY.pluginId && identity.panelId === WORKSHOP3D_PANEL_IDENTITY.panelId;
    const closed = listenForPluginPanelCloses(identity => { if (isMine(identity)) close(); });
    const nativeClosed = listenForNativePanelWindowCloses(identity => { if (isMine(identity)) close(); });
    return () => {
      actions(); requests(); closed(); nativeClosed();
      if (frame.current !== undefined) {
        window.cancelAnimationFrame(frame.current);
        frame.current = undefined;
      }
    };
  }, [close]);

  // Only the subscription follows the Workshop of the tab shown.
  useEffect(() => {
    if (WEB_DEMO || !isDesktopRuntime()) return;
    return options.workshop.subscribe(queue);
  }, [options.workshop, queue]);

  useEffect(() => {
    sent.current = undefined;
    publishRef.current(true);
  }, [options.workshop, options.tabId]);

  useEffect(() => {
    if (!open || !isDesktopRuntime() || WEB_DEMO) return;
    const generation = ++opening.current;
    sent.current = undefined;
    // Not over the model it changes: beside the document window, or where the floating palettes leave its title clear.
    void openPluginPanelWindow({
      ...WORKSHOP3D_PANEL_IDENTITY, title: "3D Workshop", width: 256, height: 650, focus: false, firstPlacement: "besideMain",
      firstPlacementBars: pageBars()
    })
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
    openings.current += 1;
    handled.current = 0;
    openRef.current = true;
    setOpen(true);
  }, [close]);

  const browserPanel = open && !isDesktopRuntime() && !WEB_DEMO
    ? createElement(BrowserPanel, { workshop: options.workshop, tabId: options.tabId, action, close })
    : null;
  return { browserPanel, command, close };
}

/** Where the canvas starts in this page: the menu bar and document tabs lie above it, and the panel is to leave them. */
function pageBars(): { top: number; pageWidth: number; pageHeight: number } | undefined {
  const top = document.querySelector(".canvas-region")?.getBoundingClientRect().top;
  return top !== undefined && top > 0 ? { top, pageWidth: window.innerWidth, pageHeight: window.innerHeight } : undefined;
}

function BrowserPanel({ workshop, tabId, action, close }: {
  workshop: Workshop3dController; tabId: string;
  action(action: Workshop3dPanelAction): void; close(): void;
}) {
  const state = useSyncExternalStore(workshop.subscribe, workshop.panel.snapshot, workshop.panel.snapshot);
  return createElement(Workshop3dBrowserPanel, { state: { ...state, tabId }, onAction: action, onClose: close });
}

function samePanelState(a: Workshop3dPanelTargetState, b: Workshop3dPanelTargetState): boolean {
  return a.tabId === b.tabId && a.opened === b.opened && a.handled === b.handled && a.selectedId === b.selectedId && a.size === b.size && a.show === b.show &&
    a.modelStatus === b.modelStatus && a.modelReason === b.modelReason && a.status === b.status &&
    a.selectToolActive === b.selectToolActive && a.drawViewReason === b.drawViewReason &&
    a.live.phase === b.live.phase && a.live.pullRefused === b.live.pullRefused &&
    a.live.renewing === b.live.renewing && a.live.displayOnly === b.live.displayOnly &&
    sameFields(a.settings, b.settings);
}

function sameFields(a: object, b: object): boolean {
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every(key => Object.is(left[key], right[key]));
}
