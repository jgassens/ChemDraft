import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";
import { toNativeCanvasMenu, withStereoReadout, type CanvasMenuItem, type NativeCanvasMenuItem } from "./canvasContextMenuModel";
import { detectDesktopShortcutPlatform } from "./keyboardShortcuts";
import {
  currentPaletteWindowSize, currentWindowLogicalPosition, currentWindowLogicalWorkArea, isDesktopRuntime,
  monitorWorkAreaInWindowSpaceAt, type MonitorLogicalBounds
} from "./window-manager";

let nextRequest = 0;

/** A native popup cannot change once it is tracking, so the stereo readout gets this long to
 * resolve before the menu opens without it. With the stereo engine already loaded (the document
 * window preloads it) the readout resolves well inside this; a cold load is not waited for. */
export const NATIVE_STEREO_READOUT_BUDGET_MS = 120;

export interface NativeCanvasMenuOptions {
  /** Resolves the read-only stereo row; must not reject (see `resolveStereoReadout`). */
  loadStereoReadout?: () => Promise<string | undefined>;
  stereoReadoutBudgetMs?: number;
  /** Checked after every wait before the native invoke; once false, the popup is never shown. */
  isActive?: () => boolean;
  /** Where the document window's content sits and the work area the menu must fit in. Defaults to
   * the native reads; undefined (or a failed read) leaves the menu at the pointer. */
  readScreen?: (position: { x: number; y: number }) => Promise<NativeMenuScreen | undefined>;
  /** macOS only: the height of the strip under the title bar (see `macosTitleBarStrip`). Defaults to
   * the native read; a failed read counts as 0. */
  readTitleBarStrip?: () => Promise<number>;
  platform?: ShortcutPlatform;
}

/** The document window's own logical space: its logical position plus client coordinates (the
 * space `monitorWorkAreaInWindowSpaceAt` takes and reports in). On macOS that is the global space
 * of points; on Windows the physical desktop divided by the window's scale. */
export interface NativeMenuScreen {
  /** Top-left of the document window's content, where client coordinates start. */
  origin: { x: number; y: number };
  /** Work area of the monitor under the pointer: Dock, menu bar and taskbar excluded. */
  workArea: MonitorLogicalBounds;
  /** Units of this space one logical pixel of the menu spans on that monitor (default 1): a menu
   * opened from a 100% window onto a 150% Windows monitor is drawn half again as large. */
  menuScale?: number;
}

/** Logical sizes of one native menu row, generous so the estimate errs on the large side: an
 * estimate that is too small would leave the last rows below the screen edge on macOS, which
 * truncates a popup there instead of moving it. */
const NATIVE_MENU_METRICS: Record<ShortcutPlatform, { row: number; separator: number; padding: number; char: number; chrome: number }> = {
  macos: { row: 24, separator: 12, padding: 12, char: 7.5, chrome: 72 },
  windows: { row: 30, separator: 10, padding: 10, char: 7.5, chrome: 96 },
  linux: { row: 30, separator: 10, padding: 10, char: 7.5, chrome: 96 }
};

/** The estimated logical size of a native popup holding `items` (submenus open beside it). */
export function estimateNativeMenuSize(
  items: readonly NativeCanvasMenuItem[], platform: ShortcutPlatform = detectDesktopShortcutPlatform()
): { width: number; height: number } {
  const metrics = NATIVE_MENU_METRICS[platform];
  let height = metrics.padding;
  let longest = 0;
  for (const item of items) {
    if (item.kind === "separator") { height += metrics.separator; continue; }
    height += metrics.row;
    longest = Math.max(longest, item.label.length);
  }
  return { width: Math.max(180, longest * metrics.char + metrics.chrome), height };
}

/**
 * Where to anchor a menu of `size` opened at the client point `position` so every row is on the
 * screen: below and right of the pointer when it fits, flipped above or to the left when that
 * side fits, otherwise moved just far enough in from the edge (never past the top or left).
 * Returned in client coordinates, as `popup_canvas_context_menu` takes them.
 */
export function placeNativeCanvasMenu(
  position: { x: number; y: number }, size: { width: number; height: number }, screen: NativeMenuScreen
): { x: number; y: number } {
  const axis = (client: number, origin: number, extent: number, start: number, end: number) => {
    const pointer = origin + client;
    if (pointer + extent <= end) return client;
    if (pointer - extent >= start) return client - extent;
    return Math.max(start, end - extent) - origin;
  };
  const { origin, workArea } = screen;
  const scale = screen.menuScale ?? 1;
  return {
    x: axis(position.x, origin.x, size.width * scale, workArea.left, workArea.right),
    y: axis(position.y, origin.y, size.height * scale, workArea.top, workArea.bottom)
  };
}

/** Height of the strip at the top of the document window's content view that the page does not
 * start under, in logical points. On macOS the window has a full-size content view (tao's
 * `inner_position` is its top, `inner_size` its height) while WebKit lays the page out below the
 * title bar, so the page is shorter than the view by that strip (`window.innerHeight`). Full
 * screen hides the title bar and gives 0, as does anything that makes no sense. */
export function macosTitleBarStrip(innerPhysicalHeight: number, scale: number, pageHeight: number): number {
  const strip = innerPhysicalHeight / scale - pageHeight;
  return Number.isFinite(strip) && strip > 0 ? strip : 0;
}

async function readMacosTitleBarStrip(scale: number | undefined): Promise<number> {
  if (typeof scale !== "number" || !(scale > 0)) return 0;
  const size = await currentPaletteWindowSize();
  return macosTitleBarStrip(size.height, scale, globalThis.innerHeight);
}

/** The document window's page origin and the work area of the monitor under the pointer, read
 * natively, so a window spanning screens fits the menu on the pointer's screen, clear of its Dock
 * or taskbar. The monitor is looked up in the window's own space: each monitor's global logical
 * frame is divided by its own scale, which on Windows with mixed scales overlaps or leaves gaps
 * that miss the pointer. Falls back to the window's own work area when no monitor is found.
 * On macOS the page starts one title-bar strip below the inner position (`macosTitleBarStrip`);
 * the origin used here, for fitting and for the monitor lookup, includes it. Windows and Linux
 * use the inner position as it is. */
export async function readNativeMenuScreen(
  position: { x: number; y: number },
  platform: ShortcutPlatform = detectDesktopShortcutPlatform(),
  readTitleBarStrip?: () => Promise<number>
): Promise<NativeMenuScreen | undefined> {
  if (!isDesktopRuntime()) return undefined;
  const inner = await currentWindowLogicalPosition("inner", { includeScale: platform === "macos" });
  if (!inner) return undefined;
  let strip = 0;
  if (platform === "macos") {
    try { strip = await (readTitleBarStrip ?? (() => readMacosTitleBarStrip(inner.scale)))(); } catch { strip = 0; }
    if (!Number.isFinite(strip) || strip < 0) strip = 0;
  }
  const origin = { x: inner.x, y: inner.y + strip };
  const pointer = { x: origin.x + position.x, y: origin.y + position.y };
  const area = await monitorWorkAreaInWindowSpaceAt(pointer.x, pointer.y);
  if (area) return { origin, workArea: area.workArea, menuScale: area.unitsPerLogicalPixel };
  return { origin, workArea: await currentWindowLogicalWorkArea() };
}

async function nativeMenuPosition(
  items: readonly NativeCanvasMenuItem[], position: { x: number; y: number }, options: NativeCanvasMenuOptions
) {
  try {
    const screen = await (options.readScreen
      ?? ((point: { x: number; y: number }) => readNativeMenuScreen(point, options.platform, options.readTitleBarStrip)))(position);
    return screen ? placeNativeCanvasMenu(position, estimateNativeMenuSize(items, options.platform), screen) : position;
  } catch {
    return position;
  }
}

async function readoutWithinBudget(load: () => Promise<string | undefined>, budgetMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      load().catch(() => undefined),
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), budgetMs); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Returns undefined only when native presentation is unavailable; cancellation is a result.
 * Returns null, without presenting anything, when `isActive` turns false before the popup opens.
 * The same Tauri command serves macOS (app-wide menu host) and Windows (document window). */
export async function popupNativeCanvasMenu(
  items: readonly CanvasMenuItem[], position: { x: number; y: number }, options: NativeCanvasMenuOptions = {}
) {
  const readout = options.loadStereoReadout
    ? await readoutWithinBudget(options.loadStereoReadout, options.stereoReadoutBudgetMs ?? NATIVE_STEREO_READOUT_BUDGET_MS)
    : undefined;
  const inactive = () => options.isActive?.() === false;
  if (inactive()) return null;
  const route = toNativeCanvasMenu(withStereoReadout(items, readout), String(++nextRequest));
  // Placed after the readout row is known, so the menu that opens is the one that was measured.
  const placed = await nativeMenuPosition(route.items, position, options);
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    if (inactive()) return null;
    const selected = await invoke<string | null>("popup_canvas_context_menu", { items: route.items, position: placed });
    return { select: (onInvoke: (commandId: string) => void) => route.select(selected, onInvoke) };
  } catch {
    return undefined;
  }
}
