export interface DropClientPoint { x: number; y: number }

/** The document window's native drop event, sent by `file_drop.rs` in place of `tauri://drag-drop`. */
export const DOCUMENT_FILE_DROP_EVENT = "chemdraft://document-file-drop";

/** Linux only: a file drag ended over the document window without a drop (`linux_file_drop.rs`). */
export const DOCUMENT_FILE_DROP_MISSED_EVENT = "chemdraft://document-file-drop-missed";
export const DOCUMENT_FILE_DROP_MISSED_STATUS =
  "No file was dropped. Try dropping it again.";

/** Its payload; see `DocumentFileDropPayload` in `file_drop.rs`. */
export interface DocumentFileDropPayload {
  paths: string[];
  position?: { x?: unknown; y?: unknown } | null;
  /** `css`: CSS pixels relative to the page (macOS, Linux). `physical`: device pixels (Windows). */
  units?: unknown;
  /**
   * The macOS title-bar inset already taken off `y` in Rust, read from the window at drop time (0
   * elsewhere). Never applied again here.
   */
  topInsetRemoved?: unknown;
}

/**
 * The native drop position in the page's CSS pixels. Rust has already made it relative to the page:
 *
 * - macOS: wry measures `y` from the top of the WKWebView's frame, which extends under the title bar
 *   (a full-size content view), while the page starts below WebKit's inset. Rust removes the inset
 *   it reads from the window at drop time and sends points, which are CSS pixels.
 * - Linux: GTK's drag coordinates, logical pixels relative to the webview widget.
 * - Windows: `ScreenToClient` on the webview's own container window, so physical pixels relative to
 *   the page. The container sits below a window menu bar (which is in the frame's non-client area),
 *   so no menu offset applies; dividing by the device pixel ratio gives CSS pixels.
 *
 * `scaleFactor` should be the webview's `devicePixelRatio`, which also folds in any webview zoom.
 */
export function nativeDropClientPoint(
  payload: Omit<DocumentFileDropPayload, "paths"> | null | undefined,
  scaleFactor: number
): DropClientPoint | undefined {
  const x = payload?.position?.x;
  const y = payload?.position?.y;
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  if (payload?.units !== "css" && payload?.units !== "physical") return undefined;
  const scale = payload.units === "physical" && Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
  return { x: x / scale, y: y / scale };
}

/**
 * The document window's native drag positions, sent by `file_drop.rs` while a file is dragged over
 * the page: `over` for enter and move (at most about every 50 ms), `end` once when it leaves, is
 * dropped (after `DOCUMENT_FILE_DROP_EVENT`) or is cancelled.
 *
 * An `end` can be lost when the program the file came from dies during the drag (Windows, Linux) or
 * a Wayland compositor abandons it. Pointer events do not reach the page during a drag, so a listener
 * showing a drag must also take the next pointer event on the page as its end. A file held still may
 * send nothing, so silence does not mean the drag ended.
 */
export const DOCUMENT_FILE_DRAG_EVENT = "chemdraft://document-file-drag";

/** Its payload; see `DocumentFileDragPayload` in `file_drop.rs`. It never names the file. */
export interface DocumentFileDragPayload {
  phase: "over" | "end";
  /** With `over` only: measured as `DocumentFileDropPayload` measures a drop. */
  position?: { x?: unknown; y?: unknown } | null;
  units?: unknown;
}

export type DocumentFileDrag =
  | { phase: "over"; point: DropClientPoint }
  | { phase: "end"; point?: undefined };

/** A drag payload with its point in CSS pixels, converted as a drop's is; `undefined` if malformed. */
export function parseDocumentFileDrag(payload: unknown, scaleFactor: number): DocumentFileDrag | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const drag = payload as Partial<DocumentFileDragPayload>;
  if (drag.phase === "end") return { phase: "end" };
  if (drag.phase !== "over") return undefined;
  const point = nativeDropClientPoint(drag, scaleFactor);
  return point && { phase: "over", point };
}

/** A browser drop event's point; synthetic events without coordinates have none. */
export function browserDropClientPoint(event: { clientX?: unknown; clientY?: unknown }): DropClientPoint | undefined {
  const { clientX: x, clientY: y } = event;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
}

export interface ClientRectLike { left: number; top: number; right: number; bottom: number }

export interface CanvasBoxLike {
  getBoundingClientRect(): ClientRectLike;
  clientLeft: number;
  clientTop: number;
  clientWidth: number;
  clientHeight: number;
}

/**
 * The canvas area a picture can be dropped onto, in client pixels: the border box less its borders,
 * native scrollbars (`clientWidth`/`clientHeight` exclude them, a leading-edge one included through
 * `clientLeft`) and the ruler strips, which are pointer-transparent and lie over the canvas. The same
 * area the canvas pointer check accepts.
 */
export function drawableCanvasRect(canvas: CanvasBoxLike, rulerInset: number): ClientRectLike {
  const rect = canvas.getBoundingClientRect();
  const left = rect.left + canvas.clientLeft;
  const top = rect.top + canvas.clientTop;
  const inset = Number.isFinite(rulerInset) && rulerInset > 0 ? rulerInset : 0;
  return { left: left + inset, top: top + inset, right: left + canvas.clientWidth, bottom: top + canvas.clientHeight };
}

/**
 * Where a drop lands on the page. A point outside the drawable canvas (over a toolbar, the tab
 * strip, the rulers or a scrollbar; see `drawableCanvasRect`) is first pulled to the nearest drawable
 * canvas point, then mapped to page units and
 * clamped to the page: the picture goes to the nearest point of the visible page. Without a point
 * the caller uses the visible centre, as Paste Picture does.
 */
export function dropPagePoint(
  client: DropClientPoint,
  canvas: ClientRectLike,
  pageOrigin: { left: number; top: number },
  scale: number,
  page: { width: number; height: number }
): DropClientPoint {
  const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));
  const visible = { x: clamp(client.x, canvas.left, canvas.right), y: clamp(client.y, canvas.top, canvas.bottom) };
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    x: clamp((visible.x - pageOrigin.left) / safeScale, 0, page.width),
    y: clamp((visible.y - pageOrigin.top) / safeScale, 0, page.height)
  };
}
