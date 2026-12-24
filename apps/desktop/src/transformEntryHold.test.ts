// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createTransformEntryHold, type TransformEntryHoldDeps } from "./transformEntryHold";
import type { CanvasOcclusion } from "./window-manager/canvasOcclusion";

/** Lets every promise already settled run its continuations. */
const flush = () => new Promise<void>((done) => setTimeout(done, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// The document window at desktop (100, 50) with its page 30 units below the frame top; one unit per CSS pixel.
// The client area is the page here (no menu bar inside it): 900 x 670 CSS pixels, which is what the page reports.
const FRAME = { x: 100, y: 50, width: 900, height: 700 };
const VIEWPORT = { width: 900, height: 670 };
/** A floating window covering the client rectangle (left, top, width, height). */
const over = (left: number, top: number, width: number, height: number) =>
  ({ x: FRAME.x + left, y: FRAME.y + 30 + top, width, height });
function reading(rects: CanvasOcclusion["coveringRects"], extra: Partial<CanvasOcclusion> = {}): CanvasOcclusion {
  return { documentFrame: FRAME, webviewOffset: [0, 30], screenUnitsPerCssPixel: 1, clientSize: [900, 670], coveringRects: rects, positionsKnown: true, ...extra };
}
// The box, in client pixels.
const BOX = { x: 300, y: 200, width: 120, height: 28 };
const probe = () => ({ rect: () => BOX });

function harness(options: { desktop?: boolean; read?: (call: number) => Promise<CanvasOcclusion | undefined> } = {}) {
  const log: string[] = [];
  const state = { desktop: options.desktop ?? true, reads: 0, acquires: 0, releases: 0 };
  const acquisitions: ReturnType<typeof deferred<() => Promise<void>>>[] = [];
  const errors: unknown[] = [];
  const deps: TransformEntryHoldDeps = {
    desktop: () => state.desktop,
    acquire: () => {
      state.acquires++;
      log.push("acquire");
      const pending = deferred<() => Promise<void>>();
      acquisitions.push(pending);
      return pending.promise;
    },
    read: () => {
      state.reads++;
      log.push("read");
      return options.read ? options.read(state.reads) : Promise.resolve(reading([]));
    },
    viewport: () => VIEWPORT,
    report: (error) => errors.push(error)
  };
  /** Answers acquisition `index`; its release is recorded when called. */
  const grant = (index = state.acquires - 1) => acquisitions[index].resolve(async () => { state.releases++; log.push("release"); });
  return { hold: createTransformEntryHold(deps), log, state, acquisitions, errors, grant };
}

describe("is a floating window over the box?", () => {
  it("covered: a visible window overlapping the box takes one acquisition", async () => {
    const { hold, state, grant } = harness({ read: async () => reading([over(250, 180, 100, 100)]) });
    hold.begin(probe());
    await flush();
    expect(state.reads).toBe(1);
    expect(state.acquires).toBe(1);
    grant();
    await flush();
    expect(state.releases).toBe(0);
  });

  it("not covered: nothing happens, however many windows are open elsewhere", async () => {
    const { hold, state } = harness({ read: async () => reading([
      over(0, 0, 100, 100), // far away
      over(453, 200, 80, 28), // 33 pixels right of the box: just outside the margin
      over(300, 261, 120, 40) // 33 pixels below the box: just outside the margin
    ]) });
    hold.begin(probe());
    await flush();
    expect(state.reads).toBe(1);
    expect(state.acquires).toBe(0);
  });

  it("converts each window with the document's own scale, as the insert placement does", async () => {
    // The document is at 1.5 desktop units per CSS pixel. A 60-unit window at client (280, 190) is 40 CSS
    // pixels wide and reaches into the box at (300, 200).
    const near = harness({ read: async () => reading([{ x: FRAME.x + 1.5 * 280, y: FRAME.y + 30 + 1.5 * 190, width: 60, height: 60 }],
      { screenUnitsPerCssPixel: 1.5, clientSize: [1350, 1005] }) });
    near.hold.begin(probe());
    await flush();
    expect(near.state.acquires).toBe(1);
    // At two units per pixel, a window 340 units across lies at CSS 170: clear of the box. Read with the
    // wrong scale (one), it would land on the box.
    const far = harness({ read: async () => reading([{ x: FRAME.x + 340, y: FRAME.y + 30 + 210, width: 20, height: 20 }],
      { screenUnitsPerCssPixel: 2, clientSize: [1800, 1340] }) });
    far.hold.begin(probe());
    await flush();
    expect(far.state.acquires).toBe(0);
  });

  it("unknown positions (native Wayland) count as covered", async () => {
    const { hold, state } = harness({ read: async () => reading([], { positionsKnown: false }) });
    hold.begin(probe());
    await flush();
    expect(state.acquires).toBe(1);
  });

  it.each([
    ["a rejected reading", () => Promise.reject(new Error("Could not read canvas window geometry"))],
    ["no reading at all", () => Promise.resolve(undefined)],
    ["a malformed reading", () => Promise.resolve({ coveringRects: "x" } as unknown as CanvasOcclusion)],
    ["a window with no readable place", () => Promise.resolve(reading([{ x: NaN, y: 0, width: 10, height: 10 }]))],
    ["a window that is not a rectangle", () => Promise.resolve(reading([null as unknown as { x: number; y: number; width: number; height: number }]))],
    ["a document frame with no readable place", () => Promise.resolve(reading([], { documentFrame: { x: NaN, y: 0, width: 1, height: 1 } }))]
  ])("a failed reading counts as covered: %s", async (_name, read) => {
    const { hold, state } = harness({ read });
    hold.begin(probe());
    await flush();
    expect(state.acquires).toBe(1);
  });

  it("a box with no size is not covered by anything", async () => {
    const { hold, state } = harness({ read: async () => reading([over(0, 0, 2000, 2000)]) });
    hold.begin({ rect: () => undefined });
    await flush();
    expect(state.acquires).toBe(0);
  });

  it("the browser build makes no native call at all", async () => {
    const { hold, state } = harness({ desktop: false });
    const entry = hold.begin(probe());
    entry.moved();
    await flush();
    entry.end();
    await flush();
    expect(state.reads).toBe(0);
    expect(state.acquires).toBe(0);
    expect(hold.settled()).toBeUndefined();
  });
});

describe("one acquisition per entry", () => {
  it("a box that moves onto a window later is checked again, and hides once", async () => {
    const windows: CanvasOcclusion["coveringRects"][] = [[], [], [over(290, 190, 200, 100)]];
    const { hold, state, grant } = harness({ read: async (call) => reading(windows[call - 1] ?? windows[2]) });
    const entry = hold.begin(probe());
    await flush();
    expect(state.acquires).toBe(0);
    entry.moved();
    await flush();
    expect(state.acquires).toBe(0);
    entry.moved();
    await flush();
    expect(state.acquires).toBe(1);
    grant();
    await flush();
    // Hidden for good: nothing is read again, and no second acquisition follows.
    const reads = state.reads;
    for (let moves = 0; moves < 5; moves++) entry.moved();
    await flush();
    expect(state.reads).toBe(reads);
    expect(state.acquires).toBe(1);
  });

  it("many moves while a reading is out cost one more reading, never one each", async () => {
    const first = deferred<CanvasOcclusion>();
    let calls = 0;
    const { hold, state } = harness({ read: () => (++calls === 1 ? first.promise : Promise.resolve(reading([]))) });
    const entry = hold.begin(probe());
    for (let moves = 0; moves < 20; moves++) entry.moved();
    first.resolve(reading([]));
    await flush();
    expect(state.reads).toBe(2);
    expect(state.acquires).toBe(0);
  });

  it("typed text and renders are no new entry: the hold is acquired once for the whole entry", async () => {
    const { hold, state, grant } = harness({ read: async () => reading([over(300, 200, 10, 10)]) });
    const entry = hold.begin(probe());
    await flush();
    grant();
    for (let typed = 0; typed < 30; typed++) entry.moved();
    await flush();
    expect(state.acquires).toBe(1);
    expect(state.reads).toBe(1);
  });

  it("an entry that ends while its reading is out takes nothing", async () => {
    const pending = deferred<CanvasOcclusion>();
    const { hold, state } = harness({ read: () => pending.promise });
    const entry = hold.begin(probe());
    await flush();
    entry.end();
    pending.resolve(reading([over(300, 200, 10, 10)]));
    await flush();
    expect(state.acquires).toBe(0);
    expect(state.releases).toBe(0);
  });
});

describe("the windows come back, exactly once, whichever way the entry ends", () => {
  const covering = async () => reading([over(300, 200, 10, 10)]);

  type Hold = ReturnType<typeof harness>["hold"];
  type Entry = ReturnType<Hold["begin"]>;
  const ways: [string, (hold: Hold, entry: Entry) => void][] = [
    ["the box unmounts (Enter, Escape, a click on the page, another command, Undo, a new selection, a tool change, a tab switch, closing or replacing the document, a refused preview)",
      (_hold, entry) => entry.end()],
    ["a window is about to open (a dialog, Preferences, a panel, a toolbar)",
      (hold) => hold.endAll()]
  ];
  it.each(ways)("%s", async (_way, leave) => {
    const { hold, state, grant, log } = harness({ read: covering });
    const entry = hold.begin(probe());
    await flush();
    grant();
    await flush();
    expect(log).toEqual(["read", "acquire"]);
    leave(hold, entry);
    await flush();
    expect(log).toEqual(["read", "acquire", "release"]);
    // Ending again, in any way, releases nothing more.
    entry.end();
    hold.endAll();
    await flush();
    expect(state.releases).toBe(1);
    expect(state.acquires).toBe(1);
  });

  it("an acquisition that answers after the box closed is released when it answers, once", async () => {
    const { hold, state, grant, log } = harness({ read: covering });
    const entry = hold.begin(probe());
    await flush();
    expect(state.acquires).toBe(1);
    entry.end(); // closes before Rust has answered
    await flush();
    expect(state.releases).toBe(0); // there is nothing to release yet
    grant();
    await flush();
    expect(log).toEqual(["read", "acquire", "release"]);
    expect(state.releases).toBe(1);
  });

  it("a refused acquisition owns nothing: no release, no retry for that entry, and the error is reported", async () => {
    const { hold, state, acquisitions, errors } = harness({ read: covering });
    const entry = hold.begin(probe());
    await flush();
    acquisitions[0].reject(new Error("Quit is in progress"));
    await flush();
    expect(errors).toHaveLength(1);
    for (let moves = 0; moves < 3; moves++) entry.moved();
    await flush();
    expect(state.acquires).toBe(1);
    entry.end();
    await flush();
    expect(state.releases).toBe(0);
    // The next entry is a fresh start.
    hold.begin(probe());
    await flush();
    expect(state.acquires).toBe(2);
  });

  it("an acquisition that throws at once is a refusal too", async () => {
    const reportError = vi.fn();
    const hold = createTransformEntryHold({
      desktop: () => true, read: async () => reading([over(300, 200, 10, 10)]), report: reportError,
      acquire: () => { throw new Error("no native side"); }
    });
    const entry = hold.begin(probe());
    await flush();
    entry.end();
    await flush();
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it("settled() is the release in flight, so an opener waits for the windows before it opens one", async () => {
    const releasing = deferred<void>();
    const hold = createTransformEntryHold({
      desktop: () => true, read: async () => reading([over(300, 200, 10, 10)]), report: () => undefined,
      acquire: async () => () => releasing.promise
    });
    hold.begin(probe());
    await flush();
    expect(hold.settled()).toBeUndefined(); // nothing is being restored while the box is open
    hold.endAll();
    let back = false;
    const waiting = hold.settled();
    expect(waiting).toBeDefined();
    void waiting!.then(() => { back = true; });
    await flush();
    expect(back).toBe(false);
    releasing.resolve();
    await flush();
    expect(back).toBe(true);
    expect(hold.settled()).toBeUndefined();
  });

  it("holding() says whether the windows are hidden, being hidden, or coming back", async () => {
    const restore = deferred<void>();
    const hold = createTransformEntryHold({
      desktop: () => true, report: () => undefined, read: async () => reading([over(300, 200, 10, 10)]),
      acquire: async () => () => restore.promise
    });
    expect(hold.holding()).toBe(false);
    const entry = hold.begin(probe());
    await flush();
    expect(hold.holding()).toBe(true); // hidden
    entry.end();
    await flush();
    expect(hold.holding()).toBe(true); // coming back
    restore.resolve();
    await flush();
    expect(hold.holding()).toBe(false);
    // A box nothing covers holds nothing.
    const quiet = harness();
    quiet.hold.begin(probe());
    await flush();
    expect(quiet.hold.holding()).toBe(false);
  });

  it("ending with nothing hidden releases nothing and never waits", async () => {
    const { hold, state } = harness();
    hold.begin(probe());
    await flush();
    hold.endAll();
    await flush();
    expect(hold.settled()).toBeUndefined();
    expect(state.acquires + state.releases).toBe(0);
  });
});

describe("React StrictMode and a second entry right after the first", () => {
  const covering = async () => reading([over(300, 200, 10, 10)]);

  it("a mount, cleanup and mount in one commit read once and hide once", async () => {
    const { hold, state, grant, log } = harness({ read: covering });
    // Strict effects: setup, cleanup, setup, all before any microtask runs.
    const first = hold.begin(probe());
    first.end();
    hold.begin(probe());
    await flush();
    expect(state.reads).toBe(1);
    expect(state.acquires).toBe(1);
    grant();
    await flush();
    expect(log).toEqual(["read", "acquire"]);
    expect(state.releases).toBe(0);
  });

  it("a second entry in the commit where the first ends rides along: no release, no second hide, no flash", async () => {
    const { hold, state, grant, log } = harness({ read: covering });
    const first = hold.begin(probe());
    await flush();
    grant();
    await flush();
    // One commit: the first box unmounts and the second mounts.
    first.end();
    const second = hold.begin(probe());
    await flush();
    expect(log).toEqual(["read", "acquire"]);
    // The windows come back once, when the last entry ends.
    second.end();
    await flush();
    expect(log).toEqual(["read", "acquire", "release"]);
    expect(state.reads).toBe(1);
  });

  it("a second entry that starts while the first's windows are coming back reads only after they are back", async () => {
    const restore = deferred<void>();
    const log: string[] = [];
    let acquisitions = 0;
    const hold = createTransformEntryHold({
      desktop: () => true, report: () => undefined,
      read: async () => { log.push("read"); return reading([over(300, 200, 10, 10)]); },
      acquire: async () => { log.push(`acquire ${++acquisitions}`); return async () => { log.push("release"); await restore.promise; log.push("restored"); }; }
    });
    const first = hold.begin(probe());
    await flush();
    first.end();
    await flush(); // the release has been asked for and is waiting on Rust
    hold.begin(probe());
    await flush();
    expect(log).toEqual(["read", "acquire 1", "release"]); // not read yet: windows are half shown
    restore.resolve();
    await flush();
    expect(log).toEqual(["read", "acquire 1", "release", "restored", "read", "acquire 2"]);
  });

  it("a second entry that is not covered leaves the windows as they are", async () => {
    const { hold, state } = harness();
    const first = hold.begin(probe());
    await flush();
    first.end();
    hold.begin(probe());
    await flush();
    expect(state.acquires).toBe(0);
    expect(state.releases).toBe(0);
  });
});
