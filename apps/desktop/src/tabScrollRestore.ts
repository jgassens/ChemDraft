// Re-applies a canvas scroll after the content it was set for has been laid out and painted: a tab's restored
// scroll, and the scroll of a zoom about the visible centre.
//
// tab-blank-after-palette-value (1.2.6, macOS): switching to a tab zoomed to 300% while a palette
// window held the keyboard left the canvas gray with one corner of page showing. The page's own
// scrollLeft/scrollTop were right (rulers and hit testing agreed with them); only the painted scroll
// position was wrong, and one wheel notch repainted it. WebKit's separate scrolling layer kept an
// old position, clamped to the previous tab's smaller content, because the page set the scroll in
// the same turn that the content grew. Writing an equal value again is a no-op for the engine, so
// this moves one pixel to a reachable neighbour in one frame and writes the saved position back in
// the next, which makes the engine move its layer. It runs on every platform (Linux uses WebKit too).
//
// A zoom sets the scroll the same way, in the commit that lays out the new scale (zoom-menu-stale-paint: after
// 200% from the zoom menu a new bond was painted away from the pointer until a scroll notch). MainWindow runs
// this pass after each zoom about the visible centre; wheel and pinch zooms do not.
//
// Frames, each requested from the previous one:
//   1. the commit that installed the tab or the zoom has been painted; nothing is written;
//   2. each scrollable axis moves one pixel (+1, or -1 where +1 is out of range);
//   3. the saved position is written back and `onRestored` runs (the rulers re-read the canvas).
//
// Before frames 2 and 3 the pass checks that the scroll is still the value it last saw. If something else moved it
// (the user scrolled), the scroll is left alone and the saved position is never written again. The painted position
// can still be old then (a wheel turn can reach WebKit's scrolling layer before it has the new position), so the
// pass waits until the scroll has stood still for 10 frames in a row and runs frames 2 and 3 once at the position
// the canvas reports then. A move between those two frames starts the wait again.
//
// The pass is over, writing nothing, when the target is gone, `isCurrent` says the tab or view changed, or the
// canvas can no longer scroll at frame 2.
//
// The caller can also end the pass early. Between frames 2 and 3 the canvas sits on the one-pixel neighbor, and
// anything that measures it there is off by that pixel; a held zoom key repeated that every step and the errors
// added up. So ending the pass there writes that run's position back first, unless the pass would be over anyway or
// the scroll has moved. At any other time ending it writes nothing.

/** Frames in a row the scroll must stand still after something else moved it. */
const QUIET_FRAMES = 10;

export interface ScrollPosition {
  left: number;
  top: number;
}

/** The parts of the canvas element this pass reads and writes. */
export interface TabScrollTarget {
  scrollLeft: number;
  scrollTop: number;
  readonly scrollWidth: number;
  readonly scrollHeight: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly isConnected: boolean;
}

/** requestAnimationFrame and cancelAnimationFrame, passed in so the pass can be tested without a browser. */
export interface AnimationFrameScheduler {
  request(callback: () => void): number;
  cancel(handle: number): void;
}

export interface TabScrollRepaintOptions {
  /** Also run for a saved position of 0,0: the position still painted may be elsewhere (zooming out). */
  includeOrigin?: boolean;
  /** False once the active tab or its view changed; the pass then stops without writing. */
  isCurrent?: () => boolean;
  /** Runs after the saved position has been written back. */
  onRestored?: () => void;
}

/** The one-pixel neighbour of `value` within [0, max], or undefined when the axis cannot move. */
function neighbour(value: number, max: number): number | undefined {
  if (!(max >= 1)) return undefined;
  if (value + 1 <= max) return value + 1;
  if (value - 1 >= 0) return value - 1;
  return undefined;
}

/**
 * Schedules the repaint pass for a scroll position that has just been written to `target`. Returns a
 * function that ends the pass (safe to call more than once), leaving a canvas that the pass had moved
 * back where it moved it from; see the header. A new zoom calls it before it measures. Schedules nothing
 * when the target cannot scroll, or when `saved` is 0,0 without `includeOrigin`.
 */
export function scheduleTabScrollRepaint(
  target: TabScrollTarget,
  saved: ScrollPosition,
  frames: AnimationFrameScheduler,
  options: TabScrollRepaintOptions = {}
): () => void {
  const idle = () => {};
  if (saved.left === 0 && saved.top === 0 && !options.includeOrigin) return idle;
  if (target.scrollWidth - target.clientWidth < 1 && target.scrollHeight - target.clientHeight < 1) return idle;
  const read = (): ScrollPosition => ({ left: target.scrollLeft, top: target.scrollTop });
  // What the element should still report; anything else means something else moved it.
  let last = read();
  // While the canvas sits on the one-pixel neighbor, the position to write back.
  let writeBack: ScrollPosition | undefined;
  let handle: number | undefined;
  let done = false;
  const stop = () => {
    if (handle !== undefined) frames.cancel(handle);
    handle = undefined;
    done = true;
  };
  const current = () => !done && target.isConnected && (options.isCurrent?.() ?? true);
  const unmoved = () => target.scrollLeft === last.left && target.scrollTop === last.top;
  const write = (position: ScrollPosition) => {
    target.scrollLeft = position.left;
    target.scrollTop = position.top;
    last = read();
  };
  // Runs `step` in the next frame if nothing else has moved the scroll by then; otherwise (re)starts the wait.
  const next = (step: () => void) => {
    handle = frames.request(() => {
      handle = undefined;
      if (!current()) stop();
      else if (unmoved()) step();
      else waitForStill(0);
    });
  };
  const waitForStill = (quietFrames: number) => {
    writeBack = undefined;
    last = read();
    next(() => {
      if (quietFrames + 1 < QUIET_FRAMES) waitForStill(quietFrames + 1);
      else moveAndWriteBack(last);
    });
  };
  const moveAndWriteBack = (position: ScrollPosition) => {
    const left = neighbour(last.left, target.scrollWidth - target.clientWidth);
    const top = neighbour(last.top, target.scrollHeight - target.clientHeight);
    if (left === undefined && top === undefined) { stop(); return; }
    write({ left: left ?? last.left, top: top ?? last.top });
    writeBack = position;
    next(() => {
      write(position);
      done = true;
      options.onRestored?.();
    });
  };
  next(() => next(() => moveAndWriteBack(saved)));
  return () => {
    if (writeBack && current() && unmoved()) write(writeBack);
    stop();
  };
}
