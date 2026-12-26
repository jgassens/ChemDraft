import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { ORPHANED_COMPOSITION_IDLE_MS } from "../imeComposition";
import type { PluginCanvasOverlayContribution } from "@chemdraft/plugin-api";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";

import { isBrowserReloadChord } from "../keyboardShortcuts";
import type { PluginPanelActionHandler } from "./pluginPanelActionTypes";
import type { OverlayAttachments } from "../assistantFiles/overlayAttachments";
import { overlayAttachmentsPort } from "../assistantFiles/overlayAttachmentsPort";
import { attachmentNotes, type PickAttachments } from "./PluginCanvasOverlayAttachments";
import { OVERLAY_INITIALIZATION_ERROR } from "./pluginCanvasOverlayControls";
import { PluginOverlayChat, type CanvasOverlayContentSource, type CanvasOverlayStatusSource, type CanvasOverlayTranscriptSource } from "./PluginOverlayChat";

type Position = { x: number; y: number };
type Size = { width: number; height: number };
type Frame = Position & Size;
type Mode = "collapsed" | "expanded";
type Edge = "top" | "left" | "right" | "top-left" | "top-right";
// Keep x/y and the per-mode storage keys; optional edge distances follow the nearest corner.
// `height` is the height the placement was made at, so a top-anchored box keeps its bottom edge.
type UserPosition = Position & { version: 1; userPlaced: true; right?: number; bottom?: number; height?: number };
type Positions = Record<Mode, UserPosition | null>;
const ICON_SIZE = 36;
const DRAG_THRESHOLD = 4;
export const CANVAS_OVERLAY_DEFAULT_SIZE: Readonly<Size> = Object.freeze({ width: 390, height: 540 });
export const CANVAS_OVERLAY_WIDTH_LIMITS = Object.freeze({ min: 320, max: 640 });
export const CANVAS_OVERLAY_MIN_HEIGHT = 320;
const PALETTE_CLEARANCE = 72;
const KEY_STEP = 10;
const KEY_STEP_LARGE = 50;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

// The size key replaces the old height-only key, so an old 220–280 px height never shrinks the window.
function readSize(key: string): Size {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (saved && typeof saved === "object" && "version" in saved && saved.version === 1
      && "width" in saved && "height" in saved && typeof saved.width === "number" && typeof saved.height === "number"
      && Number.isFinite(saved.width) && Number.isFinite(saved.height) && saved.width >= 0 && saved.height >= 0) {
      return { width: saved.width, height: saved.height };
    }
  } catch { /* Optional persistence. */ }
  return { ...CANVAS_OVERLAY_DEFAULT_SIZE };
}

function readPosition(key: string): UserPosition | null {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    // Old records also contain refit-clamped coordinates, indistinguishable from a user drag.
    // Discard them once to heal stuck launchers/boxes; only marked user placements survive.
    if (saved && typeof saved === "object" && "version" in saved && saved.version === 1
      && "userPlaced" in saved && saved.userPlaced === true && "x" in saved && "y" in saved
      && typeof saved.x === "number" && typeof saved.y === "number"
      && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      if (("right" in saved && (typeof saved.right !== "number" || !Number.isFinite(saved.right) || saved.right < 0))
        || ("bottom" in saved && (typeof saved.bottom !== "number" || !Number.isFinite(saved.bottom) || saved.bottom < 0))
        || ("height" in saved && (typeof saved.height !== "number" || !Number.isFinite(saved.height) || saved.height < 0))) return null;
      return { version: 1, userPlaced: true, x: saved.x, y: saved.y,
        ...("right" in saved ? { right: saved.right as number } : {}),
        ...("bottom" in saved ? { bottom: saved.bottom as number } : {}),
        ...("height" in saved ? { height: saved.height as number } : {}) };
    }
  } catch { /* Storage may be unavailable in a webview. */ }
  return null;
}

/** The displayed size: the remembered size within the width limits, fitted to the drawing area. */
export function canvasOverlayDisplaySize(size: Size, areaWidth: number, areaHeight: number): Size {
  return {
    width: Math.max(0, Math.min(clamp(size.width, CANVAS_OVERLAY_WIDTH_LIMITS.min, CANVAS_OVERLAY_WIDTH_LIMITS.max), areaWidth)),
    height: Math.max(0, Math.min(Math.max(size.height, CANVAS_OVERLAY_MIN_HEIGHT), areaHeight))
  };
}

/** Stable plugin-id order, with independent slots for each declared corner. */
export function canvasOverlayDockSlots<T extends { pluginId: string; overlay: PluginCanvasOverlayContribution }>(overlays: readonly T[]) {
  const counts = new Map<string, number>();
  const slots = [...overlays].sort((a, b) => a.pluginId < b.pluginId ? -1 : a.pluginId > b.pluginId ? 1 : 0)
    .map(item => {
      const dockIndex = counts.get(item.overlay.defaultCorner) ?? 0;
      counts.set(item.overlay.defaultCorner, dockIndex + 1);
      return { ...item, dockIndex };
    });
  return slots.map(item => ({ ...item, dockCount: counts.get(item.overlay.defaultCorner)! }));
}
type CanvasOverlayOpenSource = {
  getCanvasOverlayOpenRequests: () => ReadonlyMap<string, { readonly focus: boolean }>;
  subscribeCanvasOverlayOpen: (listener: () => void) => () => void;
};
const subscribeNever = () => () => undefined;

/** Host chrome only: actions carry control data; MainWindow resolves the live command declaration. The frame in the
 * page (the icon, drag, resize, docking, remembered place and size, hiding during gestures and the composition
 * guard) holds `PluginOverlayChat`, which draws everything inside the open box. */
export function PluginCanvasOverlay({ overlay, viewportRef, gestureActive, status, onAction,
  overlayLayerRef, statusRowRef, statusSource, transcriptSource, contentSource, openSource, onInitialize, onOpenPanel, panelTitle,
  onFocusDrawing, shortcutPlatform, onStop, stopCommandId, documentState, attachments, onPickAttachments, dockIndex = 0, dockCount = 1, windowId = window.name || "main",
  onOpenWindow, windowOpen = false }: {
  overlay: PluginCanvasOverlayContribution;
  dockIndex?: number;
  dockCount?: number;
  viewportRef: RefObject<HTMLElement | null>;
  /** The positioned layer and bottom workspace chrome define the visible drawing area. */
  overlayLayerRef?: RefObject<HTMLElement | null>;
  statusRowRef?: RefObject<HTMLElement | null>;
  gestureActive: boolean;
  status?: string;
  /** Status updates subscribe inside the overlay, never through MainWindow's toolset synchronizer. */
  statusSource?: CanvasOverlayStatusSource;
  /** Transcript updates likewise bypass contribution/toolset synchronization. */
  transcriptSource?: CanvasOverlayTranscriptSource;
  contentSource?: CanvasOverlayContentSource;
  openSource?: CanvasOverlayOpenSource;
  onAction: PluginPanelActionHandler;
  /** Invoke the plugin's declared menu opener when an icon expansion has no live content. */
  onInitialize?: () => Promise<void>;
  onOpenPanel?: () => void;
  /** The contributed panel's live title, supplied by the document window. */
  panelTitle?: string;
  onFocusDrawing: () => void;
  windowId?: string;
  shortcutPlatform?: ShortcutPlatform;
  /** Present while the host has a request that can be stopped. */
  onStop?: () => void;
  stopCommandId?: string;
  /** A document edit or switch invalidates an earlier busy refusal, without discarding the draft. */
  documentState?: unknown;
  /** The files of this overlay's requests, when its plugin declares that it takes them. */
  attachments?: OverlayAttachments;
  /** The native file window; without it the browser's file input is used. */
  onPickAttachments?: PickAttachments;
  /** Desktop: the open box is its own native window (useOverlayWindows). The icon stays and opens it, or brings it
   * to the front; the box in the page is never drawn, and the plugin's open requests go to that window. */
  onOpenWindow?: () => void;
  /** Desktop: that window is open. */
  windowOpen?: boolean;
}) {
  const windowed = onOpenWindow !== undefined;
  const storageKey = `chemdraft:canvas-overlay:${windowId}:${overlay.id}`;
  const [size, setSize] = useState(() => readSize(`${storageKey}:size`));
  // Document listeners of a gesture outlive the render that started it.
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const [displaySize, setDisplaySize] = useState<Size & { maxHeight: number }>(() => ({ ...CANVAS_OVERLAY_DEFAULT_SIZE, maxHeight: CANVAS_OVERLAY_DEFAULT_SIZE.height }));
  const [initializationError, setInitializationError] = useState<string>();
  const initializing = useRef(false);
  // The chat takes a key that changes with the document, never the document itself.
  const [documentSeen, setDocumentSeen] = useState({ state: documentState, key: 0 });
  if (documentSeen.state !== documentState) setDocumentSeen({ state: documentState, key: documentSeen.key + 1 });
  const openRequest = useSyncExternalStore(openSource?.subscribeCanvasOverlayOpen ?? subscribeNever,
    () => openSource?.getCanvasOverlayOpenRequests().get(overlay.id), () => undefined);
  const [expanded, setExpanded] = useState(false);
  const [positions, setPositions] = useState<Positions>(() => ({
    collapsed: readPosition(`${storageKey}:collapsed`),
    expanded: readPosition(`${storageKey}:expanded`)
  }));
  const mode: Mode = expanded ? "expanded" : "collapsed";
  const [displayPosition, setDisplayPosition] = useState<Position | null>(null);
  const position = displayPosition;
  const elementRef = useRef<HTMLDivElement>(null);
  const pickRef = useRef(onPickAttachments);
  pickRef.current = onPickAttachments;
  const nativePick = onPickAttachments !== undefined;
  const attachmentsPort = useMemo(() => attachments
    && overlayAttachmentsPort(attachments, nativePick ? kinds => pickRef.current!(kinds) : undefined), [attachments, nativePick]);
  const fileNotesShown = useSyncExternalStore(attachmentsPort?.subscribe ?? subscribeNever,
    () => !!attachmentsPort && attachmentNotes(attachmentsPort.getSnapshot()).messages.length > 0, () => false);
  useEffect(() => {
    const element = elementRef.current;
    // A cancelled pointerdown suppresses compatibility mousedown in Chromium/WebKit.
    // selectstart is native (React has no corresponding event prop).
    const preventChromeSelection = (event: Event) => {
      const target = event.target instanceof Element ? event.target : (event.target as Node | null)?.parentElement;
      if (target?.closest(".plugin-canvas-overlay-header, .plugin-canvas-overlay-resize")) event.preventDefault();
    };
    element?.addEventListener("selectstart", preventChromeSelection);
    return () => element?.removeEventListener("selectstart", preventChromeSelection);
  }, []);
  const compositionExpiryRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const compositionEndedUntilRef = useRef(-Infinity);
  const [finishingInput, setFinishingInput] = useState(false);
  const composingCanvasRef = useRef<{ element: HTMLElement; tabIndex: string | null } | null>(null);
  const clearComposition = () => {
    if (compositionExpiryRef.current !== undefined) clearTimeout(compositionExpiryRef.current);
    compositionExpiryRef.current = undefined;
    if (elementRef.current?.dataset.composing === "true") setFinishingInput(false);
    if (elementRef.current) delete elementRef.current.dataset.composing;
    const canvas = composingCanvasRef.current;
    composingCanvasRef.current = null;
    if (canvas && canvas.tabIndex !== null) canvas.element.setAttribute("tabindex", canvas.tabIndex);
  };
  const trackComposition = () => {
    // Explicit start/update signals may start a new composition immediately.
    // Input/keydown callers separately ignore the trailing commit grace window.
    compositionEndedUntilRef.current = 0;
    if (compositionExpiryRef.current !== undefined) clearTimeout(compositionExpiryRef.current);
    if (elementRef.current) elementRef.current.dataset.composing = "true";
    const canvas = viewportRef.current;
    if (canvas && !composingCanvasRef.current) {
      composingCanvasRef.current = { element: canvas, tabIndex: canvas.getAttribute("tabindex") };
      // Cancelling pointerdown does not stop every engine's focus default. Prevent
      // the blur itself: refocusing cannot recover a native IME composition.
      canvas.removeAttribute("tabindex");
    }
    // A candidate window can remain open indefinitely while the prompt has focus.
    // If compositionend is lost, normal input/keydown or blur provides the escape.
    compositionExpiryRef.current = setTimeout(() => {
      compositionExpiryRef.current = undefined;
      const prompt = elementRef.current?.querySelector("textarea");
      if (!prompt || document.activeElement !== prompt) clearComposition();
    }, ORPHANED_COMPOSITION_IDLE_MS);
  };
  const endComposition = () => {
    // WebKit can deliver the commit's Process/229/isComposing keydown after
    // compositionend. It must not restart the ten-second orphan focus guard.
    compositionEndedUntilRef.current = performance.now() + 250;
    clearComposition();
  };
  useEffect(() => {
    const element = elementRef.current;
    const showFinishingInput = () => {
      if (element?.dataset.composing === "true") setFinishingInput(true);
    };
    element?.addEventListener("chemdraft:composition-blocked", showFinishingInput);
    // React has no compositioncancel prop; listen to the native cancellation as well.
    element?.addEventListener("compositioncancel", endComposition, { capture: true, passive: true });
    return () => {
      element?.removeEventListener("compositioncancel", endComposition, true);
      element?.removeEventListener("chemdraft:composition-blocked", showFinishingInput);
      clearComposition();
    };
  }, []);
  const focusOnExpandRef = useRef(false);
  const expandedSizeRef = useRef<Size>({ ...CANVAS_OVERLAY_DEFAULT_SIZE });
  const suppressClickRef = useRef(false);
  const dragRef = useRef<{ pointerId: number; start: Position; origin: Position; mode: Mode; moved: boolean } | null>(null);
  // Header moves and edge resizes of the expanded box share one captured gesture.
  const frameGestureRef = useRef<{ pointerId: number; owner: HTMLElement; kind: "move" | Edge; start: Position; frame: Frame;
    moved: boolean; movedX: boolean; movedY: boolean; cleanup: () => void } | null>(null);
  const endGesture = () => {
    const gesture = frameGestureRef.current;
    frameGestureRef.current = null;
    gesture?.cleanup();
    if (gesture?.owner.hasPointerCapture?.(gesture.pointerId)) gesture.owner.releasePointerCapture(gesture.pointerId);
  };
  useEffect(() => {
    window.addEventListener("blur", endGesture);
    return () => { window.removeEventListener("blur", endGesture); endGesture(); };
  }, []);
  useLayoutEffect(() => {
    if (!expanded || gestureActive) endGesture();
  }, [expanded, gestureActive]);
  useLayoutEffect(() => {
    if (!openRequest || windowed) return;
    focusOnExpandRef.current = openRequest.focus;
    setExpanded(true);
  }, [openRequest]);
  const drawingArea = () => {
    const viewport = viewportRef.current?.getBoundingClientRect();
    const layer = overlayLayerRef?.current?.getBoundingClientRect() ?? viewport;
    const viewportElement = viewportRef.current;
    if (!viewport || !layer || !viewportElement) return { left: 0, top: 0, right: 0, bottom: 0 };

    // client dimensions exclude classic scrollbars; on platforms with overlay scrollbars they
    // naturally remain available. clientLeft/clientTop also preserve a scrollbar on the leading edge.
    const viewportLeft = viewport.left + viewportElement.clientLeft;
    const viewportTop = viewport.top + viewportElement.clientTop;
    let left = Math.max(0, viewportLeft, layer.left);
    let top = Math.max(0, viewportTop, layer.top);
    let right = Math.min(window.innerWidth, layer.right, viewportLeft + (viewportElement.clientWidth || viewport.width));
    let bottom = Math.min(window.innerHeight, layer.bottom, viewportTop + (viewportElement.clientHeight || viewport.height));
    for (const ruler of viewportElement.querySelectorAll<HTMLElement>(".ruler-left, .ruler-top, .ruler-corner")) {
      const rect = ruler.getBoundingClientRect();
      if ((ruler.classList.contains("ruler-left") || ruler.classList.contains("ruler-corner"))
        && rect.right > left && rect.left <= left && rect.top < bottom && rect.bottom > top) left = Math.min(right, rect.right);
      if ((ruler.classList.contains("ruler-top") || ruler.classList.contains("ruler-corner"))
        && rect.bottom > top && rect.top <= top && rect.left < right && rect.right > left) top = Math.min(bottom, rect.bottom);
    }
    const status = statusRowRef?.current?.getBoundingClientRect();
    if (status && status.top > top && status.top < bottom && status.right > left && status.left < right) bottom = status.top;
    return { left: left - layer.left, top: top - layer.top, right: right - layer.left, bottom: bottom - layer.top };
  };
  const clampPosition = (point: Position, targetMode: Mode): Position => {
    const bounds = drawingArea();
    const top = targetMode === "expanded" ? Math.min(bounds.bottom, bounds.top + PALETTE_CLEARANCE) : bounds.top;
    const { width, height } = targetMode === "expanded" ? expandedSizeRef.current : { width: ICON_SIZE, height: ICON_SIZE };
    return {
      x: Math.max(bounds.left, Math.min(point.x, Math.max(bounds.left, bounds.right - width))),
      y: Math.max(top, Math.min(point.y, Math.max(top, bounds.bottom - height)))
    };
  };
  const rememberPosition = (point: Position, targetMode: Mode, frameSize?: Size): UserPosition => {
    const bounds = drawingArea();
    const size = frameSize ?? (targetMode === "expanded" ? expandedSizeRef.current : { width: ICON_SIZE, height: ICON_SIZE });
    const right = Math.max(0, bounds.right - point.x - size.width);
    const bottom = Math.max(0, bounds.bottom - point.y - size.height);
    return { ...point, version: 1, userPlaced: true,
      ...(right < point.x - bounds.left ? { right } : {}),
      ...(bottom < point.y - bounds.top ? { bottom } : {}),
      ...(targetMode === "expanded" ? { height: size.height } : {}) };
  };
  const fittedPosition = (targetMode: Mode): Position => {
    const bounds = drawingArea();
    const size = targetMode === "expanded" ? expandedSizeRef.current : { width: ICON_SIZE, height: ICON_SIZE };
    const remembered = positions[targetMode];
    if (remembered) return clampPosition({
      x: remembered.right === undefined ? remembered.x : bounds.right - size.width - remembered.right,
      y: remembered.bottom === undefined ? remembered.y + (remembered.height ?? size.height) - size.height
        : bounds.bottom - size.height - remembered.bottom
    }, targetMode);
    // Wrap launcher slots onto another row when a narrow viewport cannot hold them side by side.
    const width = bounds.right - bounds.left;
    const height = bounds.bottom - bounds.top;
    const columns = Math.max(1, Math.min(dockCount, Math.floor(width / ICON_SIZE)));
    const rows = Math.ceil(dockCount / columns);
    const gapX = columns > 1 ? Math.max(0, Math.min(8, (width - columns * ICON_SIZE) / (columns - 1))) : 0;
    const gapY = rows > 1 ? Math.max(0, Math.min(8, (height - rows * ICON_SIZE) / (rows - 1))) : 0;
    // Reduce margins/gaps before clamping, so distinct slots stay disjoint in tight viewports.
    const insetX = targetMode === "collapsed" ? Math.max(0, Math.min(12, (width - columns * ICON_SIZE - (columns - 1) * gapX) / 2)) : 0;
    const insetY = targetMode === "collapsed" ? Math.max(0, Math.min(12, (height - rows * ICON_SIZE - (rows - 1) * gapY) / 2)) : 0;
    const column = targetMode === "collapsed" ? dockIndex % columns : 0;
    const row = targetMode === "collapsed" ? Math.floor(dockIndex / columns) : 0;
    return clampPosition({
      x: overlay.defaultCorner.endsWith("right") ? bounds.right - size.width - insetX - column * (ICON_SIZE + gapX)
        : bounds.left + insetX + column * (ICON_SIZE + gapX),
      y: overlay.defaultCorner.startsWith("bottom") ? bounds.bottom - size.height - insetY - row * (ICON_SIZE + gapY)
        : bounds.top + insetY + row * (ICON_SIZE + gapY)
    }, targetMode);
  };

  const fitRef = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const element = elementRef.current;
    if (!viewport || !element || gestureActive) { fitRef.current = () => undefined; return; }
    const fit = () => {
      const bounds = drawingArea();
      if (bounds.bottom <= bounds.top) return;
      // Size to the drawing area, not the larger overlay layer behind rulers/status/scrollbars.
      const areaWidth = Math.max(0, bounds.right - bounds.left);
      const available = Math.max(0, bounds.bottom - bounds.top - PALETTE_CLEARANCE);
      element.style.maxWidth = `${areaWidth}px`;
      element.style.maxHeight = `${expanded ? available : Math.max(0, bounds.bottom - bounds.top)}px`;
      // Fitting changes only the displayed size; the remembered size returns when space permits.
      const fitted = canvasOverlayDisplaySize(size, areaWidth, available);
      expandedSizeRef.current = fitted;
      setDisplaySize(current => current.width === fitted.width && current.height === fitted.height && current.maxHeight === available
        ? current : { ...fitted, maxHeight: available });
      // Refits never alter remembered placement or storage, including the hidden launcher's slot.
      const next = fittedPosition(mode);
      setDisplayPosition(current => current?.x === next.x && current.y === next.y ? current : next);
    };
    fitRef.current = fit;
    fit();
    if (expanded && focusOnExpandRef.current) {
      focusOnExpandRef.current = false;
      element.querySelector("textarea")?.focus({ preventScroll: true });
    }
  }, [expanded, gestureActive, size, openRequest, positions, dockIndex, dockCount, overlay.defaultCorner, overlayLayerRef, statusRowRef, viewportRef]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const element = elementRef.current;
    if (!viewport || !element) return;
    const fit = () => fitRef.current();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    observer?.observe(viewport);
    observer?.observe(element);
    if (overlayLayerRef?.current) observer?.observe(overlayLayerRef.current);
    if (statusRowRef?.current) observer?.observe(statusRowRef.current);
    for (const ruler of viewport.querySelectorAll<HTMLElement>(".ruler-left, .ruler-top, .ruler-corner")) observer?.observe(ruler);
    window.addEventListener("resize", fit);
    let resolution: MediaQueryList | undefined;
    const watchResolution = () => {
      resolution?.removeEventListener("change", onResolutionChange);
      resolution = window.matchMedia?.(`(resolution: ${window.devicePixelRatio}dppx)`);
      resolution?.addEventListener("change", onResolutionChange);
    };
    const onResolutionChange = () => { fit(); watchResolution(); };
    watchResolution();
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fit);
      resolution?.removeEventListener("change", onResolutionChange);
    };
  }, [overlayLayerRef, statusRowRef, viewportRef]);

  useEffect(() => {
    try { window.localStorage.setItem(`${storageKey}:size`, JSON.stringify({ version: 1, ...size })); } catch { /* Optional persistence. */ }
  }, [size, storageKey]);

  useEffect(() => {
    // Remove unversioned shared storage, the old height-only record and discarded per-mode records.
    try { window.localStorage.removeItem(storageKey); } catch { /* Optional persistence. */ }
    try { window.localStorage.removeItem(`${storageKey}:height`); } catch { /* Optional persistence. */ }
    for (const mode of ["collapsed", "expanded"] as const) {
      try {
        if (positions[mode]) window.localStorage.setItem(`${storageKey}:${mode}`, JSON.stringify(positions[mode]));
        else window.localStorage.removeItem(`${storageKey}:${mode}`);
      } catch { /* Optional persistence. */ }
    }
  }, [positions, storageKey]);

  const startDrag = (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.button !== 0 || event.isPrimary === false) return;
    suppressClickRef.current = false;
    dragRef.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY },
      origin: position ?? { x: 0, y: 0 }, mode, moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const moveDrag = (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.start.x;
    const dy = event.clientY - drag.start.y;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    suppressClickRef.current = true;
    const next = clampPosition({ x: drag.origin.x + dx, y: drag.origin.y + dy }, drag.mode);
    setPositions(current => ({ ...current, [drag.mode]: rememberPosition(next, drag.mode),
      // A launcher drag also places its next expansion nearby. Do this during the user drag,
      // so later refits or clicks cannot save a clamped display position as user intent.
      ...(drag.mode === "collapsed" ? { expanded: rememberPosition(clampPosition(next, "expanded"), "expanded") } : {}) }));
  };
  const stopDrag = (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const currentFrame = (): Frame => ({ ...(position ?? fittedPosition("expanded")), ...expandedSizeRef.current });
  /** Resize from one edge or top corner; the opposite edges stay put. Only a dimension the drag
   * changes is remembered, so a size the drawing area reduced never replaces the remembered one. */
  const resizeFrame = (frame: Frame, edge: Edge, dx: number, dy: number, changeWidth = dx !== 0, changeHeight = dy !== 0) => {
    const bounds = drawingArea();
    const top = Math.min(bounds.bottom, bounds.top + PALETTE_CLEARANCE);
    let { x, y, width, height } = frame;
    const size = sizeRef.current;
    const shown = expandedSizeRef.current;
    const next = { ...size };
    if (changeWidth && (edge === "left" || edge === "top-left")) {
      const right = frame.x + frame.width;
      const max = Math.min(CANVAS_OVERLAY_WIDTH_LIMITS.max, right - bounds.left);
      if (max >= CANVAS_OVERLAY_WIDTH_LIMITS.min) {
        width = clamp(frame.width - dx, CANVAS_OVERLAY_WIDTH_LIMITS.min, max);
        x = right - width;
        if (width !== frame.width || width !== shown.width) next.width = width;
      }
    }
    if (changeWidth && (edge === "right" || edge === "top-right")) {
      const max = Math.min(CANVAS_OVERLAY_WIDTH_LIMITS.max, bounds.right - frame.x);
      if (max >= CANVAS_OVERLAY_WIDTH_LIMITS.min) {
        width = clamp(frame.width + dx, CANVAS_OVERLAY_WIDTH_LIMITS.min, max);
        if (width !== frame.width || width !== shown.width) next.width = width;
      }
    }
    if (changeHeight && edge.startsWith("top")) {
      const bottom = frame.y + frame.height;
      const max = bottom - top;
      if (max >= CANVAS_OVERLAY_MIN_HEIGHT) {
        height = clamp(frame.height - dy, CANVAS_OVERLAY_MIN_HEIGHT, max);
        y = bottom - height;
        if (height !== frame.height || height !== shown.height) next.height = height;
      }
    }
    if (next.width === size.width && next.height === size.height && width === shown.width && height === shown.height) return;
    expandedSizeRef.current = { width, height };
    setSize(next);
    setPositions(current => ({ ...current, expanded: rememberPosition({ x, y }, "expanded", { width, height }) }));
  };
  const startGesture = (kind: "move" | Edge) => (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.button !== 0 || event.isPrimary === false || (event.target as Element).closest("button")) return;
    event.preventDefault();
    const frame = currentFrame();
    endGesture();
    const owner = event.currentTarget;
    // Capture remains on the grip/header. Also cover a fast move delivered to the document
    // before native capture takes effect; never process an owner event twice.
    const outside = (next: globalThis.PointerEvent) => {
      if (frameGestureRef.current?.pointerId !== next.pointerId || (next.target instanceof Node && owner.contains(next.target))) return;
      next.stopPropagation();
      if (next.type === "pointermove") updateGesture(next);
      else endGesture();
    };
    const events = ["pointermove", "pointerup", "pointercancel"] as const;
    const cleanup = () => { for (const type of events) document.removeEventListener(type, outside, true); };
    frameGestureRef.current = { pointerId: event.pointerId, owner, kind, cleanup, start: { x: event.clientX, y: event.clientY },
      frame, moved: false, movedX: false, movedY: false };
    for (const type of events) document.addEventListener(type, outside, true);
    owner.setPointerCapture?.(event.pointerId);
  };
  const updateGesture = (event: Pick<PointerEvent<HTMLElement>, "pointerId" | "buttons" | "clientX" | "clientY">) => {
    const gesture = frameGestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    // A missed release (for example on leaving the native window) must not keep acting on hover.
    if (event.buttons === 0) { endGesture(); return; }
    const dx = event.clientX - gesture.start.x;
    const dy = event.clientY - gesture.start.y;
    if (gesture.kind === "move") {
      if (!gesture.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      gesture.moved = true;
      const next = clampPosition({ x: gesture.frame.x + dx, y: gesture.frame.y + dy }, "expanded");
      setPositions(current => ({ ...current, expanded: rememberPosition(next, "expanded") }));
      return;
    }
    gesture.movedX ||= dx !== 0;
    gesture.movedY ||= dy !== 0;
    resizeFrame(gesture.frame, gesture.kind, dx, dy, gesture.movedX, gesture.movedY);
  };
  const gestureHandlers = (kind: "move" | Edge) => ({
    onPointerDown: startGesture(kind),
    onPointerMove: (event: PointerEvent<HTMLElement>) => { event.stopPropagation(); updateGesture(event); },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      event.stopPropagation();
      if (frameGestureRef.current?.pointerId === event.pointerId) endGesture();
    },
    onPointerCancel: (event: PointerEvent<HTMLElement>) => {
      event.stopPropagation();
      if (frameGestureRef.current?.pointerId === event.pointerId) endGesture();
    },
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => {
      if (frameGestureRef.current?.pointerId === event.pointerId) endGesture();
    }
  });
  const resizeWithKeyboard = (edge: "top" | "left") => (event: KeyboardEvent<HTMLElement>) => {
    const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    const delta = edge === "top"
      ? { ArrowUp: -step, ArrowDown: step }[event.key as string]
      : { ArrowLeft: -step, ArrowRight: step }[event.key as string];
    if (delta === undefined) return;
    event.preventDefault();
    if (edge === "top") resizeFrame(currentFrame(), "top", 0, delta);
    else resizeFrame(currentFrame(), "left", delta, 0);
  };
  const clearChromeSelection = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    const selectable = elementRef.current?.querySelectorAll("textarea, .plugin-canvas-overlay-conversation");
    // Preserve deliberate text selections, including reverse/multi-range selections.
    const insideText = Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index))
      .every(range => Array.from(selectable ?? []).some(element =>
        element.contains(range.startContainer) && element.contains(range.endContainer)));
    if (!insideText) selection.removeAllRanges();
  };
  const resetSize = () => {
    endGesture();
    const frame = currentFrame();
    const bounds = drawingArea();
    const fitted = canvasOverlayDisplaySize(CANVAS_OVERLAY_DEFAULT_SIZE, Math.max(0, bounds.right - bounds.left),
      Math.max(0, bounds.bottom - bounds.top - PALETTE_CLEARANCE));
    setSize({ ...CANVAS_OVERLAY_DEFAULT_SIZE });
    // The edges nearest the drawing area's sides stay where they are.
    const remembered = positions.expanded;
    if (remembered) {
      const x = remembered.right === undefined ? frame.x : frame.x + frame.width - fitted.width;
      const y = remembered.bottom === undefined ? frame.y : frame.y + frame.height - fitted.height;
      expandedSizeRef.current = fitted;
      setPositions(current => ({ ...current, expanded: rememberPosition({ x, y }, "expanded", fitted) }));
    }
  };
  const initialize = async () => {
    if (contentSource?.getCanvasOverlayContents().get(overlay.id)?.length || !onInitialize || initializing.current) return;
    initializing.current = true;
    setInitializationError(undefined);
    try { await onInitialize(); }
    catch { setInitializationError(OVERLAY_INITIALIZATION_ERROR); }
    finally { initializing.current = false; }
  };
  const frameSize = expanded ? displaySize : undefined;
  const collapse = () => { clearComposition(); setExpanded(false); onFocusDrawing(); };
  return <div
    ref={elementRef}
    className="plugin-canvas-overlay"
    data-expanded={expanded}
    data-attachments={attachments ? overlay.id : undefined}
    data-file-notes={fileNotesShown || undefined}
    onCompositionStartCapture={trackComposition}
    onCompositionUpdateCapture={trackComposition}
    onCompositionEndCapture={endComposition}
    onInputCapture={event => {
      if (!(event.target instanceof HTMLTextAreaElement)) return;
      const nativeEvent = event.nativeEvent as InputEvent & { keyCode?: number };
      if (nativeEvent.isComposing) {
        if (performance.now() >= compositionEndedUntilRef.current) trackComposition();
      } else if (nativeEvent.keyCode !== 229) clearComposition();
    }}
    onKeyDownCapture={event => {
      if (!(event.target instanceof HTMLTextAreaElement)) return;
      if (event.nativeEvent.isComposing) {
        if (performance.now() >= compositionEndedUntilRef.current) trackComposition();
      } else if (event.nativeEvent.keyCode !== 229) clearComposition();
    }}
    onBlurCapture={event => {
      if (event.target instanceof HTMLTextAreaElement
        || !(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) clearComposition();
    }}
    hidden={gestureActive}
    style={{ ...(position ? { left: position.x, top: position.y } : { right: 12, bottom: 12 }),
      width: frameSize?.width, height: frameSize?.height }}
    onPointerDown={event => event.stopPropagation()}
    onPointerMove={event => event.stopPropagation()}
    onPointerUp={event => event.stopPropagation()}
    onPointerCancel={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}
    onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
    onWheel={event => event.stopPropagation()}
    onKeyDown={event => {
      // IME events must reach the input method and every downstream observer untouched.
      // The composition guard cancels canvas pointer events only.
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.key === "Process") return;
      if (isBrowserReloadChord(event, shortcutPlatform)) event.preventDefault();
      // The chat collapses itself on Escape; the icon and the resize edges are the frame's own.
      if (event.key !== "Escape" || !(event.target instanceof Element)
        || !event.target.closest(".plugin-canvas-overlay-icon, .plugin-canvas-overlay-resize")) return;
      setExpanded(false);
      onFocusDrawing();
    }}
  >
    <button type="button" className="plugin-canvas-overlay-icon" hidden={expanded}
      aria-label={overlay.title} aria-expanded={windowed ? windowOpen : expanded}
      onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={stopDrag}
      onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}
      onClick={event => {
        if (suppressClickRef.current && event.detail !== 0) { suppressClickRef.current = false; return; }
        suppressClickRef.current = false;
        if (onOpenWindow) { onOpenWindow(); return; }
        focusOnExpandRef.current = true; setExpanded(true);
        void initialize();
      }}>
      <img src={overlay.icon} alt="" draggable={false} />
    </button>
    {windowed ? null : <div className="plugin-canvas-overlay-chat" hidden={!expanded}>
      <div className="plugin-canvas-overlay-resize" data-edge="top" role="separator" aria-orientation="horizontal"
        aria-label="Resize height" tabIndex={0} aria-valuemin={Math.min(CANVAS_OVERLAY_MIN_HEIGHT, displaySize.maxHeight)}
        aria-valuemax={displaySize.maxHeight} aria-valuenow={displaySize.height}
        onKeyDown={resizeWithKeyboard("top")} onDoubleClick={clearChromeSelection} {...gestureHandlers("top")} />
      <div className="plugin-canvas-overlay-resize" data-edge="left" role="separator" aria-orientation="vertical"
        aria-label="Resize width" tabIndex={0} aria-valuemin={Math.min(CANVAS_OVERLAY_WIDTH_LIMITS.min, displaySize.width)}
        aria-valuemax={CANVAS_OVERLAY_WIDTH_LIMITS.max} aria-valuenow={displaySize.width}
        onKeyDown={resizeWithKeyboard("left")} onDoubleClick={clearChromeSelection} {...gestureHandlers("left")} />
      {(["right", "top-left", "top-right"] as const).map(edge => <div key={edge} className="plugin-canvas-overlay-resize"
        data-edge={edge} aria-hidden="true" onDoubleClick={clearChromeSelection} {...gestureHandlers(edge)} />)}
      <PluginOverlayChat overlay={overlay} expanded={expanded} hidden={gestureActive}
        layoutKey={`${displaySize.width}:${displaySize.height}:${displaySize.maxHeight}`} finishingInput={finishingInput}
        status={status} statusSource={statusSource} transcriptSource={transcriptSource} contentSource={contentSource}
        onAction={onAction} initializationError={initializationError} onOpenPanel={onOpenPanel} panelTitle={panelTitle}
        onCollapse={collapse} onStop={onStop} stopCommandId={stopCommandId} documentKey={documentSeen.key}
        attachments={attachmentsPort}
        header={{
          title: "Drag to move; double-click to restore the default size",
          ...gestureHandlers("move"),
          onDoubleClick: event => { clearChromeSelection(); if (!(event.target as Element).closest("button")) resetSize(); }
        }} />
    </div>}
  </div>;
}
