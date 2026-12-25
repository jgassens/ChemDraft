import { describe, expect, it } from "vitest";

import { atomLabelBackgrounds, backgroundInterval, backgroundReach, vertexScale, visibleIntervals, type AtomLabelBackground } from "./labelBackgrounds";

const along = { x1: 0, y1: 0, x2: 100, y2: 0 };
const circle = (cx: number, r: number, cy = 0): AtomLabelBackground => ({ kind: "circle", cx, cy, r });
const box = (x: number, width: number, y = -5, height = 10): AtomLabelBackground => ({ kind: "rect", x, y, width, height });

describe("the label backgrounds that cut a bond line", () => {
  it("covers the chord of a circle the line passes through", () => {
    const [from, to] = backgroundInterval(along, circle(50, 10))!;
    expect(from).toBeCloseTo(40);
    expect(to).toBeCloseTo(60);
    const [chordFrom, chordTo] = backgroundInterval(along, circle(50, 10, 6))!;
    expect(chordFrom).toBeCloseTo(42);
    expect(chordTo).toBeCloseTo(58);
    expect(visibleIntervals(along, [circle(50, 10)])).toEqual([[0, 40], [60, 100]]);
  });

  it("covers the stretch of a box the line passes through, along either axis", () => {
    expect(backgroundInterval(along, box(30, 20))).toEqual([30, 50]);
    expect(backgroundInterval({ x1: 0, y1: 0, x2: 0, y2: 100 }, box(-5, 10, 30, 20))).toEqual([30, 50]);
    const [from, to] = backgroundInterval({ x1: 0, y1: 0, x2: 100, y2: 100 }, box(40, 20, 40, 20))!;
    expect(from).toBeCloseTo(Math.hypot(40, 40));
    expect(to).toBeCloseTo(Math.hypot(60, 60));
  });

  it("leaves a line alone that passes beside a circle and a box", () => {
    expect(backgroundInterval(along, circle(50, 10, 10))).toBeUndefined();
    expect(backgroundInterval(along, circle(50, 10, 20))).toBeUndefined();
    expect(backgroundInterval(along, box(30, 20, 5, 10))).toBeUndefined();
    expect(visibleIntervals(along, [circle(50, 10, 20), box(30, 20, 5, 10)])).toEqual([[0, 100]]);
    expect(backgroundReach(along, [circle(50, 10, 20), box(30, 20, 5, 10)], true)).toBe(0);
  });

  it("cuts a line once where two backgrounds overlap, and twice where they do not", () => {
    expect(visibleIntervals(along, [circle(30, 10), box(35, 20)])).toEqual([[0, 20], [55, 100]]);
    expect(visibleIntervals(along, [circle(20, 5), box(70, 10)])).toEqual([[0, 15], [25, 70], [80, 100]]);
  });

  it("leaves nothing of a line that the backgrounds cover from end to end", () => {
    expect(visibleIntervals(along, [box(-5, 60), box(50, 60)])).toEqual([]);
    expect(backgroundReach(along, [box(-5, 60), box(50, 60)], true)).toBe(100);
  });

  it("measures how far the backgrounds reach in from either end of a line", () => {
    expect(backgroundReach(along, [circle(5, 10)], true)).toBeCloseTo(15);
    expect(backgroundReach(along, [circle(95, 10)], false)).toBeCloseTo(15);
    expect(backgroundReach(along, [circle(95, 10)], true)).toBe(100);
    expect(backgroundReach(undefined, [circle(5, 10)], true)).toBe(0);
  });

  it("covers nothing of a line of no length", () => {
    const point = { x1: 4, y1: 4, x2: 4, y2: 4 };
    expect(backgroundInterval(point, circle(4, 10, 4))).toBeUndefined();
    expect(visibleIntervals(point, [circle(4, 10, 4)])).toEqual([]);
    expect(backgroundReach(point, [circle(4, 10, 4)], true)).toBe(0);
  });
});

describe("the background behind an atom label", () => {
  const layout = { atomFontSize: 15, fitScale: 0.5 };

  it("has none for a bare carbon", () => {
    expect(atomLabelBackgrounds({ element: "C", sx: 10, sy: 10 }, layout)).toEqual([]);
  });

  it("is a disc around a one-letter atom, at the atom's own scale", () => {
    expect(atomLabelBackgrounds({ element: "O", sx: 10, sy: 20 }, layout)).toEqual([{ kind: "circle", cx: 10, cy: 20, r: 8 }]);
  });

  it("gives an atom letter its size and a bare vertex the fit scale", () => {
    expect(vertexScale({ element: "N" }, { atomFontSize: 30, fitScale: 0.5 })).toBe(2);
    expect(vertexScale({ element: "C" }, { atomFontSize: 30, fitScale: 0.5 })).toBe(0.5);
  });
});
