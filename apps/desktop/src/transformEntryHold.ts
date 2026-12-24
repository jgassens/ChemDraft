import { isTauri } from "@tauri-apps/api/core";
import { nativeScreenRectToClient, viewportRectsOverlap, type ViewportRect } from "@chemdraft/viewport-engine";
import { acquireNativeUtilitySuspension } from "./nativeUtilitySuspension";
import { measurePage, readFloatingWindowCoverage, type CanvasOcclusion } from "./window-manager/canvasOcclusion";

/**
 * The rotate and stretch number boxes are drawn in the page; the floating windows are native
 * windows above it. When one lies over an open box the box is hidden and still takes the typing
 * (owner decision 2026-12-23: the boxes stay in the page, and the floating windows hide while they
 * cover one; they come back when the box closes). No typing is moved anywhere: a box opens, has the
 * keyboard and takes keys exactly as before, and nothing here waits for it.
 *
 * One hold exists for all open boxes, and it is the existing utility suspension (a counter in Rust,
 * shared with file panels, message boxes and in-page dialogs), acquired once and released once:
 *
 * - A box that opens is checked for a visible floating window over it, and again whenever its place
 *   on the screen changes while it is open and nothing is hidden yet. Not covered: nothing happens.
 *   Covered, unreadable, or positions unknown (native Wayland): one acquisition. A window within
 *   `COVER_MARGIN_CSS_PX` of the box counts as covering it: hiding once too often costs nothing,
 *   once too rarely is the bug, so any doubt about where the page is resolves to covered.
 * - Once hidden, the windows stay hidden until the entry ends: no checking, no going back and forth.
 * - Every way an entry ends reaches `end` (the box unmounts) or `endAll` (a window is about to
 *   open). The release waits for the acquisition if that answers late, and is skipped when the
 *   acquisition was refused. A box that opens in the same task as another ends rides along with the
 *   hold that is already there, so two entries in a row never make the windows flash.
 */

/** The box as the hold sees it. */
export interface TransformBoxProbe {
  /** The box as drawn now, in client CSS pixels; undefined when it has no size (not laid out). */
  rect(): ViewportRect | undefined;
}

export interface TransformEntry {
  /** The box's place on the screen may have changed: ask again whether a window covers it. */
  moved(): void;
  /** The entry ended (the box closed, its document changed, its component unmounted). */
  end(): void;
}

export interface TransformEntryHoldDeps {
  /** Whether a native side exists at all; the browser build makes no native call. */
  desktop(): boolean;
  /** One acquisition of the utility suspension; resolves to its release, rejects when refused. */
  acquire(): Promise<() => Promise<void>>;
  /** Every visible floating window the suspension would hide, as the native side reads them now. */
  read(): Promise<CanvasOcclusion | undefined>;
  /** The page's own size in CSS pixels (`innerWidth`, `innerHeight`); undefined when it is not known. */
  viewport?(): { width: number; height: number } | undefined;
  report(error: unknown): void;
}

/**
 * A floating window this close to the box (on any side, in CSS pixels at the page's own scale)
 * covers it. One menu-bar height. Boxes only; inserts keep the exact overlap.
 */
export const COVER_MARGIN_CSS_PX = 32;

export interface TransformEntryHold {
  begin(probe: TransformBoxProbe): TransformEntry;
  /** End every open entry now and release the hold. Idempotent. */
  endAll(): void;
  /** Resolves once windows this hold restored are back; undefined when no release is in flight. */
  settled(): Promise<void> | undefined;
  /** Whether the floating windows are hidden (or being hidden, or coming back) for a box. */
  holding(): boolean;
}

/** Whether any floating window overlaps the box. `undefined`: there is no native side to ask. */
async function covered(deps: TransformEntryHoldDeps, probe: TransformBoxProbe): Promise<boolean | undefined> {
  if (!deps.desktop()) return undefined;
  let reading: CanvasOcclusion | undefined;
  try {
    reading = await deps.read();
    return overlaps(reading, probe, deps.viewport ? deps.viewport() : pageViewport());
  } catch {
    return true; // A reading that failed, or that cannot be understood, counts as covered.
  }
}

/** The page's size in CSS pixels, as the page itself reports it. */
function pageViewport(): { width: number; height: number } | undefined {
  return typeof window === "undefined" ? undefined : { width: window.innerWidth, height: window.innerHeight };
}

/**
 * Whether a floating window covers the box, or comes within `COVER_MARGIN_CSS_PX` of it. The window
 * frames are native desktop units; the page's place and scale among them are measured (`measurePage`),
 * not assumed, so the same arithmetic holds with the menu bar inside the client area (Linux), with a
 * window scale that is not the drawn scale (a fractional KDE scale, Windows Text size) and with none of
 * that (macOS, Windows at 100%). Anything that cannot be read counts as covered.
 */
export function overlaps(reading: CanvasOcclusion | undefined, probe: TransformBoxProbe,
  viewport: { width: number; height: number } | undefined): boolean {
  if (!reading || reading.positionsKnown === false || !Array.isArray(reading.coveringRects)) return true;
  const box = probe.rect();
  if (!box || box.width <= 0 || box.height <= 0) return false; // Nothing is drawn, so nothing is covered.
  const page = measurePage(reading, viewport);
  if (!page) return true;
  const near = {
    x: box.x - COVER_MARGIN_CSS_PX, y: box.y - COVER_MARGIN_CSS_PX,
    width: box.width + 2 * COVER_MARGIN_CSS_PX, height: box.height + 2 * COVER_MARGIN_CSS_PX
  };
  for (const native of reading.coveringRects) {
    if (!native || ![native.x, native.y, native.width, native.height].every(Number.isFinite)) return true;
    const client = nativeScreenRectToClient(native, {
      documentOrigin: { x: 0, y: 0 }, webviewOffset: page.origin, screenUnitsPerCssPixel: page.unitsPerCssPixel
    });
    if (client && viewportRectsOverlap(client, near)) return true;
  }
  return false;
}

interface Entry {
  probe: TransformBoxProbe;
  closed: boolean;
  /** Covered, and the hold is (or was) asked for; nothing more is read for this entry. */
  decided: boolean;
  checking: boolean;
  again: boolean;
}

export function createTransformEntryHold(deps: TransformEntryHoldDeps): TransformEntryHold {
  const entries = new Set<Entry>();
  // The one acquisition, pending or held. It resolves to its release, or to nothing when refused.
  let hold: Promise<(() => Promise<void>) | undefined> | undefined;
  // The release in flight (and anything queued behind it); a new reading waits for it.
  let releasing: Promise<void> = Promise.resolve();
  let inFlight = 0;

  const acquire = () => {
    if (hold) return; // Hide exactly once.
    let attempt: Promise<() => Promise<void>>;
    try {
      attempt = deps.acquire();
    } catch (error) {
      attempt = Promise.reject(error);
    }
    const pending: Promise<(() => Promise<void>) | undefined> = attempt.then(
      (release) => release,
      (error: unknown) => {
        // A refused acquisition owns nothing to release, and this entry is not retried.
        if (hold === pending) hold = undefined;
        deps.report(error);
        return undefined;
      }
    );
    hold = pending;
  };

  const release = () => {
    const current = hold;
    hold = undefined;
    if (!current) return;
    // Release once, and only after the acquisition has answered, however late that is.
    inFlight++;
    releasing = releasing.then(() => current).then((done) => done?.()).catch(() => undefined).then(() => { inFlight--; });
  };

  const live = (entry: Entry) => !entry.closed && !entry.decided;

  const settle = async (entry: Entry) => {
    if (!deps.desktop()) return; // The browser build has no floating windows and makes no native call.
    if (entry.checking) {
      entry.again = true;
      return;
    }
    entry.checking = true;
    try {
      for (;;) {
        entry.again = false;
        // Windows that are coming back first: a reading now would find them half shown.
        await releasing;
        if (!live(entry)) return;
        const answer = await covered(deps, entry.probe);
        if (!live(entry) || answer === undefined) return;
        if (answer) {
          entry.decided = true;
          acquire();
          return;
        }
        if (!entry.again) return;
      }
    } finally {
      entry.checking = false;
    }
  };

  const releaseWhenIdle = () => {
    // After the current task's commits: a box that ends and one that begins in the same commit
    // (a replaced entry, React StrictMode's second mount) share one hold.
    queueMicrotask(() => {
      if (entries.size === 0) release();
    });
  };

  return {
    begin(probe) {
      const entry: Entry = { probe, closed: false, decided: false, checking: false, again: false };
      entries.add(entry);
      // Windows are already hidden for an entry that ended a moment ago: ride along, never flash.
      if (hold) entry.decided = true;
      else void settle(entry);
      return {
        moved: () => {
          if (live(entry)) void settle(entry);
        },
        end: () => {
          if (entry.closed) return;
          entry.closed = true;
          entries.delete(entry);
          releaseWhenIdle();
        }
      };
    },
    endAll() {
      for (const entry of entries) entry.closed = true;
      entries.clear();
      release();
    },
    settled: () => (inFlight > 0 ? releasing : undefined),
    holding: () => hold !== undefined || inFlight > 0
  };
}

/** The same test the utility suspension itself makes: only a Tauri window has floating windows. */
function nativeSideExists(): boolean {
  try {
    return isTauri();
  } catch {
    return false; // A page without the Tauri API (the browser build) has no native side.
  }
}

const shared = createTransformEntryHold({
  desktop: nativeSideExists,
  acquire: () => acquireNativeUtilitySuspension(),
  read: readFloatingWindowCoverage,
  viewport: pageViewport,
  report: (error) => console.error("Could not hide floating windows for a number box", error)
});

let pageListener = false;
/** The page going away is a way out too: the windows must not stay hidden for a box nobody will close. */
function watchPage() {
  if (pageListener || typeof window === "undefined") return;
  pageListener = true;
  window.addEventListener("pagehide", () => shared.endAll());
}

export function beginTransformEntry(probe: TransformBoxProbe): TransformEntry {
  watchPage();
  return shared.begin(probe);
}

/**
 * Whether a number box has the floating windows hidden right now. Closing a toolbar from the menu
 * needs this: the native side ignores a toolbar's close while the windows are hidden, so then the
 * box ends first; with nothing hidden a close behaves as it always did and leaves the box alone.
 */
export function transformEntriesHideWindows(): boolean {
  return shared.holding();
}

const enders = new Set<() => void>();

/** The document window registers how an open box ends the way a click on the page ends it. */
export function registerTransformEntryEnder(ender: () => void): () => void {
  enders.add(ender);
  return () => { enders.delete(ender); };
}

/**
 * Called first by everything that opens a floating window (a dialog, Preferences, a plugin panel,
 * a toolbar): a window opened while the hold is active would be held back with the others and stay
 * invisible. Ends the open box (typed value kept, one Undo step, as a click on the page does), whether
 * or not anything is hidden, then waits until the windows it hid are back.
 */
export function endTransformEntriesBeforeWindowOpens(): Promise<void> | undefined {
  for (const ender of [...enders]) {
    try {
      ender();
    } catch (error) {
      console.error("Could not end the open number box before a window opens", error);
    }
  }
  shared.endAll();
  return shared.settled();
}
