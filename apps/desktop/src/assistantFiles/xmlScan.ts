/**
 * A small, linear XML scanner for Office parts: start and end tags with their attributes, and text.
 * Comments, processing instructions and the doctype are skipped; CDATA is text. It does not resolve
 * namespaces: callers match qualified names as Word writes them (`w:p`). Every step is one pass over
 * the text, and the event loop gets a turn as it goes.
 */

import type { EventLoopTurns } from "../imageDrop/pngIntegrity";

/** Attributes one element may have; Word's root elements declare a few dozen namespaces. */
const MAX_ATTRIBUTES = 512;
/** One run of text that is read, as written; far past all the text a request can hold. */
export const MAX_XML_TEXT_CHARS = 4 * 1024 * 1024;
/** One tag; Word's longest, a drawing's packed data, is far shorter. */
export const MAX_XML_TAG_CHARS = 8 * 1024 * 1024;
/** A longer attribute value is left as written: nothing that is read is near this long. */
const MAX_DECODED_ATTRIBUTE_CHARS = 4096;
/** Tokens, and characters, between looks at the clock. */
const TOKENS_PER_CLOCK = 1024;
const CHARS_PER_CLOCK = 1 << 16;

export interface XmlHandler {
  start(name: string, attributes: ReadonlyMap<string, string>, selfClosing: boolean): void;
  end(name: string): void;
  text(text: string): void;
  /** Whether text at this point is read; text nobody reads is not decoded. */
  wantsText?(): boolean;
}

export class XmlScanError extends Error {}
/** A run of text that is read is longer than `MAX_XML_TEXT_CHARS`. */
export class XmlTextTooLongError extends Error {}

const NAMED_ENTITIES: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: "\"", apos: "'" };

export function decodeXmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith("#")) {
      const code = entity[1] === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[entity] ?? match;
  });
}

const isSpace = (char: string) => char === " " || char === "\n" || char === "\t" || char === "\r";

/** `name="value"` pairs. Each character is looked at a fixed number of times, whatever the tag holds. */
function readAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  let at = 0;
  while (at < source.length) {
    const equals = source.indexOf("=", at);
    if (equals < 0) break;
    let end = equals;
    while (end > at && isSpace(source[end - 1]!)) end -= 1;
    let start = end;
    while (start > at && !isSpace(source[start - 1]!)) start -= 1;
    let from = equals + 1;
    while (from < source.length && isSpace(source[from]!)) from += 1;
    const quote = source[from];
    if (quote !== "\"" && quote !== "'") {
      at = equals + 1;
      continue;
    }
    const close = source.indexOf(quote, from + 1);
    if (close < 0) break;
    if (end > start) {
      const value = source.slice(from + 1, close);
      attributes.set(source.slice(start, end), value.length > MAX_DECODED_ATTRIBUTE_CHARS ? value : decodeXmlEntities(value));
    }
    if (attributes.size > MAX_ATTRIBUTES) throw new XmlScanError("too many attributes");
    at = close + 1;
  }
  return attributes;
}

function emitText(handler: XmlHandler, xml: string, from: number, to: number, decode: boolean): void {
  if (to <= from || handler.wantsText?.() === false) return;
  if (to - from > MAX_XML_TEXT_CHARS) throw new XmlTextTooLongError("text too long");
  const text = xml.slice(from, to);
  handler.text(decode ? decodeXmlEntities(text) : text);
}

/**
 * Throws `XmlScanError` on an unterminated construct, or the signal's reason when `turns`' signal
 * aborts. Tag balance is left to the handler.
 */
export async function scanXml(xml: string, handler: XmlHandler, turns: EventLoopTurns): Promise<void> {
  let at = 0;
  const length = xml.length;
  for (let tokens = 1, mark = CHARS_PER_CLOCK; at < length; tokens += 1) {
    if (tokens % TOKENS_PER_CLOCK === 0 || at >= mark) {
      mark = at + CHARS_PER_CLOCK;
      if (turns.due()) await turns.pause();
    }
    const open = xml.indexOf("<", at);
    if (open < 0) {
      emitText(handler, xml, at, length, true);
      return;
    }
    emitText(handler, xml, at, open, true);
    if (xml.startsWith("<!--", open)) {
      const close = xml.indexOf("-->", open + 4);
      if (close < 0) throw new XmlScanError("unterminated comment");
      at = close + 3;
    } else if (xml.startsWith("<![CDATA[", open)) {
      const close = xml.indexOf("]]>", open + 9);
      if (close < 0) throw new XmlScanError("unterminated CDATA");
      emitText(handler, xml, open + 9, close, false);
      at = close + 3;
    } else if (xml.startsWith("<?", open)) {
      const close = xml.indexOf("?>", open + 2);
      if (close < 0) throw new XmlScanError("unterminated processing instruction");
      at = close + 2;
    } else if (xml.startsWith("<!", open)) {
      const close = xml.indexOf(">", open + 2);
      if (close < 0) throw new XmlScanError("unterminated declaration");
      at = close + 1;
    } else {
      const close = tagEnd(xml, open + 1);
      if (close < 0) throw new XmlScanError("unterminated or overlong tag");
      const body = xml.slice(open + 1, close);
      if (body.startsWith("/")) {
        handler.end(body.slice(1).trim());
      } else {
        const selfClosing = body.endsWith("/");
        const inner = selfClosing ? body.slice(0, -1) : body;
        const nameEnd = inner.search(/[\s]/);
        const name = nameEnd < 0 ? inner : inner.slice(0, nameEnd);
        handler.start(name, readAttributes(nameEnd < 0 ? "" : inner.slice(nameEnd)), selfClosing);
        if (selfClosing) handler.end(name);
      }
      at = close + 1;
    }
  }
}

/** The `>` closing a tag, skipping any inside quoted attribute values. */
function tagEnd(xml: string, from: number): number {
  let quote = "";
  const end = Math.min(xml.length, from + MAX_XML_TAG_CHARS);
  for (let index = from; index < end; index += 1) {
    const char = xml[index]!;
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === "\"" || char === "'") {
      quote = char;
    } else if (char === ">") {
      return index;
    }
  }
  return -1;
}
