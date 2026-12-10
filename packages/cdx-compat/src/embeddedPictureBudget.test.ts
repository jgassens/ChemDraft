import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import type { FlateStreamHandler } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, DocumentObject, UnknownCompatibilityObject } from "@chemdraft/chem-core";
import { INFLATE_SLICE_BYTES, MAX_DEFLATE_EXPANSION, MAX_INFLATE_OVERSHOOT_BYTES, PNG_SURPLUS_IMAGE_DATA_BYTES } from "./embeddedPictureChecks";
import { embeddedPictureCheckBudget, readEmbeddedPicture, type EmbeddedPictureCheckBudget } from "./embeddedPictures";
import {
  EMBEDDED_PICTURE_CHECK_BUDGET_BYTES, importCdx, openChemDraftPayload, type ChemDraftOpenResult
} from "./index";
import { DHT, DQT, JFIF, SCAN, SOS, cdxml, embedded, hexUpper, jpeg, jpegOf, png, pngChunk, segment, type ReleaseFixture } from "./testSupport/embeddedPictureCases";

// The bound is checked by counting what is inflated, not by timing: every Inflate the checks make
// reports each piece of output here before the checks see it. `unreported` counts output a push wrote
// and never handed over because it threw first (a stored block is copied before its NLEN is checked):
// fflate's `s.b` is the output written so far, so it is read before and after the push.
const inflated = vi.hoisted(() => ({ bytes: 0, unreported: 0 }));
vi.mock("fflate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fflate")>();
  class CountingInflate extends actual.Inflate {
    private handedOver = false;
    constructor(ondata?: FlateStreamHandler) {
      super((chunk, final) => {
        this.handedOver = true;
        inflated.bytes += chunk.length;
        ondata?.(chunk, final);
      });
    }
    override push(chunk: Uint8Array, final?: boolean): void {
      const written = () => Number((this as unknown as { s: { b: number } }).s.b);
      const before = written();
      this.handedOver = false;
      try {
        super.push(chunk, final);
      } catch (error) {
        if (!this.handedOver) inflated.unreported += written() - before;
        throw error;
      }
    }
  }
  return { ...actual, Inflate: CountingInflate };
});

beforeEach(() => {
  inflated.bytes = 0;
  inflated.unreported = 0;
});

const u32 = (value: number) => [value >>> 24 & 255, value >>> 16 & 255, value >>> 8 & 255, value & 255];

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A PNG of all-zero rows (filter byte 0, black pixels): `rows` is the size its image data inflates to. */
function zeroPng(width: number, height: number, colourType: number, channels: number): { bytes: Uint8Array; rows: number } {
  const rows = height * (1 + width * channels);
  const zlib = deflateSync(new Uint8Array(rows), { level: 9 });
  const bytes = concat([
    Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", [...u32(width), ...u32(height), 8, colourType, 0, 0, 0]),
    pngChunk("IDAT", zlib),
    pngChunk("IEND", [])
  ]);
  return { bytes, rows };
}

// 8192 × 8192 greyscale: within every per-picture limit, about 64 MiB of image data from about 65 KB of PNG.
const large = zeroPng(8192, 8192, 0, 1);
const LARGE_ROWS = 8192 * (1 + 8192);

/**
 * A binary CDX of one page holding an embedded object for each id, each with `png` as its PNG property
 * (0x0A70; a property of 64 KiB or more takes the long form, 0xFFFF and a 32-bit length).
 */
function cdxOfPictures(ids: readonly number[], picture: Uint8Array): Uint8Array {
  const u16 = (value: number) => [value & 255, value >>> 8 & 255];
  const le32 = (value: number) => [...u16(value), ...u16(value >>> 16)];
  const ascii = (text: string) => Array.from(text, character => character.charCodeAt(0));
  const property = (tag: number, bytes: Uint8Array | readonly number[]) =>
    concat([Uint8Array.from([...u16(tag), ...(bytes.length < 0xffff ? u16(bytes.length) : [255, 255, ...le32(bytes.length)])]), Uint8Array.from(bytes)]);
  const object = (tag: number, objectId: number, inner: Uint8Array[]) =>
    concat([Uint8Array.from([...u16(tag), ...le32(objectId)]), ...inner, Uint8Array.from([0, 0])]);
  const coord = (value: number) => le32(Math.round(value * 65536));
  // Binary rectangles are top/left/bottom/right: BoundingBox "0 0 20 10".
  const rectangle = (top: number, left: number, bottom: number, right: number) => property(0x0204, [top, left, bottom, right].flatMap(coord));
  const header = Uint8Array.from([...ascii("VjCD0100"), 4, 3, 2, 1, ...Array<number>(10).fill(0)]);
  const pictures = ids.map(id => object(0x8009, id, [rectangle(0, 0, 10, 20), property(0x0a70, picture)]));
  return concat([header, object(0x8000, 0, [object(0x8001, 1, [rectangle(0, 0, 612, 792), ...pictures])])]);
}

const fixture = JSON.parse(readFileSync(new URL("./testSupport/embeddedPictureRelease.json", import.meta.url), "utf8")) as ReleaseFixture;
/** Release's placeholder for an embedded object with BoundingBox "0 0 20 10" (source id 70 of a fixture case). */
const releaseTemplate = (() => {
  const entry = fixture.cases.find(item => item.name === "not shown: PNG cut short")!;
  const pages = JSON.parse(entry.result.pages!) as ChemDraftDocument["pages"];
  return pages[0]!.objects.find(object => object.compatibility?.originalId === "70") as UnknownCompatibilityObject;
})();
expect(releaseTemplate.raw).toMatchObject({ attributes: { BoundingBox: "0 0 20 10" } });

/** Release's placeholder for source id `id` holding `attribute`="`text`", at the placeholder id the import gave it. */
function releasePlaceholder(id: string, objectId: string, attribute: "PNG" | "JPEG", text: string): UnknownCompatibilityObject {
  return {
    ...releaseTemplate, id: objectId, compatibility: { ...releaseTemplate.compatibility!, originalId: id },
    raw: { name: "embeddedobject", children: [], attributes: { id, BoundingBox: "0 0 20 10", [attribute]: text } }
  };
}

const allObjects = (document: ChemDraftDocument) => document.pages.flatMap(page => page.objects);
const bySourceId = (document: ChemDraftDocument, id: string): DocumentObject => {
  const found = allObjects(document).find(object => object.compatibility?.originalId === id);
  expect(found, `object for source id ${id}`).toBeDefined();
  return found!;
};
const isPicture = (object: DocumentObject) => object.type === "graphic" && object.graphicKind === "image";
const budgetWarnings = (result: ChemDraftOpenResult) => result.warnings.filter(warning => warning.code === "cdxml.embedded_pictures_over_check_budget");
const overBudget = (format: string) =>
  `its ${format} data is kept but not shown because this document's pictures together are too large to check when opening it`;

describe("one budget bounds the work of checking a document's pictures when it is opened", () => {
  const count = 64;
  const ids = Array.from({ length: count }, (_, index) => String(100 + index));
  const text = hexUpper(large.bytes);
  const source = cdxml(...ids.map(id => embedded(id, `BoundingBox="0 0 20 10" PNG="${text}"`)));
  // The first three fit (3 × 64 MiB and a little); the fourth would pass 256 MiB.
  const fits = Math.floor(EMBEDDED_PICTURE_CHECK_BUDGET_BYTES / LARGE_ROWS);

  it("the large picture is one an ordinary per-picture check accepts", () => {
    expect(large.rows).toBe(LARGE_ROWS);
    expect(large.bytes.length).toBeLessThan(128 * 1024);
    expect(fits).toBe(3);
    expect(readEmbeddedPicture({ BoundingBox: "0 0 20 10", PNG: text })).toHaveProperty("picture");
    expect(inflated.bytes).toBe(LARGE_ROWS);
  });

  function expectBounded(result: ChemDraftOpenResult, format: "CDXML" | "CDX"): void {
    // Inflated no more than the budget in total: exactly the pictures that fit, each once.
    expect(inflated.bytes).toBeLessThanOrEqual(EMBEDDED_PICTURE_CHECK_BUDGET_BYTES);
    expect(inflated.bytes).toBe(fits * LARGE_ROWS);
    const document = result.document!;
    expect(document, JSON.stringify(result.warnings.slice(0, 3))).toBeDefined();
    ids.forEach((id, index) => {
      const object = bySourceId(document, id);
      if (index < fits) {
        expect(isPicture(object), `picture ${id} is shown`).toBe(true);
        return;
      }
      // Past the budget: exactly release's placeholder, its PNG text as the file held it.
      if (format === "CDXML") {
        expect(object).toEqual(releasePlaceholder(id, object.id, "PNG", text));
        return;
      }
      // The binary reader writes the PNG property as the same hex text, and keeps nothing else beside it.
      const placeholder = object as UnknownCompatibilityObject;
      expect(placeholder.type).toBe("unknown-compatibility-object");
      expect((placeholder.raw as { attributes: Record<string, string> }).attributes.PNG).toBe(text);
      expect(placeholder.compatibility?.unknown).toEqual({});
    });
    const skipped = count - fits;
    const perObject = result.warnings.filter(warning => warning.code === "cdxml.embedded_picture_not_shown");
    expect(perObject.map(warning => warning.message)).toEqual(ids.slice(fits).map(id =>
      `${format} embedded object ${id} is kept as a placeholder box: ${overBudget("PNG")}.`));
    expect(budgetWarnings(result).map(warning => warning.message)).toEqual([
      `${skipped} pictures are kept but not shown: together they are too large to check when opening this document.`
    ]);
  }

  it("CDXML: inflates no more than the budget, shows what fits, keeps the rest as release's placeholders and counts them", { timeout: 120_000 }, () => {
    expectBounded(openChemDraftPayload(source), "CDXML");
  });

  it("binary CDX: the same budget, the same outcome", { timeout: 120_000 }, () => {
    expectBounded(importCdx(cdxOfPictures(ids.map(Number), large.bytes)), "CDX");
  });

  it("the budget is per import: opening the document again checks the same pictures again", { timeout: 120_000 }, () => {
    expectBounded(openChemDraftPayload(source), "CDXML");
    inflated.bytes = 0;
    expectBounded(openChemDraftPayload(source), "CDXML");
  });

  it("a JPEG shares the budget: one whose declared pixels pass what is left is kept, a small one after it is shown", { timeout: 120_000 }, () => {
    const [height, width] = [3000, 8000];
    const big = jpegOf(JFIF, DQT, segment(0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]), DHT, SOS, SCAN);
    const small = jpeg();
    const document = openChemDraftPayload(cdxml(
      ...ids.slice(0, fits).map(id => embedded(id, `BoundingBox="0 0 20 10" PNG="${text}"`)),
      embedded("200", `BoundingBox="0 0 20 10" JPEG="${hexUpper(big)}"`),
      embedded("201", `BoundingBox="0 0 20 10" JPEG="${hexUpper(small)}"`)
    ));
    const object = bySourceId(document.document!, "200");
    expect(object).toEqual(releasePlaceholder("200", object.id, "JPEG", hexUpper(big)));
    expect(isPicture(bySourceId(document.document!, "201"))).toBe(true);
    expect(budgetWarnings(document).map(warning => warning.message)).toEqual([
      "1 picture is kept but not shown: together with this document's other pictures, it is too large to check when opening this document."
    ]);
  });
});

describe("ordinary figures never reach the budget", () => {
  it("a 4000 × 3000 RGB PNG, a 17 MiB PNG and a JPEG in one document are all shown, with no budget warning", { timeout: 120_000 }, () => {
    const photo = zeroPng(4000, 3000, 2, 3);
    const seventeen = png({ width: 2, height: 1, filler: 17 * 1024 * 1024 - png().length - 12 });
    const result = openChemDraftPayload(cdxml(
      embedded("80", `BoundingBox="0 0 20 10" PNG="${hexUpper(photo.bytes)}"`),
      embedded("81", `BoundingBox="0 0 20 10" PNG="${hexUpper(seventeen)}"`),
      embedded("82", `BoundingBox="0 0 20 10" JPEG="${hexUpper(jpeg())}"`)
    ));
    for (const id of ["80", "81", "82"]) expect(isPicture(bySourceId(result.document!, id)), `picture ${id}`).toBe(true);
    expect(budgetWarnings(result)).toEqual([]);
    expect(inflated.bytes).toBe(photo.rows + 7);
  });
});

describe("each picture's share of the budget", () => {
  const budget = (remaining: number): EmbeddedPictureCheckBudget => ({ remaining, skipped: 0 });
  const read = (attributes: Record<string, string>, of: EmbeddedPictureCheckBudget) => readEmbeddedPicture({ BoundingBox: "0 0 20 10", ...attributes }, of);

  it("starts at 256 MiB for each import", () => {
    expect(EMBEDDED_PICTURE_CHECK_BUDGET_BYTES).toBe(256 * 1024 * 1024);
    expect(embeddedPictureCheckBudget()).toEqual({ remaining: EMBEDDED_PICTURE_CHECK_BUDGET_BYTES, skipped: 0 });
  });

  it("a PNG takes the size its IHDR gives its image data; with less left, nothing is inflated", () => {
    // 2 × 1 RGB: one row of a filter byte and 6 bytes.
    const enough = budget(7);
    expect(read({ PNG: hexUpper(png()) }, enough)).toHaveProperty("picture");
    expect(enough).toEqual({ remaining: 0, skipped: 0 });
    expect(inflated.bytes).toBe(7);
    inflated.bytes = 0;
    const short = budget(6);
    expect(read({ PNG: hexUpper(png()) }, short)).toEqual({ reason: overBudget("PNG") });
    expect(short).toEqual({ remaining: 6, skipped: 1 });
    expect(inflated.bytes).toBe(0);
  });

  it("a PNG that fails its checks is still charged; one the picture limits refuse is not, and keeps its reason", () => {
    const damaged = budget(100);
    const adler = png({ damage: zlib => { const copy = Uint8Array.from(zlib); copy[copy.length - 1] ^= 1; return copy; } });
    expect(read({ PNG: hexUpper(adler) }, damaged)).toEqual({ reason: "its PNG data cannot be shown (its image data is damaged (its Adler-32 checksum does not match))" });
    expect(damaged).toEqual({ remaining: 93, skipped: 0 });
    inflated.bytes = 0;
    const wide = concat([png().subarray(0, 8), pngChunk("IHDR", [...u32(20_000), ...u32(1), 8, 2, 0, 0, 0]), png().subarray(33)]);
    const limited = budget(100);
    expect(read({ PNG: hexUpper(wide) }, limited)).toEqual({ reason: "its PNG data cannot be shown (it is 20000 x 1 pixels; the limit is 16384 pixels on a side)" });
    expect(limited).toEqual({ remaining: 100, skipped: 0 });
    expect(inflated.bytes).toBe(0);
  });

  it("inflating stops at the first slice that passes what is left: data past its header's size is not shown, and takes all that was left", () => {
    // IHDR gives one row (7 bytes); the data holds ten, within the surplus a PNG is otherwise allowed.
    const surplus = png({ width: 2, height: 10, ihdrHeight: 1 });
    expect(read({ PNG: hexUpper(surplus) }, budget(1000))).toHaveProperty("picture");
    inflated.bytes = 0;
    const tight = budget(20);
    expect(read({ PNG: hexUpper(surplus) }, tight)).toEqual({ reason: overBudget("PNG") });
    expect(tight).toEqual({ remaining: 0, skipped: 1 });
    // Its data is one stored block of 70 bytes, written whole: charged all of it, past the 20 left.
    expect(inflated.bytes).toBe(70);
    expect(inflated.bytes).toBeLessThanOrEqual(20 + MAX_INFLATE_OVERSHOOT_BYTES);
  });

  /** A PNG whose IHDR gives one 2-pixel RGB row (7 bytes) and whose image data is `zlib`, in one IDAT or one IDAT per byte. */
  const oneRowPngs = (zlib: Uint8Array): Array<[string, Uint8Array]> => {
    const header = [...u32(2), ...u32(1), 8, 2, 0, 0, 0];
    const start = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header)];
    return [
      ["one IDAT", concat([...start, pngChunk("IDAT", zlib), pngChunk("IEND", [])])],
      ["one-byte IDATs", concat([...start, ...Array.from(zlib, byte => pngChunk("IDAT", [byte])), pngChunk("IEND", [])])]
    ];
  };

  it("names its worst overshoot: one slice at the most any deflate data expands, and the one stored block a slice can complete", () => {
    expect(INFLATE_SLICE_BYTES).toBe(1024);
    expect(MAX_DEFLATE_EXPANSION).toBe(1044);
    expect(MAX_INFLATE_OVERSHOOT_BYTES).toBe(1024 * 1044 + 65_535);
  });

  it("a worst-case stream (long runs of zeros) overshoots its allowance by at most one slice's output", () => {
    // 64 MiB of zeros compressed about a thousand to one, near DEFLATE's most: about 64 KB of data.
    const zlib = deflateSync(new Uint8Array(64 * 1024 * 1024), { level: 9 });
    expect(64 * 1024 * 1024 / zlib.length).toBeGreaterThan(1000);
    for (const [name, bytes] of oneRowPngs(zlib)) {
      for (const remaining of [20, 1000, 100_000, EMBEDDED_PICTURE_CHECK_BUDGET_BYTES]) {
        inflated.bytes = 0;
        const of = budget(remaining);
        const result = read({ PNG: hexUpper(bytes) }, of);
        // The picture's own allowance is its 7 bytes and the surplus; the budget's is what is left.
        const allowance = Math.min(7 + PNG_SURPLUS_IMAGE_DATA_BYTES, remaining);
        expect(inflated.bytes, `${name}, ${remaining} left`).toBeGreaterThan(allowance);
        expect(inflated.bytes - allowance, `${name}, ${remaining} left`).toBeLessThanOrEqual(INFLATE_SLICE_BYTES * MAX_DEFLATE_EXPANSION);
        expect(result).toEqual(remaining < 7 + PNG_SURPLUS_IMAGE_DATA_BYTES
          ? { reason: overBudget("PNG") }
          : { reason: "its PNG data cannot be shown (its image data inflates to more than the 7 bytes its header gives)" });
        // Charged what was inflated, which is more than was allowed.
        expect(of.remaining, `${name}, ${remaining} left`).toBe(Math.max(0, remaining - inflated.bytes));
      }
    }
  });

  it("stored blocks overshoot by at most the stated bound: a whole stored block is written at once", () => {
    // 256 KiB of zeros, uncompressed: stored blocks of 65,535 bytes, each written whole once it is all in.
    const zlib = deflateSync(new Uint8Array(256 * 1024), { level: 0 });
    for (const [name, bytes] of oneRowPngs(zlib)) {
      for (const remaining of [20, 70_000, EMBEDDED_PICTURE_CHECK_BUDGET_BYTES]) {
        inflated.bytes = 0;
        read({ PNG: hexUpper(bytes) }, budget(remaining));
        const allowance = Math.min(7 + PNG_SURPLUS_IMAGE_DATA_BYTES, remaining);
        expect(inflated.bytes, `${name}, ${remaining} left`).toBeGreaterThan(allowance);
        expect(inflated.bytes - allowance, `${name}, ${remaining} left`).toBeLessThanOrEqual(MAX_INFLATE_OVERSHOOT_BYTES);
      }
    }
  });

  describe("a PNG whose inflating fails part way is charged its whole allowance", () => {
    // IHDR gives one 2-pixel RGB row (7 bytes); the data starts with a stored block of about 64 KiB of
    // zeros whose NLEN is wrong. fflate copies the block before its NLEN is checked, so that copy is never
    // handed over.
    const zlib = Uint8Array.from(deflateSync(new Uint8Array(65_535), { level: 0 }));
    expect(zlib[2]! & 6, "a stored block").toBe(0);
    const block = zlib[3]! | (zlib[4]! << 8);
    expect(block).toBeGreaterThan(65_000);
    zlib[5] ^= 1;
    const header = [...u32(2), ...u32(1), 8, 2, 0, 0, 0];
    const badNlen = concat([
      Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header), pngChunk("IDAT", zlib), pngChunk("IEND", [])
    ]);
    const nlenReason = "its PNG data cannot be shown (its image data is damaged (its deflate data has a stored block's length and its check (NLEN) do not match))";
    const allowance = 7 + PNG_SURPLUS_IMAGE_DATA_BYTES;

    it("a stored block with a wrong NLEN is refused and charged the size its IHDR gives plus the surplus", () => {
      const of = budget(1_000_000);
      expect(read({ PNG: hexUpper(badNlen) }, of)).toEqual({ reason: nlenReason });
      // The block was written but never handed over: work the checks could not count.
      expect(inflated.bytes).toBe(0);
      expect(inflated.unreported).toBe(block);
      expect(of).toEqual({ remaining: 1_000_000 - allowance, skipped: 0 });
    });

    it("with less left than its allowance, it is charged all that was left", () => {
      const of = budget(100);
      expect(read({ PNG: hexUpper(badNlen) }, of)).toEqual({ reason: nlenReason });
      expect(of).toEqual({ remaining: 0, skipped: 0 });
    });

    it("several in one document cannot push the work done past the budget plus one slice", () => {
      // Room for ten such pictures and a little; forty are read against the one budget, as an import does.
      const total = 10 * allowance + 100;
      const of = budget(total);
      const results = Array.from({ length: 40 }, () => read({ PNG: hexUpper(badNlen) }, of));
      // Ten fit whole, the eleventh takes the 100 bytes left, and the rest are not inflated at all.
      expect(results.slice(0, 11)).toEqual(Array(11).fill({ reason: nlenReason }));
      expect(results.slice(11)).toEqual(Array(29).fill({ reason: overBudget("PNG") }));
      expect(of).toEqual({ remaining: 0, skipped: 29 });
      const work = inflated.bytes + inflated.unreported;
      expect(work).toBe(11 * block);
      expect(work).toBeLessThanOrEqual(total + MAX_INFLATE_OVERSHOOT_BYTES);
    });

    it("in a document the pictures stay release's placeholders with their reason, and opening it does not throw", () => {
      const text = hexUpper(badNlen);
      const result = openChemDraftPayload(cdxml(...["90", "91", "92"].map(id => embedded(id, `BoundingBox="0 0 20 10" PNG="${text}"`))));
      for (const id of ["90", "91", "92"]) {
        const object = bySourceId(result.document!, id);
        expect(object).toEqual(releasePlaceholder(id, object.id, "PNG", text));
      }
      expect(result.warnings.filter(warning => warning.code === "cdxml.embedded_picture_not_shown").map(warning => warning.message))
        .toEqual(["90", "91", "92"].map(id => `CDXML embedded object ${id} is kept as a placeholder box: ${nlenReason}.`));
      expect(budgetWarnings(result)).toEqual([]);
    });
  });

  it("a JPEG takes width × height × components, before its other checks, whether it then passes or not", () => {
    // jpeg(): 3 × 2 pixels, 3 components.
    const enough = budget(18);
    expect(read({ JPEG: hexUpper(jpeg()) }, enough)).toHaveProperty("picture");
    expect(enough).toEqual({ remaining: 0, skipped: 0 });
    const short = budget(17);
    expect(read({ JPEG: hexUpper(jpeg()) }, short)).toEqual({ reason: overBudget("JPEG") });
    expect(short).toEqual({ remaining: 17, skipped: 1 });
    const noTables = budget(100);
    const result = read({ JPEG: hexUpper(jpegOf(JFIF, segment(0xc0, [8, 0, 2, 0, 3, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]), DHT, SOS, SCAN)) }, noTables);
    expect(result).toEqual({ reason: "its JPEG data cannot be shown (it has no quantization table (DQT))" });
    expect(noTables).toEqual({ remaining: 82, skipped: 0 });
  });

  it("malformed data stays a placeholder reason, never a throw, whatever is left", () => {
    for (const remaining of [0, 1, EMBEDDED_PICTURE_CHECK_BUDGET_BYTES]) {
      const cases: Array<Record<string, string>> = [{ PNG: "89504E47" }, { JPEG: "FFD8FFD9" }, { PNG: hexUpper(png()).slice(0, 80) }];
      for (const attributes of cases) {
        expect(() => read(attributes, budget(remaining))).not.toThrow();
        expect(read(attributes, budget(remaining))).toHaveProperty("reason");
      }
    }
  });
});
