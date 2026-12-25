// @vitest-environment jsdom
// Is a floating window over the rotate or stretch box? The box is a rectangle in the page (CSS pixels);
// a floating window is a native rectangle on the desktop. Where the page is among the desktop numbers
// and how many native units a CSS pixel takes there differ per system, and the reading says neither
// directly:
//   - Linux: GTK draws the menu bar INSIDE the client area, so the page starts below the client origin.
//   - Linux at 150% (KDE): GTK's window scale is 1 but WebKitGTK draws 1.5 pixels per CSS pixel.
//   - Windows with a larger Text size: the window scale stays 1, WebView2 draws more pixels per CSS pixel.
// So the page is measured against the client size and the page's own size (`measurePage`). Each case
// below builds the reading the way that system reports it, with the page somewhere known, and asks the
// hold about toolbars at known CSS places. The tests go through the hold, the public path.
import { describe, expect, it } from "vitest";
import { COVER_MARGIN_CSS_PX, createTransformEntryHold, overlaps } from "./transformEntryHold";
import { pageOcclusionRects, type CanvasOcclusion } from "./window-manager/canvasOcclusion";

const flush = () => new Promise<void>((done) => setTimeout(done, 0));

// The box, in the page's CSS pixels (which is what getBoundingClientRect reports).
const BOX = { x: 400, y: 200, width: 120, height: 28 };
const probe = () => ({ rect: () => BOX });

interface System {
  name: string;
  /** The document window's outer frame and the client's offset inside it, in native desktop units. */
  frame: { x: number; y: number; width: number; height: number };
  offset: [number, number];
  /** Native units per CSS pixel as drawn (what the measurement has to find), and the window scale the native side reports. */
  unitsPerCssPixel: number;
  reportedScale: number;
  /** Height of a menu bar inside the client area, in native units (0 where the system draws it outside). */
  menu: number;
  /** What `window.innerWidth` and `innerHeight` say. */
  viewport: { width: number; height: number };
}

const SYSTEMS: System[] = [
  { name: "Linux at 100% with a 30 px menu bar in the client area", frame: { x: 100, y: 60, width: 1010, height: 830 },
    offset: [5, 30], unitsPerCssPixel: 1, reportedScale: 1, menu: 30, viewport: { width: 1000, height: 740 } },
  { name: "Linux at 150% (KDE), GTK scale 1, 45 px menu bar", frame: { x: 100, y: 60, width: 1510, height: 1250 },
    offset: [5, 30], unitsPerCssPixel: 1.5, reportedScale: 1, menu: 45, viewport: { width: 1000, height: 700 } },
  { name: "Windows at 100%", frame: { x: 200, y: 100, width: 1016, height: 739 },
    offset: [8, 31], unitsPerCssPixel: 1, reportedScale: 1, menu: 0, viewport: { width: 1000, height: 700 } },
  { name: "Windows at 150%", frame: { x: 200, y: 100, width: 1524, height: 1108 },
    offset: [12, 46], unitsPerCssPixel: 1.5, reportedScale: 1.5, menu: 0, viewport: { width: 1000, height: 700 } },
  { name: "Windows at 100% with a larger text size (125%)", frame: { x: 200, y: 100, width: 1266, height: 906 },
    offset: [8, 31], unitsPerCssPixel: 1.25, reportedScale: 1, menu: 0, viewport: { width: 1000, height: 700 } },
  { name: "macOS Retina (desktop points)", frame: { x: 80, y: 40, width: 1000, height: 728 },
    offset: [0, 28], unitsPerCssPixel: 1, reportedScale: 1, menu: 0, viewport: { width: 1000, height: 700 } }
];

/** What `document_canvas_occlusion` returns for `system`, with the given windows (native rectangles). */
function reading(system: System, rects: CanvasOcclusion["coveringRects"], extra: Partial<CanvasOcclusion> = {}): CanvasOcclusion {
  return {
    documentFrame: system.frame, webviewOffset: system.offset, screenUnitsPerCssPixel: system.reportedScale,
    clientSize: [system.viewport.width * system.unitsPerCssPixel, system.viewport.height * system.unitsPerCssPixel + system.menu],
    coveringRects: rects, positionsKnown: true, ...extra
  };
}
/** A window at a place in the page (CSS pixels, the page's top-left is 0, 0), as the native side would report it. */
function windowAt(system: System, left: number, top: number, width: number, height: number) {
  const u = system.unitsPerCssPixel;
  return {
    x: system.frame.x + system.offset[0] + left * u,
    y: system.frame.y + system.offset[1] + system.menu + top * u,
    width: width * u, height: height * u
  };
}

/** Whether the hold decides to hide the windows for a box with these windows over the page. */
async function hides(system: System, windows: ReturnType<typeof windowAt>[], extra: Partial<CanvasOcclusion> = {},
  viewport: System["viewport"] | null = system.viewport): Promise<boolean> {
  let acquires = 0;
  const hold = createTransformEntryHold({
    desktop: () => true, report: () => undefined,
    acquire: () => { acquires++; return Promise.resolve(async () => undefined); },
    read: async () => reading(system, windows, extra),
    viewport: () => viewport ?? undefined
  });
  hold.begin(probe());
  await flush();
  return acquires === 1;
}

describe.each(SYSTEMS)("a toolbar and the box: $name", (system) => {
  it("a toolbar covering only the lowest 5 px of the box covers it", async () => {
    // Top at the box's bottom minus 5: the part of the box it covers is the sliver along the bottom edge.
    expect(await hides(system, [windowAt(system, 380, BOX.y + BOX.height - 5, 300, 100)])).toBe(true);
  });

  it("a toolbar just beside the box, inside the margin, covers it", async () => {
    const gap = COVER_MARGIN_CSS_PX - 2;
    expect(await hides(system, [windowAt(system, BOX.x + BOX.width + gap, BOX.y, 200, 100)])).toBe(true); // right
    expect(await hides(system, [windowAt(system, BOX.x - gap - 200, BOX.y, 200, 100)])).toBe(true); // left
    expect(await hides(system, [windowAt(system, BOX.x, BOX.y + BOX.height + gap, 200, 100)])).toBe(true); // below
    expect(await hides(system, [windowAt(system, BOX.x, BOX.y - gap - 100, 200, 100)])).toBe(true); // above
  });

  it("a toolbar farther than the margin from every side does not", async () => {
    const gap = COVER_MARGIN_CSS_PX + 2;
    expect(await hides(system, [windowAt(system, BOX.x + BOX.width + gap, BOX.y, 200, 100)])).toBe(false);
    expect(await hides(system, [windowAt(system, BOX.x - gap - 200, BOX.y, 200, 100)])).toBe(false);
    expect(await hides(system, [windowAt(system, BOX.x, BOX.y + BOX.height + gap, 200, 100)])).toBe(false);
    expect(await hides(system, [windowAt(system, BOX.x, BOX.y - gap - 100, 200, 100)])).toBe(false);
    expect(await hides(system, [windowAt(system, 0, 500, 300, 150)])).toBe(false); // far away
    expect(await hides(system, [])).toBe(false);
  });

  it("the margin is 32 CSS pixels at the page's own scale, not 32 native units", async () => {
    // 31 CSS pixels beside the box is inside the margin and 33 is outside, whatever a CSS pixel costs in native units.
    expect(COVER_MARGIN_CSS_PX).toBe(32);
    expect(await hides(system, [windowAt(system, BOX.x + BOX.width + 31, BOX.y, 100, 100)])).toBe(true);
    expect(await hides(system, [windowAt(system, BOX.x + BOX.width + 33, BOX.y, 100, 100)])).toBe(false);
  });
});

describe("the bugs the measurement fixes", () => {
  const linux = SYSTEMS[0];
  const linux150 = SYSTEMS[1];
  const textSize = SYSTEMS[4];

  it("Linux, menu bar in the client area: a toolbar that overlaps the box only once the menu bar is counted", async () => {
    // Its top is 223 px into the page, so it overlaps the box's lowest 5 px (box bottom 228). Measured from the
    // client origin instead of from the page, it would start 30 px lower (253 > 228 + 0) and count as below the box.
    const toolbar = windowAt(linux, 400, 223, 120, 80);
    expect(toolbar.y - (linux.frame.y + linux.offset[1])).toBe(253);
    expect(await hides(linux, [toolbar])).toBe(true);
  });

  it("Linux at 150% with GTK scale 1: box at CSS x 400-520, toolbar at physical x 620-720, is covered", async () => {
    // Physical pixels from the page's left edge: 620-720 is CSS 413-480, inside the box's 400-520. Taken at the
    // window scale (1), it would read as CSS 620-720: beside the box.
    const toolbar = { x: linux150.frame.x + linux150.offset[0] + 620, y: linux150.frame.y + linux150.offset[1] + linux150.menu + 1.5 * 190,
      width: 100, height: 90 };
    expect(await hides(linux150, [toolbar])).toBe(true);
  });

  it("Windows Text size: the window scale says 1, the page draws 1.25 pixels per CSS pixel, and a toolbar over the box covers it", async () => {
    // Physical 520-560 from the page's left edge is CSS 416-448, inside the box (400-520). Taken at the window
    // scale (1) it would read as CSS 520-560: touching the box's right edge, beside it.
    const toolbar = { x: textSize.frame.x + textSize.offset[0] + 520, y: textSize.frame.y + textSize.offset[1] + 1.25 * 195, width: 40, height: 75 };
    expect(await hides(textSize, [toolbar])).toBe(true);
  });

  it("and the scale is exact the other way: a toolbar the window scale would put over the box is not near it", async () => {
    // Physical 400-440 reads as CSS 400-440 at the window scale (over the box) but is CSS 320-352 as drawn,
    // 48 pixels left of it: outside the margin.
    const toolbar = { x: textSize.frame.x + textSize.offset[0] + 400, y: textSize.frame.y + textSize.offset[1] + 1.25 * 195, width: 40, height: 75 };
    expect(await hides(textSize, [toolbar])).toBe(false);
  });
});

describe("what cannot be read counts as covered", () => {
  const system = SYSTEMS[0];
  // A window far away from the box: only an unreadable page can make this one count as covering.
  const far = () => [windowAt(system, 0, 500, 200, 100)];

  it("a reading with no client size", async () => {
    expect(await hides(system, far(), { clientSize: undefined })).toBe(true);
  });
  it("a viewport that is not known", async () => {
    expect(await hides(system, far(), {}, null)).toBe(true);
    expect(await hides(system, far(), {}, { width: 0, height: 700 })).toBe(true);
    expect(await hides(system, far(), {}, { width: 1000, height: Number.NaN })).toBe(true);
  });
  it("a client size that is not a pair of numbers", async () => {
    expect(await hides(system, far(), { clientSize: [Number.NaN, 770] })).toBe(true);
    expect(await hides(system, far(), { clientSize: [0, 0] })).toBe(true);
    expect(await hides(system, far(), { clientSize: "x" as unknown as [number, number] })).toBe(true);
  });
  it("a ratio outside 0.5 to 8", async () => {
    expect(await hides(system, far(), { clientSize: [450, 770] })).toBe(true); // 0.45
    expect(await hides(system, far(), { clientSize: [8100, 770] })).toBe(true); // 8.1
    expect(await hides(system, far(), { clientSize: [500, 370] })).toBe(false); // 0.5 is a believable scale
  });
  it("a menu height clearly below 0 or above a quarter of the client", async () => {
    expect(await hides(system, far(), { clientSize: [1000, 700] })).toBe(true); // -40
    expect(await hides(system, far(), { clientSize: [1000, 1000] })).toBe(true); // 260 of 1000
    expect(await hides(system, far(), { clientSize: [1000, 740] })).toBe(false); // none: 0
    expect(await hides(system, far(), { clientSize: [1000, 980] })).toBe(false); // 240 of 980: below a quarter
  });
  it("one CSS pixel of rounding either way is believable", async () => {
    expect(await hides(system, far(), { clientSize: [1000, 739] })).toBe(false); // menu -1 reads as none
    expect(await hides(system, far(), { clientSize: [1000, 738.5] })).toBe(true); // -1.5 is not rounding
  });
  it("no document frame, offset, window position or positions", async () => {
    expect(await hides(system, far(), { documentFrame: undefined as unknown as CanvasOcclusion["documentFrame"] })).toBe(true);
    expect(await hides(system, far(), { webviewOffset: [Number.NaN, 0] })).toBe(true);
    expect(await hides(system, [{ x: Number.NaN, y: 0, width: 10, height: 10 }])).toBe(true);
    expect(await hides(system, far(), { positionsKnown: false })).toBe(true);
  });
  it("nothing is covered when the box has no size, and the reading alone decides the rest", () => {
    expect(overlaps(reading(system, far()), { rect: () => undefined }, system.viewport)).toBe(false);
    expect(overlaps(reading(system, far()), probe(), system.viewport)).toBe(false);
    expect(overlaps(undefined, probe(), system.viewport)).toBe(true);
  });
});

describe("inserts keep their numbers exactly", () => {
  it("the page rectangles for an insert do not depend on the client size or the margin", () => {
    const system = SYSTEMS[0];
    const windows = [windowAt(system, 300, 100, 200, 100)];
    const withSize = reading(system, windows);
    const origin = { x: 20, y: 40 };
    const rects = pageOcclusionRects(withSize, origin, 2);
    expect(rects).toEqual(pageOcclusionRects({ ...withSize, clientSize: undefined }, origin, 2));
    // Unchanged arithmetic: the client origin and the reported window scale, no menu bar, no margin. The window is
    // 300 px right and 130 px below the client origin, 200 x 100 native units, at zoom 2.
    expect(rects).toEqual([{ x: (300 - 20) / 2, y: (130 - 40) / 2, width: 100, height: 50 }]);
  });
});
