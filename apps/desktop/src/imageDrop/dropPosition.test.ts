import { describe, expect, it } from "vitest";
import {
  browserDropClientPoint, drawableCanvasRect, dropPagePoint, nativeDropClientPoint, parseDocumentFileDrag
} from "./dropPosition";

describe("nativeDropClientPoint", () => {
  // The same pointer at CSS point (300, 150) as each platform's payload reports it.
  it.each([1, 1.5, 2])("takes CSS pixels (macOS after the inset, Linux) as they are at scale %s", (scale) => {
    expect(nativeDropClientPoint({ position: { x: 300, y: 150 }, units: "css" }, scale)).toEqual({ x: 300, y: 150 });
  });

  it.each([1, 1.5, 2])("divides Windows' physical client pixels by the scale %s", (scale) => {
    expect(nativeDropClientPoint({ position: { x: 300 * scale, y: 150 * scale }, units: "physical" }, scale)).toEqual({ x: 300, y: 150 });
  });

  it("never applies the title-bar inset Rust has already removed", () => {
    expect(nativeDropClientPoint({ position: { x: 300, y: 150 }, units: "css", topInsetRemoved: 28 }, 2))
      .toEqual({ x: 300, y: 150 });
  });

  it("has no point for a missing or malformed position or units, and ignores a bad scale", () => {
    expect(nativeDropClientPoint(undefined, 2)).toBeUndefined();
    expect(nativeDropClientPoint({ position: { x: "1", y: 2 }, units: "css" }, 1)).toBeUndefined();
    expect(nativeDropClientPoint({ position: { x: Number.NaN, y: 2 }, units: "css" }, 1)).toBeUndefined();
    // The old `tauri://drag-drop` shape, without units, is not guessed at.
    expect(nativeDropClientPoint({ position: { x: 10, y: 20 } }, 1)).toBeUndefined();
    expect(nativeDropClientPoint({ position: { x: 10, y: 20 }, units: "physical" }, 0)).toEqual({ x: 10, y: 20 });
  });
});

describe("parseDocumentFileDrag", () => {
  // The same pointer at CSS point (300, 150) as each platform reports it.
  it.each([
    ["macOS", "css", 1], ["Linux", "css", 1], ["Windows", "physical", 1.5]
  ])("turns %s's %s position into the point a drop there would have", (_platform, units, factor) => {
    const position = { x: 300 * factor, y: 150 * factor };
    const scale = units === "physical" ? factor : 2;
    expect(parseDocumentFileDrag({ phase: "over", position, units }, scale))
      .toEqual({ phase: "over", point: { x: 300, y: 150 } });
    expect(nativeDropClientPoint({ position, units }, scale)).toEqual({ x: 300, y: 150 });
  });

  it("reads an end without a point", () => {
    expect(parseDocumentFileDrag({ phase: "end" }, 2)).toEqual({ phase: "end" });
  });

  it.each([
    undefined, null, "over", 3, [], {},
    { phase: "enter", position: { x: 1, y: 2 }, units: "css" },
    { phase: "over" },
    { phase: "over", position: null, units: "css" },
    { phase: "over", position: { x: 1 }, units: "css" },
    { phase: "over", position: { x: "1", y: 2 }, units: "css" },
    { phase: "over", position: { x: 1, y: Number.POSITIVE_INFINITY }, units: "css" },
    { phase: "over", position: { x: 1, y: 2 } },
    { phase: "over", position: { x: 1, y: 2 }, units: "points" }
  ])("refuses the malformed payload %j", (payload) => {
    expect(parseDocumentFileDrag(payload, 1)).toBeUndefined();
  });
});

describe("browserDropClientPoint", () => {
  it("reads clientX/clientY and rejects synthetic events without them", () => {
    expect(browserDropClientPoint({ clientX: 4, clientY: 5 })).toEqual({ x: 4, y: 5 });
    expect(browserDropClientPoint({})).toBeUndefined();
  });
});

describe("dropPagePoint", () => {
  const canvas = { left: 100, top: 80, right: 900, bottom: 700 };
  const page = { width: 816, height: 1056 };

  it("maps a client point to page units at the current zoom", () => {
    expect(dropPagePoint({ x: 300, y: 280 }, canvas, { left: 150, top: 130 }, 2, page)).toEqual({ x: 75, y: 75 });
    expect(dropPagePoint({ x: 300, y: 280 }, canvas, { left: 150, top: 130 }, 0.5, page)).toEqual({ x: 300, y: 300 });
  });

  it("puts a drop over a toolbar or the pasteboard at the nearest point of the visible page", () => {
    // Above the canvas (a toolbar): pulled down to the canvas top, then to the page.
    expect(dropPagePoint({ x: 400, y: 10 }, canvas, { left: 150, top: 130 }, 1, page)).toEqual({ x: 250, y: 0 });
    // On the pasteboard left of the page.
    expect(dropPagePoint({ x: 120, y: 300 }, canvas, { left: 150, top: 130 }, 1, page)).toEqual({ x: 0, y: 170 });
    // The page scrolled up: a toolbar drop lands at the top of what is visible, not the page's top.
    expect(dropPagePoint({ x: 400, y: 10 }, canvas, { left: 150, top: -400 }, 1, page)).toEqual({ x: 250, y: 480 });
  });
});

describe("drawableCanvasRect", () => {
  const box = (clientLeft = 0) => ({
    getBoundingClientRect: () => ({ left: 100, top: 80, right: 900, bottom: 700 }),
    clientLeft, clientTop: 0, clientWidth: 785, clientHeight: 605
  });

  it("leaves out the rulers and the scrollbars, as the canvas pointer check does", () => {
    // 15 px scrollbars on the right and at the bottom, 20 px rulers on the left and top.
    expect(drawableCanvasRect(box(), 20)).toEqual({ left: 120, top: 100, right: 885, bottom: 685 });
    expect(drawableCanvasRect(box(), 0)).toEqual({ left: 100, top: 80, right: 885, bottom: 685 });
    // A leading-edge scrollbar (right-to-left) moves the client area right.
    expect(drawableCanvasRect(box(15), 0)).toEqual({ left: 115, top: 80, right: 900, bottom: 685 });
  });

  it("puts a drop over a ruler or a scrollbar at the nearest drawable point, not under it", () => {
    const drawable = drawableCanvasRect(box(), 20);
    // Over the top ruler and over the vertical scrollbar.
    expect(dropPagePoint({ x: 400, y: 85 }, drawable, { left: 100, top: 80 }, 1, page())).toEqual({ x: 300, y: 20 });
    expect(dropPagePoint({ x: 895, y: 300 }, drawable, { left: 100, top: 80 }, 1, page())).toEqual({ x: 785, y: 220 });
  });

  function page() { return { width: 816, height: 1056 }; }
});
