/** Ordinary documents and pictures that must not lose or change what they say. */

import { describe, expect, it } from "vitest";
import { syntheticJpeg } from "../imageDrop/jpegTestImages";
import { testPng } from "../imageDrop/pngTestImages";
import {
  bmpHeader, buildDocx, fakeDecoders, fileSource, rawTiff, solidPixels
} from "./assistantFileTestHelpers";
import { classifyLineArt, downscalePixels, type RgbaPixels } from "./pixels";
import { prepareAssistantFile } from "./prepareAssistantFile";
import { decodeTiff } from "./tiffDecode";

const decoders = fakeDecoders(solidPixels(8, 8, [0, 0, 0, 255]));
const prepare = (name: string, bytes: Uint8Array | string) => prepareAssistantFile(fileSource(name, bytes), { decoders });

async function textOf(body: string, parts: Parameters<typeof buildDocx>[1] = {}): Promise<string> {
  const result = await prepare("a.docx", buildDocx(body, parts));
  if (!result.ok || result.file.payload.kind !== "text") throw new Error(result.ok ? "not text" : result.message);
  return result.file.payload.text;
}

const run = (text: string, props = "") => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (content: string, style = "") => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}${content}</w:p>`;

const m = (text: string) => `<m:r><w:rPr><w:rFonts w:ascii="Cambria Math"/></w:rPr><m:t>${text}</m:t></m:r>`;
const el = (name: string, content: string) => `<m:${name}>${content}</m:${name}>`;
const e = (content: string) => el("e", content);
const chr = (name: string, value: string) => `<m:${name} m:val="${value}"/>`;
const equation = (content: string) => p(`<m:oMath>${content}</m:oMath>`);

describe("Word equations", () => {
  it("writes the brackets, roots, operators, accents and bars Word stores as structure", async () => {
    const body = [
      equation(m("rate=k") + el("sSup", e(el("d", el("dPr", chr("begChr", "[") + chr("endChr", "]") + "<m:ctrlPr/>") + e(m("A")))) + el("sup", m("2")))),
      equation(m("2") + el("d", e(m("a+b")))),
      equation(el("d", el("dPr", chr("begChr", "⟨") + chr("sepChr", ",") + chr("endChr", "⟩")) + e(m("x")) + e(m("y")))),
      equation(el("d", e(m("x")) + e(m("y")))),
      equation(el("rad", el("radPr", chr("degHide", "1")) + "<m:deg/>" + e(m("x+1")))),
      equation(el("rad", el("deg", m("3")) + e(m("8")))),
      equation(el("nary", el("naryPr", chr("chr", "∑")) + el("sub", m("i=1")) + el("sup", m("n")) + e(el("sSub", e(m("x")) + el("sub", m("i")))))),
      equation(el("nary", el("naryPr", chr("subHide", "1")) + "<m:sub/><m:sup/>" + e(m("f")))),
      equation(el("acc", e(m("x"))) + el("acc", el("accPr", chr("chr", "⃗")) + e(m("v"))) + el("bar", el("barPr", chr("pos", "top")) + e(m("y")))),
      equation(el("sSup", e(m("e")) + el("sup", el("sSub", e(m("x")) + el("sub", m("i")))))),
      equation(el("f", el("fPr", chr("type", "noBar")) + el("num", m("n")) + el("den", m("k")))),
      equation(el("func", el("fName", el("limLow", e(m("lim")) + el("lim", m("x→0")))) + e(m("y")))),
      equation(el("m", el("mr", e(m("1")) + e(m("0"))) + el("mr", e(m("0")) + e(m("1")))))
    ].join("");
    expect((await textOf(body)).split("\n")).toEqual([
      "rate=k[A]<sup>2</sup>",
      "2(a+b)",
      "⟨x,y⟩",
      "(x|y)",
      "√(x+1)",
      "<sup>3</sup>√(8)",
      "∑<sub>i=1</sub><sup>n</sup> x<sub>i</sub>",
      "∫ f",
      "hat(x)vec(v)overbar(y)",
      "e<sup>x<sub>i</sub></sup>",
      "(n) atop (k)",
      "lim<sub>x→0</sub> y",
      "matrix(1, 0; 0, 1)"
    ]);
  });

  it("keeps the text of an element it does not know, and says so once after that equation", async () => {
    const unknown = el("phant", e(m("a"))) + el("borderBox", e(m("b")));
    const text = await textOf(equation(unknown) + equation(m("c")));
    expect(text).toBe("ab [equation may be incomplete]\nc");
  });
});

describe("Word styles", () => {
  const style = (type: string, id: string, rPr: string, basedOn = "", isDefault = false) =>
    `<w:style w:type="${type}" w:styleId="${id}"${isDefault ? ` w:default="1"` : ""}><w:name w:val="${id}"/>` +
    `${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ""}<w:pPr/><w:rPr>${rPr}</w:rPr></w:style>`;
  const symbol = `<w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/>`;
  const styles = [
    style("character", "Subscript", `<w:vertAlign w:val="subscript"/>`),
    style("character", "Child", `<w:b/>`, "Subscript"),
    style("character", "LoopA", "", "LoopB"),
    style("character", "LoopB", `<w:vertAlign w:val="superscript"/>`, "LoopA"),
    style("paragraph", "Greek", symbol),
    style("paragraph", "GreekBody", "", "Greek")
  ].join("");
  const named = (text: string, id: string, extra = "") => run(text, `<w:rStyle w:val="${id}"/>${extra}`);

  it("keeps subscript and Symbol letters set by a style, through basedOn", async () => {
    const body = p(run("H") + named("2", "Subscript") + run("O, D") + named("2", "Child") + run("O, Ca") + named("2+", "LoopA")) +
      p(run("a"), "GreekBody") +
      p(named("x", "Subscript", `<w:vertAlign w:val="baseline"/>`) + run("a", `<w:rFonts w:ascii="Arial"/>`), "Greek");
    expect(await textOf(body, { styles })).toBe("H<sub>2</sub>O, D<sub>2</sub>O, Ca<sup>2+</sup>\nα\nξa");
  });

  it("applies the default paragraph style, and styles in footnotes", async () => {
    const withDefault = style("paragraph", "Normal", symbol, "", true) + style("character", "Subscript", `<w:vertAlign w:val="subscript"/>`);
    const footnotes = `<w:footnote w:id="1">${p(named("b", "Subscript"))}</w:footnote>`;
    expect(await textOf(p(run("a") + `<w:r><w:footnoteReference w:id="1"/></w:r>`), { styles: withDefault, footnotes }))
      .toBe("α[1]\n\nFootnotes\n[1] <sub>β</sub>");
  });
});

describe("Word symbols, tables and text boxes", () => {
  const sym = (font: string, char: string) => `<w:r><w:sym w:font="${font}" w:char="${char}"/></w:r>`;

  it("keeps Word's arrows and real Unicode in Symbol runs", async () => {
    const both = `<w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/>`;
    const body = p(run("A ") + sym("Wingdings", "F0E0") + run(" B ") + sym("Wingdings", "F0DF") + sym("Wingdings", "F0F3")) +
      p(run("α → – a", both)) +
      p(run("a", `<w:rFonts w:ascii="Times New Roman" w:hAnsi="Symbol"/>`));
    expect(await textOf(body)).toBe("A → B ←⬄\nα → – α\na");
  });

  it("leaves out a deleted table cell and starts a row where Word does", async () => {
    const cell = (text: string, properties = "") => `<w:tc><w:tcPr>${properties}</w:tcPr>${p(run(text))}</w:tc>`;
    const body = `<w:tbl><w:tr>${cell("a")}${cell("gone", `<w:cellDel w:id="1" w:author="A"/>`)}${cell("b")}</w:tr>` +
      `<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${cell("c")}</w:tr></w:tbl>`;
    expect(await textOf(body)).toBe("a\tb\n\tc");
  });

  it("counts pictures inside a text box and beside one", async () => {
    const picture = `<w:drawing><a:graphic><pic:pic><pic:blipFill><a:blip r:embed="r1"/></pic:blipFill></pic:pic></a:graphic></w:drawing>`;
    const box = (content: string) => `<wps:wsp><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx></wps:wsp>`;
    const figure = `<w:r><w:drawing>${box(p(`<w:r>${picture}</w:r>`) + p(run("Figure 1.")))}</w:drawing></w:r>`;
    expect((await textOf(p(figure))).trimStart()).toBe("Figure 1.\n\n[This document has 1 picture that is not included here.]");
    const group = `<w:r><w:drawing><pic:pic/><c:chart r:id="r2"/>${box(p(run("Caption")))}</w:drawing></w:r>`;
    expect(await textOf(p(group))).toContain("[This document has 2 pictures that are not included here.]");
  });
});

describe("damaged pictures", () => {
  const damaged = (name: string) => ({
    ok: false, message: `${name} couldn't be read as a picture; it may be damaged. Open it and save it again as PNG or JPEG.`
  });

  it("refuses a PNG with damaged image data, which a webview would draw in part", async () => {
    expect((await prepare("whole.png", testPng({ width: 8, height: 8 }))).ok).toBe(true);
    const cut = testPng({ width: 8, height: 8, zlib: stream => stream.subarray(0, stream.length >> 1) });
    expect(await prepare("cut.png", cut)).toEqual(damaged("cut.png"));
    expect(await prepare("header.png", testPng({ width: 8, height: 8 }).subarray(0, 33))).toEqual(damaged("header.png"));
  });

  it("refuses a JPEG that is cut short", async () => {
    const jpeg = syntheticJpeg({ width: 8, height: 8 });
    expect(await prepare("partial.jpg", jpeg.subarray(0, jpeg.length - 20))).toEqual(damaged("partial.jpg"));
  });
});

describe("thin lines in transparent pictures", () => {
  /** Black lines one pixel wide every four columns, on nothing. */
  function transparentLines(width: number, height: number): RgbaPixels {
    const pixels = solidPixels(width, height, [0, 0, 0, 0]);
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 4) pixels.data[(y * width + x) * 4 + 3] = 255;
    return pixels;
  }

  it("stay as dark on the page as they would on white", async () => {
    const pixels = transparentLines(400, 40);
    const art = classifyLineArt(pixels);
    expect(art).toEqual({ lineArt: true, lightBackground: true });
    const scaled = await downscalePixels(pixels, 100, 10, { keepThinLines: { lightBackground: art.lightBackground } });
    // Black at this opacity, drawn on white.
    expect(255 - scaled.data[3]!).toBeLessThan(100);
  });

  it("does not take a white panel inside a transparent margin for a dark background", () => {
    const pixels = solidPixels(100, 100, [0, 0, 0, 0]);
    for (let y = 30; y < 70; y += 1) {
      for (let x = 30; x < 70; x += 1) pixels.data.set(x % 8 === 0 ? [0, 0, 0, 255] : [255, 255, 255, 255], (y * 100 + x) * 4);
    }
    expect(classifyLineArt(pixels)).toEqual({ lineArt: true, lightBackground: true });
  });
});

describe("greyscale pictures", () => {
  it("tells a noisy photograph from a drawing", () => {
    const pixels = solidPixels(200, 200, [0, 0, 0, 255]);
    let state = 0x2545f491;
    for (let index = 0; index < pixels.data.length; index += 4) {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      const grey = 90 + ((state >>> 0) % 101);
      pixels.data.set([grey, grey, grey], index);
    }
    expect(classifyLineArt(pixels).lineArt).toBe(false);
  });
});

describe("files read as they are stored", () => {
  it("reads text that starts with BM as text, and still knows a real BMP", async () => {
    for (const [name, text] of [["notes.txt", "BMIM-PF6 was dried under vacuum."], ["runs.csv", "BMS-1,12.5 mg,92 %,white solid\n"]] as const) {
      const result = await prepare(name, text);
      expect(result.ok && result.file.payload).toEqual({ kind: "text", text });
    }
    expect(await prepare("scan.txt", bmpHeader(8, 4))).toEqual({
      ok: false, message: "scan.txt is a picture, not a text file. Rename it to end in .bmp and add it again."
    });
  });

  it("reads a last strip shorter than the others", async () => {
    const tiff = rawTiff([
      [256, 3, 1, 2], [257, 3, 1, 3], [258, 3, 1, 8], [262, 3, 1, 1], [273, 4, 2, 14], [278, 3, 1, 2], [279, 4, 2, 22]
    ], new Uint8Array([0, 50, 100, 150, 200, 250, 8, 0, 0, 0, 12, 0, 0, 0, 4, 0, 0, 0, 2, 0, 0, 0]));
    const result = await decodeTiff(tiff);
    expect(result.ok && Array.from(result.pixels.data.filter((_, index) => index % 4 === 0))).toEqual([0, 50, 100, 150, 200, 250]);
  });

  it("refuses a TIFF with its bits in reverse order", async () => {
    const tiff = rawTiff([
      [256, 3, 1, 8], [257, 3, 1, 1], [258, 3, 1, 1], [262, 3, 1, 1], [266, 3, 1, 2], [273, 4, 1, 8], [279, 4, 1, 1]
    ], new Uint8Array([1]));
    expect(await decodeTiff(tiff)).toEqual({ ok: false, failure: "unsupported", detail: "reversed bit order" });
  });
});
