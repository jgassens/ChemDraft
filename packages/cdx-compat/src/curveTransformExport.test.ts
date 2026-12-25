import { describe, expect, it } from "vitest";
import { applyPatches, createEmptyDocument, type ChemDraftDocument, type GraphicObject, type GraphicPathNode, type Point } from "@chemdraft/chem-core";
import { exportDocumentToSvg } from "../../export-engine/src/svg";
import { cdxElementToCdxml, readCdx } from "./cdxBinary";
import { canonicalVisibleCdxml, exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "./index";

/** A curve with heads off, so the SVG path is the whole curve (a head trims the shaft's end). */
const nodes: GraphicPathNode[] = [
  { point: { x: 100, y: 200 }, outControl: { x: 130, y: 140 } },
  { point: { x: 200, y: 150 }, inControl: { x: 170, y: 150 }, outControl: { x: 240, y: 150 } },
  { point: { x: 300, y: 230 }, inControl: { x: 280, y: 170 } }
];
// The frame is the box of the untransformed nodes, as an import makes it.
const frame = { x: 100, y: 140, width: 200, height: 90 };

function curveGraphic(overrides: Partial<GraphicObject> = {}, data: Partial<GraphicObject["data"]> = {}, style: Partial<GraphicObject["style"]> = {}): GraphicObject {
  return {
    id: "curve_1", type: "graphic", graphicKind: "path", ...frame, rotation: 0,
    style: { strokeColor: "#000000", strokeWidth: 1.5, ...style },
    data: { artPathKind: "bezier", pathNodes: nodes, ...data }, ...overrides
  };
}
const documentOf = (graphic: GraphicObject): ChemDraftDocument => {
  const document = createEmptyDocument();
  return applyPatches(document, [{ op: "addObject", pageId: document.pages[0].id, object: graphic }]);
};

/** What a flip does to a curve (`flipOtherObjectAroundPointPatches`): the points mirror, the angle changes sign. */
function mirrored(graphic: GraphicObject, axis: "horizontal" | "vertical"): GraphicObject {
  const cx = frame.x + frame.width / 2, cy = frame.y + frame.height / 2;
  const map = (p: Point | undefined): Point | undefined => p && { x: axis === "horizontal" ? 2 * cx - p.x : p.x, y: axis === "vertical" ? 2 * cy - p.y : p.y };
  return { ...graphic, rotation: (360 - graphic.rotation) % 360, data: { ...graphic.data, pathNodes: graphic.data.pathNodes!.map(node => ({
    point: map(node.point)!, ...(node.inControl ? { inControl: map(node.inControl) } : {}), ...(node.outControl ? { outControl: map(node.outControl) } : {})
  })) } };
}

type Matrix = [number, number, number, number, number, number];
const identity: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
function parseTransform(text: string | undefined): Matrix {
  let result = identity;
  for (const [, name, args] of (text ?? "").matchAll(/(\w+)\(([^)]*)\)/g)) {
    const v = args.split(/[\s,]+/).filter(Boolean).map(Number);
    let m: Matrix;
    if (name === "matrix") m = v as Matrix;
    else if (name === "scale") m = [v[0], 0, 0, v[1] ?? v[0], 0, 0];
    else if (name === "rotate") {
      const r = v[0] * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r), [cx, cy] = [v[1] ?? 0, v[2] ?? 0];
      m = [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy];
    } else throw new Error(`unhandled transform ${name}`);
    result = multiply(result, m);
  }
  return result;
}
const attributeOf = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** The curve's points exactly as the SVG export draws them, in the page's own units: its path with the
 *  projection and rotation transforms of the export, the document scale left out. */
function svgPoints(graphic: GraphicObject): Point[] {
  const { contents: svg } = exportDocumentToSvg(documentOf(graphic));
  const path = new RegExp(`<path\\b[^>]*data-object-id="${graphic.id}"[^>]*>`).exec(svg)![0];
  // The export writes the object's rotation and the projection of a tilt in one transform, rotation last.
  const matrix = parseTransform(attributeOf(path, "transform"));
  const values = [...attributeOf(path, "d")!.matchAll(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)].map(match => Number(match[0]));
  const points: Point[] = [];
  for (let k = 0; k < values.length; k += 2) {
    points.push({ x: matrix[0] * values[k] + matrix[2] * values[k + 1] + matrix[4], y: matrix[1] * values[k] + matrix[3] * values[k + 1] + matrix[5] });
  }
  return points;
}

const curveAttributes = (xml: string) => {
  const tag = /<curve\b[^>]*>/.exec(xml)![0];
  return Object.fromEntries([...tag.matchAll(/([\w:.-]+)="([^"]*)"/g)].map(match => [match[1], match[2]]));
};
const writtenCdxml = (document: ChemDraftDocument, embedNativePayload = false) => {
  const exported = exportDocumentToCdxml(document, { embedNativePayload });
  return { ...exported, xml: exported.contents, curve: curveAttributes(exported.contents) };
};
const writtenCdx = (document: ChemDraftDocument, embedNativePayload = false) => {
  const exported = exportDocumentToCdx(document, { embedNativePayload });
  const xml = cdxElementToCdxml(readCdx(exported.bytes));
  return { ...exported, xml, curve: curveAttributes(xml) };
};
const pairs = (text: string): Point[] => {
  const values = text.trim().split(/\s+/).map(Number);
  return Array.from({ length: values.length / 2 }, (_, k) => ({ x: values[2 * k], y: values[2 * k + 1] }));
};
/** CDXML points to the page's px, given the page offset the first, unturned export shows. */
const pxPerPoint = 1 / 0.75;

/** The written points, less the one page offset every point of a document takes, in px. */
function writtenPx(curve: Record<string, string>): Point[] {
  return pairs(curve.CurvePoints).map(p => ({ x: p.x * pxPerPoint, y: p.y * pxPerPoint }));
}
function expectSamePlace(written: Point[], drawn: Point[]) {
  expect(written).toHaveLength(drawn.length);
  // One shared offset: the page may be moved to hold the drawing, but never any point on its own.
  const dx = written[0].x - drawn[0].x, dy = written[0].y - drawn[0].y;
  written.forEach((point, k) => {
    expect(Math.abs(point.x - drawn[k].x - dx), `x of point ${k}`).toBeLessThan(0.1);
    expect(Math.abs(point.y - drawn[k].y - dy), `y of point ${k}`).toBeLessThan(0.1);
  });
  return { dx, dy };
}

const cases: Array<[string, GraphicObject]> = [
  ["a turn of 30 degrees", curveGraphic({ rotation: 30 })],
  ["a turn of 90 degrees", curveGraphic({ rotation: 90 })],
  ["a turn of 180 degrees", curveGraphic({ rotation: 180 })],
  ["a turn of 217 degrees", curveGraphic({ rotation: 217 })],
  ["a horizontal flip", mirrored(curveGraphic(), "horizontal")],
  ["a vertical flip", mirrored(curveGraphic(), "vertical")],
  ["a turn and a flip", mirrored(curveGraphic({ rotation: 37 }), "horizontal")],
  ["a tilt", curveGraphic({}, {}, { tiltXDegrees: 35, tiltYDegrees: -20 })],
  ["a turn and a tilt", curveGraphic({ rotation: 217 }, {}, { tiltXDegrees: 25 })],
  ["a stretched curve", curveGraphic({ x: 150, y: 120, width: 300, height: 60 }, { pathNodes: nodes.map(node => ({
    point: { x: node.point.x * 1.5, y: node.point.y * 0.7 },
    ...(node.inControl ? { inControl: { x: node.inControl.x * 1.5, y: node.inControl.y * 0.7 } } : {}),
    ...(node.outControl ? { outControl: { x: node.outControl.x * 1.5, y: node.outControl.y * 0.7 } } : {})
  })) }, { tiltYDegrees: 15 })]
];

describe("a turned, flipped or tilted curved arrow in CDXML and CDX", () => {
  it.each(cases)("holds the points as drawn after %s", (_name, graphic) => {
    const drawn = svgPoints(graphic);
    expect(drawn).toHaveLength(7);
    const document = documentOf(graphic);
    for (const written of [writtenCdxml(document), writtenCdxml(document, true), writtenCdx(document), writtenCdx(document, true)]) {
      expectSamePlace(writtenPx(written.curve), drawn);
    }
  });

  it("warns of nothing where nothing is lost, and says in plain words what a tilt cannot keep", () => {
    for (const [name, graphic] of cases) {
      const tilted = Boolean(graphic.style.tiltXDegrees || graphic.style.tiltYDegrees);
      const document = documentOf(graphic);
      for (const embed of [false, true]) for (const { warnings } of [writtenCdxml(document, embed), writtenCdx(document, embed)]) {
        expect(warnings.filter(w => /^cdxml\.(curve_transform|graphic_tilt)_payload_only$/.test(w.code)), name).toEqual([]);
        const tilt = warnings.filter(w => w.code === "cdxml.curve_tilt_not_drawn_tilted");
        expect(tilt.map(w => w.sourceObjectId), name).toEqual(tilted ? ["curve_1"] : []);
        for (const warning of tilt) expect(warning.message).toContain("cannot tilt line width or arrowheads");
      }
    }
  });

  it.each([
    ["a quadratic curve", { artPathKind: "quadratic" as const, lineStart: { x: 100, y: 200 }, lineEnd: { x: 300, y: 230 }, pathControlPoint: { x: 200, y: 140 } }],
    ["a polyline", { artPathKind: "polyline" as const, pathNodes: nodes.map(({ point }) => ({ point })) }]
  ])("turns %s as well, since it is written as the same kind of curve", (_name, data) => {
    const graphic = curveGraphic({ rotation: 40 }, data, { tiltYDegrees: 25 });
    const drawn = svgPoints(graphic);
    const written = writtenPx(writtenCdxml(documentOf(graphic)).curve);
    expect(written.length).toBeGreaterThanOrEqual(2);
    expectSamePlace([written[0], written[written.length - 1]], [drawn[0], drawn[drawn.length - 1]]);
  });

  it("keeps the other attributes of a curve the file came with, and the drawing beside it", () => {
    const source = '<fragment id="m1"><n id="n1" p="24 72" Element="7"/><n id="c1" p="96 72"/><b id="b1" B="n1" E="c1" Order="1"/></fragment>'
      + '<curve id="curve1" CurvePoints="27 66 42 33 84 33 108 72" ArrowheadHead="Full" ArrowheadType="Solid" BeginAttach="n1" EndAttach="c1" Z="9"/>';
    const opened = openChemDraftPayload(`<CDXML><page id="p1">${source}</page></CDXML>`).document!;
    const curve = opened.pages[0].objects.find((object): object is GraphicObject => object.type === "graphic")!;
    const turned = applyPatches(opened, [{ op: "updateObject", objectId: curve.id, changes: { rotation: 90 } }]);
    const before = writtenCdxml(opened), after = writtenCdxml(turned);
    expect(before.curve).toMatchObject({ BeginAttach: "n1", EndAttach: "c1", Z: "9" });
    expect(after.curve).toMatchObject({ BeginAttach: "n1", EndAttach: "c1", Z: "9", ArrowheadHead: "Full" });
    expect(after.curve.CurvePoints).not.toBe(before.curve.CurvePoints);
    expect(/<fragment[\s\S]*<\/fragment>/.exec(after.xml)![0]).toBe(/<fragment[\s\S]*<\/fragment>/.exec(before.xml)![0]);
    expect(after.warnings.filter(w => w.code === "cdxml.curve_transform_payload_only")).toEqual([]);
  });

  it("puts the bounding box of a curve that has one around the drawn points", () => {
    const graphic = curveGraphic({ rotation: 217 }, {}, {});
    const compat = { warnings: [], unknown: { cdxmlElementName: "curve", cdxmlCurveAttributes: { id: "9", CurvePoints: "75 150 97.5 105 127.5 105 150 112.5 180 112.5 187.5 120 210 172.5 225 172.5 ", BoundingBox: "75 105 225 172.5" } } };
    const written = writtenCdxml(documentOf({ ...graphic, compatibility: compat })).curve;
    const points = writtenPx(written).map(p => ({ x: p.x / pxPerPoint, y: p.y / pxPerPoint }));
    expect(written.BoundingBox, "a bounding box is written").toBeDefined();
    const box = written.BoundingBox.split(/\s+/).map(Number);
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    expect(Math.min(box[0], box[2])).toBeLessThanOrEqual(Math.min(...xs) + 0.01);
    expect(Math.max(box[0], box[2])).toBeGreaterThanOrEqual(Math.max(...xs) - 0.01);
    expect(Math.min(box[1], box[3])).toBeLessThanOrEqual(Math.min(...ys) + 0.01);
    expect(Math.max(box[1], box[3])).toBeGreaterThanOrEqual(Math.max(...ys) - 0.01);
  });
});

/** Which side of its direction the SVG export draws a half head on, after the export's own transforms. */
function drawnHalfHeadSide(graphic: GraphicObject): "HalfLeft" | "HalfRight" {
  const { contents } = exportDocumentToSvg(documentOf(graphic));
  const marker = new RegExp(`<path\\b[^>]*data-graphic-marker="end"[^>]*>`).exec(contents)![0];
  const matrix = parseTransform(attributeOf(marker, "transform"));
  const values = [...attributeOf(marker, "d")!.matchAll(/-?\d+(?:\.\d+)?/g)].map(match => Number(match[0]));
  const [tip, barb, inner] = [0, 2, 4].map(k => ({ x: matrix[0] * values[k] + matrix[2] * values[k + 1] + matrix[4], y: matrix[1] * values[k] + matrix[3] * values[k + 1] + matrix[5] }));
  // Page y points down: a barb on the left of the travelling direction has a negative cross product.
  const cross = (tip.x - inner.x) * (barb.y - tip.y) - (tip.y - inner.y) * (barb.x - tip.x);
  return cross < 0 ? "HalfLeft" : "HalfRight";
}

describe("the half head of a curved arrow follows the side the renderer draws it on", () => {
  const half = { markerEnd: { kind: "half-arrow" as const, sizePx: 10 } };
  const halfCases: Array<[string, GraphicObject, "HalfLeft" | "HalfRight"]> = [
    ["no transform", curveGraphic({}, half), "HalfLeft"],
    ["a turn", curveGraphic({ rotation: 217 }, half), "HalfLeft"],
    ["a flip, which the canvas draws with the head on the same side", mirrored(curveGraphic({}, half), "horizontal"), "HalfLeft"],
    ["a tilt that keeps the handedness", curveGraphic({ rotation: 30 }, half, { tiltXDegrees: 35, tiltYDegrees: -20 }), "HalfLeft"],
    ["a tilt past 90 degrees, which mirrors the curve and its head", curveGraphic({ rotation: 30 }, half, { tiltXDegrees: 120 }), "HalfRight"],
    ["a turn and a mirroring tilt", curveGraphic({ rotation: 217 }, half, { tiltYDegrees: 100 }), "HalfRight"]
  ];
  it.each(halfCases)("with %s", (_name, graphic, side) => {
    expect(drawnHalfHeadSide(graphic)).toBe(side);
    const document = documentOf(graphic);
    for (const written of [writtenCdxml(document), writtenCdxml(document, true), writtenCdx(document), writtenCdx(document, true)]) {
      expect(written.curve.ArrowheadHead).toBe(side);
    }
  });

  it("swaps the spelling of a half head the file came with when the curve is mirrored", () => {
    const opened = openChemDraftPayload('<CDXML><page id="p1"><curve id="c1" CurvePoints="27 66 42 33 84 33 108 72" ArrowheadHead="HalfRight" ArrowheadType="Solid"/></page></CDXML>').document!;
    const curve = opened.pages[0].objects.find((object): object is GraphicObject => object.type === "graphic")!;
    expect(writtenCdxml(opened).curve.ArrowheadHead).toBe("HalfRight");
    const turned = applyPatches(opened, [{ op: "updateObject", objectId: curve.id, changes: { rotation: 40 } }]);
    expect(writtenCdxml(turned).curve.ArrowheadHead).toBe("HalfRight");
    const mirroring = applyPatches(opened, [{ op: "updateObject", objectId: curve.id, changes: { style: { ...curve.style, tiltXDegrees: 150 } } }]);
    expect(writtenCdxml(mirroring).curve.ArrowheadHead).toBe("HalfLeft");
  });
});

describe("reopening a turned curved arrow", () => {
  const turned = curveGraphic({ rotation: 217 }, { markerEnd: { kind: "filled-arrow", sizePx: 8 } }, { tiltXDegrees: 20 });
  const document = documentOf(turned);
  const curveOf = (opened: { document?: ChemDraftDocument }) => opened.document!.pages[0].objects.find((object): object is GraphicObject => object.type === "graphic")!;

  it("with its embedded data gives the same object and no conflict, from CDXML and from CDX", () => {
    const original = curveOf({ document });
    const fromXml = openChemDraftPayload(writtenCdxml(document, true).xml);
    expect(fromXml.conflict).toBeUndefined();
    const fromCdx = importCdx(exportDocumentToCdx(document, { embedNativePayload: true }).bytes);
    expect(fromCdx.conflict).toBeUndefined();
    for (const opened of [fromXml, fromCdx]) {
      const curve = curveOf(opened);
      expect(curve.rotation).toBe(217);
      expect(curve.style.tiltXDegrees).toBe(20);
      expect(curve.data.pathNodes).toEqual(original.data.pathNodes);
      expect([curve.x, curve.y, curve.width, curve.height]).toEqual([original.x, original.y, original.width, original.height]);
    }
  });

  it("without its embedded data gives a curve that lies where the page shows it", () => {
    const headless = curveGraphic({ rotation: 217 }, {}, { tiltXDegrees: 20 });
    const drawn = svgPoints(headless);
    const opened = openChemDraftPayload(canonicalVisibleCdxml(writtenCdxml(documentOf(headless), true).xml));
    expect(opened.document, JSON.stringify(opened.warnings)).toBeDefined();
    const curve = curveOf(opened);
    expect(curve.rotation).toBe(0);
    const reopened = svgPoints(curve);
    expectSamePlace(reopened, drawn);
  });
});
