/**
 * A small, linear XML scanner for Office parts: start and end tags with their attributes, and text.
 * Comments, processing instructions and the doctype are skipped; CDATA is text. It does not resolve
 * namespaces: callers match qualified names as Word writes them (`w:p`).
 */

export interface XmlHandler {
  start(name: string, attributes: ReadonlyMap<string, string>, selfClosing: boolean): void;
  end(name: string): void;
  text(text: string): void;
}

export class XmlScanError extends Error {}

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

const ATTRIBUTE = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

function readAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  if (!source.trim()) return attributes;
  ATTRIBUTE.lastIndex = 0;
  for (let match = ATTRIBUTE.exec(source); match; match = ATTRIBUTE.exec(source)) {
    attributes.set(match[1]!, decodeXmlEntities(match[3] ?? match[4] ?? ""));
  }
  return attributes;
}

/** Throws `XmlScanError` on an unterminated construct. Tag balance is left to the handler. */
export function scanXml(xml: string, handler: XmlHandler): void {
  let at = 0;
  const length = xml.length;
  while (at < length) {
    const open = xml.indexOf("<", at);
    if (open < 0) {
      handler.text(decodeXmlEntities(xml.slice(at)));
      return;
    }
    if (open > at) handler.text(decodeXmlEntities(xml.slice(at, open)));
    if (xml.startsWith("<!--", open)) {
      const close = xml.indexOf("-->", open + 4);
      if (close < 0) throw new XmlScanError("unterminated comment");
      at = close + 3;
    } else if (xml.startsWith("<![CDATA[", open)) {
      const close = xml.indexOf("]]>", open + 9);
      if (close < 0) throw new XmlScanError("unterminated CDATA");
      handler.text(xml.slice(open + 9, close));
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
      if (close < 0) throw new XmlScanError("unterminated tag");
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
  for (let index = from; index < xml.length; index += 1) {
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
