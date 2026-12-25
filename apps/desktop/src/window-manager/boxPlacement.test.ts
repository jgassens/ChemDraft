import { describe, expect, it } from "vitest";
import { placeBoxAgainstObject } from "./popoverPlacement";

const AREA = { left: 0, top: 0, right: 800, bottom: 600 };
const BOX = { width: 120, height: 28 };
const objectAt = (left: number, top: number, width = 100, height = 100) => ({ left, top, right: left + width, bottom: top + height });
/** Where the CSS leaves each box: centered on the object, 12 px above it (rotate) or 8 px below it (stretch). */
const above = (object: ReturnType<typeof objectAt>) => ({
  x: (object.left + object.right) / 2 - BOX.width / 2, y: object.top - 12 - BOX.height
});
const below = (object: ReturnType<typeof objectAt>) => ({
  x: (object.left + object.right) / 2 - BOX.width / 2, y: object.bottom + 8
});
const inside = (placed: { x: number; y: number }, area = AREA) => {
  expect(placed.x).toBeGreaterThanOrEqual(area.left);
  expect(placed.y).toBeGreaterThanOrEqual(area.top);
  expect(placed.x + BOX.width).toBeLessThanOrEqual(area.right);
  expect(placed.y + BOX.height).toBeLessThanOrEqual(area.bottom);
};

describe("placeBoxAgainstObject", () => {
  it.each(["above", "below"] as const)("a box with room stays exactly where it opens (%s)", side => {
    const object = objectAt(300, 250);
    const at = side === "above" ? above(object) : below(object);
    const placed = placeBoxAgainstObject({ box: BOX, at, object, side, area: AREA });
    expect(placed).toMatchObject({ x: at.x, y: at.y, side, flipped: false, horizontal: "preferred", vertical: "preferred" });
  });

  it("a box that touches an edge of the area exactly still fits", () => {
    const object = objectAt(300, 40);
    const at = { ...above(object), y: 0 };
    expect(placeBoxAgainstObject({ box: BOX, at, object, side: "above", area: AREA })).toMatchObject({ y: 0, flipped: false });
  });

  describe("at the top edge (the rotate box sits above the object)", () => {
    it("goes to the other side of the object, the same distance away", () => {
      const object = objectAt(300, 20); // the box would start at -20
      const at = above(object);
      expect(at.y).toBe(-20);
      const placed = placeBoxAgainstObject({ box: BOX, at, object, side: "above", area: AREA });
      expect(placed).toMatchObject({ x: at.x, y: object.bottom + 12, side: "below", flipped: true, vertical: "preferred" });
      inside(placed);
    });

    it("is moved in as far as needed when neither side has room", () => {
      const object = objectAt(300, 10, 100, 580); // fills the area's height
      const placed = placeBoxAgainstObject({ box: BOX, at: above(object), object, side: "above", area: AREA });
      expect(placed).toMatchObject({ y: 0, side: "above", flipped: false, vertical: "clamped" });
      inside(placed);
    });
  });

  describe("at the bottom edge (the stretch box sits below the object)", () => {
    it("goes above the object, the same distance away", () => {
      const object = objectAt(300, 480); // the box would end at 480 + 100 + 8 + 28 = 616
      const at = below(object);
      const placed = placeBoxAgainstObject({ box: BOX, at, object, side: "below", area: AREA });
      expect(placed).toMatchObject({ x: at.x, y: object.top - 8 - BOX.height, side: "above", flipped: true });
      inside(placed);
    });

    it("is moved in when neither side has room", () => {
      const object = objectAt(300, 10, 100, 580);
      const placed = placeBoxAgainstObject({ box: BOX, at: below(object), object, side: "below", area: AREA });
      expect(placed).toMatchObject({ y: AREA.bottom - BOX.height, flipped: false, vertical: "clamped" });
      inside(placed);
    });

    it("the rotate box at the bottom edge needs no change: it sits above", () => {
      const object = objectAt(300, 560, 100, 40);
      const placed = placeBoxAgainstObject({ box: BOX, at: above(object), object, side: "above", area: AREA });
      expect(placed).toMatchObject({ flipped: false, vertical: "preferred" });
    });
  });

  describe("at the left and right edges", () => {
    it("is moved in from the left", () => {
      const object = objectAt(0, 250, 40);
      const placed = placeBoxAgainstObject({ box: BOX, at: above(object), object, side: "above", area: AREA });
      expect(placed).toMatchObject({ x: 0, y: above(object).y, horizontal: "clamped", flipped: false });
    });

    it("is moved in from the right", () => {
      const object = objectAt(770, 250, 30);
      const placed = placeBoxAgainstObject({ box: BOX, at: below(object), object, side: "below", area: AREA });
      expect(placed).toMatchObject({ x: AREA.right - BOX.width, y: below(object).y, horizontal: "clamped", flipped: false });
    });

    it("a corner takes both: the other side and moved in", () => {
      const object = objectAt(0, 10, 30, 60);
      const placed = placeBoxAgainstObject({ box: BOX, at: above(object), object, side: "above", area: AREA });
      expect(placed).toMatchObject({ x: 0, side: "below", flipped: true, horizontal: "clamped" });
      inside(placed);
    });
  });

  it("keeps clear of a ruler: the visible area starts past it", () => {
    // The ruler is 32 px thick, so the visible area's top-left is (32, 32).
    const area = { left: 32, top: 32, right: 800, bottom: 600 };
    const object = objectAt(300, 60); // the rotate box would start at 20, under the horizontal ruler
    const placed = placeBoxAgainstObject({ box: BOX, at: above(object), object, side: "above", area });
    expect(placed).toMatchObject({ side: "below", flipped: true });
    inside(placed, area);
    const nearLeft = placeBoxAgainstObject({ box: BOX, at: { x: 10, y: 300 }, object: objectAt(10, 340, 20), side: "above", area });
    expect(nearLeft.x).toBe(32);
  });

  it("a box larger than the area pins to its top-left corner without shrinking", () => {
    const area = { left: 10, top: 10, right: 100, bottom: 30 };
    const placed = placeBoxAgainstObject({ box: BOX, at: { x: 50, y: 50 }, object: objectAt(50, 60), side: "above", area });
    expect(placed).toMatchObject({ x: 10, y: 10, horizontal: "pinned", vertical: "pinned" });
  });

  it("an object scrolled out of view never leaves the box outside the area", () => {
    const placed = placeBoxAgainstObject({ box: BOX, at: { x: 300, y: -400 }, object: objectAt(300, -340), side: "above", area: AREA });
    inside(placed);
    const below = placeBoxAgainstObject({ box: BOX, at: { x: 300, y: 900 }, object: objectAt(300, 780), side: "below", area: AREA });
    inside(below);
  });
});
