import { describe, expect, it } from "vitest";
import {
  createImageGraphicObject, jpegPictureSvg, MAX_IMAGE_DECODED_BYTES, PICTURE_DISPLAY_MEMORY_LIMIT_BYTES, pictureDisplayCandidates,
  pictureDisplayCostBytes, pictureDisplayLimitNotice, planDocumentPictureDisplay, planPictureDisplay, type DocumentObject,
  type PictureDisplayCandidate
} from "./index";

const MiB = 1024 * 1024;

/** A PNG whose chunk framing passes the picture checks; its pixels are never decoded here. */
function png(width: number, height: number, bitDepth: number, colorType: number, palette = false): Uint8Array {
  const chunks: { type: string; data: Uint8Array }[] = [];
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  chunks.push({ type: "IHDR", data: ihdr });
  if (palette) chunks.push({ type: "PLTE", data: new Uint8Array([0, 0, 0, 255, 255, 255]) });
  chunks.push({ type: "IDAT", data: new Uint8Array([1, 2, 3]) });
  chunks.push({ type: "IEND", data: new Uint8Array() });
  const size = 8 + chunks.reduce((total, chunk) => total + 12 + chunk.data.length, 0);
  const bytes = new Uint8Array(size);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  let offset = 8;
  for (const chunk of chunks) {
    view.setUint32(offset, chunk.data.length);
    bytes.set(new TextEncoder().encode(chunk.type), offset + 4);
    bytes.set(chunk.data, offset + 8);
    offset += 12 + chunk.data.length; // CRCs are not read by the picture checks.
  }
  return bytes;
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function picture(id: string, pixelWidth: number, pixelHeight: number, mimeType: PictureDisplayCandidate["mimeType"] = "image/png"): PictureDisplayCandidate {
  return { id, mimeType, pixelWidth, pixelHeight };
}

/** A picture of exactly `mib` MiB of display surface (1024 px wide, 4 bytes a pixel). */
function mibPicture(id: string, mib: number): PictureDisplayCandidate {
  return picture(id, 1024, 256 * mib);
}

describe("picture display memory limit", () => {
  it("is 1.5 GiB per document", () => {
    expect(PICTURE_DISPLAY_MEMORY_LIMIT_BYTES).toBe(1536 * MiB);
  });

  it("shows every picture under the limit", () => {
    const plan = planPictureDisplay([mibPicture("a", 256), mibPicture("b", 256), mibPicture("c", 256)]);
    expect([...plan.shownIds]).toEqual(["a", "b", "c"]);
    expect(plan).toMatchObject({ skippedIds: [], skippedCount: 0, shownBytes: 768 * MiB });
  });

  it("shows pictures that reach the limit exactly", () => {
    const pictures = Array.from({ length: 6 }, (_, index) => mibPicture(`p${index}`, 256));
    const plan = planPictureDisplay(pictures);
    expect(plan.shownIds.size).toBe(6);
    expect(plan.skippedCount).toBe(0);
    expect(plan.shownBytes).toBe(PICTURE_DISPLAY_MEMORY_LIMIT_BYTES);
  });

  it("draws pictures past the limit as placeholders, in document order, and lets a later small one fit", () => {
    const pictures = [
      ...Array.from({ length: 5 }, (_, index) => mibPicture(`p${index}`, 256)),
      mibPicture("big", 300), mibPicture("over", 257), mibPicture("small", 200), mibPicture("last", 100)
    ];
    const plan = planPictureDisplay(pictures);
    expect([...plan.shownIds]).toEqual(["p0", "p1", "p2", "p3", "p4", "small"]);
    expect(plan.skippedIds).toEqual(["big", "over", "last"]);
    expect(plan.skippedCount).toBe(3);
    expect(plan.shownBytes).toBe(1480 * MiB);
  });

  it("gives the same answer for the same document every time, and depends on order", () => {
    const pictures = [mibPicture("a", 1000), mibPicture("b", 1000), mibPicture("c", 400)];
    const first = planPictureDisplay(pictures);
    for (let run = 0; run < 5; run++) expect(planPictureDisplay(structuredClone(pictures))).toEqual(first);
    expect([...first.shownIds]).toEqual(["a", "c"]);
    expect([...planPictureDisplay([...pictures].reverse()).shownIds]).toEqual(["c", "b"]);
  });

  it("charges 1-bit and palette PNGs by their decoded surface, not their file size", () => {
    const oneBit = createImageGraphicObject({ id: "one-bit", mimeType: "image/png", center: { x: 0, y: 0 },
      dataBase64: base64(png(8192, 8192, 1, 0)) });
    const paletted = createImageGraphicObject({ id: "palette", mimeType: "image/png", center: { x: 0, y: 0 },
      dataBase64: base64(png(8192, 8192, 8, 3, true)) });
    for (const object of [oneBit, paletted]) {
      expect(object.data.image!.dataBase64.length).toBeLessThan(200);
      expect(pictureDisplayCostBytes(object.data.image!)).toBe(256 * MiB);
    }
    // Seven tiny files of 8192 × 8192 pixels: six fill the limit, the seventh is not shown.
    const objects: DocumentObject[] = Array.from({ length: 7 }, (_, index) => ({ ...(index % 2 ? paletted : oneBit), id: `pic-${index}` }));
    const plan = planDocumentPictureDisplay([{ objects }]);
    expect(plan.shownIds.size).toBe(6);
    expect(plan.skippedIds).toEqual(["pic-6"]);
  });

  it("charges SVG pictures, JPEGs kept as SVG included, by their stored raster size", () => {
    const svg = createImageGraphicObject({ id: "svg", mimeType: "image/svg+xml", center: { x: 0, y: 0 },
      dataBase64: base64(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="10" height="10"/></svg>')) });
    expect(svg.data.image).toMatchObject({ pixelWidth: 400, pixelHeight: 300 });
    expect(pictureDisplayCostBytes(svg.data.image!)).toBe(400 * 300 * 4);
    const jpeg = createImageGraphicObject({ id: "jpeg", mimeType: "image/svg+xml", center: { x: 0, y: 0 },
      dataBase64: base64(new TextEncoder().encode(jpegPictureSvg("AAAA", 6000, 4000, 6))) });
    expect(jpeg.data.image).toMatchObject({ pixelWidth: 4000, pixelHeight: 6000 });
    expect(pictureDisplayCostBytes(jpeg.data.image!)).toBe(6000 * 4000 * 4);
    expect(pictureDisplayCandidates([{ objects: [svg, jpeg] }]).map(candidate => candidate.mimeType)).toEqual(["image/svg+xml", "image/svg+xml"]);
  });

  it("lists pictures in page order, then drawing order, and nothing that is not a picture", () => {
    const image = (id: string): DocumentObject => createImageGraphicObject({ id, mimeType: "image/png", center: { x: 0, y: 0 },
      dataBase64: base64(png(10, 10, 8, 6)) });
    const rect = { ...image("rect"), graphicKind: "rect", data: {} } as DocumentObject;
    const pages = [{ objects: [image("b"), rect, image("a")] }, { objects: [image("d"), image("c")] }];
    expect(pictureDisplayCandidates(pages).map(candidate => candidate.id)).toEqual(["b", "a", "d", "c"]);
  });

  it("charges a picture without a usable pixel size the most one picture may take", () => {
    expect(pictureDisplayCostBytes({ pixelWidth: Number.NaN, pixelHeight: 10 })).toBe(MAX_IMAGE_DECODED_BYTES);
    expect(pictureDisplayCostBytes({ pixelWidth: 0, pixelHeight: 10 })).toBe(MAX_IMAGE_DECODED_BYTES);
  });

  it("says how many pictures are not shown, and nothing when all are", () => {
    expect(pictureDisplayLimitNotice(0)).toBeUndefined();
    expect(pictureDisplayLimitNotice(1)).toMatch(/^1 picture is not shown because of the display memory limit/);
    expect(pictureDisplayLimitNotice(3)).toMatch(/^3 pictures are not shown because of the display memory limit/);
  });
});
