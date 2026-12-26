/**
 * The document window's end of the chat windows (overlayWindowBridge.ts), for MainWindow. Only where
 * `enabled` (the desktop) does it load the bridge; the web build keeps the box in the page and loads none of
 * the window code. Until the bridge has loaded, an icon's open waits for it.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { OverlayHostContext, OverlayWindowHost } from "./overlayWindowBridge";

export interface OverlayWindowsHandle {
  /** The icon: open the window, or bring it to the front, with the keyboard in its text box. */
  openFromIcon(pluginId: string, overlayId: string): void;
  isOpen(pluginId: string, overlayId: string): boolean;
}

export function useOverlayWindows(enabled: boolean, documentState: unknown,
  context: () => Omit<OverlayHostContext, "documentKey">): OverlayWindowsHandle | undefined {
  const contextRef = useRef(context);
  contextRef.current = context;
  // The chat gets a key that changes with the document, never the document itself.
  const documentRef = useRef({ state: documentState, key: 0 });
  if (documentRef.current.state !== documentState) documentRef.current = { state: documentState, key: documentRef.current.key + 1 };
  const hostRef = useRef<OverlayWindowHost | undefined>(undefined);
  const queuedRef = useRef<[string, string][]>([]);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void import("./overlayWindowBridge").then(bridge => {
      if (disposed) return;
      const host = new bridge.OverlayWindowHost(() => ({ ...contextRef.current(), documentKey: () => documentRef.current.key }),
        bridge.tauriOverlayHostTransport());
      hostRef.current = host;
      const unsubscribe = host.subscribe(() => setVersion(value => value + 1));
      const stopHost = host.start();
      stop = () => { unsubscribe(); stopHost(); };
      for (const [pluginId, overlayId] of queuedRef.current.splice(0)) host.openFromIcon(pluginId, overlayId);
      setVersion(value => value + 1);
    }).catch((error: unknown) => console.error("Could not load the overlay windows:", error));
    return () => {
      disposed = true;
      stop?.();
      hostRef.current = undefined;
    };
  }, [enabled]);
  // After every render: overlays that went away hide their window, and changed parts go out (coalesced).
  useEffect(() => { hostRef.current?.refresh(); });
  return useMemo(() => enabled ? {
    openFromIcon: (pluginId, overlayId) => {
      if (hostRef.current) hostRef.current.openFromIcon(pluginId, overlayId);
      else queuedRef.current.push([pluginId, overlayId]);
    },
    isOpen: (pluginId, overlayId) => hostRef.current?.isOpen(pluginId, overlayId) ?? false
  // `version` makes a new handle when a window opens or closes, so the icons draw it.
  } : undefined, [enabled, version]);
}
