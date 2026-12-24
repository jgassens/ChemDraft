import { describe, expect, it } from "vitest";
import type { DroppedImageSource } from "../imageDrop/dropHandler";
import { syntheticJpeg } from "../imageDrop/jpegTestImages";
import { ASSISTANT_JPEG_QUALITY } from "./prepareAssistantImage";
import {
  bmpHeader, buildDocx, buildTiff, fakeDecoders, fileSource, gifHeader, lineArtPixels, photoPixels, pngHeader, solidPixels,
  type FakeDecoders
} from "./assistantFileTestHelpers";
import { MAX_ASSISTANT_IMAGE_BYTES, MAX_ASSISTANT_PDF_BYTES, MAX_ASSISTANT_TEXT_BYTES } from "./assistantFileTypes";
import { prepareAssistantFile, type PrepareAssistantFileOptions } from "./prepareAssistantFile";

const prepare = (name: string, bytes: Uint8Array | string, decoders: FakeDecoders = fakeDecoders(lineArtPixels(40, 20)), extra: Partial<PrepareAssistantFileOptions> = {}) =>
  prepareAssistantFile(fileSource(name, bytes), { decoders, ...extra });

/** A source of `size` bytes from metadata, whose read returns `bytes` (or fails the test). */
function sizedSource(name: string, size: number, bytes?: () => Uint8Array): DroppedImageSource & { reads: number } {
  const source = {
    name, reads: 0,
    size: async () => size,
    read: async () => {
      source.reads += 1;
      if (!bytes) throw new Error("read should not be called");
      return bytes();
    }
  };
  return source;
}

const PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj << >> endobj\n%%EOF\n");
const MOLFILE = "ethanol\r\n  ChemDraft\r\n\r\n  3  2  0  0  0  0  0  0  0  0999 V2000\r\n" +
  "    0.0000    0.0000    0.0000 C   0  0\r\n    1.0000    0.0000    0.0000 C   0  0\r\n    2.0000    0.0000    0.0000 O   0  0\r\n" +
  "  1  2  1  0\r\n  2  3  1  0\r\nM  END\r\n";
const CDXML = `<?xml version="1.0" encoding="UTF-8" ?>\n<!DOCTYPE CDXML SYSTEM "http://www.cambridgesoft.com/xml/cdxml.dtd" >\n<CDXML><page><fragment/></page></CDXML>\n`;

describe("pictures", () => {
  it("keeps a drawing as PNG, scaled to 2000 px with thin lines kept, with a PNG thumbnail", async () => {
    const decoders = fakeDecoders(lineArtPixels(4000, 1000, 4));
    const result = await prepare("scheme.PNG", pngHeader(4000, 1000), decoders);
    expect(result.ok && result.file).toMatchObject({
      name: "scheme.PNG", kind: "image", byteSize: 100, thumbnail: expect.stringMatching(/^data:image\/png;base64,/),
      payload: { kind: "image", mediaType: "image/png" }
    });
    expect(decoders.decoded[0]!.mediaType).toBe("image/png");
    const [main, thumbnail] = decoders.encoded;
    expect(main).toMatchObject({ width: 2000, height: 500, encoding: { type: "image/png" } });
    expect(thumbnail).toMatchObject({ width: 128, height: 32, encoding: { type: "image/png" } });
    // Every result column covers two source columns, one in two of them black: kept visibly dark.
    expect(main!.pixels.data[0]).toBeLessThan(100);
  });

  it("never enlarges a small picture", async () => {
    const decoders = fakeDecoders(lineArtPixels(40, 20));
    await prepare("small.png", pngHeader(40, 20), decoders);
    expect(decoders.encoded[0]).toMatchObject({ width: 40, height: 20 });
  });

  it("sends a photograph as high-quality JPEG, upright and without its metadata", async () => {
    const decoders = fakeDecoders(photoPixels(40, 20));
    const jpeg = syntheticJpeg({ width: 40, height: 20, orientation: 6, xmp: true });
    const result = await prepare("phone.jpeg", jpeg, decoders);
    expect(result.ok && result.file.payload).toMatchObject({ kind: "image", mediaType: "image/jpeg" });
    expect(result.ok && result.file.thumbnail).toMatch(/^data:image\/jpeg;base64,/);
    const decoded = new TextDecoder("latin1").decode(decoders.decoded[0]!.bytes);
    expect(decoded).not.toContain("Exif");
    expect(decoded).not.toContain("GPSLatitude");
    // Orientation 6 turns 40 × 20 upright as 20 × 40.
    expect(decoders.encoded[0]).toMatchObject({ width: 20, height: 40, encoding: { type: "image/jpeg", quality: ASSISTANT_JPEG_QUALITY } });
    expect(ASSISTANT_JPEG_QUALITY).toBeGreaterThanOrEqual(0.9);
  });

  it("keeps anything with transparency as PNG", async () => {
    const decoders = fakeDecoders(photoPixels(30, 30, 200));
    const result = await prepare("cutout.webp", new Uint8Array([
      ...new TextEncoder().encode("RIFF"), 30, 0, 0, 0, ...new TextEncoder().encode("WEBPVP8L"), 10, 0, 0, 0, 0x2f, 29, 0x80, 7, 0
    ]), decoders);
    expect(decoders.decoded[0]!.mediaType).toBe("image/webp");
    expect(result.ok && result.file.payload).toMatchObject({ mediaType: "image/png" });
  });

  it("decodes GIF and BMP through the webview and TIFF itself", async () => {
    const decoders = fakeDecoders(lineArtPixels(8, 4));
    expect((await prepare("anim.gif", gifHeader(8, 4), decoders)).ok).toBe(true);
    expect((await prepare("scan.bmp", bmpHeader(8, 4), decoders)).ok).toBe(true);
    expect(decoders.decoded.map(call => call.mediaType)).toEqual(["image/gif", "image/bmp"]);
    const tiff = buildTiff({ width: 2, height: 1, strips: [new Uint8Array([0, 255])], photometric: 1 });
    const result = await prepare("scan.TIFF", tiff, decoders);
    expect(result.ok).toBe(true);
    expect(decoders.decoded).toHaveLength(2);
    expect(Array.from(decoders.encoded.at(-2)!.pixels.data)).toEqual([0, 0, 0, 255, 255, 255, 255, 255]);
  });

  it("refuses a multi-page or unsupported TIFF by name", async () => {
    const page = { width: 1, height: 1, strips: [new Uint8Array([1])], photometric: 1 };
    expect(await prepare("pages.tif", buildTiff({ ...page, secondPage: true }))).toEqual({
      ok: false, message: "pages.tif has 2 pages, and only single pictures can be added. Save the page you need as PNG, or the whole file as PDF."
    });
    expect(await prepare("fax.tif", buildTiff({ ...page, compression: 4 }))).toEqual({
      ok: false, message: "fax.tif is a kind of TIFF that can't be read (compression 4). Save it as PNG or JPEG and add it again."
    });
  });

  it("falls back to JPEG for a drawing whose PNG is too large, then scales down", async () => {
    const decoders = fakeDecoders(lineArtPixels(1000, 1000), call =>
      call.encoding.type === "image/png" ? MAX_ASSISTANT_IMAGE_BYTES + 1 : call.width > 600 ? MAX_ASSISTANT_IMAGE_BYTES + 1 : MAX_ASSISTANT_IMAGE_BYTES);
    const result = await prepare("dense.png", pngHeader(1000, 1000), decoders);
    expect(result.ok && result.file).toMatchObject({ byteSize: MAX_ASSISTANT_IMAGE_BYTES, payload: { mediaType: "image/jpeg" } });
    expect(decoders.encoded.slice(0, 6).map(call => `${call.encoding.type} ${call.width}`)).toEqual([
      "image/png 1000", "image/jpeg 1000", "image/png 750", "image/jpeg 750", "image/png 562", "image/jpeg 562"
    ]);
  });

  it("refuses a picture that can't be made small enough", async () => {
    const decoders = fakeDecoders(photoPixels(100, 100, 100), () => MAX_ASSISTANT_IMAGE_BYTES + 1);
    expect(await prepare("noise.png", pngHeader(100, 100), decoders)).toEqual({
      ok: false, message: "noise.png couldn't be made small enough to send. Save a smaller copy and add it again."
    });
  });

  it("refuses a picture past the pixel limit from its header, before decoding", async () => {
    const decoders = fakeDecoders(lineArtPixels(1, 1));
    expect(await prepare("wide.png", pngHeader(20000, 10), decoders)).toEqual({
      ok: false, message: "wide.png can't be added: it is 20000 × 10 pixels; the limit is 16384 pixels on a side. Save a smaller copy and add it again."
    });
    expect(decoders.decoded).toHaveLength(0);
  });

  it("refuses a picture the decoder can't read, and one in a format it can't take", async () => {
    const failing = fakeDecoders(() => { throw new Error("bad"); });
    expect(await prepare("broken.png", pngHeader(10, 10), failing)).toEqual({
      ok: false, message: "broken.png couldn't be read as a picture; it may be damaged. Open it and save it again as PNG or JPEG."
    });
    const heic = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode("ftypheic"), 0, 0, 0, 0]);
    expect(await prepare("photo.jpg", heic)).toEqual({
      ok: false, message: "photo.jpg is a HEIC picture, which can't be added. Save it as PNG or JPEG and add it again."
    });
  });

  it("goes by content: a JPEG named .png is a picture, a PDF named .png is not", async () => {
    const decoders = fakeDecoders(photoPixels(40, 20));
    const result = await prepare("really-jpeg.png", syntheticJpeg({ width: 40, height: 20 }), decoders);
    expect(result.ok && result.file.payload).toMatchObject({ mediaType: "image/jpeg" });
    expect(decoders.decoded[0]!.mediaType).toBe("image/jpeg");
    expect(await prepare("figure.png", PDF)).toEqual({
      ok: false, message: "figure.png is a PDF, not a picture. Rename it to end in .pdf and add it again."
    });
    expect(await prepare("notes.png", "just some text")).toEqual({
      ok: false, message: "notes.png isn't a picture that can be read. Save it as PNG or JPEG and add it again."
    });
  });

  it("refuses a picture file over 20 MB from its size, without reading it", async () => {
    const source = sizedSource("huge.tif", 20 * 1024 * 1024 + 1);
    expect(await prepareAssistantFile(source, { decoders: fakeDecoders(lineArtPixels(1, 1)) })).toEqual({
      ok: false, message: "huge.tif is just over 20.0 MB, and a picture can be at most 20.0 MB. Save a smaller copy and add it again."
    });
    expect(source.reads).toBe(0);
  });
});

describe("PDFs", () => {
  it("passes a PDF through unchanged", async () => {
    const result = await prepare("paper.pdf", PDF);
    expect(result).toEqual({
      ok: true, file: { name: "paper.pdf", kind: "pdf", byteSize: PDF.length, payload: { kind: "pdf", data: btoa(String.fromCharCode(...PDF)) } }
    });
  });

  it("allows exactly 20 MB and refuses one byte more", async () => {
    const atLimit = sizedSource("max.pdf", MAX_ASSISTANT_PDF_BYTES, () => {
      const bytes = new Uint8Array(MAX_ASSISTANT_PDF_BYTES);
      bytes.set(PDF);
      return bytes;
    });
    const ok = await prepareAssistantFile(atLimit, { decoders: fakeDecoders(lineArtPixels(1, 1)) });
    expect(ok.ok && ok.file.byteSize).toBe(MAX_ASSISTANT_PDF_BYTES);
    const over = sizedSource("over.pdf", MAX_ASSISTANT_PDF_BYTES + 1);
    expect(await prepareAssistantFile(over, { decoders: fakeDecoders(lineArtPixels(1, 1)) })).toEqual({
      ok: false, message: "over.pdf is just over 20.0 MB, and a PDF can be at most 20.0 MB. Save the pages you need as a smaller PDF and add that."
    });
  });

  it("refuses a file that is not a PDF, naming what it is when known", async () => {
    expect(await prepare("report.pdf", buildDocx("<w:p><w:r><w:t>x</w:t></w:r></w:p>"))).toEqual({
      ok: false, message: "report.pdf is a Word document, not a PDF. Rename it to end in .docx and add it again."
    });
    expect(await prepare("scan.pdf", pngHeader(1, 1))).toEqual({
      ok: false, message: "scan.pdf is a picture, not a PDF. Rename it to end in .png and add it again."
    });
    expect(await prepare("odd.pdf", "hello")).toEqual({
      ok: false, message: "odd.pdf isn't a PDF; it may be damaged. Open it and save it again as PDF."
    });
  });
});

describe("text and structures", () => {
  it("reads UTF-8 with or without a byte-order mark, keeping line endings", async () => {
    const text = "Yield: 92 %\r\nΔG = −3 kJ/mol\r\n";
    for (const bytes of [new TextEncoder().encode(text), new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(text)])]) {
      const result = await prepare("notes.md", bytes);
      expect(result.ok && result.file).toEqual({
        name: "notes.md", kind: "text", byteSize: new TextEncoder().encode(text).length, payload: { kind: "text", text }
      });
    }
  });

  it("reads UTF-16 with a byte-order mark, either order", async () => {
    const text = "a,b\n1,α\n";
    const units = Array.from(text, char => char.charCodeAt(0));
    const little = new Uint8Array([0xff, 0xfe, ...units.flatMap(unit => [unit & 255, unit >> 8])]);
    const big = new Uint8Array([0xfe, 0xff, ...units.flatMap(unit => [unit >> 8, unit & 255])]);
    for (const bytes of [little, big]) {
      const result = await prepare("table.csv", bytes);
      expect(result.ok && result.file.payload).toEqual({ kind: "text", text });
    }
  });

  it("refuses another encoding by name rather than guessing", async () => {
    expect(await prepare("latin.txt", new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toEqual({
      ok: false, message: "latin.txt isn't UTF-8 or UTF-16 text. Save it as UTF-8 text and add it again."
    });
    expect(await prepare("odd.tsv", new Uint8Array([0xff, 0xfe, 0x00, 0xd8, 0x41, 0x00]))).toMatchObject({ ok: false });
    expect(await prepare("binary.txt", new Uint8Array([0x61, 0x00, 0x62]))).toEqual({
      ok: false, message: "binary.txt isn't a text file. Choose a text file instead."
    });
    expect(await prepare("photo.txt", pngHeader(1, 1))).toEqual({
      ok: false, message: "photo.txt is a picture, not a text file. Rename it to end in .png and add it again."
    });
  });

  it("allows text up to 400 KB and refuses one byte more, with the size", async () => {
    const atLimit = await prepare("max.txt", "a".repeat(MAX_ASSISTANT_TEXT_BYTES));
    expect(atLimit.ok && atLimit.file.byteSize).toBe(MAX_ASSISTANT_TEXT_BYTES);
    expect(await prepare("over.txt", "a".repeat(MAX_ASSISTANT_TEXT_BYTES + 1))).toEqual({
      ok: false, message: "over.txt is just over 400 KB, and one request can include at most 400 KB of text. Use a shorter file."
    });
    const large = sizedSource("log.txt", 3 * 1024 * 1024);
    expect(await prepareAssistantFile(large, { decoders: fakeDecoders(lineArtPixels(1, 1)) })).toEqual({
      ok: false, message: "log.txt is 3.0 MB, and one request can include at most 400 KB of text. Use a shorter file."
    });
    expect(large.reads).toBe(0);
  });

  it("refuses an empty file", async () => {
    expect(await prepare("empty.txt", "")).toEqual({ ok: false, message: "empty.txt is empty. Choose another file." });
  });

  it("passes CDXML and MOL through exactly as they are", async () => {
    const cdxml = await prepare("drawing.CDXML", CDXML);
    expect(cdxml.ok && cdxml.file).toMatchObject({ kind: "structure", payload: { kind: "text", text: CDXML } });
    const mol = await prepare("ethanol.mol", MOLFILE);
    expect(mol.ok && mol.file).toMatchObject({ kind: "structure", payload: { kind: "text", text: MOLFILE } });
    const v3000 = "\n  ChemDraft\n\n  0  0  0     0  0            999 V3000\nM  V30 BEGIN CTAB\nM  V30 END CTAB\nM  END\n";
    expect((await prepare("big.mol", v3000)).ok).toBe(true);
  });

  it("refuses a structure file whose contents are not that structure format", async () => {
    expect(await prepare("drawing.cdxml", "<svg/>")).toEqual({
      ok: false, message: "drawing.cdxml doesn't contain a CDXML drawing. Open it in ChemDraft and save it again as CDXML."
    });
    expect(await prepare("ethanol.mol", "CCO\n")).toEqual({
      ok: false, message: "ethanol.mol doesn't contain a MOL structure. Save the structure again as a MOL file and add that."
    });
  });
});

describe("other files", () => {
  it("refuses a type that can't be added", async () => {
    expect(await prepare("notes.key", "x")).toEqual({
      ok: false, message: "notes.key can't be added. Use an image, PDF, Word, text or structure file."
    });
    expect(await prepare("/Users/me/Desktop/drawing.svg", "<svg/>")).toEqual({
      ok: false, message: "drawing.svg can't be added. Use an image, PDF, Word, text or structure file."
    });
  });

  it("names a file that can't be read", async () => {
    const source: DroppedImageSource = { name: "gone.txt", size: async () => 10, read: async () => { throw new Error("ENOENT"); } };
    expect(await prepareAssistantFile(source, { decoders: fakeDecoders(lineArtPixels(1, 1)) })).toEqual({
      ok: false, message: "gone.txt couldn't be read. Check that it is still there and add it again."
    });
  });
});

describe("cancelling", () => {
  it("rejects at once when already cancelled, without reading", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    const source = sizedSource("a.txt", 3, () => new Uint8Array([97, 98, 99]));
    await expect(prepareAssistantFile(source, { decoders: fakeDecoders(lineArtPixels(1, 1)), signal: controller.signal })).rejects.toThrow("cancelled");
    expect(source.reads).toBe(0);
  });

  it("rejects when cancelled during the read", async () => {
    const controller = new AbortController();
    const source = sizedSource("a.txt", 3, () => {
      controller.abort(new Error("cancelled"));
      return new Uint8Array([97, 98, 99]);
    });
    await expect(prepareAssistantFile(source, { decoders: fakeDecoders(lineArtPixels(1, 1)), signal: controller.signal })).rejects.toThrow("cancelled");
  });

  it("rejects when cancelled while a picture decodes, and encodes nothing", async () => {
    const controller = new AbortController();
    const decoders = fakeDecoders(() => {
      controller.abort(new Error("cancelled"));
      return lineArtPixels(10, 10);
    });
    await expect(prepare("a.png", pngHeader(10, 10), decoders, { signal: controller.signal })).rejects.toThrow("cancelled");
    expect(decoders.encoded).toHaveLength(0);
  });

  it("passes the signal to the source", async () => {
    const controller = new AbortController();
    const seen: (AbortSignal | undefined)[] = [];
    const source: DroppedImageSource = {
      name: "a.txt",
      size: async options => { seen.push(options?.signal); return 1; },
      read: async (_, options) => { seen.push(options?.signal); return new Uint8Array([97]); }
    };
    await prepareAssistantFile(source, { decoders: fakeDecoders(solidPixels(1, 1, [0, 0, 0, 255])), signal: controller.signal });
    expect(seen).toEqual([controller.signal, controller.signal]);
  });
});
