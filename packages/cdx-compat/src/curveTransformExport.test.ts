import { describe, expect, it } from "vitest";
import { applyPatches, createEmptyDocument, type ChemDraftDocument, type GraphicObject, type GraphicPathNode, type Point } from "@chemdraft/chem-core";
import { exportDocumentToSvg } from "../../export-engine/src/svg";
import { flipDocumentObjectsAroundPoint, rotateDocumentObject } from "../../../apps/desktop/src/documentWorkflow";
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
/** An untouched curve placed away from the curve under test: the fixed line every absolute place is measured from. */
const referenceCurve: GraphicObject = {
  id: "ref_1", type: "graphic", graphicKind: "path", x: 20, y: 400, width: 60, height: 30, rotation: 0,
  style: { strokeColor: "#000000", strokeWidth: 1.5 },
  data: { artPathKind: "bezier", pathNodes: [{ point: { x: 20, y: 400 }, outControl: { x: 40, y: 430 } }, { point: { x: 80, y: 410 }, inControl: { x: 60, y: 400 } }] }
};
const documentOf = (graphic: GraphicObject): ChemDraftDocument => {
  const document = createEmptyDocument();
  return applyPatches(document, [{ op: "addObject", pageId: document.pages[0].id, object: graphic },
    { op: "addObject", pageId: document.pages[0].id, object: referenceCurve }]);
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
function svgPoints(graphic: GraphicObject, objectId = graphic.id): Point[] {
  const { contents: svg } = exportDocumentToSvg(documentOf(graphic));
  const path = new RegExp(`<path\\b[^>]*data-object-id="${objectId}"[^>]*>`).exec(svg)![0];
  // The export writes the object's rotation and the projection of a tilt in one transform, rotation last.
  const matrix = parseTransform(attributeOf(path, "transform"));
  const values = [...attributeOf(path, "d")!.matchAll(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)].map(match => Number(match[0]));
  const points: Point[] = [];
  for (let k = 0; k < values.length; k += 2) {
    points.push({ x: matrix[0] * values[k] + matrix[2] * values[k + 1] + matrix[4], y: matrix[1] * values[k] + matrix[3] * values[k + 1] + matrix[5] });
  }
  return points;
}

const curveAttributes = (xml: string, which: "first" | "last" = "first") => {
  const tags = xml.match(/<curve\b[^>]*>/g)!;
  const tag = which === "first" ? tags[0] : tags[tags.length - 1];
  return Object.fromEntries([...tag.matchAll(/([\w:.-]+)="([^"]*)"/g)].map(match => [match[1], match[2]]));
};
const writtenCdxml = (document: ChemDraftDocument, embedNativePayload = false) => {
  const exported = exportDocumentToCdxml(document, { embedNativePayload });
  return { ...exported, xml: exported.contents, curve: curveAttributes(exported.contents), reference: curveAttributes(exported.contents, "last") };
};
const writtenCdx = (document: ChemDraftDocument, embedNativePayload = false) => {
  const exported = exportDocumentToCdx(document, { embedNativePayload });
  const xml = cdxElementToCdxml(readCdx(exported.bytes));
  return { ...exported, xml, curve: curveAttributes(xml), reference: curveAttributes(xml, "last") };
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
/** Two renderings of one curve match up to the page offset the second one may have (a reopened file). */
function expectSameShapeUpToOffset(written: Point[], drawn: Point[]) {
  expect(written).toHaveLength(drawn.length);
  const dx = written[0].x - drawn[0].x, dy = written[0].y - drawn[0].y;
  written.forEach((point, k) => {
    expect(Math.abs(point.x - drawn[k].x - dx), `x of point ${k}`).toBeLessThan(0.1);
    expect(Math.abs(point.y - drawn[k].y - dy), `y of point ${k}`).toBeLessThan(0.1);
  });
}

/**
 * The written points are where the SVG export draws them, measured from a line that is not part of the curve:
 * the untouched reference curve of the same drawing. A page may move to hold the drawing, but it moves the
 * reference by the same amount, so the offset the reference shows is the one every point must show. (Measured
 * from the curve's own first point, a whole curve written in the wrong place would still pass.)
 */
function expectSamePlace(written: { curve: Record<string, string>; reference: Record<string, string> }, graphic: GraphicObject,
  drawn: Point[] = svgPoints(graphic), only?: (index: number) => boolean) {
  const points = writtenPx(written.curve);
  expect(points).toHaveLength(drawn.length);
  const writtenReference = writtenPx(written.reference)[0], drawnReference = svgPoints(graphic, "ref_1")[0];
  const dx = writtenReference.x - drawnReference.x, dy = writtenReference.y - drawnReference.y;
  points.forEach((point, k) => {
    if (only && !only(k)) return;
    expect(Math.abs(point.x - drawn[k].x - dx), `x of point ${k}`).toBeLessThan(0.1);
    expect(Math.abs(point.y - drawn[k].y - dy), `y of point ${k}`).toBeLessThan(0.1);
  });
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
      expectSamePlace(written, graphic, drawn);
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
    const written = writtenCdxml(documentOf(graphic));
    const count = writtenPx(written.curve).length;
    expect(count).toBeGreaterThanOrEqual(2);
    // Only the two ends of the curve are compared: the SVG samples a quadratic or polyline into more points.
    expectSamePlace(written, graphic, [drawn[0], ...Array(count - 2).fill(drawn[0]), drawn[drawn.length - 1]], k => k === 0 || k === count - 1);
  });

  it("keeps the other attributes of a curve the file came with, and the drawing beside it", () => {
    const source = '<fragment id="1"><n id="11" p="24 72" Element="7"/><n id="12" p="96 72"/><b id="13" B="11" E="12" Order="1"/></fragment>'
      + '<curve id="21" CurvePoints="27 66 42 33 84 33 108 72" ArrowheadHead="Full" ArrowheadType="Solid" BeginAttach="11" EndAttach="12" Z="9"/>';
    const opened = openChemDraftPayload(`<CDXML><page id="p1">${source}</page></CDXML>`).document!;
    const curve = opened.pages[0].objects.find((object): object is GraphicObject => object.type === "graphic")!;
    const turned = applyPatches(opened, [{ op: "updateObject", objectId: curve.id, changes: { rotation: 90 } }]);
    const before = writtenCdxml(opened), after = writtenCdxml(turned);
    expect(before.curve).toMatchObject({ BeginAttach: "11", EndAttach: "12", Z: "9" });
    expect(after.curve).toMatchObject({ BeginAttach: "11", EndAttach: "12", Z: "9", ArrowheadHead: "Full" });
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

  const openedHalf = (head: string, tail = "") => {
    const opened = openChemDraftPayload(`<CDXML><page id="p1"><curve id="1" CurvePoints="27 66 42 33 84 33 108 72" ArrowheadHead="${head}"${tail ? ` ArrowheadTail="${tail}"` : ""} ArrowheadType="Solid"/></page></CDXML>`).document!;
    return { opened, curve: opened.pages[0].objects.find((object): object is GraphicObject => object.type === "graphic")! };
  };
  const withChanges = (document: ChemDraftDocument, curve: GraphicObject, changes: Partial<GraphicObject>) =>
    applyPatches(document, [{ op: "updateObject", objectId: curve.id, changes }]);

  it("keeps the spelling of a half head the file came with until the curve is turned, then says the side that is drawn", () => {
    const { opened, curve } = openedHalf("HalfRight");
    expect(writtenCdxml(opened).curve.ArrowheadHead).toBe("HalfRight");
    // The renderer draws every native half head from a left-handed marker, whatever the file's spelling was,
    // so a turn that keeps the handedness is written as the left side that is drawn.
    const turned = withChanges(opened, curve, { rotation: 40 });
    expect(drawnHalfHeadSide(graphicOf(turned))).toBe("HalfLeft");
    expect(writtenCdxml(turned).curve.ArrowheadHead).toBe("HalfLeft");
    // A tilt past 90 degrees mirrors the curve and its head: the canvas and the SVG export draw the barb on the
    // right, and "HalfRight" is the file's own spelling for that, not something to swap away from.
    const mirroring = withChanges(opened, curve, { style: { ...curve.style, tiltXDegrees: 120 } });
    expect(drawnHalfHeadSide(graphicOf(mirroring))).toBe("HalfRight");
    for (const written of [writtenCdxml(mirroring), writtenCdxml(mirroring, true), writtenCdx(mirroring), writtenCdx(mirroring, true)]) {
      expect(written.curve.ArrowheadHead).toBe("HalfRight");
    }
    const left = openedHalf("HalfLeft");
    expect(writtenCdxml(withChanges(left.opened, left.curve, { style: { ...left.curve.style, tiltXDegrees: 120 } })).curve.ArrowheadHead).toBe("HalfRight");
    expect(writtenCdxml(withChanges(left.opened, left.curve, { rotation: 40 })).curve.ArrowheadHead).toBe("HalfLeft");
  });

  it("reads the source spelling in any letter case and leaves other head words alone", () => {
    for (const [word, side] of [["halfright", "HalfRight"], ["HALFLEFT", "HalfLeft"], ["Half Right", "HalfRight"]] as const) {
      const { opened, curve } = openedHalf(word);
      expect(writtenCdxml(opened).curve.ArrowheadHead).toBe(word);
      expect(writtenCdxml(withChanges(opened, curve, { style: { ...curve.style, tiltXDegrees: 120 } })).curve.ArrowheadHead, word).toBe("HalfRight");
      expect(writtenCdxml(withChanges(opened, curve, { rotation: 40 })).curve.ArrowheadHead, word).toBe("HalfLeft");
      expect(side).toMatch(/^Half(Left|Right)$/);
    }
    // Words that are properties of every object ("constructor", "toString") are not head spellings.
    for (const word of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      const { opened, curve } = openedHalf(word);
      const written = writtenCdxml(withChanges(opened, curve, { style: { ...curve.style, tiltXDegrees: 120 } })).curve.ArrowheadHead;
      expect(written, word).toBe(word);
    }
  });

  it("does the same for the tail end", () => {
    const { opened, curve } = openedHalf("Full", "HalfRight");
    const mirroring = withChanges(opened, curve, { style: { ...curve.style, tiltXDegrees: 120 } });
    expect(writtenCdxml(mirroring).curve.ArrowheadTail).toBe("HalfRight");
    expect(writtenCdxml(withChanges(opened, curve, { rotation: 40 })).curve.ArrowheadTail).toBe("HalfLeft");
  });
});

const graphicOf = (document: ChemDraftDocument) => document.pages[0].objects.find((object): object is GraphicObject => object.type === "graphic")!;

describe("a spline with handles outside its ends", () => {
  const source = (extra: string) => `<CDXML><page id="p1"><curve id="1" BoundingBox="10 10 140 95" CurvePoints="20 75 27 66 42 33 84 33 108 72 123 95" ArrowheadHead="Full" ArrowheadType="Solid"${extra}/></page></CDXML>`;
  const sourcePoints = pairs("20 75 27 66 42 33 84 33 108 72 123 95");

  it("keeps all six points, each turned with the curve, in CDXML and CDX", () => {
    const imported = openChemDraftPayload(source("")).document!;
    const opened = applyPatches(imported, [{ op: "addObject", pageId: imported.pages[0].id, object: referenceCurve }]);
    const turned = rotateDocumentObject(opened, graphicOf(opened).id, 90);
    const object = graphicOf(turned);
    expect(object.rotation).toBe(90);
    // The curve's points in the stored order (incoming handle, knot, outgoing handle), turned 90 degrees clockwise
    // on the page about the object's own centre.
    const cx = object.x + Math.max(object.width, 1) / 2, cy = object.y + Math.max(object.height, 1) / 2;
    const expected = object.data.pathNodes!.flatMap(node => [node.inControl!, node.point, node.outControl!])
      .map(p => ({ x: cx - (p.y - cy), y: cy + (p.x - cx) }));
    expect(expected).toHaveLength(6);
    for (const written of [writtenCdxml(turned), writtenCdxml(turned, true), writtenCdx(turned), writtenCdx(turned, true)]) {
      const points = writtenPx(written.curve);
      expect(points, written.curve.CurvePoints).toHaveLength(6);
      // The untouched reference curve gives the page offset: the absolute place of each point is checked, not its place relative to the first.
      const reference = writtenPx(written.reference)[0];
      const offset = { x: reference.x - referenceCurve.data.pathNodes![0].point.x, y: reference.y - referenceCurve.data.pathNodes![0].point.y };
      points.forEach((point, k) => {
        expect(Math.abs(point.x - expected[k].x - offset.x), `x of point ${k}`).toBeLessThan(0.1);
        expect(Math.abs(point.y - expected[k].y - offset.y), `y of point ${k}`).toBeLessThan(0.1);
      });
    }
  });

  it("is still read back as the same spline", () => {
    const opened = openChemDraftPayload(source("")).document!;
    const turned = applyPatches(opened, [{ op: "updateObject", objectId: graphicOf(opened).id, changes: { rotation: 90 } }]);
    const reopened = openChemDraftPayload(canonicalVisibleCdxml(writtenCdxml(turned, false).xml)).document!;
    expect(graphicOf(reopened).data.pathNodes).toHaveLength(2);
    expect(graphicOf(reopened).data.pathNodes!.map(node => [Boolean(node.inControl), Boolean(node.outControl)])).toEqual([[true, true], [true, true]]);
  });
});

describe("the app's own turn and flip of a curved arrow", () => {
  const imported = () => {
    // No head, so the SVG path is the whole curve.
    const opened = openChemDraftPayload('<CDXML><page id="p1"><curve id="1" CurvePoints="27 66 42 33 84 33 108 72"/></page></CDXML>').document!;
    return applyPatches(opened, [{ op: "addObject", pageId: opened.pages[0].id, object: referenceCurve }]);
  };
  const curveOnly = (document: ChemDraftDocument) => graphicOf(document);
  const checkAgainstSvg = (document: ChemDraftDocument) => {
    const graphic = curveOnly(document);
    const { contents } = exportDocumentToSvg(document);
    const pathOf = (id: string) => new RegExp(`<path\\b[^>]*data-object-id="${id}"[^>]*>`).exec(contents)![0];
    const pointsOf = (id: string) => {
      const path = pathOf(id), matrix = parseTransform(attributeOf(path, "transform"));
      const values = [...attributeOf(path, "d")!.matchAll(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)].map(match => Number(match[0]));
      return Array.from({ length: Math.floor(values.length / 2) }, (_, k) => ({ x: matrix[0] * values[2 * k] + matrix[2] * values[2 * k + 1] + matrix[4], y: matrix[1] * values[2 * k] + matrix[3] * values[2 * k + 1] + matrix[5] }));
    };
    const drawn = pointsOf(graphic.id), drawnReference = pointsOf("ref_1")[0];
    for (const written of [writtenCdxml(document), writtenCdx(document, true)]) {
      const points = writtenPx(written.curve), reference = writtenPx(written.reference)[0];
      expect(points).toHaveLength(drawn.length);
      points.forEach((point, k) => {
        expect(Math.abs(point.x - drawn[k].x - (reference.x - drawnReference.x)), `x of point ${k}`).toBeLessThan(0.1);
        expect(Math.abs(point.y - drawn[k].y - (reference.y - drawnReference.y)), `y of point ${k}`).toBeLessThan(0.1);
      });
    }
  };

  it.each([["a turn of 40 degrees", 40], ["a turn of 133 degrees", 133]])("holds the points as drawn after %s", (_name, angle) => {
    const turned = rotateDocumentObject(imported(), graphicOf(imported()).id, angle);
    expect(graphicOf(turned).rotation).not.toBe(0);
    checkAgainstSvg(turned);
  });

  it.each(["horizontal", "vertical"] as const)("holds the points as drawn after a %s flip, alone and after a turn", axis => {
    const start = imported(), curve = graphicOf(start);
    const centre = { x: curve.x + curve.width / 2, y: curve.y + curve.height / 2 };
    const flipped = flipDocumentObjectsAroundPoint(start, [curve.id], centre, axis);
    checkAgainstSvg(flipped);
    const both = flipDocumentObjectsAroundPoint(rotateDocumentObject(start, curve.id, 37), [curve.id], centre, axis);
    checkAgainstSvg(both);
  });
});

describe("a curve that is turned by an angle too large to compute with", () => {
  const numbersOf = (written: { xml: string }) => [...written.xml.matchAll(/(?:CurvePoints|BoundingBox)="([^"]*)"/g)].flatMap(match => match[1].trim().split(/\s+/));
  it.each([
    ["a rotation of 1e308", curveGraphic({ rotation: 1e308 })],
    ["a vertical tilt of 1e308", curveGraphic({}, {}, { tiltYDegrees: 1e308 })],
    ["a horizontal tilt of -1e308 with a turn", curveGraphic({ rotation: 30 }, {}, { tiltXDegrees: -1e308 })]
  ])("writes only finite numbers for %s", (_name, graphic) => {
    const document = documentOf(graphic);
    for (const written of [writtenCdxml(document), writtenCdxml(document, true), writtenCdx(document), writtenCdx(document, true)]) {
      const numbers = numbersOf(written);
      expect(numbers.length).toBeGreaterThan(0);
      for (const text of numbers) expect(Number.isFinite(Number(text)), `${text} in ${written.curve.CurvePoints}`).toBe(true);
      expect(written.curve.CurvePoints).not.toMatch(/NaN|Infinity/);
    }
  });
});

describe("a curve whose turned points cannot be held as numbers", () => {
  it("is written as stored, with a warning, and never with a number that is not finite", () => {
    const far = (x: number, y: number) => ({ x: x * 1.7e308, y: y * 1.7e308 });
    const graphic = curveGraphic({ rotation: 45, x: 0, y: 0, width: 1e308, height: 1e308 }, { pathNodes: [
      { point: far(0.9, 0.9), outControl: far(0.9, -0.9) }, { point: far(-0.9, 0.9), inControl: far(-0.9, -0.9) }] });
    const document = documentOf(graphic);
    for (const written of [writtenCdxml(document), writtenCdx(document)]) {
      expect(written.warnings.map(w => w.code)).toContain("cdxml.curve_transform_not_finite");
      // Points as stored are written in CDXML; a CDX file cannot hold numbers this large and leaves the points out.
      expect(written.xml).not.toMatch(/NaN|Infinity/);
    }
  });
});

describe("saving a turned curve is not slow", () => {
  const manySegments = (count: number): GraphicPathNode[] => Array.from({ length: count + 1 }, (_, k) => ({
    point: { x: 10 + 3 * k, y: 100 + 40 * Math.sin(k / 9) },
    inControl: { x: 10 + 3 * k - 1, y: 100 + 40 * Math.sin(k / 9) }, outControl: { x: 10 + 3 * k + 1, y: 100 + 40 * Math.sin(k / 9) }
  }));
  const median = (run: () => void) => {
    const times: number[] = [];
    for (let k = 0; k < 7; k += 1) { const t = performance.now(); run(); times.push(performance.now() - t); }
    return times.sort((a, b) => a - b)[3];
  };
  it("takes about as long as saving the same curve unturned", () => {
    const path = (rotation: number) => documentOf(curveGraphic({ rotation, x: 10, y: 60, width: 3000, height: 80 }, { pathNodes: manySegments(1000) }));
    const turned = path(30), plain = path(0);
    exportDocumentToCdxml(plain, { embedNativePayload: false });
    const slow = median(() => exportDocumentToCdxml(turned, { embedNativePayload: false }));
    const base = median(() => exportDocumentToCdxml(plain, { embedNativePayload: false }));
    // Mapping a point is a few multiplications; building a whole visual plan with SVG sampling took 30 times as long.
    expect(slow, `turned ${slow.toFixed(1)} ms, unturned ${base.toFixed(1)} ms`).toBeLessThan(Math.max(4 * base, base + 15));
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
    expectSameShapeUpToOffset(reopened, drawn);
  });
});
