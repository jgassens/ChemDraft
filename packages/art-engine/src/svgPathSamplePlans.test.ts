import { describe, expect, it, vi } from "vitest";
import type { GraphicObject } from "@chemdraft/chem-core";
import { referenceSvgPathSamplePoints } from "./svgPathSampleReference";

// Swap the sampler under the planner: the shipped one, or the plain copy of the old one.
const sampler = vi.hoisted(() => ({ useReference: false, calls: 0 }));

vi.mock("./svgPathSample", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./svgPathSample")>();
  const reference = await import("./svgPathSampleReference");
  return {
    ...actual,
    svgPathSamplePoints: (pathD: string) => {
      sampler.calls += 1;
      return sampler.useReference
        ? reference.referenceSvgPathSamplePoints(pathD)
        : actual.svgPathSamplePoints(pathD);
    }
  };
});

import {
  graphicObjectIntersectsPolygon,
  nativeArtCapabilities,
  planNativeArtBooleanOperation,
  planNativeArtVisual,
  svgPathSamplePoints
} from "./index";

const base = {
  type: "graphic",
  id: "graphic_sample_plan",
  x: 120,
  y: 80,
  rotation: 0,
  style: { strokeColor: "#111111", fillColor: "none", strokeWidth: 2 },
  data: {}
} satisfies Omit<GraphicObject, "graphicKind" | "width" | "height">;

const markers = {
  markerStart: { kind: "open-arrow", sizePx: 9 },
  markerEnd: { kind: "filled-arrow", sizePx: 14, angleDegrees: 20 }
} as const;

/** One of every kind of art object the package draws, by its capability list. */
const catalog: Record<string, GraphicObject> = {
  line: { ...base, graphicKind: "line", width: 140, height: 40, data: { ...markers } },
  lineArrow: {
    ...base, graphicKind: "path", width: 120, height: 50,
    data: { artPathKind: "line", lineStart: { x: 120, y: 80 }, lineEnd: { x: 240, y: 130 }, ...markers }
  },
  equilibriumArrow: {
    ...base, graphicKind: "path", width: 120, height: 40,
    data: {
      artPathKind: "line", dualShaft: true, dualShaftGapPx: 8,
      lineStart: { x: 0, y: 20 }, lineEnd: { x: 100, y: 20 },
      markerStart: { kind: "half-arrow", sizePx: 14 }, markerEnd: { kind: "half-arrow", sizePx: 14 }
    }
  },
  curvedArrow: {
    ...base, graphicKind: "path", width: 300, height: 120,
    data: {
      artPathKind: "quadratic", lineStart: { x: 120, y: 100 }, pathControlPoint: { x: 235, y: 34 },
      lineEnd: { x: 420, y: 158 }, ...markers
    }
  },
  wavyArrow: { ...base, graphicKind: "path", width: 200, height: 60, data: { artPathKind: "wavy", ...markers } },
  arc: {
    ...base, graphicKind: "path", width: 58, height: 58,
    data: { artPathKind: "arc", arcSweepRadians: Math.PI * 1.5, ...markers }
  },
  polyline: {
    ...base, graphicKind: "path", width: 120, height: 80,
    data: {
      artPathKind: "polyline",
      pathNodes: [{ point: { x: 132, y: 108 } }, { point: { x: 176, y: 132 } }, { point: { x: 208, y: 104 } }, { point: { x: 230, y: 150 } }],
      ...markers
    }
  },
  closedPolyline: {
    ...base, graphicKind: "path", width: 120, height: 80,
    data: {
      artPathKind: "polyline", pathClosed: true,
      pathNodes: [{ point: { x: 132, y: 108 } }, { point: { x: 176, y: 132 } }, { point: { x: 208, y: 104 } }]
    }
  },
  bezier: {
    ...base, graphicKind: "path", width: 160, height: 90,
    data: {
      artPathKind: "bezier",
      pathNodes: [
        { point: { x: 132, y: 108 }, outControl: { x: 160, y: 60 } },
        { point: { x: 200, y: 132 }, inControl: { x: 180, y: 160 }, outControl: { x: 230, y: 100 } },
        { point: { x: 280, y: 110 }, inControl: { x: 250, y: 150 } }
      ],
      ...markers
    }
  },
  freehand: {
    ...base, graphicKind: "path", width: 120, height: 80,
    data: {
      artPathKind: "freehand",
      freehandOptions: { size: 10, thinning: 0.6, smoothing: 0.5, streamline: 0.4, simulatePressure: false },
      freehandPoints: [
        { x: 132, y: 112, pressure: 0.3 }, { x: 150, y: 90, pressure: 0.6 }, { x: 172, y: 120, pressure: 0.8 },
        { x: 200, y: 100, pressure: 0.5 }, { x: 230, y: 140, pressure: 0.4 }
      ]
    }
  },
  rectangle: { ...base, graphicKind: "rect", width: 90, height: 46, data: {} },
  roundedRectangle: { ...base, graphicKind: "rect", width: 90, height: 46, data: { cornerRadiusPx: 12 } },
  ellipse: { ...base, graphicKind: "ellipse", width: 90, height: 56, data: {} },
  // Brackets and braces are drawn as stored paths of lines and curves.
  squareBracket: {
    ...base, graphicKind: "path", width: 30, height: 90,
    data: { pathD: "M 20 0 L 4 0 L 4 90 L 20 90", ...markers }
  },
  closedBracket: { ...base, graphicKind: "path", width: 30, height: 90, data: { pathD: "M 0 0 L 30 0 L 30 90 L 0 90 Z" } },
  roundBracket: {
    ...base, graphicKind: "path", width: 30, height: 90,
    data: { pathD: "M 20 0 C 0 20, 0 70, 20 90", ...markers }
  },
  brace: {
    ...base, graphicKind: "path", width: 30, height: 90,
    data: { pathD: "M 20 0 Q 8 0 8 12 L 8 33 Q 8 45 0 45 Q 8 45 8 57 L 8 78 Q 8 90 20 90", ...markers }
  },
  storedArcPath: {
    ...base, graphicKind: "path", width: 100, height: 60,
    data: { pathD: "M 0 50 A 50 50 0 0 1 100 50 L 100 60 M 0 0 L 10 10", ...markers }
  },
  storedRelativeLines: {
    ...base, graphicKind: "path", width: 100, height: 60,
    data: { pathD: "m 5 5 l 40 0 h 30 v 30 l -20 15 z", ...markers }
  },
  image: { ...base, graphicKind: "image", width: 60, height: 40, data: {} },
  unknown: { ...base, graphicKind: "unknown", width: 60, height: 40, data: {} }
};

const withStyle = (object: GraphicObject, style: Record<string, unknown>): GraphicObject =>
  ({ ...object, style: { ...object.style, ...style } }) as GraphicObject;

const variants: Array<[string, (object: GraphicObject) => GraphicObject]> = [
  ["plain", (object) => object],
  ["rotated", (object) => ({ ...object, rotation: 33 })],
  ["projected", (object) => withStyle(object, { tiltXDegrees: 24, tiltYDegrees: -18 })],
  ["rotated and projected", (object) => withStyle({ ...object, rotation: -57 }, { tiltXDegrees: 40, tiltYDegrees: 12 })],
  ["dashed and thick", (object) => withStyle(object, { strokeWidth: 6, strokeDasharray: "12 5", strokeLineCap: "round" })]
];

function planWith(useReference: boolean, object: GraphicObject, coordinateSpace: "local" | "page") {
  sampler.useReference = useReference;
  try {
    return planNativeArtVisual(object, { coordinateSpace });
  } finally {
    sampler.useReference = false;
  }
}

describe("art plans with the one-pass path sampler", () => {
  it("covers every kind of art object the capability list names", () => {
    const kinds = new Set(Object.values(catalog).map((object) => object.graphicKind));
    expect([...kinds].sort()).toEqual(["ellipse", "image", "line", "path", "rect", "unknown"]);
    const pathKinds = new Set(Object.values(catalog).map((object) => object.data.artPathKind ?? "stored"));
    expect([...pathKinds].sort()).toEqual(
      ["arc", "bezier", "freehand", "line", "polyline", "quadratic", "stored", "wavy"]
    );
    for (const object of Object.values(catalog)) {
      expect(nativeArtCapabilities(object)).toBeDefined();
    }
  });

  for (const [name, object] of Object.entries(catalog)) {
    for (const [variantName, vary] of variants) {
      for (const coordinateSpace of ["local", "page"] as const) {
        it(`plans ${name} (${variantName}, ${coordinateSpace}) the same as with the old sampler`, () => {
          const varied = vary(object);
          const before = sampler.calls;
          const old = planWith(true, varied, coordinateSpace);
          const oldCalls = sampler.calls - before;
          const next = planWith(false, varied, coordinateSpace);
          expect(next).toEqual(old);
          expect(sampler.calls - before - oldCalls).toBe(oldCalls);
        });
      }
    }
  }

  it("goes through the sampler for the plans that sample, so the comparison is not empty", () => {
    const sampled = (name: string, vary: (object: GraphicObject) => GraphicObject) => {
      const before = sampler.calls;
      planWith(false, vary(catalog[name]), "page");
      return sampler.calls - before;
    };
    const projected = variants[2][1];
    for (const name of ["wavyArrow", "polyline", "bezier"]) {
      expect(sampled(name, (object) => object), name).toBeGreaterThan(0);
    }
    // Stored bracket paths are sampled for their projected frame.
    for (const name of ["squareBracket", "roundBracket", "brace", "storedRelativeLines", "storedArcPath"]) {
      expect(sampled(name, projected), name).toBeGreaterThan(0);
    }
  });

  it("plans boolean operations on closed shapes the same with the old and the new sampler", () => {
    const closed = [
      catalog.closedPolyline,
      catalog.closedBracket,
      { ...catalog.closedBracket, id: "graphic_closed_two", x: 140, y: 100, data: { pathD: "M 0 0 L 30 0 L 15 90 Z" } },
      { ...catalog.freehand, id: "graphic_freehand_closed" },
      catalog.bezier,
      catalog.rectangle,
      catalog.ellipse
    ] as GraphicObject[];
    const before = sampler.calls;
    for (const operation of ["union", "subtract", "intersect", "split"] as const) {
      sampler.useReference = true;
      const expected = planNativeArtBooleanOperation(closed, operation);
      sampler.useReference = false;
      expect(planNativeArtBooleanOperation(closed, operation)).toEqual(expected);
    }
    expect(sampler.calls).toBeGreaterThan(before);
  });

  it("hit-tests the same with the old and the new sampler", () => {
    const polygon = [{ x: 100, y: 60 }, { x: 260, y: 60 }, { x: 260, y: 170 }, { x: 100, y: 170 }];
    const small = [{ x: 150, y: 100 }, { x: 156, y: 100 }, { x: 153, y: 106 }];
    for (const object of Object.values(catalog)) {
      for (const [, vary] of variants) {
        const varied = vary(object);
        for (const shape of [polygon, small]) {
          sampler.useReference = true;
          const expected = graphicObjectIntersectsPolygon(varied, shape);
          sampler.useReference = false;
          expect(graphicObjectIntersectsPolygon(varied, shape)).toBe(expected);
        }
      }
    }
  });

  it("serves the index export from the one-pass sampler's module", () => {
    const pathD = "M 0 0 L 40 30 L 80 0";
    expect(svgPathSamplePoints(pathD)).toEqual(referenceSvgPathSamplePoints(pathD));
  });
});
