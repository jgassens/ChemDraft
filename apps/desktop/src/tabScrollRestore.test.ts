// The repaint pass that re-applies a tab's restored scroll (tabScrollRestore.ts). These tests pin the order and
// values of the writes and when the pass stops. They cannot show the fault it works around: WebKit painting its
// scrolling layer at an old position while scrollLeft/scrollTop read right needs a real compositor.
import { describe, expect, it, vi } from "vitest";
import { scheduleTabScrollRepaint, type AnimationFrameScheduler, type ScrollPosition, type TabScrollTarget } from "./tabScrollRestore";

/** A canvas whose scroll clamps to its range like a browser's, recording every write. */
function canvas(size: { scrollWidth: number; scrollHeight: number; clientWidth?: number; clientHeight?: number }) {
  const clientWidth = size.clientWidth ?? 1085, clientHeight = size.clientHeight ?? 705;
  let left = 0, top = 0;
  const writes: Array<["left" | "top", number]> = [];
  const clamp = (value: number, max: number) => Math.round(Math.min(Math.max(value, 0), Math.max(0, max)));
  const target = {
    isConnected: true,
    scrollWidth: size.scrollWidth, scrollHeight: size.scrollHeight, clientWidth, clientHeight,
    get scrollLeft() { return left; },
    set scrollLeft(value: number) { left = clamp(value, size.scrollWidth - clientWidth); writes.push(["left", value]); },
    get scrollTop() { return top; },
    set scrollTop(value: number) { top = clamp(value, size.scrollHeight - clientHeight); writes.push(["top", value]); },
    /** A scroll that does not go through the setters' log: the user, a zoom or a gesture. */
    scrollBy(dx: number, dy: number) { left += dx; top += dy; }
  };
  return { target, writes };
}

function manualFrames() {
  let nextHandle = 1;
  const queue = new Map<number, () => void>();
  const scheduler: AnimationFrameScheduler = {
    request: callback => { const handle = nextHandle++; queue.set(handle, callback); return handle; },
    cancel: handle => { queue.delete(handle); }
  };
  /** Runs one animation frame: every callback requested before it started. */
  const frame = () => {
    const due = [...queue.entries()];
    queue.clear();
    for (const [, callback] of due) callback();
  };
  return { scheduler, frame, pending: () => queue.size };
}

/** Writes the saved scroll at once, as the layout effect does, then starts the pass. */
function start(target: TabScrollTarget, saved: ScrollPosition, frames: AnimationFrameScheduler,
  options?: Parameters<typeof scheduleTabScrollRepaint>[3]) {
  target.scrollLeft = saved.left;
  target.scrollTop = saved.top;
  return scheduleTabScrollRepaint(target, saved, frames, options);
}

/** The stage the rulers-on layout gives a US Letter page at a zoom (MainWindow.tabScrollAfterPalette.dom.test.tsx). */
const stageAt = (scale: number) => ({ scrollWidth: Math.max(1085, 816 * scale + 136 + 100), scrollHeight: Math.max(1180, 1056 * scale + 120 + 76) });

describe("scheduleTabScrollRepaint", () => {
  it("waits for the painted frame, moves one pixel in the next and writes the saved position back in the one after", () => {
    const { target, writes } = canvas(stageAt(3));
    const frames = manualFrames();
    const onRestored = vi.fn();
    start(target, { left: 900, top: 1200 }, frames.scheduler, { onRestored });
    writes.length = 0;
    frames.frame();
    expect(writes, "nothing is written in the frame that paints the switch").toEqual([]);
    frames.frame();
    expect(writes).toEqual([["left", 901], ["top", 1201]]);
    expect({ left: target.scrollLeft, top: target.scrollTop }).toEqual({ left: 901, top: 1201 });
    expect(onRestored).not.toHaveBeenCalled();
    frames.frame();
    expect(writes).toEqual([["left", 901], ["top", 1201], ["left", 900], ["top", 1200]]);
    expect({ left: target.scrollLeft, top: target.scrollTop }).toEqual({ left: 900, top: 1200 });
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(frames.pending(), "the pass is over").toBe(0);
  });

  it.each([1.25, 1.5, 2, 3, 4, 8])("ends exactly at the saved position at %sx, also at the far edges", scale => {
    const size = stageAt(scale);
    const maxLeft = size.scrollWidth - 1085, maxTop = size.scrollHeight - 705;
    for (const saved of [
      { left: Math.round(maxLeft / 2), top: Math.round(maxTop / 3) },
      { left: maxLeft, top: maxTop },
      { left: maxLeft, top: 0 },
      { left: 0, top: maxTop },
      { left: 1, top: 1 }
    ]) {
      const { target, writes } = canvas(size);
      const frames = manualFrames();
      start(target, saved, frames.scheduler);
      writes.length = 0;
      frames.frame(); frames.frame();
      const nudged = { left: target.scrollLeft, top: target.scrollTop };
      expect(nudged, `nudge from ${JSON.stringify(saved)}`).not.toEqual(saved);
      expect(Math.abs(nudged.left - saved.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(nudged.top - saved.top)).toBeLessThanOrEqual(1);
      // Every write is reachable, so none is clamped.
      for (const [axis, value] of writes) expect(value, axis).toBe(axis === "left" ? nudged.left : nudged.top);
      if (saved.left === maxLeft) expect(nudged.left, "+1 is out of range at the right edge").toBe(maxLeft - 1);
      frames.frame();
      expect({ left: target.scrollLeft, top: target.scrollTop }).toEqual(saved);
    }
  });

  it("writes nothing for a saved position of 0,0", () => {
    const { target, writes } = canvas(stageAt(3));
    const frames = manualFrames();
    start(target, { left: 0, top: 0 }, frames.scheduler);
    writes.length = 0;
    expect(frames.pending()).toBe(0);
    frames.frame(); frames.frame(); frames.frame();
    expect(writes).toEqual([]);
  });

  it("with includeOrigin, repaints a saved position of 0,0: one pixel out and back", () => {
    const { target, writes } = canvas(stageAt(3));
    const frames = manualFrames();
    const onRestored = vi.fn();
    start(target, { left: 0, top: 0 }, frames.scheduler, { includeOrigin: true, onRestored });
    writes.length = 0;
    frames.frame();
    expect(writes).toEqual([]);
    frames.frame();
    expect(writes).toEqual([["left", 1], ["top", 1]]);
    frames.frame();
    expect(writes).toEqual([["left", 1], ["top", 1], ["left", 0], ["top", 0]]);
    expect({ left: target.scrollLeft, top: target.scrollTop }).toEqual({ left: 0, top: 0 });
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(frames.pending()).toBe(0);
  });

  it("writes nothing when the canvas cannot scroll", () => {
    const { target, writes } = canvas({ scrollWidth: 1085, scrollHeight: 705 });
    const frames = manualFrames();
    scheduleTabScrollRepaint(target, { left: 40, top: 40 }, frames.scheduler);
    expect(frames.pending()).toBe(0);
    frames.frame(); frames.frame(); frames.frame();
    expect(writes).toEqual([]);
  });

  it("stops when the view changed, even with the same scroll values", () => {
    const { target, writes } = canvas(stageAt(3));
    const frames = manualFrames();
    let current = true;
    start(target, { left: 900, top: 1200 }, frames.scheduler, { isCurrent: () => current });
    writes.length = 0;
    frames.frame(); frames.frame();
    current = false;
    writes.length = 0;
    frames.frame();
    expect(writes).toEqual([]);
    expect(frames.pending()).toBe(0);
  });

  it("stops when the canvas is gone", () => {
    const { target, writes } = canvas(stageAt(3));
    const frames = manualFrames();
    start(target, { left: 900, top: 1200 }, frames.scheduler);
    writes.length = 0;
    frames.frame();
    target.isConnected = false;
    frames.frame(); frames.frame();
    expect(writes).toEqual([]);
  });

  it("a second switch between frames cancels the first: only the second tab's position is written", () => {
    const { target, writes } = canvas(stageAt(3));
    const frames = manualFrames();
    const cancelFirst = start(target, { left: 900, top: 1200 }, frames.scheduler);
    frames.frame(); frames.frame();
    // The next switch cancels the pass, then writes its own tab's scroll and starts its own.
    cancelFirst();
    writes.length = 0;
    start(target, { left: 300, top: 500 }, frames.scheduler);
    frames.frame(); frames.frame(); frames.frame(); frames.frame();
    expect(writes).toEqual([["left", 300], ["top", 500], ["left", 301], ["top", 501], ["left", 300], ["top", 500]]);
    expect({ left: target.scrollLeft, top: target.scrollTop }).toEqual({ left: 300, top: 500 });
  });

  it.each([
    ["before the nudge", 1, []],
    ["on the one-pixel neighbor", 2, [["left", 900], ["top", 1200]]],
    ["after it finished", 3, []]
  ] as const)("ending the pass %s leaves the saved position, and a second call writes nothing", (_when, framesBefore, expected) => {
    const { target, writes } = canvas(stageAt(3));
    const frames = manualFrames();
    const onRestored = vi.fn();
    const end = start(target, { left: 900, top: 1200 }, frames.scheduler, { onRestored });
    for (let index = 0; index < framesBefore; index += 1) frames.frame();
    writes.length = 0;
    onRestored.mockClear();
    end();
    expect(writes).toEqual(expected);
    expect({ left: target.scrollLeft, top: target.scrollTop }).toEqual({ left: 900, top: 1200 });
    end();
    frames.frame(); frames.frame(); frames.frame();
    expect(writes).toEqual(expected);
    expect(frames.pending()).toBe(0);
    expect(onRestored).not.toHaveBeenCalled();
  });

  it.each([
    ["before the nudge", 1],
    ["on the one-pixel neighbor", 2]
  ])("ending the pass %s after a foreign scroll writes nothing", (_when, framesBefore) => {
    const { target, writes } = canvas(stageAt(3));
    const frames = manualFrames();
    const end = start(target, { left: 900, top: 1200 }, frames.scheduler);
    for (let index = 0; index < framesBefore; index += 1) frames.frame();
    target.scrollBy(0, 40);
    const scrolled = { left: target.scrollLeft, top: target.scrollTop };
    writes.length = 0;
    end(); end();
    expect(writes).toEqual([]);
    expect({ left: target.scrollLeft, top: target.scrollTop }).toEqual(scrolled);
    expect(frames.pending()).toBe(0);
  });

  it.each([
    ["the view changed", (state: { current: boolean; connected: boolean }) => { state.current = false; }],
    ["the canvas is gone", (state: { current: boolean; connected: boolean }) => { state.connected = false; }]
  ])("ending the pass on the neighbor writes nothing when %s", (_why, change) => {
    const { target, writes } = canvas(stageAt(3));
    const frames = manualFrames();
    const state = { current: true, connected: true };
    const end = start(target, { left: 900, top: 1200 }, frames.scheduler, { isCurrent: () => state.current });
    frames.frame(); frames.frame();
    change(state);
    target.isConnected = state.connected;
    writes.length = 0;
    end();
    expect(writes).toEqual([]);
    expect(frames.pending()).toBe(0);
  });

  it("cancelling (unmount) drops the pending frame and writes nothing more; cancelling twice is safe", () => {
    const { target, writes } = canvas(stageAt(3));
    const frames = manualFrames();
    const cancel = start(target, { left: 900, top: 1200 }, frames.scheduler);
    frames.frame();
    expect(frames.pending()).toBe(1);
    cancel(); cancel();
    expect(frames.pending()).toBe(0);
    writes.length = 0;
    frames.frame(); frames.frame();
    expect(writes).toEqual([]);
  });
});

describe("scheduleTabScrollRepaint after something else moved the scroll", () => {
  const scrollOf = (target: TabScrollTarget): ScrollPosition => ({ left: target.scrollLeft, top: target.scrollTop });
  /** A pass `framesBefore` frames in, with its writes and `onRestored` calls still to be watched. */
  function running(framesBefore: number, options: Parameters<typeof scheduleTabScrollRepaint>[3] = {}) {
    const { target, writes } = canvas(stageAt(3));
    const frames = manualFrames();
    const onRestored = vi.fn();
    const end = start(target, { left: 900, top: 1200 }, frames.scheduler, { onRestored, ...options });
    const run = (count: number) => { for (let index = 0; index < count; index += 1) frames.frame(); };
    run(framesBefore);
    writes.length = 0;
    return { target, writes, frames, onRestored, end, run };
  }
  /** From the frame before the one that first sees a move: 10 quiet frames, then the second run at `user` and no more. */
  function expectSecondRun(pass: ReturnType<typeof running>, user: ScrollPosition) {
    const { target, writes, frames, onRestored, run } = pass;
    writes.length = 0;
    run(1); // sees the move
    run(9);
    expect(writes, "nothing while the scroll has not stood still for 10 frames").toEqual([]);
    expect(onRestored).not.toHaveBeenCalled();
    run(1); // the tenth quiet frame
    expect(writes).toEqual([["left", user.left + 1], ["top", user.top + 1]]);
    run(1);
    expect(writes).toEqual([["left", user.left + 1], ["top", user.top + 1], ["left", user.left], ["top", user.top]]);
    expect(scrollOf(target)).toEqual(user);
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(frames.pending(), "the pass is over").toBe(0);
    run(15);
    expect(writes).toHaveLength(4);
  }

  it.each([
    ["before the first frame", 0],
    ["before the one-pixel move", 1],
    ["between the move and the write back", 2]
  ])("a user scroll %s wins: the move and write-back run at the user's position, never at the saved one", (_when, framesBefore) => {
    const pass = running(framesBefore);
    pass.target.scrollBy(-200, 40);
    expectSecondRun(pass, scrollOf(pass.target));
  });

  it("every further move restarts the count, on either axis", () => {
    const pass = running(1);
    const { target, writes, onRestored, run } = pass;
    target.scrollBy(0, 40);
    run(1);
    for (const [dx, dy, quiet] of [[0, 40, 9], [-30, 0, 9], [0, -1, 5], [1, 0, 0], [0, 7, 9]] as const) {
      run(quiet);
      target.scrollBy(dx, dy);
      // The next frame sees it, except for the last change, which expectSecondRun watches.
      if (dy !== 7) run(1);
      expect(writes, `after a move by ${dx},${dy}`).toEqual([]);
    }
    expect(onRestored).not.toHaveBeenCalled();
    expectSecondRun(pass, scrollOf(target));
  });

  it("a user scroll to 0,0 is repainted there, one pixel out and back", () => {
    const pass = running(1);
    pass.target.scrollBy(-900, -1200);
    expectSecondRun(pass, { left: 0, top: 0 });
  });

  it("a user scroll during the second run starts the wait again", () => {
    const pass = running(1);
    const { target, writes, run } = pass;
    target.scrollBy(0, 40);
    run(11);
    expect(writes, "on the second run's neighbor").toHaveLength(2);
    target.scrollBy(-50, 60);
    expectSecondRun(pass, scrollOf(target));
  });

  it.each([0, 1, 5, 9, 10])("ending the pass %s frames into the wait writes nothing", quiet => {
    const { target, writes, frames, onRestored, end, run } = running(1);
    target.scrollBy(0, 40);
    const user = scrollOf(target);
    run(1 + quiet);
    expect(frames.pending(), "the pass is still running, except after its second run's move").toBe(1);
    end(); end();
    run(15);
    expect(writes).toEqual(quiet === 10 ? [["left", user.left + 1], ["top", user.top + 1], ["left", user.left], ["top", user.top]] : []);
    expect(scrollOf(target)).toEqual(user);
    expect(frames.pending()).toBe(0);
    expect(onRestored).not.toHaveBeenCalled();
  });

  it("ending the pass on the second run's neighbor writes back that run's position", () => {
    const { target, writes, frames, onRestored, end, run } = running(2);
    target.scrollBy(-200, 40);
    const user = scrollOf(target);
    run(11);
    expect(scrollOf(target), "the one-pixel move").toEqual({ left: user.left + 1, top: user.top + 1 });
    writes.length = 0;
    end(); end();
    run(15);
    expect(writes).toEqual([["left", user.left], ["top", user.top]]);
    expect(scrollOf(target)).toEqual(user);
    expect(frames.pending()).toBe(0);
    expect(onRestored).not.toHaveBeenCalled();
  });

  it("ending the pass after a user scroll off the second run's neighbor writes nothing", () => {
    const { target, writes, end, run } = running(1);
    target.scrollBy(0, 40);
    run(11);
    expect(writes, "on the second run's neighbor").toHaveLength(2);
    target.scrollBy(0, 40);
    const user = scrollOf(target);
    writes.length = 0;
    end();
    run(15);
    expect(writes).toEqual([]);
    expect(scrollOf(target)).toEqual(user);
  });

  it.each(["the view changed", "the canvas is gone"])("the wait ends for good when %s, at any of its frames", why => {
    for (let quiet = 0; quiet <= 9; quiet += 1) {
      let current = true;
      const { target, writes, frames, onRestored, end, run } = running(1, { isCurrent: () => current });
      target.scrollBy(0, 40);
      run(1 + quiet);
      expect(frames.pending(), `waiting after ${quiet} quiet frames`).toBe(1);
      if (why === "the view changed") current = false; else target.isConnected = false;
      run(1);
      expect(frames.pending(), `after ${quiet} quiet frames`).toBe(0);
      current = true; target.isConnected = true;
      run(15);
      end();
      expect(writes).toEqual([]);
      expect(onRestored).not.toHaveBeenCalled();
    }
  });

  it.each(["the view changed", "the canvas is gone"])("on the second run's neighbor nothing is written when %s", why => {
    for (const ends of [false, true]) {
      let current = true;
      const { target, writes, frames, onRestored, end, run } = running(1, { isCurrent: () => current });
      target.scrollBy(0, 40);
      run(11);
      expect(writes, "on the second run's neighbor").toHaveLength(2);
      if (why === "the view changed") current = false; else target.isConnected = false;
      writes.length = 0;
      if (ends) end();
      run(15);
      expect(writes).toEqual([]);
      expect(frames.pending()).toBe(0);
      expect(onRestored).not.toHaveBeenCalled();
    }
  });

  it("the pass ends without writing when the canvas can no longer scroll", () => {
    const { target, writes, frames, onRestored, run } = running(1);
    target.scrollBy(0, 40);
    run(1);
    expect(frames.pending(), "waiting").toBe(1);
    target.scrollWidth = target.clientWidth;
    target.scrollHeight = target.clientHeight;
    run(10);
    expect(writes).toEqual([]);
    expect(frames.pending()).toBe(0);
    expect(onRestored).not.toHaveBeenCalled();
  });
});
