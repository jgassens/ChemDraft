import { describe, expect, it } from "vitest";
import { applyPatches, createEmptyDocument, readSerializedDocument, serializeDocument, type ChemDraftDocument, type DocumentObject, type GraphicObject, type TextObject } from "@chemdraft/chem-core";
import { translateGraphicObjectData } from "../../document-workflow-core/src/pageGrowth";
import { XMLParser } from "fast-xml-parser";
import { cdxElementFromOrderedTree, cdxElementToCdxml, CDX_NATIVE_ENVELOPE_ATTRIBUTE, hex, readCdx, writeCdx, type CdxElement, type CdxWarning } from "./cdxBinary";
import { formatCurvePoints3D, parseCurvePoints3D, type CurvePoint3D } from "./curvePoints3D";
import { ChemDraftObjectTags, exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload, visibleHashForCdxml } from "./index";
import { sha256Hex } from "./sha256";

const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: "", parseAttributeValue: false, trimValues: false });
const tree = (xml: string) => cdxElementFromOrderedTree(parser.parse(xml));
const elements = (node: CdxElement, name: string): CdxElement[] =>
  [...(node.name === name ? [node] : []), ...node.kids.flatMap(child => elements(child, name))];
const ascii = (text: string) => `|x|${hex(new TextEncoder().encode(text))}`;

/** A binary block by hand, so the package's writer is not checked against itself. */
function block(points: readonly CurvePoint3D[], little = true): string {
  const bytes = new Uint8Array(2 + 12 * points.length), view = new DataView(bytes.buffer);
  view.setUint16(0, points.length, little);
  points.flat().forEach((value, k) => view.setInt32(2 + 4 * k, Math.round(value * 65536), little));
  return `|x|${hex(bytes)}`;
}

// Fractions of 1/65536 pt, a negative, a tiny and a huge depth.
const inside: CurvePoint3D[] = [
  [100.5, 200.25, 12.75], [120 + 1 / 65536, 180, -340.5], [150, 170.123046875, 1 / 65536], [180, 210, 32767.5]
];
const outside: CurvePoint3D[] = inside.map(([x, y, z]) => [x - 300, y - 250, z]);
const flat = (points: readonly CurvePoint3D[]) => points.map(([x, y]) => `${x} ${y}`).join(" ");
const curve = (points: readonly CurvePoint3D[], raw: string | undefined = block(points), extra = "") =>
  `<curve id="7" ArrowheadHead="Full" ArrowheadType="Solid" CurvePoints="${flat(points)}"${raw === undefined ? "" : ` CurvePoints3D="${raw}"`}${extra}/>`;
const wrap = (content: string, root = "", page = "") => `<CDXML${root}><page id="1" BoundingBox="0 0 540 720"${page}>${content}</page></CDXML>`;

/** CDX bytes with every `|x|` value written as those bytes, as a foreign file holds them. */
const cdxOf = (xml: string) => {
  const warnings: CdxWarning[] = [];
  const bytes = writeCdx(tree(xml), warnings);
  expect(warnings).toEqual([]);
  return bytes;
};
function requireDocument(opened: ReturnType<typeof importCdx>): ChemDraftDocument {
  expect(opened.conflict).toBeUndefined();
  expect(opened.document, JSON.stringify(opened.warnings)).toBeDefined();
  return opened.document!;
}
const openCdx = (xml: string) => requireDocument(importCdx(cdxOf(xml)));
const curveOf = (root: CdxElement) => elements(root, "curve")[0].attrs;
const toCdxml = (document: ChemDraftDocument, embedNativePayload = false) => {
  const { contents, warnings } = exportDocumentToCdxml(document, { embedNativePayload });
  return { contents, warnings, curve: curveOf(tree(contents)) };
};
const toCdx = (document: ChemDraftDocument, embedNativePayload = false) => {
  const { bytes, warnings } = exportDocumentToCdx(document, { embedNativePayload });
  return { bytes, warnings, curve: curveOf(readCdx(bytes)) };
};
const numbers = (text: string) => text.split(" ").map(Number);
const pointsOf = (value: string | undefined) => parseCurvePoints3D(value)!.points;
function expectOnCurve(attrs: Record<string, string>, source: readonly CurvePoint3D[]) {
  const points = pointsOf(attrs.CurvePoints3D), pairs = numbers(attrs.CurvePoints);
  expect(points).toHaveLength(source.length);
  expect(pairs).toHaveLength(2 * source.length);
  points.forEach(([x, y, z], k) => {
    expect(x).toBeCloseTo(pairs[2 * k], 4);
    expect(y).toBeCloseTo(pairs[2 * k + 1], 4);
    expect(z).toBe(source[k][2]);
  });
}
const codes = (warnings: readonly { code: string }[]) => warnings.map(({ code }) => code).filter(code => /3d_not_written|raw_property|unencodable/.test(code));
// The accepted notation for unnamed properties (attribXXXX) is not a named attribute.
const namedRaw = (contents: string) => [...contents.matchAll(/\s([\w:.-]+)="\|x\|/g)].map(match => match[1]).filter(name => !/^attrib[0-9a-f]{4}$/.test(name));
const graphicOf = (document: ChemDraftDocument) => document.pages[0].objects.find((object): object is GraphicObject => object.type === "graphic")!;
const update = (document: ChemDraftDocument, changes: Partial<GraphicObject>) =>
  applyPatches(document, [{ op: "updateObject", objectId: graphicOf(document).id, changes: changes as Partial<DocumentObject> }]);
function moved(document: ChemDraftDocument, dx: number, dy: number) {
  const graphic = graphicOf(document);
  return update(document, { x: graphic.x + dx, y: graphic.y + dy, data: translateGraphicObjectData(graphic.data, dx, dy) });
}
const savedDocument = (document: ChemDraftDocument) => readSerializedDocument(serializeDocument(document)).document;

describe("CurvePoints3D values", () => {
  it("reads both byte orders, hand-written ASCII bytes and text as the same points", () => {
    expect(parseCurvePoints3D(block(inside))).toEqual({ points: inside, block: true });
    expect(parseCurvePoints3D(block(inside, false))).toEqual({ points: inside, block: true });
    expect(parseCurvePoints3D(ascii(formatCurvePoints3D(inside)))).toEqual({ points: inside, block: false });
    expect(parseCurvePoints3D(formatCurvePoints3D(inside))).toEqual({ points: inside, block: false });
  });

  it.each(["", " ", "|x|", "|x|0", "|x|0000", "|x|0100", `${block(inside)}00`, `${block(inside)}0`, "1 2", "1 2 NaN", "0x1 2 3", ascii("1 2 NaN"), ascii("1 2")])(
    "refuses %j", value => expect(parseCurvePoints3D(value)).toBeUndefined());

  it("writes numbers as the binary block, within the fixed-point range and count limits", () => {
    const write = (value: string) => {
      const warnings: CdxWarning[] = [];
      const bytes = writeCdx({ name: "CDXML", attrs: {}, text: "", kids: [{ name: "curve", attrs: { id: "7", CurvePoints3D: value }, kids: [], text: "" }] }, warnings);
      return { value: curveOf(readCdx(bytes)).CurvePoints3D, warnings };
    };
    expect(write(formatCurvePoints3D(inside))).toEqual({ value: block(inside), warnings: [] });
    expect(write("-32768 0 32767.9999847412109375").value).toBe(block([[-32768, 0, 32767 + 65535 / 65536]]));
    expect(write("|x|0102")).toEqual({ value: "|x|0102", warnings: [] });
    const most = Array.from({ length: 65535 }, (_, k): CurvePoint3D => [k / 4, -k / 4, k % 9]);
    expect(write(formatCurvePoints3D(most)).value).toBe(block(most));
    for (const value of ["1 2", "1 2 x", "", "32768 0 0", "|x|0", formatCurvePoints3D([...most, [0, 0, 1]])]) {
      const result = write(value);
      expect(result.value).toBeUndefined();
      expect(codes(result.warnings)).toEqual(["cdx.unencodable_data"]);
      expect(result.warnings[0].message).toContain("CurvePoints3D");
    }
  });

  it("keeps the binary reader's raw form, which stored hashes cover", () => {
    expect(curveOf(readCdx(cdxOf(wrap(curve(inside))))).CurvePoints3D).toBe(block(inside));
  });
});

describe("CDX curve with CurvePoints3D", () => {
  it.each([false, true])("becomes numbers in CDXML (embedded=%s)", embedded => {
    const { contents, warnings, curve: attrs } = toCdxml(openCdx(wrap(curve(inside))), embedded);
    expect(numbers(attrs.CurvePoints3D)).toEqual(inside.flat());
    expect(numbers(attrs.CurvePoints)).toEqual(inside.flatMap(([x, y]) => [x, y]));
    expect(namedRaw(contents)).toEqual([]);
    expect(codes(warnings)).toEqual([]);
  });

  it.each([false, true])("keeps its bytes in an unmoved CDX save (embedded=%s)", embedded => {
    const saved = toCdx(openCdx(wrap(curve(inside))), embedded);
    expect(saved.curve.CurvePoints3D).toBe(block(inside));
    expect(codes(saved.warnings)).toEqual([]);
  });

  it("writes big-endian source bytes in the byte order of the new file", () => {
    const document = openCdx(wrap(curve(inside, block(inside, false))));
    expect(toCdx(document).curve.CurvePoints3D).toBe(block(inside));
    expect(numbers(toCdxml(document).curve.CurvePoints3D)).toEqual(inside.flat());
  });

  it("follows the page offset and stays put over repeated saves", () => {
    const first = openCdx(wrap(curve(outside)));
    for (const format of ["cdxml", "cdx"] as const) {
      let document = first, earlier: Record<string, string> | undefined;
      for (let pass = 0; pass < 3; pass++) {
        const saved = format === "cdx" ? toCdx(document) : toCdxml(document);
        expect(codes(saved.warnings)).toEqual([]);
        expectOnCurve(saved.curve, outside);
        expect(numbers(saved.curve.CurvePoints).every(value => value >= 0)).toBe(true);
        if (earlier) expect(saved.curve).toEqual(earlier);
        earlier = saved.curve;
        document = requireDocument("bytes" in saved ? importCdx(saved.bytes) : openChemDraftPayload(saved.contents));
      }
    }
  });

  it("repairs a CDX whose page offset was applied to CurvePoints only", () => {
    const root = readCdx(toCdx(openCdx(wrap(curve(outside)))).bytes);
    curveOf(root).CurvePoints3D = block(outside);
    const document = requireDocument(importCdx(writeCdx(root)));
    expectOnCurve(toCdx(document).curve, outside);
    expectOnCurve(toCdxml(document).curve, outside);
  });

  it("follows a moved curve", () => {
    const source = openCdx(wrap(curve(inside)));
    // A drag's own arithmetic, a moveObject patch, and a move off the page.
    const graphic = graphicOf(source);
    const patched = applyPatches(source, [{ op: "moveObject", objectId: graphic.id, x: graphic.x + 10, y: graphic.y - 20 }]);
    for (const [document, dx, dy] of [[moved(source, 13.37, -7.1), 13.37, -7.1], [patched, 10, -20], [moved(source, -900, 0), undefined, undefined]] as const) {
      for (const saved of [toCdxml(document), toCdx(document)]) {
        expect(codes(saved.warnings)).toEqual([]);
        expectOnCurve(saved.curve, inside);
        if (dx !== undefined) {
          expect(numbers(saved.curve.CurvePoints)[0]).toBeCloseTo(inside[0][0] + dx * 0.75, 4);
          expect(numbers(saved.curve.CurvePoints)[1]).toBeCloseTo(inside[0][1] + dy * 0.75, 4);
        }
      }
    }
  });

  it("keeps the source point list of a moved three-point curve", () => {
    const three = inside.slice(0, 3);
    const document = moved(openCdx(wrap(curve(three))), 20, 40);
    expectOnCurve(toCdxml(document).curve, three);
    expectOnCurve(toCdx(document).curve, three);
  });

  it.each(["handle moved", "handle moved by 0.001 px", "scaled", "point added"])("leaves the 3D points of a reshaped curve out (%s)", edit => {
    const source = openCdx(wrap(curve(inside)));
    const { data } = graphicOf(source), nodes = data.pathNodes!;
    const scale = (point: { x: number; y: number }) => ({ x: point.x * 1.5, y: point.y * 1.5 });
    const pathNodes = edit === "scaled" ? nodes.map(node => ({ point: scale(node.point),
      ...(node.inControl ? { inControl: scale(node.inControl) } : {}), ...(node.outControl ? { outControl: scale(node.outControl) } : {}) }))
      : edit === "point added" ? [...nodes, { point: { x: 300, y: 300 } }]
        : [{ ...nodes[0], outControl: edit === "handle moved" ? { x: 170, y: 250 }
          : { x: nodes[0].outControl!.x + 0.001, y: nodes[0].outControl!.y } }, ...nodes.slice(1)];
    const document = update(source, { data: { ...data, pathNodes } });
    for (const embedded of [false, true]) for (const saved of [toCdxml(document, embedded), toCdx(document, embedded)]) {
      expect(saved.curve.CurvePoints3D).toBeUndefined();
      expect(saved.curve.CurvePoints).toBeDefined();
      expect(codes(saved.warnings)).toEqual(["cdxml.curve_points_3d_not_written"]);
      expect(saved.warnings.find(({ code }) => code === "cdxml.curve_points_3d_not_written")).toMatchObject({
        sourceObjectId: graphicOf(source).id, message: expect.stringContaining("no longer match its edited shape") });
    }
  });

  it("writes a moved curve without CurvePoints3D with the usual four decimals", () => {
    const document = moved(openCdx(wrap(curve(inside, undefined).replace(/ CurvePoints3D="[^"]*"/, ""))), 10, 10);
    const { curve: attrs } = toCdxml(document);
    expect(attrs.CurvePoints3D).toBeUndefined();
    expect(attrs.CurvePoints).toBe("108 207.75 127.5 187.5 157.5 177.623 187.5 217.5");
  });

  it("moves both point lists by the same small amount", () => {
    const points = inside.map(([x, y, z]): CurvePoint3D => [x - 90.5, y, z]);
    const shifted = points.map(([x, y, z]): CurvePoint3D => [x + 0.0075, y, z]);
    const document = moved(openCdx(wrap(curve(points))), 0.01, 0);
    const { curve: attrs, warnings } = toCdxml(document);
    expect(codes(warnings)).toEqual([]);
    expect(attrs.CurvePoints.split(" ")[0]).toBe("10.0075");
    expect(attrs.CurvePoints3D.split(" ")[0]).toBe("10.0075");
    expectOnCurve(attrs, points);
    const cdx = toCdx(document);
    expect(codes(cdx.warnings)).toEqual([]);
    expect(cdx.curve.CurvePoints3D).toBe(block(shifted));
  });

  it("leaves out points that do not match the curve, with a warning", () => {
    const three = inside.slice(0, 3), skewed = inside.map(([x, y, z], k): CurvePoint3D => [x + k, y, z]);
    for (const other of [three, skewed]) {
      const source = openCdx(wrap(curve(inside, block(other))));
      for (const document of [source, moved(source, 10, 10)]) for (const embedded of [false, true]) {
        for (const saved of [toCdxml(document, embedded), toCdx(document, embedded)]) {
          expect(saved.curve.CurvePoints3D).toBeUndefined();
          expect(numbers(saved.curve.CurvePoints)).toHaveLength(2 * inside.length);
          expect(codes(saved.warnings)).toEqual(["cdxml.curve_points_3d_not_written"]);
        }
      }
      expect(toCdxml(source).warnings.find(({ code }) => code === "cdxml.curve_points_3d_not_written")!.message)
        .toMatch(/^CDXML export: the 3D points \(CurvePoints3D\) of curve \d+ do not match the curve and were left out;/);
    }
  });

  it("does not measure the page by stale points an earlier version left behind", () => {
    const pairs = 'CurvePoints="35 40 70 65 100 20 110 25"';
    const stale: CurvePoint3D[] = [[-100, 20, 1], [-85, 40, 2], [-50, 65, 3], [-20, 20, 4], [-10, 25, 5], [10, 40, 6]];
    const with3D = openCdx(wrap(`<curve id="7" ${pairs} CurvePoints3D="${block(stale)}"/>`));
    const without = openCdx(wrap(`<curve id="7" ${pairs}/>`));
    const page = (root: CdxElement) => elements(root, "page")[0].attrs;
    for (const root of [(document: ChemDraftDocument) => tree(toCdxml(document).contents), (document: ChemDraftDocument) => readCdx(toCdx(document).bytes)]) {
      expect(page(root(with3D))).toEqual(page(root(without)));
      expect(curveOf(root(with3D))).toEqual(curveOf(root(without)));
    }
    for (const saved of [toCdxml(with3D), toCdx(with3D)]) expect(codes(saved.warnings)).toEqual(["cdxml.curve_points_3d_not_written"]);
  });

  it("keeps the 3D points of a curve without CurvePoints, as bytes in CDX and as numbers in CDXML", () => {
    const document = openCdx(wrap(`<curve id="7" CurvePoints3D="${block(inside)}"/>`));
    expect(toCdx(document).curve.CurvePoints3D).toBe(block(inside));
    expect(numbers(toCdxml(document).curve.CurvePoints3D)).toEqual(inside.flat());
  });

  it("handles a curve ChemDraft cannot draw", () => {
    // Five points are no curve ChemDraft draws; the element is kept and written back.
    const five: CurvePoint3D[] = [...inside, [190, 220, 4]];
    const document = openCdx(wrap(curve(five)));
    expect(document.pages[0].objects[0].type).toBe("unknown-compatibility-object");
    expect(numbers(toCdxml(document).curve.CurvePoints3D)).toEqual(five.flat());
    expect(toCdx(document).curve.CurvePoints3D).toBe(block(five));
  });
});

describe("files of earlier versions", () => {
  it("writes numbers for a CDXML file that holds the raw text", () => {
    const document = requireDocument(openChemDraftPayload(wrap(curve(inside))));
    expect((graphicOf(document).compatibility!.unknown.cdxmlCurveAttributes as Record<string, string>).CurvePoints3D).toBe(block(inside));
    const saved = toCdxml(document);
    expect(namedRaw(saved.contents)).toEqual([]);
    expect(numbers(saved.curve.CurvePoints3D)).toEqual(inside.flat());
    expect(toCdx(document).curve.CurvePoints3D).toBe(block(inside));
    // The same attributes held in a saved native document.
    const native = requireDocument(openChemDraftPayload(serializeDocument(document)));
    expect(numbers(toCdxml(native).curve.CurvePoints3D)).toEqual(inside.flat());
  });

  it("reopens an embedded CDX save that kept the bytes unshifted", () => {
    const document = openCdx(wrap(curve(outside)));
    const visible = readCdx(toCdx(document, true).bytes);
    const envelope = JSON.parse(Buffer.from(visible.attrs[CDX_NATIVE_ENVELOPE_ATTRIBUTE].slice(3), "hex").toString("utf8"));
    delete visible.attrs[CDX_NATIVE_ENVELOPE_ATTRIBUTE];
    curveOf(visible).CurvePoints3D = block(outside);
    envelope.tags.find(([name]: [string, string]) => name === ChemDraftObjectTags.visibleCdxmlHash)[1] = visibleHashForCdxml(cdxElementToCdxml(visible));
    envelope.visibleBinaryHash = sha256Hex(writeCdx(visible));
    visible.attrs[CDX_NATIVE_ENVELOPE_ATTRIBUTE] = `|x|${Buffer.from(JSON.stringify(envelope)).toString("hex")}`;
    const opened = importCdx(writeCdx(visible));
    expect(opened).toMatchObject({ source: "native-payload", warnings: [] });
    expect(requireDocument(opened)).toEqual(savedDocument(document));
  });

  it("reopens an embedded CDXML save that holds the raw text", () => {
    const document = openCdx(wrap(curve(inside)));
    const { contents } = toCdxml(document, true);
    const stated = visibleHashForCdxml(contents);
    const earlier = contents.replace(/CurvePoints3D="[^"]*"/, `CurvePoints3D="${block(inside)}"`);
    expect(contents).toContain(stated);
    const opened = openChemDraftPayload(earlier.replace(stated, visibleHashForCdxml(earlier)));
    expect(opened).toMatchObject({ source: "native-payload", warnings: [] });
    expect(namedRaw(toCdxml(requireDocument(opened), true).contents)).toEqual([]);
  });

  it.each([["inside", inside], ["outside", outside]] as const)("reopens its own embedded saves without conflict (%s the page)", (_where, points) => {
    const document = openCdx(wrap(curve(points)));
    for (const edited of [document, moved(document, 5.3, 9.9)]) {
      for (const opened of [importCdx(toCdx(edited, true).bytes), openChemDraftPayload(toCdxml(edited, true).contents)]) {
        expect(opened).toMatchObject({ source: "native-payload", warnings: [] });
        expect(requireDocument(opened)).toEqual(savedDocument(edited));
      }
    }
  });

  it("carries numeric CDXML through CDX and back", () => {
    const text = formatCurvePoints3D(inside);
    const document = requireDocument(openChemDraftPayload(wrap(curve(inside, text))));
    expect(toCdxml(document).curve.CurvePoints3D).toBe(text);
    const cdx = toCdx(document);
    expect(cdx.curve.CurvePoints3D).toBe(block(inside));
    expect(toCdxml(requireDocument(importCdx(cdx.bytes))).curve.CurvePoints3D).toBe(text);
  });

  it("reads a CDX that holds the numbers as ASCII text", () => {
    const document = openCdx(wrap(curve(inside, ascii(formatCurvePoints3D(inside)))));
    expect(numbers(toCdxml(document).curve.CurvePoints3D)).toEqual(inside.flat());
    expect(toCdx(document).curve.CurvePoints3D).toBe(block(inside));
  });
});

describe("values that cannot be written as CDXML", () => {
  it.each([["wrong length", `${block(inside)}00`], ["no bytes", "|x|"], ["count 0", "|x|0000"], ["text bytes", ascii("1 2 NaN")],
    ["odd hex", "|x|0C0"], ["empty text", ""], ["NaN text", "1 2 NaN"]])("leaves broken CurvePoints3D out with a warning (%s)", (_name, value) => {
    const document = requireDocument(openChemDraftPayload(wrap(curve(inside, value))));
    for (const embedded of [false, true]) {
      const saved = toCdxml(document, embedded);
      expect(saved.curve.CurvePoints3D).toBeUndefined();
      expect(saved.curve.CurvePoints).toBe(flat(inside));
      expect(namedRaw(saved.contents)).toEqual([]);
      expect(codes(saved.warnings)).toEqual(["cdxml.curve_points_3d_not_written"]);
      expect(saved.warnings.find(({ code }) => code === "cdxml.curve_points_3d_not_written")!.message)
        .toBe(`CDXML export: the 3D points (CurvePoints3D) of curve ${saved.curve.id} cannot be read and were left out; the rest of it is written.`);
    }
    const cdx = toCdx(document);
    const bytes = /^\|x\|(..)*$/.test(value);
    expect(cdx.curve.CurvePoints3D).toBe(bytes ? value : undefined);
    expect(codes(cdx.warnings)).toEqual(bytes ? [] : ["cdxml.curve_points_3d_not_written"]);
  });

  it("leaves other named raw properties out of CDXML, once, and keeps them in CDX", () => {
    const graphic = (id: number) => `<graphic id="${id}" GraphicType="Orbital" OrbitalType="s" BoundingBox="20 30 80 90" ModificationDate="|x|E007" extent3D="|x|0102" attrib4a10="|x|010203"/>`;
    const document = openCdx(wrap([20, 21, 22, 23, 24, 25, 26].map(graphic).join(""), ' ModificationProgram="|x|41" WinPrintInfo="|x|0304" attrib4a12="|x|05"', ' CreationDate="|x|E107"'));
    for (const embedded of [false, true]) {
      const { contents, warnings } = exportDocumentToCdxml(document, { embedNativePayload: embedded });
      expect(namedRaw(contents)).toEqual([]);
      expect(elements(tree(contents), "graphic").map(({ attrs }) => attrs.attrib4a10)).toEqual(Array(7).fill("|x|010203"));
      expect(warnings.filter(({ code }) => code === "cdxml.raw_property_not_written")).toHaveLength(1);
      const { message } = warnings.find(({ code }) => code === "cdxml.raw_property_not_written")!;
      for (const name of ["ModificationDate", "extent3D", "WinPrintInfo", "CreationDate"]) expect(message).toContain(name);
      expect(message).toMatch(/of graphic \d+, graphic \d+, graphic \d+, graphic \d+, graphic \d+ and 4 more are known only as raw bytes/);
      if (embedded) expect(openChemDraftPayload(contents)).toMatchObject({ source: "native-payload", warnings: [] });
    }
    const { bytes, warnings } = exportDocumentToCdx(document);
    const root = readCdx(bytes);
    expect(codes(warnings)).toEqual([]);
    expect(root.attrs.WinPrintInfo).toBe("|x|0304");
    expect(elements(root, "page")[0].attrs.CreationDate).toBe("|x|E107");
    for (const { attrs } of elements(root, "graphic")) expect(attrs).toMatchObject({ ModificationDate: "|x|E007", extent3D: "|x|0102", attrib4a10: "|x|010203" });
  });

  it("keeps a String tag value that only looks like raw bytes", () => {
    const tag = (id: number, type: string, value: string) => `<objecttag id="${id}" Name="t${id}"${type && ` TagType="${type}"`} Value="${value}"/>`;
    const document = requireDocument(openChemDraftPayload(wrap(
      `<bioshape id="30" BioShapeType="Golgi" BoundingBox="20 30 80 90">${tag(31, "String", "|x|41")}${tag(32, "Unknown", "|x|42")}</bioshape>`)));
    const xml = exportDocumentToCdxml(document, { embedNativePayload: false });
    const tags = elements(tree(xml.contents), "objecttag").map(({ attrs }) => [attrs.Name, attrs.Value]);
    expect(tags).toEqual([["t31", "|x|41"], ["t32", undefined]]);
    expect(xml.warnings.find(({ code }) => code === "cdxml.raw_property_not_written")!.message).toMatch(/^CDXML export: Value of objecttag \d+ is known only/);
    const cdx = elements(readCdx(exportDocumentToCdx(document).bytes), "objecttag");
    expect(cdx.find(({ attrs }) => attrs.Name === "t32")!.attrs.Value).toBe("|x|42");
  });

  it("keeps text a user typed that starts with |x|", () => {
    const document = requireDocument(openChemDraftPayload(wrap('<t id="4" p="20 30"><s>|x|41</s></t>')));
    expect(elements(tree(exportDocumentToCdxml(document, { embedNativePayload: false }).contents), "s")[0].text).toBe("|x|41");
  });
});

describe("captions on a page that is written again", () => {
  const numberLike = ["3.00", "0001", "0xA0", "+5", "1e3"];
  const text = (id: string, value: string, y: number, spans: TextObject["spans"] = []): TextObject => ({
    type: "text", id, x: 30, y, width: 120, height: 22, rotation: 0, text: value, spans,
    style: { fontFamily: "Arial", fontSize: 12, color: "#000000" }
  });
  // The file's own text: a reader that converts numbers would hide a changed caption. Unstyled text has no <s>.
  const runs = (contents: string) => [...contents.matchAll(/<[ts]\b[^>]*>([^<]+)<\/[ts]>/g)].map(match => match[1]);

  it.each([
    ["a CDX curve with CurvePoints3D", curve(inside), 100],
    ["an offset and no curve", "", -50]
  ])("keep number-like text exactly (%s)", (_name, content, firstY) => {
    const page = content ? openCdx(wrap(content)) : createEmptyDocument({ title: "Captions" });
    const captions = [
      ...numberLike.map((value, k) => text(`number_${k}`, value, firstY + 30 * k)),
      text("styled", "yield 1.50 g", firstY + 150, [
        { text: "yield ", script: "normal", style: {} }, { text: "1.50", script: "normal", style: { fontWeight: 700 } }, { text: " g", script: "normal", style: {} }])
    ];
    const document = applyPatches(page, captions.map(object => ({ op: "addObject" as const, pageId: page.pages[0].id, object })));
    for (const embedded of [false, true]) {
      const { contents } = exportDocumentToCdxml(document, { embedNativePayload: embedded });
      expect(runs(contents)).toEqual([...numberLike, "yield ", "1.50", " g"]);
      // attrib4346 is the page offset.
      expect(contents.includes("attrib4346=")).toBe(content === "");
    }
    for (const opened of [openChemDraftPayload(exportDocumentToCdxml(document, { embedNativePayload: true }).contents),
      importCdx(exportDocumentToCdx(document, { embedNativePayload: true }).bytes)]) {
      expect(opened).toMatchObject({ source: "native-payload", warnings: [] });
      expect(requireDocument(opened)).toEqual(savedDocument(document));
    }
  });
});
