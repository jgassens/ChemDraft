import { describe, expect, it, vi } from "vitest";
import {
  jpegPictureSvg, readKeepableJpeg, type ChemDraftDocument, type DocumentObject, type GraphicObject, type UnknownCompatibilityObject
} from "@chemdraft/chem-core";
import { CDX_NATIVE_ENVELOPE_ATTRIBUTE, readCdx, writeCdx } from "./cdxBinary";
import { cdxmlToCssPx } from "./coordinates";
import {
  exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload, type ChemDraftOpenResult, type CompatibilityConversionWarning
} from "./index";

// "Release" below is release/1.2.5 before embedded pictures were shown: with `readEmbeddedPicture`
// switched off, the importer takes exactly the path it took then (every embedded object becomes an
// unknown compatibility object with release's one warning), so the same input can be imported both ways.
const release = vi.hoisted(() => ({ on: false }));
vi.mock("./embeddedPictures", async (importOriginal) => {
  const original = await importOriginal<typeof import("./embeddedPictures")>();
  return { ...original, readEmbeddedPicture: (attributes: Readonly<Record<string, string>>) => release.on ? undefined : original.readEmbeddedPicture(attributes) };
});

function asRelease<T>(run: () => T): T {
  release.on = true;
  try {
    return run();
  } finally {
    release.on = false;
  }
}

/** The 2 x 1 PNG of index.test.ts. */
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEklEQVR4nGP8z8Dwn4GBgYEBAA8GAgGDGUQvAAAAAElFTkSuQmCC";
const PNG = Uint8Array.from(Buffer.from(PNG_BASE64, "base64"));

const hex = (bytes: Uint8Array | readonly number[]) => Buffer.from(bytes as Uint8Array).toString("hex").toUpperCase();
const segment = (marker: number, payload: readonly number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
const ascii = (text: string) => Array.from(text, character => character.charCodeAt(0));
const JFIF = segment(0xe0, [...ascii("JFIF\0"), 1, 1, 0, 0, 0x48, 0, 0x48, 0, 0]);
const DQT = segment(0xdb, [0x00, ...Array.from({ length: 64 }, () => 1)]);
const SOF0 = segment(0xc0, [8, 0, 2, 0, 3, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
const DHT = segment(0xc4, [0x00, 0, 1, ...Array.from({ length: 14 }, () => 0), 0]);
const SOS = segment(0xda, [3, 1, 0, 2, 0, 3, 0, 0, 0x3f, 0]);
const SCAN = [0x12, 0x34, 0x56, 0x78];
const EOI = [0xff, 0xd9];
/** Exif APP1 holding only an orientation tag (little-endian TIFF). */
function exif(orientation: number): number[] {
  return segment(0xe1, [...ascii("Exif\0\0"), 0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0]);
}
/** A structurally complete 3 x 2 baseline JPEG (nothing here decodes it). */
function jpeg(...extra: number[][]): Uint8Array {
  return Uint8Array.from([0xff, 0xd8, ...JFIF, ...extra.flat(), ...DQT, ...SOF0, ...DHT, ...SOS, ...SCAN, ...EOI]);
}
const JPEG = jpeg();

function requireDocument(result: ChemDraftOpenResult): ChemDraftDocument {
  expect(result.document, JSON.stringify(result.warnings)).toBeDefined();
  return result.document!;
}

function cdxml(...objects: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8" ?>\n<CDXML><page id="1" BoundingBox="0 0 612 792">${objects.join("")}</page></CDXML>`;
}

function embedded(id: string, attributes: string, children = ""): string {
  return `<embeddedobject id="${id}" ${attributes}>${children}</embeddedobject>`;
}

const bySourceId = (document: ChemDraftDocument, id: string): DocumentObject => {
  const found = document.pages.flatMap(page => page.objects).find(object => object.compatibility?.originalId === id);
  expect(found, `object for source id ${id}`).toBeDefined();
  return found!;
};

function pictureOf(document: ChemDraftDocument, id: string): GraphicObject {
  const object = bySourceId(document, id);
  expect(object.type === "graphic" && object.graphicKind, `object ${id} is a picture`).toBe("image");
  return object as GraphicObject;
}

function placeholderOf(document: ChemDraftDocument, id: string): UnknownCompatibilityObject {
  const object = bySourceId(document, id);
  expect(object.type, `object ${id} is a placeholder box`).toBe("unknown-compatibility-object");
  return object as UnknownCompatibilityObject;
}

const frameOf = (object: DocumentObject) => ({ x: object.x, y: object.y, width: object.width, height: object.height });
const frame = (left: number, top: number, right: number, bottom: number) =>
  ({ x: cdxmlToCssPx(left), y: cdxmlToCssPx(top), width: cdxmlToCssPx(right - left), height: cdxmlToCssPx(bottom - top) });
const codes = (warnings: readonly CompatibilityConversionWarning[]) => warnings.map(warning => warning.code);

describe("PNG and JPEG embedded objects are shown as pictures (scope 1)", () => {
  it("shows a CDXML embedded PNG at its BoundingBox, keeping its source element as release keeps it", () => {
    const source = cdxml(embedded("40", `BoundingBox="100 120 160 150" Z="3" PNG="${hex(PNG)}" EnhancedMetafile="0102"`,
      '<objecttag id="41" Name="note" Value="kept"/>'));
    const result = openChemDraftPayload(source);
    const picture = pictureOf(requireDocument(result), "40");
    expect(picture.data.image).toEqual({ mimeType: "image/png", dataBase64: PNG_BASE64, pixelWidth: 2, pixelHeight: 1 });
    expect(frameOf(picture)).toEqual(frame(100, 120, 160, 150));
    expect(picture.rotation).toBe(0);
    expect(codes(result.warnings)).not.toContain("cdxml.object_import_unsupported");
    expect(codes(result.warnings)).not.toContain("cdxml.embedded_picture_not_shown");

    // Byte for byte the element release keeps in the placeholder's `raw`: every attribute (the hex
    // text, the other formats, Z) and every child.
    const kept = placeholderOf(requireDocument(asRelease(() => openChemDraftPayload(source))), "40");
    expect(JSON.stringify(picture.compatibility?.unknown.cdxmlEmbeddedObject)).toBe(JSON.stringify(kept.raw));
    expect(frameOf(picture)).toEqual(frameOf(kept));
  });

  it("shows a PNG from a binary CDX embedded object (0x8009, PNG property 0x0A70)", () => {
    const u16 = (value: number) => [value & 255, value >>> 8 & 255];
    const u32 = (value: number) => [...u16(value), ...u16(value >>> 16)];
    const header = [...ascii("VjCD0100"), 4, 3, 2, 1, ...Array(10).fill(0)];
    const property = (tag: number, bytes: readonly number[] | Uint8Array) => [...u16(tag), ...u16(bytes.length), ...bytes];
    const object = (tag: number, id: number, ...inner: number[][]) => [...u16(tag), ...u32(id), ...inner.flat(), 0, 0];
    const coord = (value: number) => u32(Math.round(value * 65536));
    // Binary rectangles are top/left/bottom/right.
    const rectangle = (top: number, left: number, bottom: number, right: number) => property(0x0204, [top, left, bottom, right].flatMap(coord));
    const bytes = new Uint8Array([...header, ...object(0x8000, 0,
      object(0x8001, 1, rectangle(0, 0, 612, 792),
        object(0x8009, 12, rectangle(150, 220, 170, 400), property(0x0a70, PNG))))]);
    const result = importCdx(bytes);
    const picture = pictureOf(requireDocument(result), "12");
    expect(picture.data.image?.dataBase64).toBe(PNG_BASE64);
    expect(frameOf(picture)).toEqual(frame(220, 150, 400, 170));
    const kept = placeholderOf(requireDocument(asRelease(() => importCdx(bytes))), "12");
    expect(JSON.stringify(picture.compatibility?.unknown.cdxmlEmbeddedObject)).toBe(JSON.stringify(kept.raw));
  });

  it("reads hex text in either case and with white space, as CDXML may hold it", () => {
    const text = Buffer.from(PNG).toString("hex").replace(/(.{16})/g, "$1\n   ");
    const document = requireDocument(openChemDraftPayload(cdxml(embedded("40", `BoundingBox="0 0 20 10" PNG="${text}"`))));
    expect(pictureOf(document, "40").data.image?.dataBase64).toBe(PNG_BASE64);
  });

  it("prefers the PNG when an object holds both a PNG and a JPEG", () => {
    const document = requireDocument(openChemDraftPayload(cdxml(embedded("40", `BoundingBox="0 0 20 10" JPEG="${hex(JPEG)}" PNG="${hex(PNG)}"`))));
    expect(pictureOf(document, "40").data.image?.mimeType).toBe("image/png");
  });

  it("shows a JPEG in the SVG form a dropped JPEG is stored in, read by the same reader", () => {
    // An Exif orientation of 6 (turned a quarter): stored 3 x 2, upright 2 x 3. A comment segment too.
    const bytes = jpeg(exif(6), segment(0xfe, ascii("camera note")));
    const result = openChemDraftPayload(cdxml(embedded("50", `BoundingBox="10 20 40 65" JPEG="${hex(bytes)}"`)));
    const picture = pictureOf(requireDocument(result), "50");
    const kept = readKeepableJpeg(bytes)!;
    expect(kept.orientation).toBe(6);
    expect(kept.strippedMetadata).toBe(true);
    const svg = jpegPictureSvg(Buffer.from(kept.bytes).toString("base64"), 3, 2, 6);
    expect(picture.data.image).toEqual({ mimeType: "image/svg+xml", dataBase64: btoa(svg), pixelWidth: 2, pixelHeight: 3 });
    expect(frameOf(picture)).toEqual(frame(10, 20, 40, 65));
    // The picture holds no Exif or comment; the kept source element still has the file's own bytes.
    expect(atob(picture.data.image!.dataBase64)).not.toContain("Exif");
    const element = picture.compatibility?.unknown.cdxmlEmbeddedObject as { attributes: Record<string, string> };
    expect(element.attributes.JPEG).toBe(hex(bytes));
    expect(codes(result.warnings)).not.toContain("cdxml.embedded_picture_not_shown");
  });

  it("shows a picture nested in groups where release finds the object, and nowhere new", () => {
    const source = cdxml(`<group id="1"><group id="2">${embedded("40", `BoundingBox="100 120 160 150" PNG="${hex(PNG)}"`)}`
      + `${embedded("41", `BoundingBox="200 120 260 150" JPEG="${hex(JPEG)}"`)}</group>${embedded("42", 'BoundingBox="0 0 20 10" GIF="00"')}</group>`);
    const document = requireDocument(openChemDraftPayload(source));
    const pictures = [pictureOf(document, "40"), pictureOf(document, "41")];
    const inner = document.pages[0].objects.find(object => object.type === "group" && object.compatibility?.originalId === "2");
    expect(inner?.type === "group" && inner.childObjectIds).toEqual(pictures.map(picture => picture.id));
    const outer = document.pages[0].objects.find(object => object.type === "group" && object.compatibility?.originalId === "1");
    expect(outer?.type === "group" && outer.childObjectIds).toEqual([inner!.id, placeholderOf(document, "42").id]);
    // An embedded object inside a fragment is not imported by release, and is not now either.
    const inFragment = requireDocument(openChemDraftPayload(cdxml(
      `<fragment id="5"><n id="6" p="100 100"/><n id="7" p="114 100"/><b id="8" B="6" E="7"/>${embedded("9", `BoundingBox="0 0 20 10" PNG="${hex(PNG)}"`)}</fragment>`)));
    expect(inFragment.pages[0].objects.some(object => object.compatibility?.originalId === "9")).toBe(false);
  });

  it("keeps a shown picture and its source element through a save and reopen with ChemDraft data", () => {
    const document = requireDocument(openChemDraftPayload(cdxml(embedded("40", `BoundingBox="100 120 160 150" PNG="${hex(PNG)}"`))));
    const picture = pictureOf(document, "40");
    for (const reopened of [
      openChemDraftPayload(exportDocumentToCdxml(document).contents),
      importCdx(exportDocumentToCdx(document, { embedNativePayload: true }).bytes)
    ]) {
      expect(reopened.source).toBe("native-payload");
      const after = pictureOf(requireDocument(reopened), "40");
      expect(after.data.image).toEqual(picture.data.image);
      expect(after.compatibility?.unknown.cdxmlEmbeddedObject).toEqual(picture.compatibility?.unknown.cdxmlEmbeddedObject);
      expect(frameOf(after)).toEqual(frameOf(picture));
    }
  });
});

describe("every other embedded object stays exactly as release keeps it (scope 1)", () => {
  it.each([
    ["no picture data", ""],
    ["an enhanced metafile", 'EnhancedMetafile="01000000"'],
    ["a GIF", 'GIF="474946383961"'],
    ["a compressed OLE object", 'CompressedOLEObject="0011" UncompressedOLEObjectSize="4"']
  ])("%s: the same placeholder and the same warnings as release", (_name, attributes) => {
    const source = cdxml(embedded("60", `BoundingBox="100 120 160 150" ${attributes}`));
    const now = openChemDraftPayload(source);
    const before = asRelease(() => openChemDraftPayload(source));
    expect(JSON.stringify(requireDocument(now).pages)).toBe(JSON.stringify(requireDocument(before).pages));
    expect(now.warnings).toEqual(before.warnings);
  });
});

describe("PNG or JPEG data that cannot be shown stays a placeholder with a warning, never a throw (scopes 4 and 5)", () => {
  const cases: Array<[string, string, RegExp]> = [
    ["PNG that is not hex", `BoundingBox="0 0 20 10" PNG="89504EZZ"`, /its PNG data is not valid hexadecimal text/],
    ["PNG of an odd number of hex digits", `BoundingBox="0 0 20 10" PNG="89504"`, /its PNG data is not valid hexadecimal text/],
    ["empty PNG", `BoundingBox="0 0 20 10" PNG=""`, /its PNG data is not valid hexadecimal text/],
    ["PNG cut short", `BoundingBox="0 0 20 10" PNG="${hex(PNG.subarray(0, 40))}"`, /its PNG data cannot be shown \(/],
    ["JPEG bytes in the PNG property", `BoundingBox="0 0 20 10" PNG="${hex(JPEG)}"`, /its PNG data cannot be shown \(/],
    ["JPEG cut short", `BoundingBox="0 0 20 10" JPEG="${hex(JPEG.subarray(0, JPEG.length - 3))}"`, /its JPEG data cannot be shown \(it is damaged, cut short/],
    ["JPEG without its end-of-image marker", `BoundingBox="0 0 20 10" JPEG="${hex(JPEG.subarray(0, JPEG.length - 2))}"`, /its JPEG data cannot be shown \(it is damaged, cut short/],
    ["JPEG whose scan holds no data", `BoundingBox="0 0 20 10" JPEG="${hex([0xff, 0xd8, ...JFIF, ...DQT, ...SOF0, ...DHT, ...SOS, ...EOI])}"`,
      /its JPEG data cannot be shown \(its first scan holds no image data\)/],
    ["JPEG with a 12-bit frame", `BoundingBox="0 0 20 10" JPEG="${hex(Uint8Array.from([0xff, 0xd8, ...JFIF, ...DQT,
      ...segment(0xc1, [12, 0, 2, 0, 3, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]), ...DHT, ...SOS, ...SCAN, ...EOI]))}"`,
    /its JPEG data cannot be shown \(it is not an 8-bit greyscale or colour baseline or progressive JPEG/],
    ["PNG bytes in the JPEG property", `BoundingBox="0 0 20 10" JPEG="${hex(PNG)}"`, /its JPEG data cannot be shown/],
    ["no BoundingBox", `PNG="${hex(PNG)}"`, /it has no BoundingBox/],
    ["a rotated object", `BoundingBox="0 0 20 10" RotationAngle="1966080" PNG="${hex(PNG)}"`, /it is rotated \(RotationAngle "1966080"\), which ChemDraft cannot read/],
    ["a BoundingBox of three numbers", `BoundingBox="0 0 20" PNG="${hex(PNG)}"`, /its BoundingBox "0 0 20" is not four numbers/],
    ["a zero-width BoundingBox", `BoundingBox="100 100 100 150" PNG="${hex(PNG)}"`, /its BoundingBox is too small to show a picture in \(0 × 66.7 page units/],
    ["a zero-height BoundingBox", `BoundingBox="100 100 150 100" JPEG="${hex(JPEG)}"`, /its BoundingBox is too small to show a picture in \(66.7 × 0 page units/],
    ["a near-zero-width BoundingBox", `BoundingBox="100 100 100.5 150" PNG="${hex(PNG)}"`, /its BoundingBox is too small to show a picture in \(0.667 × 66.7 page units/]
  ];

  it.each(cases)("%s", (_name, attributes, reason) => {
    const source = cdxml(embedded("70", attributes));
    let result: ChemDraftOpenResult | undefined;
    expect(() => { result = openChemDraftPayload(source); }).not.toThrow();
    const document = requireDocument(result!);
    const placeholder = placeholderOf(document, "70");
    // Release's placeholder, unchanged, and release's warnings, with one more that says why.
    const before = asRelease(() => openChemDraftPayload(source));
    expect(JSON.stringify(document.pages)).toBe(JSON.stringify(requireDocument(before).pages));
    const added = result!.warnings.filter(warning => !before.warnings.some(old => JSON.stringify(old) === JSON.stringify(warning)));
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ code: "cdxml.embedded_picture_not_shown", sourceObjectId: placeholder.id });
    expect(added[0]!.message).toMatch(/^CDXML embedded object 70 is kept as a placeholder box: /);
    expect(added[0]!.message).toMatch(reason);
  });

  it("a BoundingBox past the number range is refused as release refuses it", () => {
    const source = cdxml(embedded("70", `BoundingBox="-1e308 0 1e308 10" PNG="${hex(PNG)}"`));
    const now = openChemDraftPayload(source);
    const before = asRelease(() => openChemDraftPayload(source));
    expect(now.document).toBeUndefined();
    expect(codes(now.warnings)).toContain("cdxml.values_out_of_range");
    expect(now.warnings.filter(warning => warning.code === "cdxml.values_out_of_range"))
      .toEqual(before.warnings.filter(warning => warning.code === "cdxml.values_out_of_range"));
  });

  it("a RotationAngle of 0 is shown", () => {
    const document = requireDocument(openChemDraftPayload(cdxml(embedded("70", `BoundingBox="0 0 20 10" RotationAngle="0" PNG="${hex(PNG)}"`))));
    expect(pictureOf(document, "70").rotation).toBe(0);
  });

  it("a box at least one page unit wide and high is shown", () => {
    const document = requireDocument(openChemDraftPayload(cdxml(embedded("70", `BoundingBox="100 100 100.75 100.75" PNG="${hex(PNG)}"`))));
    expect(frameOf(pictureOf(document, "70"))).toEqual(frame(100, 100, 100.75, 100.75));
  });
});

/** A valid PNG of about `bytes` bytes: the 2 x 1 PNG with an ancillary chunk of filler before IEND. */
function largePng(bytes: number): Uint8Array {
  const iend = PNG.length - 12;
  const filler = bytes - PNG.length - 12;
  const out = new Uint8Array(PNG.length + 12 + filler);
  out.set(PNG.subarray(0, iend), 0);
  const view = new DataView(out.buffer);
  view.setUint32(iend, filler);
  out.set(ascii("zzZz"), iend + 4);
  for (let index = 0; index < filler; index += 1) out[iend + 8 + index] = (index * 131) & 0xff;
  out.set(PNG.subarray(iend), iend + 12 + filler);
  return out;
}

describe("no import-time size budget (scope 3)", () => {
  it("shows every picture of a document whatever their total, each carrying its data once", { timeout: 120_000 }, () => {
    const pictures = [largePng(7 * 1024 * 1024), largePng(7 * 1024 * 1024 + 3)];
    const source = cdxml(...pictures.map((png, index) => embedded(String(80 + index), `BoundingBox="0 0 20 10" PNG="${hex(png)}"`)));
    const now = requireDocument(openChemDraftPayload(source));
    const before = requireDocument(asRelease(() => openChemDraftPayload(source)));
    pictures.forEach((png, index) => {
      expect(pictureOf(now, String(80 + index)).data.image?.dataBase64).toBe(Buffer.from(png).toString("base64"));
    });
    // ChemDraft data: release's (each object's source element, hex text included) plus each
    // picture's data once, as base64, and nothing else of size.
    const extra = exportDocumentToCdxml(now).contents.length - exportDocumentToCdxml(before).contents.length;
    const once = pictures.reduce((total, png) => total + Math.ceil(png.length / 3) * 4, 0);
    // The native document is stored base64url-encoded in the file: 4 characters per 3.
    expect(extra).toBeGreaterThan(once * 4 / 3 - 4096);
    expect(extra).toBeLessThan(once * 4 / 3 + 4096);
  });
});

/** The CDXML of every ChemDraft data tag blanked: what is left is the visible layer, byte for byte. */
function visibleCdxml(contents: string): string {
  return contents.replace(/(<objecttag Name="org\.chemdraft\/[^"]*" Persistent="yes" TagType="String" Value=")[^"]*"/g, '$1"');
}

/** The CDX without its ChemDraft data envelope, written again: its visible layer. */
function visibleCdx(bytes: Uint8Array): Uint8Array {
  const root = readCdx(bytes);
  expect(root.attrs[CDX_NATIVE_ENVELOPE_ATTRIBUTE]).toBeDefined();
  delete root.attrs[CDX_NATIVE_ENVELOPE_ATTRIBUTE];
  return writeCdx(root);
}

describe("visible CDX and CDXML export is byte-for-byte release's (scope 2)", () => {
  const png = `PNG="${hex(PNG)}"`;
  const caption = (id: string, x: number, text: string) =>
    `<t id="${id}" p="${x} 300" BoundingBox="${x} 290 ${x + 40} 302"><s font="3" size="10" face="0">${text}</s></t>`;
  const fixtures: Record<string, string> = {
    png: cdxml(embedded("40", `BoundingBox="100 120 160 150" ${png}`)),
    jpeg: cdxml(embedded("50", `BoundingBox="10 20 40 65" JPEG="${hex(jpeg(exif(6)))}"`)),
    unknown: cdxml(embedded("60", 'BoundingBox="100 120 160 150" EnhancedMetafile="01000000"')),
    "nested group": cdxml(`<group id="1"><group id="2">${embedded("40", `BoundingBox="100 120 160 150" ${png}`)}${caption("3", 100, "Fig. 1")}</group>`
      + `${embedded("41", `BoundingBox="200 120 260 150" JPEG="${hex(JPEG)}"`)}</group>`),
    caption: cdxml(caption("10", 50, "Caption"), embedded("11", `BoundingBox="50 310 110 340" ${png}`)),
    "everything at once": cdxml(
      `<fragment id="5"><n id="6" p="300 100"/><n id="7" p="314 100"/><b id="8" B="6" E="7"/></fragment>`,
      embedded("40", `BoundingBox="100 120 160 150" ${png}`),
      embedded("50", `BoundingBox="10 20 40 65" JPEG="${hex(jpeg(exif(3)))}"`),
      embedded("60", 'BoundingBox="400 400 460 450" EnhancedMetafile="01000000"'),
      embedded("61", `BoundingBox="400 500 400 550" ${png}`),
      embedded("62", 'BoundingBox="400 600 460 650" PNG="00"'),
      `<group id="20">${embedded("21", `BoundingBox="500 120 560 150" ${png}`)}${caption("22", 500, "In a group")}</group>`,
      caption("30", 50, "Caption"))
  };

  it.each(Object.entries(fixtures))("%s", (_name, source) => {
    const now = requireDocument(openChemDraftPayload(source));
    const before = requireDocument(asRelease(() => openChemDraftPayload(source)));
    // The import is not a no-op: at least one object differs between the two (except the unknown object alone).
    if (_name !== "unknown") expect(JSON.stringify(now.pages)).not.toBe(JSON.stringify(before.pages));

    expect(exportDocumentToCdxml(now, { embedNativePayload: false }).contents)
      .toBe(exportDocumentToCdxml(before, { embedNativePayload: false }).contents);
    expect(visibleCdxml(exportDocumentToCdxml(now).contents)).toBe(visibleCdxml(exportDocumentToCdxml(before).contents));
    expect(Buffer.from(exportDocumentToCdx(now).bytes).equals(Buffer.from(exportDocumentToCdx(before).bytes))).toBe(true);
    expect(Buffer.from(visibleCdx(exportDocumentToCdx(now, { embedNativePayload: true }).bytes))
      .equals(Buffer.from(visibleCdx(exportDocumentToCdx(before, { embedNativePayload: true }).bytes)))).toBe(true);
  });
});
