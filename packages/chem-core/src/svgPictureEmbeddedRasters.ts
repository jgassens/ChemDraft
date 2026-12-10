/**
 * The bitmaps an SVG picture draws from its own data: the `href` of each `<image>` and `<feImage>`
 * that is rendered, when it is a base64 PNG, JPEG, GIF or WebP data URL.
 *
 * It follows the SVG picture sanitizer (`export-engine/src/svgSafety/svgSanitizer.ts`), which decides
 * what a picture may embed:
 *
 * - Only SVG elements count, found by namespace as an XML parser finds them (`xmlns`, `xmlns:prefix`),
 *   and only `<image>` and `<feImage>` load a bitmap. The `href` is the unprefixed one or the XLink one.
 * - The data URL is read as the sanitizer reads it: entities decoded, ASCII whitespace trimmed at either
 *   end, `data:image/<type>;base64,` matched without regard to case (`image/png`, `image/jpeg`,
 *   `image/jpg`, `image/gif`, `image/webp`), and the payload checked as base64 (ASCII whitespace inside
 *   is allowed and ignored).
 * - Nothing is drawn from `<metadata>`, `<desc>` or `<title>`, from an element outside the SVG
 *   namespace, or from inside any of them, nor from comments, CDATA, processing instructions, text,
 *   or the attributes of other elements.
 *
 * An `<image>` inside `<defs>`, `<symbol>`, `<pattern>`, a mask or the like counts: a reference can
 * draw it. Every one is listed, a repeated one each time, as a renderer may decode each use.
 *
 * Pure and linear: a hand-written tag scanner, no DOM, so chem-core and the webview read a picture
 * the same way. Scanning stops at the first malformed tag; what was found before it is kept.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const XML_NS = "http://www.w3.org/XML/1998/namespace";

/** Elements whose `href` loads a picture (the sanitizer's `PICTURE_ELEMENTS`). */
const PICTURE_ELEMENTS = new Set(["image", "feImage"]);
/** SVG elements whose content is never drawn. */
const UNRENDERED_ELEMENTS = new Set(["metadata", "desc", "title"]);

/** The data URL types an SVG picture may embed (the sanitizer's `DATA_MIME_FORMAT`), lower case. */
const DATA_MIME_TYPES: Readonly<Record<string, SvgPictureEmbeddedRaster["mimeType"]>> = {
  "image/png": "image/png", "image/jpeg": "image/jpeg", "image/jpg": "image/jpeg", "image/gif": "image/gif", "image/webp": "image/webp"
};

/** One bitmap an SVG picture draws from its own data. */
export interface SvgPictureEmbeddedRaster {
  /** The format the data URL names, `image/jpg` read as `image/jpeg`. */
  mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  /** The base64 payload as written, ASCII whitespace included. */
  base64: string;
}

/** The bitmaps an SVG source draws from rendered `<image>` and `<feImage>` elements, in document order. */
export function svgPictureEmbeddedRasters(source: string): SvgPictureEmbeddedRaster[] {
  const found: SvgPictureEmbeddedRaster[] = [];
  scanRenderedPictureHrefs(source, (href) => {
    const raster = parseSvgPictureRasterDataUrl(href);
    if (raster) found.push(raster);
    return true;
  });
  return found;
}

/** Whether an SVG source draws at least one bitmap from its own data (`svgPictureEmbeddedRasters` is not empty). */
export function svgPictureEmbedsRaster(source: string): boolean {
  let embeds = false;
  scanRenderedPictureHrefs(source, (href) => {
    embeds = parseSvgPictureRasterDataUrl(href) !== undefined;
    return !embeds;
  });
  return embeds;
}

/**
 * A base64 bitmap data URL as the SVG picture sanitizer accepts it on an `<image>` (its
 * `parseRasterDataUri`, after `trimUrlSpace`), or undefined. `href` is the attribute's value as an XML
 * parser gives it (entities decoded).
 */
export function parseSvgPictureRasterDataUrl(href: string): SvgPictureEmbeddedRaster | undefined {
  let start = 0;
  let end = href.length;
  while (start < end && isAsciiSpace(href.charCodeAt(start))) start += 1;
  while (end > start && isAsciiSpace(href.charCodeAt(end - 1))) end -= 1;
  const value = start === 0 && end === href.length ? href : href.slice(start, end);
  const match = /^data:(image\/[a-z]+);base64,/i.exec(value.slice(0, 40));
  const mimeType = match ? DATA_MIME_TYPES[match[1]!.toLowerCase()] : undefined;
  if (!match || !mimeType) return undefined;
  const payload = value.slice(match[0].length);
  let padding = 0;
  let data = 0;
  for (let index = 0; index < payload.length; index += 1) {
    const code = payload.charCodeAt(index);
    if (isAsciiSpace(code)) continue;
    if (code === 0x3d) { padding += 1; continue; }
    const alphabet = (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || (code >= 0x30 && code <= 0x39) || code === 0x2b || code === 0x2f;
    // Data after padding is not base64.
    if (!alphabet || padding > 0) return undefined;
    data += 1;
  }
  if (padding > 2 || (data + padding) % 4 === 1) return undefined;
  return { mimeType, base64: payload };
}

function isAsciiSpace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d;
}

interface ElementScope {
  /** Prefix (`""` for the default namespace) to namespace URI; `""` as a URI undeclares a prefix. */
  namespaces: ReadonlyMap<string, string>;
  /** Nothing in this element is drawn. */
  hidden: boolean;
}

const NAME = /[^\s/>=]+/y;

/**
 * Calls `visit` with each `href` value (entities decoded) of each rendered SVG `<image>` and
 * `<feImage>`, in document order, while it returns true.
 */
function scanRenderedPictureHrefs(source: string, visit: (href: string) => boolean): void {
  const stack: ElementScope[] = [{ namespaces: new Map([["xml", XML_NS]]), hidden: false }];
  let index = 0;
  for (;;) {
    const open = source.indexOf("<", index);
    if (open < 0) return;
    if (source.startsWith("<!--", open)) {
      const close = source.indexOf("-->", open + 4);
      if (close < 0) return;
      index = close + 3;
    } else if (source.startsWith("<![CDATA[", open)) {
      const close = source.indexOf("]]>", open + 9);
      if (close < 0) return;
      index = close + 3;
    } else if (source.startsWith("<?", open)) {
      const close = source.indexOf("?>", open + 2);
      if (close < 0) return;
      index = close + 2;
    } else if (source.startsWith("<!", open)) {
      const close = declarationEnd(source, open + 2);
      if (close < 0) return;
      index = close + 1;
    } else if (source.charCodeAt(open + 1) === 0x2f /* / */) {
      const close = source.indexOf(">", open + 2);
      if (close < 0) return;
      if (stack.length > 1) stack.pop();
      index = close + 1;
    } else {
      const tag = readStartTag(source, open + 1);
      if (!tag) return;
      index = tag.end;
      const parent = stack[stack.length - 1]!;
      let namespaces = parent.namespaces;
      for (const attribute of tag.attributes) {
        const prefix = attribute.name === "xmlns" ? "" : attribute.name.startsWith("xmlns:") ? attribute.name.slice(6) : undefined;
        if (prefix === undefined) continue;
        if (namespaces === parent.namespaces) namespaces = new Map(parent.namespaces);
        (namespaces as Map<string, string>).set(prefix, decodeXmlText(attribute.value));
      }
      const [prefix, localName] = splitName(tag.name);
      const namespace = namespaces.get(prefix) || undefined;
      const hidden = parent.hidden || namespace !== SVG_NS || UNRENDERED_ELEMENTS.has(localName);
      if (!hidden && PICTURE_ELEMENTS.has(localName)) {
        for (const attribute of tag.attributes) {
          const [attributePrefix, attributeName] = splitName(attribute.name);
          if (attributeName !== "href") continue;
          if (attributePrefix !== "" && (namespaces.get(attributePrefix) || undefined) !== XLINK_NS) continue;
          if (!visit(decodeXmlText(attribute.value))) return;
        }
      }
      if (!tag.selfClosing) stack.push({ namespaces, hidden });
    }
  }
}

/** The `>` ending a `<!…` declaration (a DOCTYPE with its internal subset), or -1. */
function declarationEnd(source: string, from: number): number {
  let depth = 0;
  for (let index = from; index < source.length; index += 1) {
    const code = source.charCodeAt(index);
    if (code === 0x22 || code === 0x27) {
      const close = source.indexOf(code === 0x22 ? '"' : "'", index + 1);
      if (close < 0) return -1;
      index = close;
    } else if (code === 0x5b) depth += 1;
    else if (code === 0x5d) depth -= 1;
    else if (code === 0x3e && depth <= 0) return index;
  }
  return -1;
}

/** A start tag from just after its `<`: its name, raw attribute values and end, or undefined when malformed. */
function readStartTag(source: string, from: number):
  { name: string; attributes: { name: string; value: string }[]; selfClosing: boolean; end: number } | undefined {
  NAME.lastIndex = from;
  const name = NAME.exec(source)?.[0];
  if (!name) return undefined;
  const attributes: { name: string; value: string }[] = [];
  let index = from + name.length;
  for (;;) {
    while (index < source.length && isAsciiSpace(source.charCodeAt(index))) index += 1;
    if (index >= source.length) return undefined;
    const code = source.charCodeAt(index);
    if (code === 0x3e /* > */) return { name, attributes, selfClosing: false, end: index + 1 };
    if (code === 0x2f /* / */) {
      return source.charCodeAt(index + 1) === 0x3e ? { name, attributes, selfClosing: true, end: index + 2 } : undefined;
    }
    NAME.lastIndex = index;
    const attributeName = NAME.exec(source)?.[0];
    if (!attributeName) return undefined;
    index += attributeName.length;
    while (index < source.length && isAsciiSpace(source.charCodeAt(index))) index += 1;
    if (source.charCodeAt(index) !== 0x3d /* = */) return undefined;
    index += 1;
    while (index < source.length && isAsciiSpace(source.charCodeAt(index))) index += 1;
    const quote = source[index];
    if (quote !== '"' && quote !== "'") return undefined;
    const close = source.indexOf(quote, index + 1);
    if (close < 0) return undefined;
    attributes.push({ name: attributeName, value: source.slice(index + 1, close) });
    index = close + 1;
  }
}

function splitName(name: string): [prefix: string, localName: string] {
  const colon = name.indexOf(":");
  return colon < 0 ? ["", name] : [name.slice(0, colon), name.slice(colon + 1)];
}

const ENTITY = /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/g;
const NAMED_ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/**
 * An attribute value as an XML parser gives it: character and predefined entity references decoded,
 * and each tab, line feed and carriage return read as a space (attribute value normalization).
 */
function decodeXmlText(raw: string): string {
  const spaced = /[\t\n\r]/.test(raw) ? raw.replace(/\r\n|[\t\n\r]/g, " ") : raw;
  if (!spaced.includes("&")) return spaced;
  return spaced.replace(ENTITY, (whole, hex: string | undefined, decimal: string | undefined, named: string | undefined) => {
    if (named) return NAMED_ENTITIES[named]!;
    const code = hex !== undefined ? Number.parseInt(hex, 16) : Number(decimal);
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}
