/**
 * The text of a Word (.docx) document, in reading order: paragraphs, tables as tab-separated rows,
 * tabs and line breaks, equations, then footnotes and endnotes. Deleted tracked changes are left out
 * and inserted ones kept. Subscript and superscript stay visible as `<sub>`/`<sup>`, whether set on
 * the text or by its style, and Symbol-font characters become the characters they show. Pictures are
 * counted, not included. Reading is linear in the file, bounded, and gives the event loop turns.
 */

import { EventLoopTurns } from "../imageDrop/pngIntegrity";
import { abortReason } from "../imageDrop/rasterDecode";
import type { BoundedZip } from "./boundedZip";
import { WordMath } from "./docxMath";
import { inheritProps, readId, readRunProperty, readStyles, WordStyles, type RunProps } from "./docxStyles";
import { TextBudget, TextBuilder, WordLimitError, type Vert } from "./docxTextBuilder";
import { isSymbolFont, MAX_FONT_NAME_CHARS, symbolFontCharacter, wingdingsArrow } from "./symbolFont";
import { scanXml, XmlScanError, XmlTextTooLongError, type XmlHandler } from "./xmlScan";

/** Entries a Word file may list. */
export const MAX_DOCX_ENTRIES = 2000;
/** Bytes a Word file may unpack to, all parts together, as stated and as counted. */
export const MAX_DOCX_UNPACKED_BYTES = 64 * 1024 * 1024;
/** Elements inside one another, and tables inside one another. */
export const MAX_DOCX_DEPTH = 512;
export const MAX_DOCX_TABLE_DEPTH = 20;
/** A relationship's target: a part's path. */
const MAX_TARGET_CHARS = 1024;

export type DocxTextResult =
  | { ok: true; text: string; pictures: number; /** Whether anything but the picture note was found. */ hasText: boolean }
  | { ok: false; failure: "notWord" | "damaged" | "tooLong" | "tooComplex" };

/** Elements whose content is never text the reader sees. */
const SKIPPED = new Set([
  "w:del", "w:moveFrom", "w:delText", "w:delInstrText", "w:instrText", "mc:Fallback", "w:pPr", "w:sectPr",
  "w:tblPr", "w:tblGrid", "w:sdtPr", "w:sdtEndPr", "w:footnoteRef", "w:endnoteRef", "w:rPrChange", "w:fldData",
  "m:rPr", "m:ctrlPr", "w:tblPrEx", "w:customXmlPr", "w:tblPrChange", "w:trPrChange", "w:tcPrChange"
]);
const NOTE_SEPARATORS = new Set(["separator", "continuationSeparator", "continuationNotice"]);
const GRAPHICS = new Set(["w:drawing", "w:pict", "w:object"]);
/** What a graphic shows that is a picture: a bitmap, a chart or a diagram. `a:blip` outside `pic:pic` too. */
const PICTURES = new Set(["pic:pic", "v:imagedata", "c:chart", "cx:chart", "dgm:relIds"]);
/** Empty columns a row may skip, and columns one cell may span. */
const MAX_SPAN = 64;

interface Cell {
  builder: TextBuilder;
  span: number;
  deleted: boolean;
}

interface Row {
  cells: string[];
  deleted: boolean;
}

interface Graphic {
  /** It holds a text box, whose text is read, or a picture counted by itself. */
  counted: boolean;
}

interface Run {
  style?: string;
  direct: RunProps;
  /** Style and direct formatting together, worked out when the run's first text comes. */
  effective?: RunProps;
}

class WordTextWalker implements XmlHandler {
  pictures = 0;
  /** Footnote and endnote ids in the order the text first refers to them, with their numbers. */
  readonly footnotes = new Map<string, number>();
  readonly endnotes = new Map<string, number>();
  readonly notes = new Map<string, string>();

  private readonly stack: string[] = [];
  private skipDepth = 0;
  private readonly builders: TextBuilder[];
  private readonly cells: Cell[] = [];
  private readonly rows: Row[] = [];
  private readonly tables: Row[][] = [];
  private readonly paragraphStyles: (string | undefined)[] = [];
  private readonly graphics: Graphic[] = [];
  private readonly math = new WordMath();
  private inText = false;
  private run: Run = { direct: {} };
  private picDepth = 0;
  private noteId: string | undefined;

  constructor(
    private readonly part: "body" | "notes",
    private readonly styles: WordStyles,
    private readonly budget: TextBudget,
    /** In a notes part, the notes the body refers to; the others are not read. */
    private readonly wanted?: ReadonlyMap<string, number>
  ) {
    this.builders = [new TextBuilder(budget)];
  }

  get body(): string {
    return this.builders[0]!.toString();
  }

  start(name: string, attributes: ReadonlyMap<string, string>): void {
    const parent = this.stack.at(-1) ?? "";
    this.stack.push(name);
    if (this.stack.length > MAX_DOCX_DEPTH) throw new WordLimitError("tooComplex");
    if (this.skipDepth > 0) {
      // A paragraph's style is all that is read of its properties, and only when those properties are
      // what is skipped: a paragraph inside a skipped part must not restyle the one around it.
      if (this.skipDepth === 1 && name === "w:pStyle" && parent === "w:pPr" && this.stack.at(-3) === "w:p") {
        this.paragraphStyles[this.paragraphStyles.length - 1] = readId(attributes, "w:val");
      }
      this.skipDepth += 1;
      return;
    }
    if (name === "w:del" && parent === "w:trPr") {
      const row = this.rows.at(-1);
      if (row) row.deleted = true;
    }
    // A deleted row or cell: its properties come first, then content that is gone.
    if (SKIPPED.has(name) || (name === "w:rPr" && parent !== "w:r" && parent !== "m:r") ||
      (name === "w:tc" && this.rows.at(-1)?.deleted) || (parent === "w:tc" && name !== "w:tcPr" && this.cells.at(-1)?.deleted)) {
      this.skipDepth = 1;
      return;
    }
    if (this.part === "notes" && (name === "w:footnote" || name === "w:endnote")) {
      const id = readId(attributes, "w:id") ?? "";
      if (NOTE_SEPARATORS.has(attributes.get("w:type") ?? "") || !this.wanted?.has(id)) {
        this.skipDepth = 1;
        return;
      }
      this.noteId = id;
      this.builders.push(new TextBuilder(this.budget));
      return;
    }
    if (GRAPHICS.has(name)) {
      const outer = this.graphics.at(-1);
      if (outer) outer.counted = true;
      this.graphics.push({ counted: false });
      return;
    }
    if (PICTURES.has(name) || (name === "a:blip" && this.picDepth === 0)) {
      const graphic = this.graphics.at(-1);
      if (graphic) {
        graphic.counted = true;
        this.pictures += 1;
      }
    }
    if (name.startsWith("m:") && name !== "m:r" && name !== "m:t") {
      if (this.math.start(name, attributes, parent, this.current) === "skip") this.skipDepth = 1;
      return;
    }
    if ((name === "w:vertAlign" || name === "w:rFonts") && parent === "w:rPr") {
      readRunProperty(this.run.direct, name, attributes);
      this.run.effective = undefined;
      return;
    }
    switch (name) {
      case "pic:pic":
        this.picDepth += 1;
        return;
      case "w:p":
        this.paragraphStyles.push(this.styles.defaultParagraph);
        return;
      case "w:r":
      case "m:r":
        this.run = { direct: {} };
        return;
      case "w:rStyle":
        if (parent === "w:rPr") this.run.style = readId(attributes, "w:val");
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
        const order = footnote ? this.footnotes : this.endnotes;
        const id = readId(attributes, "w:id") ?? "";
        const number = order.get(id) ?? order.size + 1;
        order.set(id, number);
        this.current.plain(`[${footnote ? "" : "E"}${number}]`);
        return;
      }
      case "w:txbxContent": {
        const graphic = this.graphics.at(-1);
        if (graphic) graphic.counted = true;
        return;
      }
      case "w:tbl":
        this.tables.push([]);
        if (this.tables.length > MAX_DOCX_TABLE_DEPTH) throw new WordLimitError("tooComplex");
        return;
      case "w:tr":
        this.rows.push({ cells: [], deleted: false });
        return;
      case "w:gridBefore": {
        const row = this.rows.at(-1);
        const skipped = Number(attributes.get("w:val"));
        if (row && parent === "w:trPr" && Number.isInteger(skipped) && skipped > 0 && skipped <= MAX_SPAN) {
          this.budget.take(skipped);
          row.cells.push(...Array<string>(skipped).fill(""));
        }
        return;
      }
      case "w:tc":
        this.cells.push({ builder: new TextBuilder(this.budget), span: 1, deleted: false });
        this.builders.push(this.cells.at(-1)!.builder);
        return;
      case "w:cellDel": {
        const cell = this.cells.at(-1);
        if (cell && parent === "w:tcPr") cell.deleted = true;
        return;
      }
      case "w:gridSpan": {
        const cell = this.cells.at(-1);
        const span = Number(attributes.get("w:val"));
        if (cell && parent === "w:tcPr" && Number.isInteger(span) && span > 1 && span <= MAX_SPAN) cell.span = span;
        return;
      }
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
      if (!this.graphics.pop()!.counted) this.pictures += 1;
      return;
    }
    if (this.part === "notes" && (name === "w:footnote" || name === "w:endnote")) {
      const text = this.builders.pop()!.toString();
      this.notes.set(this.noteId!, text.trim());
      return;
    }
    if (name.startsWith("m:") && name !== "m:r" && name !== "m:t") {
      this.math.end(name, this.stack.at(-1) ?? "", this.current);
      return;
    }
    switch (name) {
      case "pic:pic":
        this.picDepth -= 1;
        return;
      case "w:t":
      case "m:t":
        this.inText = false;
        return;
      case "w:p":
        this.math.flush(this.current);
        this.paragraphStyles.pop();
        this.current.plain("\n");
        return;
      case "w:tc": {
        const cell = this.cells.pop()!;
        this.builders.pop();
        if (cell.deleted) return;
        const text = cell.builder.toString().replace(/[\t\r\n]+/g, " ").trim();
        // The tabs that will join this cell and the columns it spans.
        this.budget.take(cell.span);
        this.rows.at(-1)?.cells.push(text, ...Array<string>(cell.span - 1).fill(""));
        return;
      }
      case "w:tr": {
        const row = this.rows.pop()!;
        this.budget.take(1);
        if (!row.deleted) this.tables.at(-1)?.push(row);
        return;
      }
      case "w:tbl": {
        const rows = this.tables.pop()!;
        for (const row of rows) this.current.append(`${row.cells.join("\t")}\n`);
        return;
      }
    }
  }

  wantsText(): boolean {
    return this.inText && this.skipDepth === 0;
  }

  text(text: string): void {
    const { asciiSymbol = false, hAnsiSymbol = false } = this.props;
    this.current.text(mapSymbolText(text, asciiSymbol, hAnsiSymbol), this.vert);
  }

  finish(): void {
    if (this.stack.length > 0) throw new XmlScanError(`unclosed ${this.stack.at(-1)}`);
  }

  private get current(): TextBuilder {
    return this.builders.at(-1)!;
  }

  /** The run's formatting: its own, then its character style's, then its paragraph style's. */
  private get props(): RunProps {
    return this.run.effective ??= inheritProps(
      this.run.direct,
      inheritProps(this.styles.resolve(this.run.style), this.styles.resolve(this.paragraphStyles.at(-1)))
    );
  }

  private get vert(): Vert {
    return this.props.vert ?? "";
  }
}

/**
 * Text in a run whose fonts may be Symbol: the font for plain characters is `ascii`, for the rest of
 * the 8-bit codes `hAnsi`. Characters outside the font's codes are real Unicode and stay.
 */
function mapSymbolText(text: string, ascii: boolean, hAnsi: boolean): string {
  if (!ascii && !hAnsi) return text;
  let mapped = "";
  for (const char of text) {
    const code = char.codePointAt(0)!;
    const symbol = code < 0x20 ? false : code < 0x80 ? ascii : code <= 0xff ? hAnsi : isPrivateSymbolCode(code) && (ascii || hAnsi);
    mapped += symbol ? symbolFontCharacter(code) ?? "[symbol]" : char;
  }
  return mapped;
}

const isPrivateSymbolCode = (code: number) => code >= 0xf020 && code <= 0xf0ff;

/** A `w:sym`: Symbol-font codes and Wingdings arrows mapped, real Unicode kept, other private codes named. */
function symbolCharacter(font: string | undefined, char: string | undefined): string {
  const code = char ? parseInt(char, 16) : NaN;
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return "[symbol]";
  if (isSymbolFont(font) && (code <= 0xff || isPrivateSymbolCode(code))) return symbolFontCharacter(code) ?? "[symbol]";
  const arrow = wingdingsArrow(font, code);
  if (arrow) return arrow;
  if (code < 0xe000 || code > 0xf8ff) return String.fromCodePoint(code);
  return font && font.length <= MAX_FONT_NAME_CHARS ? `[${font} symbol]` : "[symbol]";
}

function decodePart(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new XmlScanError("a part is not UTF-8");
  }
}

const RELATIONSHIPS = new Set(["officeDocument", "footnotes", "endnotes", "styles"]);

async function relationshipTargets(xml: string, turns: EventLoopTurns): Promise<Map<string, string>> {
  const targets = new Map<string, string>();
  await scanXml(xml, {
    start(name, attributes) {
      const type = attributes.get("Type");
      const target = attributes.get("Target");
      if (name.endsWith("Relationship") && type && target && attributes.get("TargetMode") !== "External") {
        const kind = type.slice(type.lastIndexOf("/") + 1);
        if (!RELATIONSHIPS.has(kind) || targets.has(kind)) return;
        if (target.length > MAX_TARGET_CHARS) throw new XmlScanError("a target is too long");
        targets.set(kind, target);
      }
    },
    end() {},
    text() {},
    wantsText: () => false
  }, turns);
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

async function walk(xml: string, walker: WordTextWalker, turns: EventLoopTurns): Promise<WordTextWalker> {
  await scanXml(xml, walker, turns);
  walker.finish();
  return walker;
}

/** Throws `ZipError` for the archive's own limits, or the signal's reason when it aborts. */
export async function extractDocxText(zip: BoundedZip, signal?: AbortSignal): Promise<DocxTextResult> {
  const turns = new EventLoopTurns(signal);
  try {
    const result = await extract(zip, turns, signal);
    // A small file is read between two turns; a cancel that came meanwhile still counts.
    if (signal?.aborted) throw abortReason(signal);
    return result;
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error instanceof XmlScanError) return { ok: false, failure: "damaged" };
    if (error instanceof XmlTextTooLongError) return { ok: false, failure: "tooLong" };
    if (error instanceof WordLimitError) return { ok: false, failure: error.failure };
    throw error;
  } finally {
    turns.close();
  }
}

async function extract(zip: BoundedZip, turns: EventLoopTurns, signal?: AbortSignal): Promise<DocxTextResult> {
  const packageRels = await readXml(zip, "_rels/.rels", signal);
  const mainTarget = (packageRels && (await relationshipTargets(packageRels, turns)).get("officeDocument")) || "word/document.xml";
  const mainName = resolvePart("", mainTarget);
  const mainXml = await readXml(zip, mainName, signal);
  if (mainXml === undefined || !/<w:document[\s>]/.test(mainXml)) return { ok: false, failure: "notWord" };
  const folder = mainName.slice(0, mainName.lastIndexOf("/") + 1);
  const base = mainName.slice(folder.length);

  const docRels = await readXml(zip, `${folder}_rels/${base}.rels`, signal);
  const targets = docRels ? await relationshipTargets(docRels, turns) : new Map<string, string>();
  const readTarget = async (kind: string) => {
    const target = targets.get(kind);
    return target ? readXml(zip, resolvePart(folder, target), signal) : undefined;
  };
  const stylesXml = await readTarget("styles");
  const styles = stylesXml ? await readStyles(stylesXml, turns) : new WordStyles();

  const budget = new TextBudget();
  const body = await walk(mainXml, new WordTextWalker("body", styles, budget), turns);
  const parts = [body.body.trimEnd()];
  let pictures = body.pictures;

  for (const [kind, order, prefix, heading] of [
    ["footnotes", body.footnotes, "", "Footnotes"],
    ["endnotes", body.endnotes, "E", "Endnotes"]
  ] as const) {
    if (order.size === 0) continue;
    const xml = await readTarget(kind);
    const notes = xml ? await walk(xml, new WordTextWalker("notes", styles, budget, order), turns) : undefined;
    pictures += notes?.pictures ?? 0;
    const lines = Array.from(order, ([id, number]) => `[${prefix}${number}] ${notes?.notes.get(id) ?? ""}`.trimEnd());
    parts.push(`${heading}\n${lines.join("\n")}`);
  }
  const hasText = parts.some(part => part.trim() !== "");
  if (pictures > 0) {
    parts.push(`[This document has ${pictures} ${pictures === 1 ? "picture" : "pictures"} that ${pictures === 1 ? "is" : "are"} not included here.]`);
  }
  const text = parts.filter(Boolean).join("\n\n").replace(/\n{3,}/g, "\n\n");
  return { ok: true, text, pictures, hasText };
}
