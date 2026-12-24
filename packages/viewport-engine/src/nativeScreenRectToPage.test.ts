import { describe, expect, it } from "vitest";
import { createViewportState, nativeScreenRectToClient, nativeScreenRectToPage, viewportRectsOverlap } from "./index";

describe("native screen rectangle to page coordinates", () => {
  it.each([1, 2])("converts scale %s with zoom, titlebar/webview offset, pan and scroll", scale => {
    const documentOrigin = { x: -1200, y: 150 };
    const webviewOffset = { x: 8 * scale, y: 32 * scale };
    const viewport = createViewportState({ scale: 1.5, pageOriginX: 40, pageOriginY: 100,
      translateX: 20, translateY: -10, scrollOriginX: 75, scrollOriginY: 180 });
    // Page (200, 300) -> client (285, 360) -> native desktop.
    expect(nativeScreenRectToPage({ x: documentOrigin.x + webviewOffset.x + 285 * scale,
      y: documentOrigin.y + webviewOffset.y + 360 * scale, width: 150 * scale, height: 90 * scale }, {
      documentOrigin, webviewOffset, screenUnitsPerCssPixel: scale, viewport
    })).toEqual({ x: 200, y: 300, width: 100, height: 60 });
  });

  it("uses the document scale for a dialog on a differently scaled monitor", () => {
    // A 100%-DPI dialog overlaps a 200%-DPI document. Both frames stay in physical desktop pixels.
    expect(nativeScreenRectToPage({ x: 1900, y: 200, width: 400, height: 600 }, {
      documentOrigin: { x: 1800, y: 100 }, webviewOffset: { x: 0, y: 60 },
      screenUnitsPerCssPixel: 2, viewport: createViewportState({ scale: 0.5 })
    })).toEqual({ x: 100, y: 40, width: 400, height: 600 });
  });

  it("accepts the live scrolled DOM page origin without counting scroll twice", () => {
    expect(nativeScreenRectToPage({ x: 300, y: 400, width: 80, height: 100 }, {
      documentOrigin: { x: 100, y: 100 }, webviewOffset: { x: 0, y: 30 }, screenUnitsPerCssPixel: 1,
      viewport: createViewportState({ scale: 2, pageOriginX: -100, pageOriginY: -230 })
    })).toEqual({ x: 150, y: 250, width: 40, height: 50 });
  });

  it.each([0, -1, NaN, Infinity])("refuses invalid scales (%s)", screenUnitsPerCssPixel => {
    expect(nativeScreenRectToPage({ x: 0, y: 0, width: 20, height: 20 }, {
      documentOrigin: { x: 0, y: 0 }, webviewOffset: { x: 0, y: 0 }, screenUnitsPerCssPixel,
      viewport: createViewportState()
    })).toBeUndefined();
  });
});

describe("native screen rectangle to client coordinates", () => {
  it.each([1, 2])("agrees with the page conversion at scale %s, before zoom, pan and scroll", scale => {
    const options = { documentOrigin: { x: -1200, y: 150 }, webviewOffset: { x: 8 * scale, y: 32 * scale },
      screenUnitsPerCssPixel: scale };
    // Client (285, 360), 150 x 90 CSS pixels.
    const native = { x: -1200 + 8 * scale + 285 * scale, y: 150 + 32 * scale + 360 * scale,
      width: 150 * scale, height: 90 * scale };
    const client = nativeScreenRectToClient(native, options);
    expect(client).toEqual({ x: 285, y: 360, width: 150, height: 90 });
    // Page space is this rectangle through the viewport, so the two never disagree.
    const viewport = createViewportState({ scale: 1.5, pageOriginX: 40, pageOriginY: 100,
      translateX: 20, translateY: -10, scrollOriginX: 75, scrollOriginY: 180 });
    const page = nativeScreenRectToPage(native, { ...options, viewport })!;
    expect(page).toEqual({ x: 200, y: 300, width: 100, height: 60 });
  });

  it("uses the document's scale for a window on a differently scaled monitor", () => {
    expect(nativeScreenRectToClient({ x: 1900, y: 200, width: 400, height: 600 }, {
      documentOrigin: { x: 1800, y: 100 }, webviewOffset: { x: 0, y: 60 }, screenUnitsPerCssPixel: 2
    })).toEqual({ x: 50, y: 20, width: 200, height: 300 });
  });

  it.each([0, -1, NaN, Infinity])("refuses invalid scales (%s)", screenUnitsPerCssPixel => {
    expect(nativeScreenRectToClient({ x: 0, y: 0, width: 20, height: 20 }, {
      documentOrigin: { x: 0, y: 0 }, webviewOffset: { x: 0, y: 0 }, screenUnitsPerCssPixel
    })).toBeUndefined();
  });

  it("refuses an empty or non-finite frame", () => {
    const options = { documentOrigin: { x: 0, y: 0 }, webviewOffset: { x: 0, y: 0 }, screenUnitsPerCssPixel: 1 };
    expect(nativeScreenRectToClient({ x: 0, y: 0, width: 0, height: 20 }, options)).toBeUndefined();
    expect(nativeScreenRectToClient({ x: NaN, y: 0, width: 20, height: 20 }, options)).toBeUndefined();
  });
});

describe("rectangle overlap", () => {
  const box = { x: 100, y: 100, width: 50, height: 20 };
  it("is true for any shared area, however small", () => {
    expect(viewportRectsOverlap(box, { x: 149, y: 119, width: 40, height: 40 })).toBe(true);
    expect(viewportRectsOverlap(box, { x: 0, y: 0, width: 1000, height: 1000 })).toBe(true);
  });
  it("is false when edges only touch or the rectangles are apart", () => {
    expect(viewportRectsOverlap(box, { x: 150, y: 100, width: 40, height: 20 })).toBe(false);
    expect(viewportRectsOverlap(box, { x: 100, y: 120, width: 40, height: 20 })).toBe(false);
    expect(viewportRectsOverlap(box, { x: 0, y: 0, width: 100, height: 100 })).toBe(false);
  });
  it.each([
    ["no width", { x: 120, y: 105, width: 0, height: 10 }],
    ["no height", { x: 120, y: 105, width: 10, height: 0 }],
    ["a point", { x: 120, y: 110, width: 0, height: 0 }],
    ["a negative width", { x: 120, y: 105, width: -10, height: 10 }],
    ["a negative height", { x: 120, y: 105, width: 10, height: -10 }],
    ["a width that is not a number", { x: 120, y: 105, width: NaN, height: 10 }],
    ["a height that is not a number", { x: 120, y: 105, width: 10, height: NaN }]
  ])("is false for a rectangle with %s lying inside the other, in either argument position", (_name, empty) => {
    // Inside the box, so every other test of overlap (x and y ranges) would say true.
    expect(viewportRectsOverlap(box, empty)).toBe(false);
    expect(viewportRectsOverlap(empty, box)).toBe(false);
    // Two empty rectangles share no area either.
    expect(viewportRectsOverlap(empty, empty)).toBe(false);
  });
  it("is false for a line that runs through the other rectangle, in either argument position", () => {
    const horizontal = { x: 90, y: 110, width: 80, height: 0 };
    const vertical = { x: 125, y: 90, width: 0, height: 60 };
    for (const line of [horizontal, vertical]) {
      expect(viewportRectsOverlap(box, line)).toBe(false);
      expect(viewportRectsOverlap(line, box)).toBe(false);
    }
  });
});
