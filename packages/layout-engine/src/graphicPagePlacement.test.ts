import { describe, expect, it } from "vitest";
import type { GraphicObject } from "@chemdraft/chem-core";
import { graphicPagePlacement, planNativeArtVisual, transformPointForObject } from "./index";

const graphic = (rotation: number, style: Partial<GraphicObject["style"]> = {}): GraphicObject => ({
  id: "g1", type: "graphic", graphicKind: "path", x: 40, y: 60, width: 200, height: 90, rotation,
  style: { strokeColor: "#000000", strokeWidth: 1.5, ...style },
  data: { artPathKind: "bezier", pathNodes: [{ point: { x: 40, y: 150 } }, { point: { x: 240, y: 60 } }] }
});
const probe = [{ x: 40, y: 60 }, { x: 240, y: 150 }, { x: 77, y: 12 }, { x: 140, y: 105 }];

describe("graphicPagePlacement", () => {
  it("places nothing for a graphic that is neither turned nor tilted", () => {
    expect(graphicPagePlacement(graphic(0))).toBeUndefined();
    expect(graphicPagePlacement(graphic(0, { tiltXDegrees: 0.0004 }))).toBeUndefined();
    expect(graphicPagePlacement(graphic(360))).toBeUndefined();
  });

  it("is the turn of the object about its centre when there is no tilt", () => {
    const object = graphic(37);
    for (const point of probe) {
      const placed = graphicPagePlacement(object)!.place(point), turned = transformPointForObject(object, point);
      expect(placed.x).toBeCloseTo(turned.x, 9);
      expect(placed.y).toBeCloseTo(turned.y, 9);
    }
  });

  it.each([[0, 35, -20], [30, 120, 0], [217, 25, 0], [90, 0, 100], [-45, -170, 60]])(
    "equals the projection the visual plan draws, then the object's turn (rotation %s, tilt %s, %s)", (rotation, tiltX, tiltY) => {
      const object = graphic(rotation, { tiltXDegrees: tiltX, tiltYDegrees: tiltY });
      const placement = graphicPagePlacement(object)!;
      const matrix = planNativeArtVisual(object, { coordinateSpace: "page" }).projectionMatrix!;
      const cx = object.x + object.width / 2, cy = object.y + object.height / 2;
      for (const point of probe) {
        const tilted = { x: cx + matrix.a * (point.x - cx) + matrix.c * (point.y - cy), y: cy + matrix.b * (point.x - cx) + matrix.d * (point.y - cy) };
        const expected = transformPointForObject(object, tilted);
        const placed = placement.place(point);
        expect(placed.x).toBeCloseTo(expected.x, 9);
        expect(placed.y).toBeCloseTo(expected.y, 9);
      }
      expect(placement.mirrored).toBe(matrix.a * matrix.d - matrix.b * matrix.c < 0);
    });

  it("stays finite for a finite angle however large, and agrees with the same angle in one turn", () => {
    for (const huge of [1e308, -1e308, Number.MAX_VALUE]) {
      const object = graphic(huge, { tiltXDegrees: huge, tiltYDegrees: -huge });
      for (const point of probe) {
        const placed = graphicPagePlacement(object)!.place(point);
        expect(Number.isFinite(placed.x) && Number.isFinite(placed.y), `${huge}`).toBe(true);
      }
    }
    const wrapped = graphicPagePlacement(graphic(30 + 720, { tiltXDegrees: 35 + 360 }))!.place(probe[2]);
    const direct = graphicPagePlacement(graphic(30, { tiltXDegrees: 35 }))!.place(probe[2]);
    expect(wrapped.x).toBeCloseTo(direct.x, 6);
    expect(wrapped.y).toBeCloseTo(direct.y, 6);
  });
});
