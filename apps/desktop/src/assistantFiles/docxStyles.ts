/**
 * What a Word file's styles (`word/styles.xml`) say about subscript, superscript and fonts, for
 * paragraph and character styles and the styles they are based on. Nothing else is read.
 */

import type { EventLoopTurns } from "../imageDrop/pngIntegrity";
import { WordLimitError, type Vert } from "./docxTextBuilder";
import { isSymbolFont } from "./symbolFont";
import { scanXml } from "./xmlScan";

/** Run formatting that changes what the text says; undefined where nothing is set. */
export interface RunProps {
  vert?: Vert;
  /** Whether the font for plain characters (`w:ascii`), or for the other 8-bit codes (`w:hAnsi`), is Symbol. */
  asciiSymbol?: boolean;
  hAnsiSymbol?: boolean;
}

/** Word itself holds at most 4079 styles. */
const MAX_STYLES = 8192;
/** Styles followed through `basedOn`, the style itself included. */
export const MAX_STYLE_DEPTH = 20;
/** An id of a style or a note; Word's are at most 253 characters. */
export const MAX_ID_CHARS = 1024;

interface Style {
  props: RunProps;
  basedOn?: string;
}

/**
 * An id, which is looked up again and again: one too long to be Word's is read as absent, so that no
 * lookup costs more than a short one.
 */
export function readId(attributes: ReadonlyMap<string, string>, name: string): string | undefined {
  const id = attributes.get(name);
  return id !== undefined && id.length <= MAX_ID_CHARS ? id : undefined;
}

/** Reads `w:vertAlign` or `w:rFonts` into `props`; anything else is ignored. */
export function readRunProperty(props: RunProps, name: string, attributes: ReadonlyMap<string, string>): void {
  if (name === "w:vertAlign") {
    const value = attributes.get("w:val");
    props.vert = value === "subscript" ? "sub" : value === "superscript" ? "sup" : "";
  } else if (name === "w:rFonts") {
    const ascii = attributes.get("w:ascii");
    const hAnsi = attributes.get("w:hAnsi");
    // Judged here, once: the run or style may be used for any number of texts.
    if (ascii !== undefined) props.asciiSymbol = isSymbolFont(ascii);
    if (hAnsi !== undefined) props.hAnsiSymbol = isSymbolFont(hAnsi);
  }
}

/** `props`, with what it leaves unset taken from `base`. */
export function inheritProps(props: RunProps, base: RunProps): RunProps {
  return { ...base, ...props };
}

export class WordStyles {
  defaultParagraph: string | undefined;
  private readonly styles = new Map<string, Style>();
  private readonly resolved = new Map<string, RunProps>();

  add(id: string, style: Style): void {
    this.styles.set(id, style);
    if (this.styles.size > MAX_STYLES) throw new WordLimitError("tooComplex");
  }

  resolve(id: string | undefined): RunProps {
    if (id === undefined) return {};
    const known = this.resolved.get(id);
    if (known) return known;
    let props: RunProps = {};
    const seen = new Set<string>();
    for (let next: string | undefined = id; next !== undefined && !seen.has(next) && seen.size < MAX_STYLE_DEPTH;) {
      seen.add(next);
      const style: Style | undefined = this.styles.get(next);
      if (!style) break;
      props = inheritProps(props, style.props);
      next = style.basedOn;
    }
    // Only styles that exist are remembered: a document can name any number that don't.
    if (this.styles.has(id)) this.resolved.set(id, props);
    return props;
  }
}

export async function readStyles(xml: string, turns: EventLoopTurns): Promise<WordStyles> {
  const styles = new WordStyles();
  // Only the elements that matter: `w:style`, its `w:rPr`, and their direct children.
  let depth = 0;
  let style: (Style & { depth: number; id: string }) | undefined;
  let inRunProps = false;
  await scanXml(xml, {
    start(name, attributes) {
      depth += 1;
      if (name === "w:style") {
        const type = attributes.get("w:type");
        const id = readId(attributes, "w:styleId");
        if (id === undefined || (type !== "paragraph" && type !== "character")) return;
        style = { id, depth, props: {} };
        const isDefault = attributes.get("w:default");
        if (type === "paragraph" && (isDefault === "1" || isDefault === "true")) styles.defaultParagraph = id;
      } else if (style && depth === style.depth + 1) {
        if (name === "w:basedOn") {
          const base = readId(attributes, "w:val");
          if (base !== undefined) style.basedOn = base;
        } else if (name === "w:rPr") inRunProps = true;
      } else if (style && inRunProps && depth === style.depth + 2) {
        readRunProperty(style.props, name, attributes);
      }
    },
    end() {
      if (style && depth === style.depth) {
        styles.add(style.id, style);
        style = undefined;
      } else if (style && depth === style.depth + 1) inRunProps = false;
      depth -= 1;
    },
    text() {},
    wantsText: () => false
  }, turns);
  return styles;
}
