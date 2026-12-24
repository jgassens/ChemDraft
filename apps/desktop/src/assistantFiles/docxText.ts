/**
 * The text of a Word (.docx) document, in reading order: paragraphs, tables as tab-separated rows,
 * tabs and line breaks, then footnotes and endnotes. Deleted tracked changes are left out and
 * inserted ones kept. Subscript and superscript stay visible as `<sub>`/`<sup>`, and Symbol-font
 * characters become the characters they show. Pictures are counted, not included.
 */

import { abortReason } from "../imageDrop/rasterDecode";
import type { BoundedZip } from "./boundedZip";
import { isSymbolFont, symbolFontCharacter } from "./symbolFont";
import { scanXml, XmlScanError, type XmlHandler } from "./xmlScan";

/** Entries a Word file may list. */
export const MAX_DOCX_ENTRIES = 2000;
/** Bytes a Word file may unpack to, all parts together, as stated and as counted. */
export const MAX_DOCX_UNPACKED_BYTES = 64 * 1024 * 1024;

export type DocxTextResult =
  | { ok: true; text: string; pictures: number; /** Whether anything but the picture note was found. */ hasText: boolean }
  | { ok: false; failure: "notWord" | "damaged" };

type Vert = "" | "sub" | "sup";

/** Text being built for one place (the body, a table cell, a note); keeps one `<sub>`/`<sup>` open. */
class TextBuilder {
  private readonly parts: string[] = [];
  private open: Vert = "";

  text(text: string, vert: Vert): void {
    if (!text) return;
    if (vert !== this.open) {
      this.close();
      if (vert) this.parts.push(`<${vert}>`);
      this.open = vert;
    }
    this.parts.push(text);
  }

  plain(text: string): void {
    this.close();
    this.parts.push(text);
  }

  toString(): string {
    this.close();
    return this.parts.join("");
  }

  private close(): void {
    if (this.open) this.parts.push(`</${this.open}>`);
    this.open = "";
  }
}

/** Elements whose content is never text the reader sees. */
const SKIPPED = new Set([
  "w:del", "w:moveFrom", "w:delText", "w:delInstrText", "w:instrText", "mc:Fallback", "w:pPr", "w:sectPr",
  "w:tblPr", "w:tblGrid", "w:sdtPr", "w:sdtEndPr", "w:footnoteRef", "w:endnoteRef", "w:rPrChange", "w:fldData",
  "m:rPr", "m:ctrlPr", "w:tblPrEx", "w:customXmlPr", "w:cellDel"
]);
const NOTE_SEPARATORS = new Set(["separator", "continuationSeparator", "continuationNotice"]);
const GRAPHICS = new Set(["w:drawing", "w:pict", "w:object"]);

interface Cell {
  builder: TextBuilder;
  span: number;
}

interface Row {
  cells: string[];
  deleted: boolean;
}

class WordTextWalker implements XmlHandler {
  pictures = 0;
  readonly footnoteOrder: string[] = [];
  readonly endnoteOrder: string[] = [];
  readonly notes = new Map<string, string>();

  private readonly stack: string[] = [];
  private skipDepth = 0;
  private readonly builders: TextBuilder[] = [new TextBuilder()];
  private readonly cells: Cell[] = [];
  private readonly rows: Row[] = [];
  private readonly tables: Row[][] = [];
  private inText = false;
  private runVert: Vert = "";
  private runSymbol = false;
  private readonly mathVert: Vert[] = [];
  private graphicDepth = 0;
  private graphicHasText = false;
  private noteId: string | undefined;

  constructor(private readonly part: "body" | "notes") {}

  get body(): string {
    return this.builders[0]!.toString();
  }

  start(name: string, attributes: ReadonlyMap<string, string>): void {
    const parent = this.stack.at(-1);
    this.stack.push(name);
    if (this.skipDepth > 0) {
      this.skipDepth += 1;
      return;
    }
    if (name === "w:del" && parent === "w:trPr") {
      const row = this.rows.at(-1);
      if (row) row.deleted = true;
    }
    if (SKIPPED.has(name) || (name === "w:rPr" && parent !== "w:r" && parent !== "m:r")) {
      this.skipDepth = 1;
      return;
    }
    if (this.part === "notes" && (name === "w:footnote" || name === "w:endnote")) {
      if (NOTE_SEPARATORS.has(attributes.get("w:type") ?? "")) {
        this.skipDepth = 1;
        return;
      }
      this.noteId = attributes.get("w:id") ?? "";
      this.builders.push(new TextBuilder());
      return;
    }
    if (GRAPHICS.has(name)) {
      if (this.graphicDepth === 0) this.graphicHasText = false;
      this.graphicDepth += 1;
      return;
    }
    switch (name) {
      case "w:r":
      case "m:r":
        this.runVert = "";
        this.runSymbol = false;
        return;
      case "w:vertAlign": {
        const value = attributes.get("w:val");
        this.runVert = value === "subscript" ? "sub" : value === "superscript" ? "sup" : "";
        return;
      }
      case "w:rFonts":
        this.runSymbol = isSymbolFont(attributes.get("w:ascii")) || isSymbolFont(attributes.get("w:hAnsi"));
        return;
      case "w:t":
      case "m:t":
        this.inText = true;
        return;
      case "w:tab":
      case "w:ptab":
        if (parent === "w:r") this.current.plain("\t");
        return;
      case "w:br":
      case "w:cr":
        if (parent === "w:r") this.current.plain("\n");
        return;
      case "w:noBreakHyphen":
        this.current.text("-", this.vert);
        return;
      case "w:sym":
        this.current.text(symbolCharacter(attributes.get("w:font"), attributes.get("w:char")), this.vert);
        return;
      case "w:footnoteReference":
      case "w:endnoteReference": {
        const footnote = name === "w:footnoteReference";
        const order = footnote ? this.footnoteOrder : this.endnoteOrder;
        const id = attributes.get("w:id") ?? "";
        if (!order.includes(id)) order.push(id);
        this.current.plain(`[${footnote ? "" : "E"}${order.indexOf(id) + 1}]`);
        return;
      }
      case "w:txbxContent":
        this.graphicHasText = true;
        return;
      case "w:tbl":
        this.tables.push([]);
        return;
      case "w:tr":
        this.rows.push({ cells: [], deleted: false });
        return;
      case "w:tc":
        this.cells.push({ builder: new TextBuilder(), span: 1 });
        this.builders.push(this.cells.at(-1)!.builder);
        return;
      case "w:gridSpan": {
        const cell = this.cells.at(-1);
        const span = Number(attributes.get("w:val"));
        if (cell && parent === "w:tcPr" && Number.isInteger(span) && span > 1 && span <= 64) cell.span = span;
        return;
      }
      case "m:sub":
        this.mathVert.push("sub");
        return;
      case "m:sup":
        this.mathVert.push("sup");
        return;
      case "m:num":
        this.current.plain("(");
        return;
      case "m:den":
        this.current.plain("/(");
        return;
    }
  }

  end(name: string): void {
    if (this.stack.at(-1) !== name) throw new XmlScanError(`unbalanced ${name}`);
    this.stack.pop();
    if (this.skipDepth > 0) {
      this.skipDepth -= 1;
      return;
    }
    if (GRAPHICS.has(name)) {
      this.graphicDepth -= 1;
      if (this.graphicDepth === 0 && !this.graphicHasText) this.pictures += 1;
      return;
    }
    if (this.part === "notes" && (name === "w:footnote" || name === "w:endnote")) {
      const text = this.builders.pop()!.toString();
      this.notes.set(`${name === "w:footnote" ? "f" : "e"}${this.noteId}`, text.trim());
      return;
    }
    switch (name) {
      case "w:t":
      case "m:t":
        this.inText = false;
        return;
      case "w:p":
        this.current.plain("\n");
        return;
      case "w:tc": {
        const cell = this.cells.pop()!;
        this.builders.pop();
        const text = cell.builder.toString().replace(/[\t\r\n]+/g, " ").trim();
        this.rows.at(-1)?.cells.push(text, ...Array<string>(cell.span - 1).fill(""));
        return;
      }
      case "w:tr": {
        const row = this.rows.pop()!;
        if (!row.deleted) this.tables.at(-1)?.push(row);
        return;
      }
      case "w:tbl": {
        const rows = this.tables.pop()!;
        for (const row of rows) this.current.plain(`${row.cells.join("\t")}\n`);
        return;
      }
      case "m:sub":
      case "m:sup":
        this.mathVert.pop();
        return;
      case "m:num":
      case "m:den":
        this.current.plain(")");
        return;
    }
  }

  text(text: string): void {
    if (!this.inText || this.skipDepth > 0) return;
    this.current.text(this.runSymbol ? mapSymbolText(text) : text, this.vert);
  }

  finish(): void {
    if (this.stack.length > 0) throw new XmlScanError(`unclosed ${this.stack.at(-1)}`);
  }

  private get current(): TextBuilder {
    return this.builders.at(-1)!;
  }

  private get vert(): Vert {
    return this.mathVert.at(-1) ?? this.runVert;
  }
}

function mapSymbolText(text: string): string {
  return Array.from(text, char => symbolFontCharacter(char.codePointAt(0)!) ?? "[symbol]").join("");
}

/** A `w:sym`: Symbol-font codes mapped, real Unicode kept, other fonts' private codes named. */
function symbolCharacter(font: string | undefined, char: string | undefined): string {
  const code = char ? parseInt(char, 16) : NaN;
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return "[symbol]";
  if (isSymbolFont(font)) return symbolFontCharacter(code) ?? "[symbol]";
  if (code < 0xe000 || code > 0xf8ff) return String.fromCodePoint(code);
  return font ? `[${font} symbol]` : "[symbol]";
}

function decodePart(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new XmlScanError("a part is not UTF-8");
  }
}

function relationshipTargets(xml: string): Map<string, string> {
  const targets = new Map<string, string>();
  scanXml(xml, {
    start(name, attributes) {
      const type = attributes.get("Type");
      const target = attributes.get("Target");
      if (name.endsWith("Relationship") && type && target && attributes.get("TargetMode") !== "External") {
        const kind = type.slice(type.lastIndexOf("/") + 1);
        if (!targets.has(kind)) targets.set(kind, target);
      }
    },
    end() {},
    text() {}
  });
  return targets;
}

/** A relationship target as a zip entry name, relative to the part's folder unless it starts with "/". */
function resolvePart(folder: string, target: string): string {
  const segments = target.startsWith("/") ? [] : folder.split("/").filter(Boolean);
  for (const segment of target.split("/")) {
    if (segment === "..") segments.pop();
    else if (segment && segment !== ".") segments.push(segment);
  }
  return segments.join("/");
}

async function readXml(zip: BoundedZip, name: string, signal?: AbortSignal): Promise<string | undefined> {
  const bytes = await zip.read(name, signal);
  return bytes ? decodePart(bytes) : undefined;
}

function walk(xml: string, part: "body" | "notes"): WordTextWalker {
  const walker = new WordTextWalker(part);
  scanXml(xml, walker);
  walker.finish();
  return walker;
}

/** Throws `ZipError` for the archive's own limits, or the signal's reason when it aborts. */
export async function extractDocxText(zip: BoundedZip, signal?: AbortSignal): Promise<DocxTextResult> {
  try {
    const packageRels = await readXml(zip, "_rels/.rels", signal);
    const mainTarget = (packageRels && relationshipTargets(packageRels).get("officeDocument")) ?? "word/document.xml";
    const mainName = resolvePart("", mainTarget);
    const mainXml = await readXml(zip, mainName, signal);
    if (mainXml === undefined || !/<w:document[\s>]/.test(mainXml)) return { ok: false, failure: "notWord" };
    const folder = mainName.slice(0, mainName.lastIndexOf("/") + 1);
    const base = mainName.slice(folder.length);
    if (signal?.aborted) throw abortReason(signal);
    const body = walk(mainXml, "body");
    const parts = [body.body.replace(/\s+$/, "")];
    let pictures = body.pictures;

    const needed = body.footnoteOrder.length > 0 || body.endnoteOrder.length > 0;
    const docRels = needed ? await readXml(zip, `${folder}_rels/${base}.rels`, signal) : undefined;
    const targets = docRels ? relationshipTargets(docRels) : new Map<string, string>();
    for (const [kind, order, prefix, heading] of [
      ["footnotes", body.footnoteOrder, "", "Footnotes"],
      ["endnotes", body.endnoteOrder, "E", "Endnotes"]
    ] as const) {
      if (order.length === 0) continue;
      const target = targets.get(kind);
      const xml = target ? await readXml(zip, resolvePart(folder, target), signal) : undefined;
      if (signal?.aborted) throw abortReason(signal);
      const notes = xml ? walk(xml, "notes") : undefined;
      pictures += notes?.pictures ?? 0;
      const key = kind === "footnotes" ? "f" : "e";
      const lines = order.map((id, index) => `[${prefix}${index + 1}] ${notes?.notes.get(`${key}${id}`) ?? ""}`.trimEnd());
      parts.push(`${heading}\n${lines.join("\n")}`);
    }
    const hasText = parts.some(part => part.trim() !== "");
    if (pictures > 0) {
      parts.push(`[This document has ${pictures} ${pictures === 1 ? "picture" : "pictures"} that ${pictures === 1 ? "is" : "are"} not included here.]`);
    }
    const text = parts.filter(Boolean).join("\n\n").replace(/\n{3,}/g, "\n\n");
    return { ok: true, text, pictures, hasText };
  } catch (error) {
    if (error instanceof XmlScanError && !signal?.aborted) return { ok: false, failure: "damaged" };
    throw error;
  }
}
