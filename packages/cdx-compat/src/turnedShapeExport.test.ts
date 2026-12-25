import { describe, expect, it } from "vitest";
import { applyPatches, createEmptyDocument, type ArrowObject, type ChemDraftDocument, type GraphicObject, type Point } from "@chemdraft/chem-core";
import { exportDocumentToSvg } from "../../export-engine/src/svg";
import {
  flipDocumentObjectsAroundPoint, insertNativeArtGraphicObject, rotateDocumentObject, rotateDocumentObjectsAroundPoint
} from "../../../apps/desktop/src/documentWorkflow";
import { cdxElementToCdxml, readCdx } from "./cdxBinary";
import { canonicalVisibleCdxml, exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "./index";

/**
 * A straight arrow, a line, an oval, a rectangle or an arc that was turned (or flipped, or tilted) is stored
 * unturned with its rotation as a value. Standard CDXML and CDX hold the shape as the page shows it, so the
 * written places are compared with the SVG export's own shapes: its elements and the transform it draws them
 * with, measured from an untouched line that is part of the same drawing (a page may move to hold a drawing,
 * but it moves that line by the same amount).
 */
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
    else if (name === "rotate") {
      const r = v[0] * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r), [cx, cy] = [v[1] ?? 0, v[2] ?? 0];
      m = [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy];
    } else throw new Error(`unhandled transform ${name}`);
    result = multiply(result, m);
  }
  return result;
}
const apply = (m: Matrix, p: Point): Point => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });
const attributeOf = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

const stroke = { strokeColor: "#000000", strokeWidth: 2 };
const referenceLine: GraphicObject = {
  id: "ref_1", type: "graphic", graphicKind: "path", x: 20, y: 400, width: 60, height: 30, rotation: 0, style: stroke,
  data: { artPathKind: "line", lineStart: { x: 20, y: 400 }, lineEnd: { x: 80, y: 430 }, artToolId: "reactionArrow", markerEnd: { kind: "filled-arrow", sizePx: 16 } }
};
/** What the app itself creates for a tool, centred on (200, 200), under a name of our own. */
function appObject(tool: string, id: string): GraphicObject {
  const created = insertNativeArtGraphicObject(createEmptyDocument(), { x: 200, y: 200 }, `tool.art.${tool}`).pages[0].objects[0] as GraphicObject;
  return { ...created, id, style: { ...created.style, ...stroke } };
}
/** A straight arrow or line from (150, 200) to (250, 200), in a 100 x 24 frame centred on (200, 200). */
function straight(tool: string, overrides: Partial<GraphicObject> = {}, style: Partial<GraphicObject["style"]> = {}): GraphicObject {
  const made = appObject(tool, `${tool}_t`);
  return { ...made, x: 150, y: 188, width: 100, height: 24, rotation: 0, ...overrides, style: { ...made.style, ...style },
    data: { ...made.data, lineStart: { x: 150, y: 200 }, lineEnd: { x: 250, y: 200 } } };
}
const withFrame = (graphic: GraphicObject, frame: Partial<GraphicObject>): GraphicObject => ({ ...graphic, ...frame });
const documentOf = (...graphics: GraphicObject[]): ChemDraftDocument => {
  const document = createEmptyDocument();
  return applyPatches(document, [...graphics, referenceLine].map(object => ({ op: "addObject" as const, pageId: document.pages[0].id, object })));
};
const graphicOf = (document: ChemDraftDocument, id: string) => document.pages[0].objects.find((object): object is GraphicObject => object.id === id)!;

// ---- the SVG export's own shape ------------------------------------------------------------------------------
function svgTags(document: ChemDraftDocument, id: string): string[] {
  const { contents } = exportDocumentToSvg(document);
  return [...contents.matchAll(new RegExp(`<(?:path|line|ellipse|rect)\\b[^>]*data-object-id="${id}"[^>]*>`, "g"))].map(match => match[0]);
}
/** The place the SVG export gives a point of the stored shape: its elements' transform. */
const svgPlace = (document: ChemDraftDocument, id: string) => {
  const matrix = parseTransform(attributeOf(svgTags(document, id)[0], "transform"));
  return (point: Point) => apply(matrix, point);
};
const numbersOf = (text: string) => [...text.matchAll(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)].map(match => Number(match[0]));
/** The outline the SVG draws for an oval, rectangle or arc-free path, as a closed polygon of page points (outer edge of the stroke). */
function svgOutline(document: ChemDraftDocument, id: string): Point[] {
  const [tag] = svgTags(document, id);
  const matrix = parseTransform(attributeOf(tag, "transform"));
  const half = Number(attributeOf(tag, "stroke-width")) / 2;
  let local: Point[];
  if (tag.startsWith("<ellipse")) {
    const [cx, cy, rx, ry] = ["cx", "cy", "rx", "ry"].map(name => Number(attributeOf(tag, name)));
    local = Array.from({ length: 720 }, (_, k) => ({ x: cx + (rx + half) * Math.cos(k * Math.PI / 360), y: cy + (ry + half) * Math.sin(k * Math.PI / 360) }));
  } else if (tag.startsWith("<rect")) {
    const [x, y, w, h] = ["x", "y", "width", "height"].map(name => Number(attributeOf(tag, name)));
    const [x0, y0, x1, y1] = [x - half, y - half, x + w + half, y + h + half];
    const corners = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    local = corners.flatMap((corner, k) => Array.from({ length: 50 }, (_, s) => {
      const next = corners[(k + 1) % 4];
      return { x: corner.x + (next.x - corner.x) * s / 50, y: corner.y + (next.y - corner.y) * s / 50 };
    }));
  } else {
    const values = numbersOf(attributeOf(tag, "d")!);
    local = Array.from({ length: Math.floor(values.length / 2) }, (_, k) => ({ x: values[2 * k], y: values[2 * k + 1] }));
    local.push(local[0]);
  }
  return local.map(point => apply(matrix, point));
}
function distanceToPolyline(point: Point, polygon: readonly Point[]): number {
  let best = Infinity;
  for (let k = 0; k < polygon.length; k += 1) {
    const a = polygon[k], b = polygon[(k + 1) % polygon.length], dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
    const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2));
    best = Math.min(best, Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy));
  }
  return best;
}

// ---- what was written ------------------------------------------------------------------------------------------
type Written = { xml: string; shape: Record<string, string>; reference: Record<string, string>; warnings: { code: string; message: string; sourceObjectId?: string }[] };
const tagsOf = (xml: string) => xml.match(/<(?:arrow|graphic)\b[^>]*>/g)!.map(tag => Object.fromEntries([...tag.matchAll(/([\w:.-]+)="([^"]*)"/g)].map(match => [match[1], match[2]])));
function read(xml: string, warnings: Written["warnings"]): Written {
  const tags = tagsOf(xml);
  return { xml, warnings, shape: tags[0], reference: tags[tags.length - 1] };
}
const writtenCdxml = (document: ChemDraftDocument, embedNativePayload = false) => {
  const exported = exportDocumentToCdxml(document, { embedNativePayload });
  return read(exported.contents, exported.warnings);
};
const writtenCdx = (document: ChemDraftDocument, embedNativePayload = false) => {
  const exported = exportDocumentToCdx(document, { embedNativePayload });
  return read(cdxElementToCdxml(readCdx(exported.bytes)), exported.warnings);
};
const allWrites = (document: ChemDraftDocument) => [writtenCdxml(document), writtenCdxml(document, true), writtenCdx(document), writtenCdx(document, true)];
const pxPerPoint = 1 / 0.75;
const point2 = (text: string): Point => { const [x, y] = text.trim().split(/\s+/).map(Number); return { x: x * pxPerPoint, y: y * pxPerPoint }; };
const box = (text: string) => { const [x1, y1, x2, y2] = text.trim().split(/\s+/).map(Number).map(value => value * pxPerPoint); return { x1, y1, x2, y2 }; };
/** The two ends a written line or arrow holds: Tail3D and Head3D, or Start and End, or (a CDX line) its box's two corners in order. */
const endsOf = (attributes: Record<string, string>) => {
  if (attributes.Tail3D !== undefined) return { start: point2(attributes.Tail3D), end: point2(attributes.Head3D) };
  if (attributes.Start !== undefined) return { start: point2(attributes.Start), end: point2(attributes.End) };
  const [x1, y1, x2, y2] = attributes.BoundingBox.trim().split(/\s+/);
  return { start: point2(`${x1} ${y1}`), end: point2(`${x2} ${y2}`) };
};
/** The page offset a write put on the drawing: where it wrote the untouched reference line less where the SVG draws it. */
function offsetOf(written: Written, document: ChemDraftDocument): Point {
  const drawn = svgPlace(document, "ref_1")(referenceLine.data.lineStart!), at = endsOf(written.reference).start;
  return { x: at.x - drawn.x, y: at.y - drawn.y };
}
const near = (a: Point, b: Point, offset: Point, what: string) => {
  expect(Math.abs(a.x - b.x - offset.x), `x of ${what}`).toBeLessThan(0.1);
  expect(Math.abs(a.y - b.y - offset.y), `y of ${what}`).toBeLessThan(0.1);
};

// ---- straight arrows and lines -------------------------------------------------------------------------------
const lineTools = ["reactionArrow", "reactionArrowDashed", "equilibriumArrow", "retroArrow", "resonanceArrow", "noReactionArrow", "arrow", "line", "lineWavy"];
const angles = [30, 90, 180, 217];

describe("a turned straight arrow or line is written with its two ends as they lie on the page", () => {
  it.each(lineTools.flatMap(tool => angles.map(angle => [tool, angle] as const)))("%s turned by %s degrees", (tool, angle) => {
    const graphic = straight(tool, { rotation: angle });
    const document = documentOf(graphic);
    const place = svgPlace(document, graphic.id);
    for (const written of allWrites(document)) {
      const { start, end } = endsOf(written.shape), offset = offsetOf(written, document);
      near(start, place(graphic.data.lineStart!), offset, `${tool} start`);
      near(end, place(graphic.data.lineEnd!), offset, `${tool} end`);
      // An arrow's box is its frame as the page shows it; a line's box holds just the line, whose corners are its ends.
      const isArrow = written.shape.ArrowheadHead !== undefined || written.shape.ArrowheadTail !== undefined;
      const frame = (isArrow ? [{ x: 150, y: 188 }, { x: 250, y: 188 }, { x: 250, y: 212 }, { x: 150, y: 212 }] : [graphic.data.lineStart!, graphic.data.lineEnd!]).map(place);
      const written2 = box(written.shape.BoundingBox);
      near({ x: Math.min(written2.x1, written2.x2), y: Math.min(written2.y1, written2.y2) },
        { x: Math.min(...frame.map(p => p.x)), y: Math.min(...frame.map(p => p.y)) }, offset, `${tool} box corner`);
      near({ x: Math.max(written2.x1, written2.x2), y: Math.max(written2.y1, written2.y2) },
        { x: Math.max(...frame.map(p => p.x)), y: Math.max(...frame.map(p => p.y)) }, offset, `${tool} box corner`);
      expect(written.warnings.filter(w => /rotation|tilt|payload_only/.test(w.code) && w.sourceObjectId === graphic.id && !/marker/.test(w.code)), tool).toEqual([]);
    }
  });

  it("keeps every attribute of the arrow except where it lies", () => {
    for (const tool of ["reactionArrowDashed", "equilibriumArrow", "retroArrow", "resonanceArrow"]) {
      const plain = writtenCdxml(documentOf(straight(tool))).shape, turned = writtenCdxml(documentOf(straight(tool, { rotation: 90 }))).shape;
      const geometry = ["BoundingBox", "Head3D", "Tail3D", "Center3D", "MajorAxisEnd3D", "MinorAxisEnd3D", "id"];
      const rest = (shape: Record<string, string>) => Object.fromEntries(Object.entries(shape).filter(([name]) => !geometry.includes(name)));
      expect(rest(turned), tool).toEqual(rest(plain));
    }
  });

  it("is the same with the turn made by the app's own functions, a flip, and a select-all turn", () => {
    const tools = ["reactionArrow", "equilibriumArrow", "line", "noReactionArrow"];
    const base = documentOf(...tools.map(tool => straight(tool)));
    const centre = { x: 300, y: 260 };
    const ids = tools.map(tool => `${tool}_t`);
    const documents: [string, ChemDraftDocument][] = [
      ["a select-all turn by 90", rotateDocumentObjectsAroundPoint(base, ids, centre, 90)],
      ["a select-all turn by 217", rotateDocumentObjectsAroundPoint(base, ids, centre, 217)],
      ["a handle turn by 30", ids.reduce((document, id) => rotateDocumentObject(document, id, 30), base)],
      ["a horizontal flip", flipDocumentObjectsAroundPoint(base, ids, centre, "horizontal")],
      ["a vertical flip after a turn", flipDocumentObjectsAroundPoint(rotateDocumentObjectsAroundPoint(base, ids, centre, 37), ids, centre, "vertical")]
    ];
    for (const [name, document] of documents) {
      for (const id of ids) expect(graphicOf(document, id).rotation === 0 && /select-all turn by 90/.test(name), id).toBe(false);
      for (const write of [writtenCdxml, writtenCdx]) {
        const xml = write(document, true).xml;
        const tags = tagsOf(xml);
        ids.forEach((id, index) => {
          const place = svgPlace(document, id), source = graphicOf(document, id), offset = offsetOf(read(xml, []), document);
          const written = endsOf(tags[index]), want = [place(source.data.lineStart!), place(source.data.lineEnd!)];
          // A CDX line that is only stored mirrored (not turned) holds just its box, so its direction is not compared.
          const order = id === "reactionArrow_t" || id === "equilibriumArrow_t" || graphicOf(document, id).rotation !== 0 ? [0, 1] : [0, 1].sort((a, b) =>
            Math.hypot(written.start.x - offset.x - want[a].x, written.start.y - offset.y - want[a].y) - Math.hypot(written.start.x - offset.x - want[b].x, written.start.y - offset.y - want[b].y));
          near(written.start, want[order[0]], offset, `${name} ${id} start`);
          near(written.end, want[order[1]], offset, `${name} ${id} end`);
        });
      }
    }
  });

  it("holds when the turn centre is not the middle of the line", () => {
    const graphic = withFrame(straight("reactionArrow", { rotation: 217 }), { y: 200, height: 40 });
    const document = documentOf(graphic);
    const place = svgPlace(document, graphic.id);
    for (const written of allWrites(document)) {
      const { start, end } = endsOf(written.shape), offset = offsetOf(written, document);
      near(start, place(graphic.data.lineStart!), offset, "start");
      near(end, place(graphic.data.lineEnd!), offset, "end");
    }
  });

  it("writes a tilted arrow where the tilt puts its ends and says what a tilt cannot keep", () => {
    const graphic = straight("reactionArrow", { rotation: 30 }, { tiltXDegrees: 40, tiltYDegrees: 20 });
    const document = documentOf(graphic);
    const place = svgPlace(document, graphic.id);
    for (const written of allWrites(document)) {
      const { start, end } = endsOf(written.shape), offset = offsetOf(written, document);
      near(start, place(graphic.data.lineStart!), offset, "start");
      near(end, place(graphic.data.lineEnd!), offset, "end");
      const tilt = written.warnings.filter(w => w.code === "cdxml.graphic_tilt_not_drawn_tilted");
      expect(tilt.map(w => w.sourceObjectId)).toEqual([graphic.id]);
      expect(tilt[0].message).toContain("cannot tilt line width or arrowheads");
      expect(written.warnings.map(w => w.code)).not.toContain("cdxml.graphic_tilt_payload_only");
    }
  });

  it("mirrors a half head the way a tilt past 90 degrees mirrors it", () => {
    for (const [tiltX, side] of [[35, "HalfLeft"], [120, "HalfRight"]] as const) {
      const document = documentOf(straight("equilibriumArrow", { rotation: 30 }, { tiltXDegrees: tiltX }));
      for (const written of allWrites(document)) {
        expect(written.shape.ArrowheadHead, `tilt ${tiltX}`).toBe(side);
        expect(written.shape.ArrowheadTail, `tilt ${tiltX}`).toBe(side);
      }
    }
  });
});

describe("reopening a turned straight arrow or line", () => {
  const tools = ["reactionArrow", "equilibriumArrow", "noReactionArrow", "line", "lineWavy"];
  const opened = (graphic: GraphicObject, embed: boolean, binary: boolean) => {
    const document = documentOf(graphic);
    if (binary) return importCdx(exportDocumentToCdx(document, { embedNativePayload: embed }).bytes);
    const written = writtenCdxml(document, embed).xml;
    return openChemDraftPayload(embed ? written : canonicalVisibleCdxml(written));
  };

  it.each(tools.flatMap(tool => [30, 90, 217].map(angle => [tool, angle] as const)))("%s turned by %s degrees: with its embedded data it is the identical object, and there is no conflict", (tool, angle) => {
    const graphic = straight(tool, { rotation: angle });
    for (const binary of [false, true]) {
      const reopened = opened(graphic, true, binary);
      expect(reopened.conflict).toBeUndefined();
      expect(graphicOf(reopened.document!, graphic.id)).toEqual(graphicOf(documentOf(graphic), graphic.id));
    }
  });

  it.each(tools.flatMap(tool => [30, 90, 217].map(angle => [tool, angle] as const)))("%s turned by %s degrees: without it the ends lie where the page shows them", (tool, angle) => {
    const graphic = straight(tool, { rotation: angle });
    const document = documentOf(graphic), place = svgPlace(document, graphic.id);
    for (const binary of [false, true]) {
      const reopened = opened(graphic, false, binary);
      expect(reopened.document, JSON.stringify(reopened.warnings)).toBeDefined();
      const objects = reopened.document!.pages[0].objects.filter((object): object is GraphicObject => object.type === "graphic");
      const [shape, reference] = objects;
      expect(shape.rotation).toBe(0);
      // A line with no ends of its own (a CDX line whose box is left-top then right-bottom) is its box's diagonal.
      const ends = [shape.data.lineStart ?? { x: shape.x, y: shape.y }, shape.data.lineEnd ?? { x: shape.x + shape.width, y: shape.y + shape.height }];
      const want = [place(graphic.data.lineStart!), place(graphic.data.lineEnd!)];
      // The reopened file sits at the page offset it was written with: measure it from the reference line.
      const offset = { x: reference.data.lineStart!.x - referenceLine.data.lineStart!.x, y: reference.data.lineStart!.y - referenceLine.data.lineStart!.y };
      ends.forEach((end, k) => near(end, want[k], offset, `${tool} end ${k} (${binary ? "CDX" : "CDXML"})`));
    }
  });
});

// ---- ovals -----------------------------------------------------------------------------------------------------
/** Sample the written oval from its centre and axis points and check each sample lies on the drawn outline. */
function expectOvalOnPage(written: Written, document: ChemDraftDocument, id: string, tolerance = 0.1) {
  const centre = point2(written.shape.Center3D), major = point2(written.shape.MajorAxisEnd3D), minor = point2(written.shape.MinorAxisEnd3D);
  const offset = offsetOf(written, document), outline = svgOutline(document, id);
  for (let k = 0; k < 72; k += 1) {
    const t = k * Math.PI / 36;
    const sample = { x: centre.x + Math.cos(t) * (major.x - centre.x) + Math.sin(t) * (minor.x - centre.x),
      y: centre.y + Math.cos(t) * (major.y - centre.y) + Math.sin(t) * (minor.y - centre.y) };
    const distance = distanceToPolyline({ x: sample.x - offset.x, y: sample.y - offset.y }, outline);
    expect(distance, `the written oval at ${k * 5} degrees of its parameter lies ${distance.toFixed(3)} px off the drawn oval`).toBeLessThan(tolerance);
  }
}
const oval = (overrides: Partial<GraphicObject> = {}, style: Partial<GraphicObject["style"]> = {}): GraphicObject => {
  const made = appObject("ellipse", "oval_t");
  return { ...made, ...overrides, style: { ...made.style, ...style } };
};

describe("a turned oval is written with its centre and its axis points as drawn", () => {
  it.each(angles)("turned by %s degrees", angle => {
    const document = documentOf(oval({ rotation: angle }));
    for (const written of allWrites(document)) {
      expectOvalOnPage(written, document, "oval_t");
      expect(written.warnings.filter(w => w.sourceObjectId === "oval_t" && /rotation|tilt/.test(w.code))).toEqual([]);
    }
  });

  it("holds after a flip and a select-all turn made by the app's own functions", () => {
    const base = documentOf(oval());
    const centre = { x: 300, y: 260 };
    for (const document of [rotateDocumentObjectsAroundPoint(base, ["oval_t"], centre, 90), rotateDocumentObjectsAroundPoint(base, ["oval_t"], centre, 217),
      flipDocumentObjectsAroundPoint(rotateDocumentObjectsAroundPoint(base, ["oval_t"], centre, 37), ["oval_t"], centre, "horizontal"),
      rotateDocumentObject(base, "oval_t", 30)]) {
      for (const written of allWrites(document)) expectOvalOnPage(written, document, "oval_t");
    }
  });

  it("holds for a tilt, which is written as the oval the tilt makes, with a plain warning", () => {
    const document = documentOf(oval({ rotation: 30 }, { tiltXDegrees: 40, tiltYDegrees: 20, strokeWidth: 0.1 }));
    for (const written of allWrites(document)) {
      expectOvalOnPage(written, document, "oval_t");
      const tilt = written.warnings.filter(w => w.code === "cdxml.graphic_tilt_not_drawn_tilted");
      expect(tilt.map(w => w.sourceObjectId)).toEqual(["oval_t"]);
      expect(tilt[0].message).toContain("cannot tilt line width");
    }
  });

  it("keeps the style attributes of a filled oval", () => {
    const plain = writtenCdxml(documentOf(oval({}, { fillColor: "#336699" }))).shape, turned = writtenCdxml(documentOf(oval({ rotation: 217 }, { fillColor: "#336699" }))).shape;
    expect(turned.OvalType).toBe(plain.OvalType);
    expect(turned.color).toBe(plain.color);
  });
});

describe("reopening a turned oval", () => {
  const turned = oval({ rotation: 217 });
  const document = documentOf(turned);

  it("with its embedded data gives the identical object, with its rotation as a value, and no conflict", () => {
    const fromXml = openChemDraftPayload(writtenCdxml(document, true).xml);
    const fromCdx = importCdx(exportDocumentToCdx(document, { embedNativePayload: true }).bytes);
    for (const opened of [fromXml, fromCdx]) {
      expect(opened.conflict).toBeUndefined();
      expect(graphicOf(opened.document!, "oval_t")).toEqual(graphicOf(document, "oval_t"));
    }
  });

  it("without its embedded data keeps the version 1.2.5 axis-frame import rule", () => {
    const written = writtenCdxml(document);
    for (const opened of [openChemDraftPayload(canonicalVisibleCdxml(written.xml)), importCdx(exportDocumentToCdx(document, { embedNativePayload: false }).bytes)]) {
      const reopened = opened.document!.pages[0].objects.find((object): object is GraphicObject => object.type === "graphic" && object.graphicKind === "ellipse")!;
      expect(reopened.rotation).toBe(0);
      expect(reopened.width).toBeGreaterThan(0);
      expect(reopened.height).toBeGreaterThan(0);
    }
  });
});

describe("an oval from a file", () => {
  const source = (axes: string) => `<CDXML><page id="p1"><graphic id="7" GraphicType="Oval" BoundingBox="150 100 190 120" ${axes}/></page></CDXML>`;
  const turnedAxes = 'Center3D="170 110 0" MajorAxisEnd3D="187.32 120 0" MinorAxisEnd3D="165 118.66 0"';
  const ovalOf = (opened: { document?: ChemDraftDocument }) => opened.document!.pages[0].objects.find((object): object is GraphicObject => object.type === "graphic")!;

  it("is read as version 1.2.5 read it and written back with its exact source geometry when left alone", () => {
    const opened = openChemDraftPayload(source(turnedAxes));
    const graphic = ovalOf(opened);
    expect(graphic.width).toBeCloseTo(2 * 17.32 * 4 / 3, 2);
    expect(graphic.height).toBeCloseTo(2 * 10 * 4 / 3, 2);
    expect(graphic.rotation).toBe(0);
    const written = tagsOf(writtenCdxml(opened.document!).xml)[0];
    expect(written).toMatchObject({ Center3D: "170 110 0", MajorAxisEnd3D: "187.32 120 0", MinorAxisEnd3D: "165 118.66 0", BoundingBox: "150 100 190 120" });
    const embedded = openChemDraftPayload(writtenCdxml(opened.document!, true).xml).document!;
    expect(tagsOf(writtenCdxml(embedded).xml)[0]).toMatchObject({ Center3D: "170 110 0", MajorAxisEnd3D: "187.32 120 0", MinorAxisEnd3D: "165 118.66 0", BoundingBox: "150 100 190 120" });
  });

  it("is written as drawn after the app turns it by 60 degrees", () => {
    const opened = openChemDraftPayload(source(turnedAxes)).document!;
    const graphic = ovalOf({ document: opened });
    const turned = rotateDocumentObject(opened, graphic.id, 60);
    const document = applyPatches(turned, [{ op: "addObject", pageId: turned.pages[0].id, object: referenceLine }]);
    const written = writtenCdxml(document);
    expectOvalOnPage(written, document, graphic.id);
  });

  it("with axes along the page is read as before", () => {
    const opened = openChemDraftPayload(source('Center3D="170 110 0" MajorAxisEnd3D="190 110 0" MinorAxisEnd3D="170 120 0"'));
    expect(ovalOf(opened)).toMatchObject({ rotation: 0 });
  });
});

// ---- rectangles ------------------------------------------------------------------------------------------------
const rect = (overrides: Partial<GraphicObject> = {}, style: Partial<GraphicObject["style"]> = {}): GraphicObject => {
  const made = appObject("rect", "rect_t");
  return { ...made, ...overrides, style: { ...made.style, ...style } };
};

describe("a turned rectangle", () => {
  it.each([90, 180, 270])("turned by %s degrees is written as the rectangle the page shows", angle => {
    const graphic = rect({ rotation: angle });
    const document = documentOf(graphic);
    const outline = svgOutline(document, "rect_t");
    for (const written of allWrites(document)) {
      const offset = offsetOf(written, document), corners = box(written.shape.BoundingBox);
      const xs = outline.map(p => p.x), ys = outline.map(p => p.y);
      near({ x: Math.min(corners.x1, corners.x2), y: Math.min(corners.y1, corners.y2) }, { x: Math.min(...xs), y: Math.min(...ys) }, offset, "box corner");
      near({ x: Math.max(corners.x1, corners.x2), y: Math.max(corners.y1, corners.y2) }, { x: Math.max(...xs), y: Math.max(...ys) }, offset, "box corner");
      const centre = point2(written.shape.Center3D), major = point2(written.shape.MajorAxisEnd3D), minor = point2(written.shape.MinorAxisEnd3D);
      // The axis points agree with the box: half its width to the right of the centre, half its height below.
      expect(major.x - centre.x).toBeCloseTo((Math.max(...xs) - Math.min(...xs)) / 2, 1);
      expect(minor.y - centre.y).toBeCloseTo((Math.max(...ys) - Math.min(...ys)) / 2, 1);
      expect(written.warnings.filter(w => w.sourceObjectId === "rect_t" && /rotation|tilt/.test(w.code))).toEqual([]);
    }
  });

  it.each([30, 217])("turned by %s degrees, which the format cannot hold, keeps the present output and says so", angle => {
    const plain = allWrites(documentOf(rect()));
    const document = documentOf(rect({ rotation: angle }));
    allWrites(document).forEach((written, k) => {
      expect({ ...written.shape, id: "" }).toEqual({ ...plain[k].shape, id: "" });
      const warning = written.warnings.find(w => w.code === "cdxml.rect_rotation_payload_only");
      expect(warning?.sourceObjectId).toBe("rect_t");
      expect(warning?.message).toContain(`${angle} degree`);
      expect(warning?.message).toContain("rectangle");
    });
  });

  it("with a tilt that makes it a parallelogram keeps the present output and the present warning", () => {
    const document = documentOf(rect({}, { tiltXDegrees: 20, tiltYDegrees: -10 }));
    for (const written of allWrites(document)) {
      expect(written.warnings.map(w => w.code)).toContain("cdxml.graphic_tilt_payload_only");
    }
  });

  it("reopens with its embedded data as the identical object, and without it as the box the page shows", () => {
    const document = documentOf(rect({ rotation: 217 }));
    for (const opened of [openChemDraftPayload(writtenCdxml(document, true).xml), importCdx(exportDocumentToCdx(document, { embedNativePayload: true }).bytes)]) {
      expect(opened.conflict).toBeUndefined();
      expect(graphicOf(opened.document!, "rect_t")).toEqual(graphicOf(document, "rect_t"));
    }
    const ninety = documentOf(rect({ rotation: 90 }));
    const fromEmbedded = openChemDraftPayload(writtenCdxml(ninety, true).xml);
    expect(fromEmbedded.conflict).toBeUndefined();
    expect(graphicOf(fromEmbedded.document!, "rect_t")).toEqual(graphicOf(ninety, "rect_t"));
    const bare = openChemDraftPayload(canonicalVisibleCdxml(writtenCdxml(ninety, true).xml)).document!;
    const reopened = bare.pages[0].objects.find((object): object is GraphicObject => object.type === "graphic" && object.graphicKind === "rect")!;
    expect(reopened.rotation).toBe(0);
    expect(reopened.width).toBeCloseTo(40, 1);
    expect(reopened.height).toBeCloseTo(72, 1);
  });
});

// ---- lines and arcs --------------------------------------------------------------------------------------------
describe("a turned arc without heads", () => {
  // A Graphic Arc is an ellipse's box and a sweep: it holds no start angle, so no turn of it can be written as
  // drawn. It keeps the present output and the present warning, and the turn stays in the native document.
  const arc = (tool: string, overrides: Partial<GraphicObject> = {}) => ({ ...appObject(tool, `${tool}_t`), ...overrides });
  it.each([["arc90", 30], ["arc90", 217], ["arc180", 90], ["arc180", 180]])("%s turned by %s degrees is written unturned, with a warning", (tool, angle) => {
    const plain = allWrites(documentOf(arc(tool)));
    allWrites(documentOf(arc(tool, { rotation: angle }))).forEach((written, k) => {
      expect(written.warnings.filter(w => w.code === "cdxml.arc_rotation_payload_only").map(w => w.sourceObjectId)).toEqual([`${tool}_t`]);
      expect({ ...written.shape, id: "" }).toEqual({ ...plain[k].shape, id: "" });
    });
  });
});

// ---- reaction schemes ------------------------------------------------------------------------------------------
describe("a turned reaction scheme", () => {
  const fragment = (id: string, x: number, y: number) => `<fragment id="${id}"><n id="${id}1" p="${x} ${y}" Element="6"/><n id="${id}2" p="${x + 15} ${y}" Element="8"/><b id="${id}3" B="${id}1" E="${id}2" Order="1"/></fragment>`;
  const scheme = `<CDXML><page id="1"><scheme id="900"><step id="901" ReactionStepReactants="10" ReactionStepProducts="30" ReactionStepArrows="50"/></scheme>
    ${fragment("10", 10, 60)}${fragment("30", 190, 60)}<arrow id="50" Tail3D="60 60 0" Head3D="160 60 0" ArrowheadHead="Full" ArrowheadType="Solid"/></page></CDXML>`;
  const steps = (document: ChemDraftDocument) => document.pages[0].objects.filter(object => object.type === "reaction").map(reaction => (reaction as { components: { role: string; objectId: string }[] }).components
    .map(component => component.role + ":" + (document.pages[0].objects.find(object => object.id === component.objectId)?.compatibility?.originalId ?? "?")));

  it.each([90, 217])("keeps its arrow, its reactants and its products after a select-all turn of %s degrees", degrees => {
    const opened = openChemDraftPayload(scheme).document!;
    const ids = opened.pages[0].objects.map(object => object.id);
    const turned = rotateDocumentObjectsAroundPoint(opened, ids, { x: 120, y: 90 }, degrees);
    const before = steps(opened);
    expect(before).toEqual([["reactant:10", "product:30"]]);
    const arrowBefore = turned.pages[0].objects.find(object => object.type === "graphic")! as GraphicObject;
    expect(arrowBefore.rotation).toBeCloseTo(degrees, 6);
    for (const reopened of [
      openChemDraftPayload(exportDocumentToCdxml(turned, { embedNativePayload: false }).contents).document!,
      openChemDraftPayload(exportDocumentToCdxml(turned, { embedNativePayload: true }).contents).document!,
      importCdx(exportDocumentToCdx(turned, { embedNativePayload: false }).bytes).document!
    ]) {
      expect(steps(reopened)).toEqual(before);
      const reaction = reopened.pages[0].objects.find(object => object.type === "reaction") as { arrowObjectIds: string[] };
      expect(reaction.arrowObjectIds).toHaveLength(1);
    }
    // The arrow is written pointing where the page shows it: after a quarter turn it is vertical.
    if (degrees === 90) {
      const { start, end } = endsOf(tagsOf(writtenCdxml(turned).xml).find(tag => tag.Tail3D !== undefined)!);
      expect(Math.abs(end.x - start.x)).toBeLessThan(0.1);
      expect(Math.abs(end.y - start.y)).toBeGreaterThan(90);
    }
  });
});

// ---- limits ----------------------------------------------------------------------------------------------------
describe("a turned shape and the limits", () => {
  it("is not changed for an untouched shape: nothing turns, nothing is rewritten", () => {
    for (const graphic of [straight("reactionArrow"), straight("line"), oval(), rect()]) {
      const xml = writtenCdxml(documentOf(graphic)).xml;
      const again = writtenCdxml(documentOf({ ...graphic, rotation: 360 })).xml;
      expect(again).toBe(xml);
      expect(writtenCdxml(documentOf({ ...graphic, style: { ...graphic.style, tiltXDegrees: 0.0004 } })).xml).toBe(xml);
    }
  });

  it.each([
    ["a rotation of 1e308", { rotation: 1e308 }, {}],
    ["a tilt of -1e308 with a turn", { rotation: 30 }, { tiltXDegrees: -1e308 }]
  ])("writes only finite numbers for %s", (_name, overrides, style) => {
    for (const graphic of [straight("reactionArrow", overrides, style), straight("line", overrides, style), oval(overrides, style), rect(overrides, style)]) {
      for (const written of allWrites(documentOf(graphic))) {
        expect(written.xml).not.toMatch(/NaN|Infinity/);
      }
    }
  });

  it("is not slow to save", () => {
    const many = (rotation: number) => documentOf(...Array.from({ length: 1500 }, (_, k) =>
      ({ ...straight(k % 2 ? "reactionArrow" : "line", { rotation }), id: `many_${k}` })));
    const median = (run: () => void) => {
      const times: number[] = [];
      for (let k = 0; k < 5; k += 1) { const t = performance.now(); run(); times.push(performance.now() - t); }
      return times.sort((a, b) => a - b)[2];
    };
    const turned = many(30), plain = many(0);
    exportDocumentToCdxml(plain, { embedNativePayload: false });
    const slow = median(() => exportDocumentToCdxml(turned, { embedNativePayload: false }));
    const base = median(() => exportDocumentToCdxml(plain, { embedNativePayload: false }));
    expect(slow, `turned ${slow.toFixed(1)} ms, unturned ${base.toFixed(1)} ms`).toBeLessThan(Math.max(3 * base, base + 50));
  });
});

describe("a turned reaction arrow object of an unknown kind", () => {
  it("is written with its ends where the page shows them", () => {
    const arrow = { id: "legacy_1", type: "reaction-arrow" as const, x: 150, y: 188, width: 100, height: 24, rotation: 217, style: stroke, arrowKind: "unknown" as const,
      start: { kind: "point" as const, point: { x: 150, y: 200 } }, end: { kind: "point" as const, point: { x: 250, y: 200 } }, labels: [] };
    const empty = createEmptyDocument();
    const document = applyPatches(empty, [arrow, referenceLine].map(object => ({ op: "addObject" as const, pageId: empty.pages[0].id, object })));
    const tag = svgTags(document, "legacy_1")[0] ?? "";
    // The SVG draws the arrow inside a group that carries the turn; read that group's transform instead when the arrow has no tag of its own.
    const group = /<g\b[^>]*data-object-id="legacy_1"[^>]*>/.exec(exportDocumentToSvg(document).contents)?.[0] ?? tag;
    const matrix = parseTransform(attributeOf(group, "transform"));
    for (const written of [writtenCdxml(document), writtenCdx(document)]) {
      const { start, end } = endsOf(written.shape), offset = offsetOf(written, document);
      near(start, apply(matrix, { x: 150, y: 200 }), offset, "start");
      near(end, apply(matrix, { x: 250, y: 200 }), offset, "end");
    }
  });
});


describe("turned shape export review regressions", () => {
  it("reads a foreign line's preserved reversed box as its original diagonal, without a producer-specific corner rule", () => {
    const source = '<CDXML><page id="p1"><graphic id="7" GraphicType="Line" BoundingBox="135 90 75 150" Start="75 90" End="135 150"/></page></CDXML>';
    const opened = openChemDraftPayload(source).document!;
    const bytes = exportDocumentToCdx(opened, { embedNativePayload: false }).bytes;
    const reopened = importCdx(bytes).document!;
    const graphic = reopened.pages[0].objects.find((object): object is GraphicObject => object.type === "graphic")!;
    const start = graphic.data.lineStart ?? { x: graphic.x, y: graphic.y };
    const end = graphic.data.lineEnd ?? { x: graphic.x + graphic.width, y: graphic.y + graphic.height };
    expect(start).toMatchObject({ x: 100, y: 120 });
    expect(end).toMatchObject({ x: 180, y: 200 });
  });

  it("writes a native reaction arrow's rotation before its tilt, at the points the renderer draws", () => {
    const arrow: ArrowObject = {
      id: "native_arrow", type: "reaction-arrow", x: 140, y: 188, width: 120, height: 24, rotation: 90,
      style: { ...stroke, tiltXDegrees: 120 }, arrowKind: "forward",
      start: { kind: "point", point: { x: 140, y: 200 } }, end: { kind: "point", point: { x: 260, y: 200 } }, labels: []
    };
    const empty = createEmptyDocument();
    const document = applyPatches(empty, [arrow, referenceLine].map(object => ({ op: "addObject" as const, pageId: empty.pages[0].id, object })));
    const svg = exportDocumentToSvg(document).contents;
    const shaft = /<line\b[^>]*data-arrow-kind="forward"[^>]*>/.exec(svg)![0];
    const head = /<polygon\b[^>]*data-arrow-kind="forward"[^>]*>/.exec(svg)![0];
    const rendererStart = { x: Number(attributeOf(shaft, "x1")), y: Number(attributeOf(shaft, "y1")) };
    const [headX, headY] = numbersOf(attributeOf(head, "points")!);
    const rendererEnd = { x: headX, y: headY };
    near(rendererStart, { x: 200, y: 230 }, { x: 0, y: 0 }, "renderer start");
    near(rendererEnd, { x: 200, y: 170 }, { x: 0, y: 0 }, "renderer head");
    for (const written of [writtenCdxml(document), writtenCdx(document)]) {
      const { start, end } = endsOf(written.shape), offset = offsetOf(written, document);
      near(start, rendererStart, offset, "written native arrow start");
      near(end, rendererEnd, offset, "written native arrow end");
    }
  });

  it("writes a flipped line with tight fixed geometry in CDXML and CDX", () => {
    const graphic = straight("line");
    graphic.y = 175;
    graphic.height = 50;
    graphic.data.lineStart = { x: 150, y: 175 };
    graphic.data.lineEnd = { x: 250, y: 225 };
    const flipped = flipDocumentObjectsAroundPoint(documentOf(graphic), [graphic.id], { x: 200, y: 200 }, "horizontal");
    for (const written of [writtenCdxml(flipped), writtenCdx(flipped)]) {
      expect(written.shape.BoundingBox).toBe("112.5 131.25 187.5 168.75");
      const { start, end } = endsOf(written.shape);
      expect(start).toMatchObject({ x: 250, y: 175 });
      expect(end).toMatchObject({ x: 150, y: 225 });
    }
  });

  it.each([30, 90])("writes an imported wavy line without endpoints as before at %s degrees, with one warning", angle => {
    const opened = openChemDraftPayload('<CDXML><page id="p1"><graphic id="wave" GraphicType="Line" LineType="Wavy" BoundingBox="90 110 210 140"/></page></CDXML>').document!;
    const id = opened.pages[0].objects[0].id;
    const turned = rotateDocumentObject(opened, id, angle);
    const written = writtenCdxml(turned);
    expect(written.shape).toMatchObject({ BoundingBox: "90 110 210 140", Start: "90 110", End: "210 140" });
    const warnings = written.warnings.filter(warning => warning.sourceObjectId === id && warning.code === "cdxml.graphic_transform_not_written");
    expect(warnings).toHaveLength(1);
  });

  it("reports one plain warning for a rectangle whose turn and tilt cannot both be held", () => {
    const graphic = rect({ rotation: 25 }, { tiltXDegrees: 20 });
    for (const written of allWrites(documentOf(graphic))) {
      const warnings = written.warnings.filter(warning => warning.sourceObjectId === graphic.id && /rotation|tilt/.test(warning.code));
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).not.toContain("native document");
      expect(warnings[0].message).not.toContain("native payload");
    }
  });

  it("does not warn about a whole-turn arc", () => {
    const graphic = { ...appObject("arc90", "arc90_t"), rotation: 360 };
    for (const written of allWrites(documentOf(graphic))) {
      expect(written.warnings.filter(warning => warning.sourceObjectId === graphic.id && warning.code === "cdxml.arc_rotation_payload_only")).toEqual([]);
    }
  });

  it("keeps the old fixed oval geometry when rounded axes are not perpendicular", () => {
    const graphic = oval({ x: 100, y: 100, width: 54, height: 72, rotation: 30 }, { tiltXDegrees: 89.9, tiltYDegrees: 89.9 });
    const written = writtenCdxml(documentOf(graphic));
    expect(written.shape).toMatchObject({
      BoundingBox: "75 75 115.5 129", Center3D: "95.25 102 0",
      MajorAxisEnd3D: "115.5 102 0", MinorAxisEnd3D: "95.25 129 0"
    });
    expect(written.warnings.filter(warning => warning.sourceObjectId === graphic.id && /rotation|tilt|transform/.test(warning.code))).toHaveLength(1);
  });

  it("keeps finite old fixed oval geometry at an extreme size", () => {
    const graphic = oval({ x: 100, y: 100, width: 1e155, height: 72, rotation: 30 }, { tiltXDegrees: 40, tiltYDegrees: 20 });
    for (const written of allWrites(documentOf(graphic))) expect(written.xml).not.toMatch(/NaN|Infinity/);
    expect(writtenCdxml(documentOf(graphic)).shape).toMatchObject({
      BoundingBox: "75 75 7.5e+154 129", Center3D: "3.75e+154 102 0",
      MajorAxisEnd3D: "7.5e+154 102 0", MinorAxisEnd3D: "3.75e+154 129 0"
    });
  });
});
