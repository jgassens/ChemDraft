/**
 * Word equations (OMML) written out in plain text. Brackets, roots, large operators, accents and bars
 * are stored as elements and attributes, so they are written here; the characters inside are read like
 * any run. An element this does not know keeps its text, and the equation is marked.
 */

import type { TextBuilder } from "./docxTextBuilder";

export const INCOMPLETE_EQUATION_NOTE = "[equation may be incomplete]";

/** Property elements whose values are read; other `m:…Pr` elements say nothing about the text. */
const VALUE_PROPERTIES = new Set(["m:dPr", "m:naryPr", "m:accPr", "m:barPr", "m:groupChrPr", "m:fPr"]);
const VALUES = new Set(["m:begChr", "m:sepChr", "m:endChr", "m:chr", "m:pos", "m:type"]);
/** Elements with something of their own to write around their parts. */
const STRUCTURES = new Set([
  "m:d", "m:rad", "m:nary", "m:func", "m:acc", "m:bar", "m:groupChr", "m:f", "m:m", "m:mr", "m:eqArr", "m:limLow", "m:limUpp"
]);
/** Elements whose parts are simply read in order. */
const PLAIN = new Set([
  "m:oMathPara", "m:r", "m:t", "m:e", "m:num", "m:den", "m:sSub", "m:sSup", "m:sSubSup", "m:sPre", "m:sub", "m:sup", "m:deg",
  "m:lim", "m:fName", "m:box"
]);
const ACCENTS: Readonly<Record<string, string>> = {
  "\u0300": "grave", "\u0301": "acute", "\u0302": "hat", "\u0303": "tilde", "\u0304": "bar", "\u0305": "bar",
  "\u0306": "breve", "\u0307": "dot", "\u0308": "ddot", "\u030c": "check", "\u20d7": "vec"
};

interface Structure {
  name: string;
  values: Map<string, string>;
  /** Parts written so far. */
  parts: number;
  /** A large operator's sign has been written. */
  signed?: boolean;
}

export class WordMath {
  private readonly structures: Structure[] = [];
  /** Open `<sub>`/`<sup>`: what `TextBuilder.open` returned. */
  private readonly marks: number[] = [];
  private equations = 0;
  private incomplete = false;

  /** For an `m:` element; "skip" when nothing inside it is text. */
  start(name: string, attributes: ReadonlyMap<string, string>, parent: string, out: TextBuilder): "skip" | undefined {
    if (parent.startsWith("m:") && parent.endsWith("Pr")) {
      if (VALUES.has(name)) this.structures.at(-1)?.values.set(name, attributes.get("m:val") ?? "");
      return undefined;
    }
    if (name.endsWith("Pr")) return VALUE_PROPERTIES.has(name) ? undefined : "skip";
    const structure = this.structures.at(-1);
    const owner = structure?.name === parent ? structure : undefined;
    if (owner?.name === "m:nary" && !owner.signed) {
      owner.signed = true;
      out.plain(owner.values.get("m:chr") ?? "∫");
    }
    if (name === "m:oMath") this.equations += 1;
    else if (name === "m:e") this.startPart(owner, out);
    else if (name === "m:num") out.plain("(");
    else if (name === "m:den") out.plain(owner?.values.get("m:type") === "noBar" ? " atop (" : "/(");
    else if (name === "m:mr" && owner) out.plain(owner.parts++ > 0 ? "; " : "");
    else {
      const tag = scriptOf(name, parent);
      if (tag) this.marks.push(out.open(tag));
    }
    if (STRUCTURES.has(name)) {
      if (name === "m:m") out.plain("matrix(");
      this.structures.push({ name, values: new Map(), parts: 0 });
    } else if (name !== "m:oMath" && !PLAIN.has(name)) {
      this.incomplete = true;
    }
    return undefined;
  }

  end(name: string, parent: string, out: TextBuilder): void {
    if (name.endsWith("Pr") || (parent.startsWith("m:") && parent.endsWith("Pr"))) return;
    if (STRUCTURES.has(name)) {
      const done = this.structures.pop()!;
      if (name === "m:d") {
        const open = done.parts === 0 ? done.values.get("m:begChr") ?? "(" : "";
        out.plain(open + (done.values.get("m:endChr") ?? ")"));
      } else if (name === "m:m") out.plain(")");
      return;
    }
    const owner = this.structures.at(-1);
    if (name === "m:e" && owner?.name === parent) {
      if (parent === "m:rad" || parent === "m:acc" || parent === "m:bar") out.plain(")");
      else if (parent === "m:groupChr") out.plain("]");
    } else if (name === "m:num" || name === "m:den") {
      out.plain(")");
    } else if (name === "m:oMath") {
      this.equations -= 1;
      this.flush(out);
    } else {
      const tag = scriptOf(name, parent);
      if (tag) out.close(tag, this.marks.pop()!);
    }
  }

  /** Writes the mark for an equation read in part, once it has ended. */
  flush(out: TextBuilder): void {
    if (this.equations > 0 || !this.incomplete) return;
    this.incomplete = false;
    out.plain(` ${INCOMPLETE_EQUATION_NOTE}`);
  }

  /** What goes before one `m:e` of `owner`. */
  private startPart(owner: Structure | undefined, out: TextBuilder): void {
    if (!owner) return;
    const value = (key: string) => owner.values.get(key);
    const first = owner.parts++ === 0;
    switch (owner.name) {
      case "m:d":
        out.plain(first ? value("m:begChr") ?? "(" : value("m:sepChr") ?? "|");
        return;
      case "m:rad":
        out.plain("√(");
        return;
      case "m:nary":
      case "m:func":
        out.plain(" ");
        return;
      case "m:acc": {
        const accent = value("m:chr") ?? "\u0302";
        out.plain(`${ACCENTS[accent] ?? `accent ${accent}`}(`);
        return;
      }
      case "m:bar":
        out.plain(value("m:pos") === "top" ? "overbar(" : "underbar(");
        return;
      case "m:groupChr":
        out.plain(`${value("m:chr") ?? "⏟"}[`);
        return;
      case "m:eqArr":
        if (!first) out.plain("; ");
        return;
      case "m:mr":
        if (!first) out.plain(", ");
        return;
    }
  }
}

/** Whether an element's content is written below or above the line. */
function scriptOf(name: string, parent: string): "sub" | "sup" | undefined {
  if (name === "m:sub") return "sub";
  if (name === "m:sup" || name === "m:deg") return "sup";
  if (name === "m:lim") return parent === "m:limUpp" ? "sup" : "sub";
  return undefined;
}
