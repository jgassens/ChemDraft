import { strToU8, zipSync, type Zippable } from "fflate";
import { describe, expect, it } from "vitest";
import {
  buildDocx, compoundFile, fakeDecoders, fileSource, patchZipEntry, solidPixels, wordDocumentXml
} from "./assistantFileTestHelpers";
import { MAX_DOCX_ENTRIES } from "./docxText";
import { TextBudget, TextBuilder } from "./docxTextBuilder";
import { prepareAssistantFile } from "./prepareAssistantFile";

const decoders = fakeDecoders(solidPixels(1, 1, [0, 0, 0, 255]));
const prepare = (name: string, bytes: Uint8Array, signal?: AbortSignal) =>
  prepareAssistantFile(fileSource(name, bytes), { decoders, ...(signal ? { signal } : {}) });
const run = (text: string, props = "") => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const sub = (text: string) => run(text, `<w:vertAlign w:val="subscript"/>`);
const sup = (text: string) => run(text, `<w:vertAlign w:val="superscript"/>`);
const cell = (...paragraphs: string[]) => `<w:tc><w:tcPr><w:tcW w:w="2000"/></w:tcPr>${paragraphs.map(p => `<w:p>${p}</w:p>`).join("")}</w:tc>`;

const BODY = [
  `<w:p>${run("Water is H")}${sub("2")}${run("O and m")}${sup("2")}${run(".")}<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="2"/></w:r></w:p>`,
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:rPr><w:del w:id="9" w:author="A"/></w:rPr></w:pPr>` +
    `${run("Kept ")}<w:del w:id="1" w:author="A"><w:r><w:delText>removed </w:delText></w:r></w:del>` +
    `<w:ins w:id="2" w:author="A"><w:r><w:t>added</w:t></w:r></w:ins>` +
    `<w:moveFrom w:id="3" w:author="A"><w:r><w:t>moved away</w:t></w:r></w:moveFrom>` +
    `<w:r><w:tab/><w:t>after tab</w:t><w:br/><w:t>next line</w:t></w:r></w:p>`,
  `<w:p>${run("Angle ")}<w:r><w:sym w:font="Symbol" w:char="F061"/></w:r>${run("b", `<w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/>`)}` +
    `${run(" at 25 ")}<w:r><w:sym w:font="Symbol" w:char="F0B0"/></w:r>${run("C &amp; &#x2192; done")}<w:r><w:endnoteReference w:id="1"/></w:r></w:p>`,
  `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
    `<w:tr>${cell(run("Compound"))}${cell(run("Yield"))}</w:tr>` +
    `<w:tr>${cell(run("NaHCO") + sub("3"), run("second para"))}${cell(run("92%"))}</w:tr>` +
    `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p>${run("spans both")}</w:p></w:tc></w:tr>` +
    `<w:tr><w:trPr><w:del w:id="5" w:author="A"/></w:trPr>${cell(`<w:del w:id="6" w:author="A"><w:r><w:delText>gone</w:delText></w:r></w:del>`)}${cell("")}</w:tr>` +
    `</w:tbl>`,
  `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic/></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice>` +
    `<mc:Fallback><w:pict><v:shape><v:imagedata r:id="rId5"/></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>` +
    `<w:r><w:drawing><wps:txbx><w:txbxContent><w:p>${run("Box text")}</w:p></w:txbxContent></wps:txbx></w:drawing></w:r>` +
    `<w:r><w:object><v:shape><v:imagedata r:id="rId6"/></v:shape></w:object></w:r>` +
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>` +
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("7")}<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`,
  `<w:p><m:oMath><m:sSub><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub></m:sSub>` +
    `<m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath></w:p>`
].join("");

const FOOTNOTES = `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
  `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
  `<w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r>${run(" See ref. ")}${sup("13")}${run("C data.")}</w:p></w:footnote>`;
const ENDNOTES = `<w:endnote w:id="1"><w:p><w:r><w:endnoteRef/></w:r>${run("Endnote text.")}</w:p></w:endnote>`;

const EXPECTED = [
  "Water is H<sub>2</sub>O and m<sup>2</sup>.[1]",
  "Kept added\tafter tab",
  "next line",
  "Angle αβ at 25 °C & → done[E1]",
  "Compound\tYield",
  "NaHCO<sub>3</sub> second para\t92%",
  "spans both\t",
  "Box text",
  "7",
  "x<sub>i</sub>(a)/(b)",
  "",
  "Footnotes",
  "[1] See ref. <sup>13</sup>C data.",
  "",
  "Endnotes",
  "[E1] Endnote text.",
  "",
  "[This document has 2 pictures that are not included here.]"
].join("\n");

describe("Word documents", () => {
  it("reads the body in order with tables, notes, tracked changes, symbols, subscripts and a picture count", async () => {
    const result = await prepare("Report.DOCX", buildDocx(BODY, { footnotes: FOOTNOTES, endnotes: ENDNOTES }));
    expect(result).toEqual({
      ok: true,
      file: { name: "Report.DOCX", kind: "document", byteSize: new TextEncoder().encode(EXPECTED).length, payload: { kind: "text", text: EXPECTED } }
    });
  });

  it("finds the main part through the package relationships", async () => {
    const files: Zippable = {
      "_rels/.rels": strToU8(`<Relationships><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="/main/doc.xml"/></Relationships>`),
      "main/doc.xml": strToU8(wordDocumentXml(`<w:p>${run("Elsewhere")}</w:p>`))
    };
    const result = await prepare("moved.docx", zipSync(files));
    expect(result.ok && result.file.payload).toEqual({ kind: "text", text: "Elsewhere" });
  });

  it("refuses a password-protected file and an older Word file", async () => {
    expect(await prepare("secret.docx", compoundFile("EncryptedPackage"))).toEqual({
      ok: false, message: "secret.docx is password-protected. Save a copy without a password as .docx or PDF and add it again."
    });
    expect(await prepare("old.docx", compoundFile("WordDocument"))).toEqual({
      ok: false, message: "old.docx is an older Word file. Save it as .docx or PDF and add it again."
    });
    expect(await prepare("old.doc", compoundFile("WordDocument"))).toEqual({
      ok: false, message: "old.doc is an older Word file. Save it as .docx or PDF and add it again."
    });
    const encrypted = patchZipEntry(buildDocx(`<w:p>${run("x")}</w:p>`), "word/document.xml", { flags: 1 });
    expect(await prepare("zipcrypto.docx", encrypted)).toMatchObject({ ok: false, message: expect.stringContaining("is password-protected") });
  });

  it("refuses a zip that is not a Word document, and a damaged one", async () => {
    expect(await prepare("sheet.docx", zipSync({ "xl/workbook.xml": strToU8("<workbook/>") }))).toEqual({
      ok: false, message: "sheet.docx isn't a Word document. Save it as .docx or PDF and add it again."
    });
    const whole = buildDocx(`<w:p>${run("x")}</w:p>`);
    expect(await prepare("cut.docx", whole.subarray(0, whole.length - 40))).toEqual({
      ok: false, message: "cut.docx is damaged and can't be read. Open it in Word, save it again, and add it again."
    });
    expect(await prepare("broken.docx", buildDocx(`<w:p><w:r><w:t>unclosed</w:r></w:p>`))).toMatchObject({
      ok: false, message: expect.stringContaining("broken.docx is damaged")
    });
  });

  it("stops a part that unpacks to far more than the archive says", async () => {
    const docx = buildDocx("", {}, { "word/document.xml": strToU8(wordDocumentXml(`<w:p>${run("x".repeat(4 * 1024 * 1024))}</w:p>`)) });
    const lying = patchZipEntry(docx, "word/document.xml", { statedSize: 2000 });
    expect(await prepare("bomb.docx", lying)).toEqual({
      ok: false, message: "bomb.docx unpacks to more than it says it holds, so it can't be read safely. Save it as PDF and add it again."
    });
  });

  it("refuses a part that states more than the unpacked limit, before unpacking", async () => {
    const huge = patchZipEntry(buildDocx(`<w:p>${run("x")}</w:p>`), "word/document.xml", { statedSize: 64 * 1024 * 1024 + 1 });
    expect(await prepare("huge.docx", huge)).toEqual({
      ok: false, message: "huge.docx unpacks to more than 64.0 MB, so it can't be read safely. Save it as PDF and add it again."
    });
  });

  it("allows the entry limit and refuses one more", async () => {
    const fill = (count: number): Zippable => Object.fromEntries(Array.from({ length: count }, (_, index) => [`customXml/item${index}.xml`, new Uint8Array(1)]));
    // The package already holds four parts.
    expect((await prepare("many.docx", buildDocx(`<w:p>${run("ok")}</w:p>`, {}, fill(MAX_DOCX_ENTRIES - 4)))).ok).toBe(true);
    expect(await prepare("too-many.docx", buildDocx(`<w:p>${run("ok")}</w:p>`, {}, fill(MAX_DOCX_ENTRIES - 3)))).toEqual({
      ok: false, message: "too-many.docx holds more than 2000 parts, so it can't be read safely. Save it as PDF and add it again."
    });
  });

  it("refuses a document with only pictures, and one whose text is too long", async () => {
    expect(await prepare("figures.docx", buildDocx(`<w:p><w:r><w:drawing><pic:pic/></w:drawing></w:r></w:p>`))).toEqual({
      ok: false, message: "figures.docx has no text, only pictures. Save it as PDF to include them, and add that."
    });
    expect(await prepare("long.docx", buildDocx(`<w:p>${run("y".repeat(400 * 1024 + 1))}</w:p>`))).toEqual({
      ok: false,
      message: "long.docx has just over 400 KB of text, and one request can include at most 400 KB. Use a shorter document, or save it as PDF."
    });
  });

  it("stops unpacking part-way when cancelled", async () => {
    // Seeded noise as words: hundreds of KB compressed, so it unpacks over many chunks.
    let state = 0x2545f491;
    const words = Array.from({ length: 150_000 }, () => {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      return (state >>> 0).toString(36);
    }).join(" ");
    const docx = buildDocx(`<w:p>${run(words)}</w:p>`);
    const controller = new AbortController();
    const source = fileSource("big.docx", docx);
    const read = source.read.bind(source);
    let reads = 0;
    source.read = async (maxBytes, options) => {
      const bytes = await read(maxBytes, options);
      reads += 1;
      setTimeout(() => controller.abort(new Error("cancelled")), 0);
      return bytes;
    };
    await expect(prepareAssistantFile(source, { decoders, signal: controller.signal })).rejects.toThrow("cancelled");
    expect(reads).toBe(1);
  });
});

describe("text being built", () => {
  it("keeps at most two line ends together, and counts no others", () => {
    let taken = 0;
    const budget = new TextBudget();
    const take = budget.take.bind(budget);
    budget.take = length => { taken += length; take(length); };
    const builder = new TextBuilder(budget);
    builder.plain("a");
    for (let index = 0; index < 6; index += 1) builder.plain("\n");
    builder.plain("b");
    builder.plain("\n");
    builder.plain("\n");
    expect(builder.toString()).toBe("a\n\nb\n\n");
    expect(taken).toBe(6);
  });
});
