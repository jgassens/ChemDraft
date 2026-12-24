/** Small files built to cost a great deal: each is read in time and memory under a stated limit, or refused. */

import { describe, expect, it } from "vitest";
import {
  buildDocx, buildTiff, fakeDecoders, fileSource, lineArtPixels, patchZipEntry, pngFile, rawTiff, solidPixels, W_NS
} from "./assistantFileTestHelpers";
import { MAX_DOCX_DEPTH, MAX_DOCX_TABLE_DEPTH } from "./docxText";
import { prepareAssistantFile } from "./prepareAssistantFile";
import { decodeTiff } from "./tiffDecode";
import { MAX_XML_TAG_CHARS } from "./xmlScan";

const decoders = fakeDecoders(solidPixels(1, 1, [0, 0, 0, 255]));
const prepare = (name: string, bytes: Uint8Array) => prepareAssistantFile(fileSource(name, bytes), { decoders });
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

/** The shortest of two runs, in milliseconds. */
async function timed(run: () => Promise<unknown>): Promise<number> {
  let best = Infinity;
  for (let pass = 0; pass < 2; pass += 1) {
    const start = performance.now();
    await run();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

/**
 * Four times the input takes about four times as long when the work is linear and sixteen when it is
 * quadratic. Times under 25 ms are noise.
 */
async function expectLinear(document: (size: number) => Uint8Array, size: number): Promise<void> {
  const small = document(size);
  const large = document(4 * size);
  const first = await timed(() => prepare("cost.docx", small));
  const second = await timed(() => prepare("cost.docx", large));
  expect(second).toBeLessThan(9 * Math.max(first, 25));
}

describe("Word files built to stall", () => {
  it("trims a long run of empty paragraphs in linear time", { timeout: 120_000 }, async () => {
    await expectLinear(size => buildDocx(paragraph("a") + "<w:p/>".repeat(size) + "<w:tbl><w:tr><w:tc/></w:tr></w:tbl>" + paragraph("b")), 20_000);
  });

  it("reads a tag with a long name and no value in linear time", { timeout: 120_000 }, async () => {
    await expectLinear(size => buildDocx(`<w:p ${"a".repeat(size)}></w:p>${paragraph("b")}`), 20_000);
  });

  it("numbers many footnote references in linear time", { timeout: 120_000 }, async () => {
    const references = (size: number) => Array.from({ length: size }, (_, id) => `<w:footnoteReference w:id="${id}"/>`).join("");
    await expectLinear(size => buildDocx(`<w:p><w:r>${references(size)}</w:r></w:p>`), 10_000);
  });

  const fonts = (name: string) => `<w:rPr><w:rFonts w:ascii="${name}" w:hAnsi="${name}"/></w:rPr>`;
  const defaultStyle = (id: string, content = "") => `<w:style w:type="paragraph" w:default="1" w:styleId="${id}">${content}</w:style>`;

  it("judges a long default font name once, not at every run", { timeout: 120_000 }, async () => {
    await expectLinear(size => buildDocx(`<w:p>${"<w:r><w:t>a</w:t></w:r>".repeat(size)}</w:p>`, {
      styles: defaultStyle("Normal", fonts("y".repeat(20 * size)))
    }), 10_000);
  });

  it("judges a long direct font name once, not at every text", { timeout: 120_000 }, async () => {
    await expectLinear(size => buildDocx(`<w:p><w:r>${fonts("y".repeat(20 * size))}${"<w:t>a</w:t>".repeat(size)}</w:r></w:p>`), 10_000);
  });

  it("does not compare a long style id at every run", { timeout: 120_000 }, async () => {
    // Looked up first under the paragraph's copy of the id, then under the default style's.
    await expectLinear(size => {
      const id = "y".repeat(100 * size);
      return buildDocx(
        `<w:p><w:pPr><w:pStyle w:val="${id}"/></w:pPr><w:r><w:t>a</w:t></w:r></w:p><w:p>${"<w:r><w:t>a</w:t></w:r>".repeat(size)}</w:p>`,
        { styles: defaultStyle(id) }
      );
    }, 10_000);
  });

  it("refuses one tag too long to read between two turns", async () => {
    const docx = buildDocx(`<w:p w:rsidR="${"&amp;".repeat(MAX_XML_TAG_CHARS / 4)}"></w:p>${paragraph("b")}`);
    expect(await prepare("tag.docx", docx)).toEqual({
      ok: false, message: "tag.docx is damaged and can't be read. Open it in Word, save it again, and add it again."
    });
  });

  it("can be cancelled while it is read", { timeout: 60_000 }, async () => {
    const docx = buildDocx("<w:p/>".repeat(600_000));
    const controller = new AbortController();
    const source = fileSource("big.docx", docx);
    const read = source.read.bind(source);
    source.read = async (maxBytes, options) => {
      const bytes = await read(maxBytes, options);
      setTimeout(() => controller.abort(new Error("cancelled")), 0);
      return bytes;
    };
    await expect(prepareAssistantFile(source, { decoders, signal: controller.signal })).rejects.toThrow("cancelled");
  });

  it("keeps a document with very many blank paragraphs", async () => {
    const result = await prepare("blank.docx", buildDocx(paragraph("a") + "<w:p/>".repeat(100_000) + paragraph("b")));
    expect(result.ok && result.file.payload).toEqual({ kind: "text", text: "a\n\nb" });
  });

  it("stops building text far past what a request can hold", async () => {
    const tooLong = "long.docx has more than 400 KB of text, which is all one request can include. Use a shorter document, or save it as PDF.";
    const run = `<w:r><w:t>${"y".repeat(200_000)}</w:t></w:r>`;
    expect(await prepare("long.docx", buildDocx(`<w:p>${run.repeat(10)}</w:p>`))).toEqual({ ok: false, message: tooLong });
    // One run of text too long to decode at all.
    expect(await prepare("long.docx", buildDocx(paragraph("y".repeat(5 * 1024 * 1024))))).toEqual({ ok: false, message: tooLong });
    const wide = `<w:tr>${`<w:tc><w:tcPr><w:gridSpan w:val="64"/></w:tcPr></w:tc>`.repeat(40_000)}</w:tr>`;
    expect(await prepare("long.docx", buildDocx(`<w:tbl>${wide}</w:tbl>`))).toEqual({ ok: false, message: tooLong });
  });

  it("refuses tables and elements nested past their limits", async () => {
    const tooDeep = { ok: false, message: "deep.docx is too deeply nested to read safely. Save it as PDF and add it again." };
    const tables = (depth: number) => buildDocx("<w:tbl><w:tr><w:tc>".repeat(depth) + paragraph("x") + "</w:tc></w:tr></w:tbl>".repeat(depth));
    expect((await prepare("deep.docx", tables(MAX_DOCX_TABLE_DEPTH))).ok).toBe(true);
    expect(await prepare("deep.docx", tables(MAX_DOCX_TABLE_DEPTH + 1))).toEqual(tooDeep);
    const elements = buildDocx("<w:sdt>".repeat(MAX_DOCX_DEPTH) + "</w:sdt>".repeat(MAX_DOCX_DEPTH));
    expect(await prepare("deep.docx", elements)).toEqual(tooDeep);
  });

  it("counts only the parts it reads towards the unpacked limit", async () => {
    const docx = buildDocx(paragraph("Figure 1"), { styles: `<w:style ${W_NS}/>` }, { "word/media/scheme.emf": new Uint8Array(10) });
    const large = patchZipEntry(docx, "word/media/scheme.emf", { statedSize: 65 * 1024 * 1024 });
    const result = await prepare("figures.docx", large);
    expect(result.ok && result.file.payload).toEqual({ kind: "text", text: "Figure 1" });
  });
});

describe("TIFF files built to use memory", () => {
  /** A 2 × 2 greyscale picture of one strip at offset 8, plus `extra` entries. */
  const tiff = (extra: [number, number, number, number][] = [], data = new Uint8Array([0, 80, 160, 255])) => rawTiff([
    [256, 3, 1, 2], [257, 3, 1, 2], [258, 3, 1, 8], [262, 3, 1, 1], [273, 4, 1, 8], [278, 3, 1, 2], [279, 4, 1, 4], ...extra
  ], data);

  it("reads only the tags it uses", async () => {
    // Were it read, this tag's values would run past the file.
    expect((await decodeTiff(tiff([[65000, 4, 1 << 20, 8]]))).ok).toBe(true);
  });

  it("caps the entries of an IFD and the values of a tag", async () => {
    const many = Array.from({ length: 600 }, (): [number, number, number, number] => [65000, 3, 1, 0]);
    expect(await decodeTiff(tiff(many))).toEqual({ ok: false, failure: "unsupported", detail: "more than 512 tags" });
    const values = 70_000;
    const long = rawTiff([
      [256, 3, 1, 2], [257, 3, 1, 2], [258, 3, 1, 8], [262, 3, 1, 1], [273, 4, values, 8], [279, 4, values, 8]
    ], new Uint8Array(values * 4));
    expect(await decodeTiff(long)).toEqual({ ok: false, failure: "unsupported", detail: "too many strips or tag values" });
  });

  it("caps samples per pixel", async () => {
    const wide = buildTiff({ width: 1, height: 1, strips: [new Uint8Array(1000)], samplesPerPixel: 1000, photometric: 1 });
    expect(await decodeTiff(wide)).toEqual({ ok: false, failure: "unsupported", detail: "1000 samples per pixel" });
  });

  it("caps the unpacked size of a tile before anything is allocated", async () => {
    const tiled = rawTiff([
      [256, 3, 1, 16], [257, 3, 1, 16], [258, 3, 1, 16], [259, 3, 1, 8], [262, 3, 1, 1], [277, 3, 1, 8],
      [322, 3, 1, 8192], [323, 3, 1, 8192], [324, 4, 1, 8], [325, 4, 1, 4]
    ], new Uint8Array([0x78, 0x9c, 3, 0]));
    expect(await decodeTiff(tiled)).toEqual({ ok: false, failure: "size", detail: "its strips or tiles are too large" });
  });

  it("refuses strips that are unpacked over and over", async () => {
    const data = new Uint8Array(100 + 32);
    const view = new DataView(data.buffer);
    for (let strip = 0; strip < 4; strip += 1) {
      view.setUint32(100 + strip * 4, 8, true);
      view.setUint32(116 + strip * 4, 100, true);
    }
    const shared = rawTiff([
      [256, 3, 1, 100], [257, 3, 1, 4], [258, 3, 1, 8], [262, 3, 1, 1], [273, 4, 4, 108], [278, 3, 1, 1], [279, 4, 4, 124]
    ], data);
    expect(await decodeTiff(shared)).toEqual({ ok: false, failure: "unsupported", detail: "strips that share data" });
  });
});

describe("large pictures", () => {
  it("can be cancelled while the pixels are worked on", { timeout: 60_000 }, async () => {
    const controller = new AbortController();
    const large = lineArtPixels(4096, 4096);
    const slow = fakeDecoders(() => {
      setTimeout(() => controller.abort(new Error("cancelled")), 0);
      return large;
    });
    await expect(prepareAssistantFile(fileSource("big.png", pngFile(8, 8)), { decoders: slow, signal: controller.signal })).rejects.toThrow("cancelled");
    expect(slow.encoded).toHaveLength(0);
  });
});
