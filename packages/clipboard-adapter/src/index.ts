import { MAX_IMAGE_OBJECT_BYTES, normalizeAtomIsotope, isSvgImageSource, readSvgInfo, validatePngImage, validateSvgImage, imagePixelLimitError } from "@chemdraft/chem-core";
export { CHEMDRAFT_PNG_SELECTION_KEYWORD, pngWithChemDraftSelection } from "./pngSelection";

export type ClipboardPayloadKind = "svg" | "png" | "text/plain" | "smiles" | "mol" | "rxn" | "cdxml" | "cdx";

export interface ClipboardTransferWarning {
  code: string;
  message: string;
}

export interface ClipboardTextItem {
  type: string;
  text: string;
}

export interface ClipboardImageItem {
  type: "image/png" | "image/svg+xml";
  bytesBase64: string;
  pixelsPerMeter?: { x: number; y: number };
  pixelWidth?: number;
  pixelHeight?: number;
}

export interface ClipboardSkippedImageItem {
  type: string;
  byteLength: number;
  reason: string;
}

// At least 10x main's 64 MiB copy envelope, including Office representations.
export const MAX_CLIPBOARD_BYTES = 1024 * 1024 * 1024;
export const MAX_CLIPBOARD_TEXT_BYTES = 256 * 1024 * 1024;

export interface ClipboardSkippedItem {
  type: string;
  /** Size of this flavor, never the running total. */
  byteLength: number;
  /** Chemistry recognized in a generic text flavor before its bytes were skipped. */
  chemistry?: boolean;
  limitBytes: number;
  /** Missing on older native payloads, which used the per-flavor message. */
  reason?: "flavor" | "total";
  /** Attempted retained total including this flavor, for a total refusal. */
  totalByteLength?: number;
}

export interface ClipboardReadPayload {
  types: string[];
  textItems: ClipboardTextItem[];
  imageItems?: ClipboardImageItem[];
  skippedImageItems?: ClipboardSkippedImageItem[];
  skippedItems?: ClipboardSkippedItem[];
}

export type ClipboardMolfileFormat = "molfile-v2000" | "molfile-v3000";

/** A text heuristic to try with the host chemistry parser, not an assertion of validity. */
export interface ClipboardChemistryCandidate {
  kind: "smiles" | "smiles-list";
  sourceType: string;
  text: string;
}

export type ClipboardDetectedPayload =
  | {
      kind: "size-refused";
      message: string;
      warnings: ClipboardTransferWarning[];
    }
  | {
      kind: "image";
      image: ClipboardImageItem;
      sourceType?: string;
      warnings: ClipboardTransferWarning[];
    }
  | {
      kind: "image-refused";
      message: string;
      warnings: ClipboardTransferWarning[];
    }
  | {
      kind: "plain-text";
      /** For heuristic SMILES lists: picture to paste if host chemistry parsing fails. */
      fallbackImage?: ClipboardImageItem;
      chemistryCandidates?: ClipboardChemistryCandidate[];
      text: string;
      sourceType?: string;
      warnings: ClipboardTransferWarning[];
    }
  | {
      kind: "molfile";
      format: ClipboardMolfileFormat;
      text: string;
      sourceType?: string;
      warnings: ClipboardTransferWarning[];
    }
  | {
      kind: "smiles";
      /** For text heuristics only: paste this picture if host chemistry parsing fails.
       * Omitted when an unreadable advertised chemistry flavor blocks pictures.
       * The host must validate it through the ordinary picture paste path. */
      fallbackImage?: ClipboardImageItem;
      chemistryCandidates?: ClipboardChemistryCandidate[];
      text: string;
      sourceType?: string;
      warnings: ClipboardTransferWarning[];
    }
  | {
      kind: "inchi";
      text: string;
      sourceType?: string;
      warnings: ClipboardTransferWarning[];
    }
  | {
      kind: "rxnfile";
      text: string;
      sourceType?: string;
      warnings: ClipboardTransferWarning[];
    }
  | {
      kind: "cdxml";
      text: string;
      sourceType?: string;
      warnings: ClipboardTransferWarning[];
    }
  | {
      kind: "cdx";
      sourceType?: string;
      warnings: ClipboardTransferWarning[];
    }
  | {
      kind: "vector-only";
      sourceType?: string;
      warnings: ClipboardTransferWarning[];
    }
  | {
      kind: "empty";
      warnings: ClipboardTransferWarning[];
    };

export interface ParsedClipboardAtom {
  id: string;
  element: string;
  isotope?: number;
  x: number;
  y: number;
  /** Present only when the caller opts into reading depth. */
  z?: number;
  formalCharge: number;
  /**
   * Unpaired electrons the source states for the atom, in the native `markRadicals` sense: 1 for a
   * doublet (V2000 `M  RAD` 2 or atom-block charge code 4, V3000 `RAD=2`), 2 for a triplet (3).
   * Absent when the atom is not a radical. A singlet (code 1) has no native form and is reported
   * as a `clipboard.radical_singlet_unsupported` warning instead.
   */
  markRadicals?: number;
  /**
   * The hydrogen count the source states through its explicit valence (V2000 valence field,
   * V3000 `VAL=`): valence minus the atom's bond-order sum, the native `hydrogenCount` sense.
   * Absent when no valence is stated or it cannot be turned into a count (a warning says why).
   */
  hydrogenCount?: number;
}

export interface ParsedClipboardBond {
  id: string;
  fromAtomId: string;
  toAtomId: string;
  order: "single" | "double" | "triple" | "aromatic" | "unknown";
  stereo?: "either";
  /** Single-bond stereo from the source molfile (V2000 1→wedge, 6→hashed, 4→wavy;
   *  V3000 CFG=1→wedge, CFG=3→hashed, CFG=2→wavy). The stereo end is `fromAtomId`.
   *  "dashed" is not stereo: it marks a coordination (dative) bond, type 9. */
  bondStyle?: "wedge" | "hashed" | "dashed" | "wavy";
}

export interface ParsedMolfileGraph {
  format: ClipboardMolfileFormat;
  atoms: ParsedClipboardAtom[];
  bonds: ParsedClipboardBond[];
  warnings: ClipboardTransferWarning[];
  /** First skipped, numbered atom row, for a paste refusal if the graph is incomplete. */
  unreadAtom?: { number: number; reason: string };
}

export interface ExtractedRxnMolfileBlock {
  format: ClipboardMolfileFormat;
  text: string;
  /** Zero-based position among the molecules declared by the RXN header. */
  blockIndex: number;
  role: RxnRole;
  label: string;
}

const textLikeTypePatterns = [
  "public.utf8-plain-text",
  "public.utf16-plain-text",
  "public.plain-text",
  "public.text",
  "text/plain",
  "NSStringPboardType",
  "com.apple.traditional-mac-plain-text"
] as const;

function clipboardFlavorName(type: string): string {
  if ((textLikeTypePatterns as readonly string[]).includes(type)) return "text/plain";
  if (["public.png", "PNG", "CF_DIB", "CF_DIBV5"].includes(type)) return "image/png";
  if (["public.svg", "public.svg-image"].includes(type)) return "image/svg+xml";
  return type;
}

// Exact integer rounding, shared with native: tenths of a MiB, ties rounded up.
function clipboardMegabytes(byteLength: number): string {
  const mib = 1024 * 1024;
  const whole = Math.floor(byteLength / mib);
  const tenths = Math.floor(((byteLength % mib) * 10 + mib / 2) / mib);
  return `${whole + Math.floor(tenths / 10)}.${tenths % 10}`;
}

export function clipboardSizeRefusalMessage(item: ClipboardSkippedItem): string {
  if (item.reason === "total") {
    return `Couldn't paste: the clipboard contents are too large (${clipboardMegabytes(item.totalByteLength ?? item.byteLength)} MB in total; the limit is ${item.limitBytes / (1024 * 1024)} MB).`;
  }
  return `Couldn't paste: clipboard flavor "${clipboardFlavorName(item.type)}" is too large (${clipboardMegabytes(item.byteLength)} MB; the limit is ${item.limitBytes / (1024 * 1024)} MB).`;
}

/** Bound bytes before normalization/decoding; inspect only a bounded chemistry prefix. */
export function guardClipboardPayload(payload: ClipboardReadPayload): ClipboardReadPayload {
  let total = 0;
  const skippedItems = [...payload.skippedItems ?? []];
  const admit = (type: string, byteLength: number, limitBytes: number): boolean => {
    if (byteLength > limitBytes || byteLength > MAX_CLIPBOARD_BYTES - total) {
      skippedItems.push(byteLength > limitBytes
        ? { type, byteLength, limitBytes, reason: "flavor" }
        : { type, byteLength, limitBytes: MAX_CLIPBOARD_BYTES, reason: "total", totalByteLength: total + byteLength });
      return false;
    }
    total += byteLength;
    return true;
  };
  const admittedText = new Set<string>();
  const admitText = (item: ClipboardTextItem): boolean => {
    // Aliases are compared before measuring or charging; only successfully admitted text
    // can suppress a duplicate. Keep the first flavor, which the resolver already prefers.
    if (isTextLikeType(item.type) && admittedText.has(item.text)) return false;
    const byteLength = clipboardTextByteLength(item.text);
    if (byteLength > MAX_CLIPBOARD_TEXT_BYTES) {
      const admitted = admit(item.type, byteLength, MAX_CLIPBOARD_TEXT_BYTES);
      if (typeof item.text === "string" && chemistryTextPrefix(item.text)) skippedItems[skippedItems.length - 1]!.chemistry = true;
      return admitted;
    }
    const picture = ["image/svg+xml", "public.svg", "public.svg-image"].includes(item.type)
      || (typeof item.text === "string" && clipboardHasSvgRoot(item.text));
    const admitted = admit(item.type, byteLength, picture ? MAX_IMAGE_OBJECT_BYTES : MAX_CLIPBOARD_TEXT_BYTES);
    if (!admitted && !picture && typeof item.text === "string" && chemistryTextPrefix(item.text)) skippedItems[skippedItems.length - 1]!.chemistry = true;
    if (admitted) admittedText.add(item.text);
    return admitted;
  };
  const chemistryItem = (item: ClipboardTextItem) => isChemistryClipboardType(item.type)
    || (typeof item.text === "string" && chemistryTextPrefix(item.text));
  const chemistryItems = new Set(payload.textItems.filter(item => chemistryItem(item) && admitText(item)));
  const imageItems = payload.imageItems?.filter(item => {
    // The encoded length bounds decoding too, including excessive whitespace in invalid base64.
    const encoded = item.bytesBase64;
    let byteLength = Math.floor(encoded.length * 3 / 4);
    if (byteLength <= MAX_IMAGE_OBJECT_BYTES + 2) {
      byteLength -= encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
    }
    return admit(item.type, byteLength, MAX_IMAGE_OBJECT_BYTES);
  });
  const textItems = payload.textItems.filter(item => chemistryItem(item) ? chemistryItems.has(item) : admitText(item));
  const rejectedTypes = new Set(skippedItems.map(item => item.type));
  return { ...payload, textItems, imageItems, skippedItems,
    types: payload.types.filter(type => !rejectedTypes.has(type) || isChemistryClipboardType(type)) };
}

// Locate SVG source without the trimming/slicing used by the ordinary format detector.
function clipboardHasSvgRoot(text: string): boolean {
  let offset = 0;
  while (offset < text.length) {
    while (offset < text.length && /[\s\uFEFF]/.test(text[offset])) offset += 1;
    const end = text.startsWith("<?", offset) ? "?>" : text.startsWith("<!--", offset) ? "-->" : undefined;
    if (!end) break;
    const closing = text.indexOf(end, offset + 2);
    if (closing < 0) return false;
    offset = closing + end.length;
  }
  const root = /<(?:[A-Za-z_][\w.-]*:)?svg(?=[\s/>]|$)/y;
  root.lastIndex = offset;
  return root.test(text);
}

/** UTF-8 bytes without an allocation; stop at the first byte over the admission ceiling.
 * For a refused value the result is a lower bound, sufficient for refusal and diagnostics. */
export function clipboardTextByteLength(text: string, limit = MAX_CLIPBOARD_TEXT_BYTES): number {
  // A length-only admission probe can be refused before dereferencing its contents.
  if (typeof text !== "string" || text.length > limit) return text.length;
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
    if (bytes > limit) return bytes;
  }
  return bytes;
}

/** Explicit chemistry must never become a lower-fidelity paste after a size skip. */
export function clipboardChemistrySizeRefusal(payload: ClipboardReadPayload): string | undefined {
  const skipped = payload.skippedItems?.find(item => item.chemistry || isChemistryClipboardType(item.type));
  return skipped ? clipboardSizeRefusalMessage(skipped) : undefined;
}

function chemistryTextPrefix(text: string): boolean {
  // Bounded inspection: do not normalize or scan an entire refused payload.
  const prefix = text.slice(0, 8192).trim();
  return /<CDXML\b|"kind"\s*:\s*"chemdraft-selection"|V[23]000/.test(prefix)
    || prefix.startsWith("$RXN") || prefix.startsWith("InChI=")
    || (prefix.length > 1 && /^[BCNOFPSIHbcnops0-9@+\[\]().=#$*%\-\/\\]+$/.test(prefix));
}

function isChemistryClipboardType(type: string): boolean {
  return type.includes("chemdraft-selection") || isCdxmlType(type) || isCdxType(type) || isSmilesType(type)
    || /(?:molfile|rxnfile|inchi|chemical\/)/i.test(type);
}

export interface ClipboardInspectionOptions {
  /** Defaults to the browser's DOMParser. Pass null for the headless fallback. */
  svgParser?: Pick<DOMParser, "parseFromString"> | null;
}

export function inspectClipboardPayload(payload: ClipboardReadPayload, options: ClipboardInspectionOptions = {}): ClipboardDetectedPayload {
  const bounded = guardClipboardPayload(payload);
  const chemistryRefusal = clipboardChemistrySizeRefusal(bounded);
  if (chemistryRefusal) return { kind: "size-refused", message: chemistryRefusal,
    warnings: [{ code: "clipboard.too_large", message: chemistryRefusal }] };
  const detected = inspectBoundedClipboardPayload(bounded, options);
  const skipped = bounded.skippedItems?.[0];
  if (skipped && (detected.kind === "empty" || detected.kind === "vector-only" || detected.kind === "cdx"
    || (detected.kind === "image-refused" && !bounded.imageItems?.length
      && !bounded.textItems.some(item => clipboardHasSvgRoot(item.text)))
    || (detected.kind === "cdxml" && !detected.text))) {
    const message = clipboardSizeRefusalMessage(skipped);
    return { kind: "size-refused", message, warnings: [{ code: "clipboard.too_large", message }] };
  }
  return { ...detected, warnings: [...detected.warnings, ...(bounded.skippedItems?.map(item => ({
    code: "clipboard.too_large", message: clipboardSizeRefusalMessage(item)
  })) ?? [])] };
}

function inspectBoundedClipboardPayload(payload: ClipboardReadPayload, options: ClipboardInspectionOptions): ClipboardDetectedPayload {
  const textItems = payload.textItems
    .map((item) => ({ ...item, text: normalizeClipboardText(item.text) }))
    .filter((item) => item.text.trim().length > 0);

  for (const item of textItems) {
    if (looksLikeRxnfile(item.text)) {
      return {
        kind: "rxnfile",
        text: item.text,
        sourceType: item.type,
        warnings: [
          {
            code: "clipboard.rxn_not_implemented",
            message: "The clipboard contains RXN text, but RXN paste is not implemented yet."
          }
        ]
      };
    }
  }

  for (const item of textItems) {
    const format = detectMolfileFormat(item.text);
    if (format) {
      return {
        kind: "molfile",
        format,
        text: item.text,
        sourceType: item.type,
        warnings: []
      };
    }
  }

  for (const item of textItems) {
    if (looksLikeCdxml(item.text) || isCdxmlType(item.type)) {
      return {
        kind: "cdxml",
        text: item.text,
        sourceType: item.type,
        warnings: [
          {
            code: "clipboard.cdxml_not_implemented",
            message: "The clipboard contains CDXML, but CDXML paste parsing is not implemented yet."
          }
        ]
      };
    }
  }

  for (const item of textItems) {
    if (looksLikeInchi(item.text)) {
      return {
        kind: "inchi",
        text: item.text.trim(),
        sourceType: item.type,
        warnings: [
          {
            code: "clipboard.inchi_not_implemented",
            message: "The clipboard contains an InChI string; ChemDraft can preserve it, but reconstructing a structure from InChI is not implemented yet."
          }
        ]
      };
    }
  }

  const smilesTextItem = textItems.find((item) => isSmilesType(item.type));
  if (smilesTextItem) {
    return {
      kind: "smiles",
      text: smilesTextItem.text.trim(),
      sourceType: smilesTextItem.type,
      warnings: [
        {
          code: "clipboard.smiles_geometry_not_generated",
          message: "The clipboard contains SMILES text; ChemDraft can preserve it, but native 2D layout generation is not implemented yet."
        }
      ]
    };
  }

  const firstPlainText =
    textItems.find((item) => isTextLikeType(item.type)) ??
    textItems.find((item) => !isMarkupType(item.type));
  const svgText = payload.textItems.find((item) => looksLikeSvgDocument(item.text) ||
    ["image/svg+xml", "public.svg", "public.svg-image"].includes(item.type.trim().toLowerCase()));
  const image = payload.imageItems?.find((item) => item.type === "image/png") ?? payload.imageItems?.[0];
  const skippedImage = payload.skippedImageItems?.[0];
  // Unreadable advertised chemistry blocks only pictures, including a heuristic fallback.
  const suppressPicture = payload.types.some((type) => isCdxmlType(type) || isCdxType(type)
    || isSmilesType(type) || /(?:molfile|rxnfile|inchi|chemical\/)/i.test(type));
  // Text heuristics still need the host's chemistry parser; retain artwork in case parsing fails.
  const hasPicture = image || skippedImage || svgText;
  const pasteableSvgText = svgText;
  const chemistryCandidates: ClipboardChemistryCandidate[] = [];
  if (hasPicture) {
    for (const item of textItems) {
      if (looksLikeSvgDocument(item.text)) continue;
      if (looksLikeSmilesStrict(item.text)) {
        chemistryCandidates.push({ kind: "smiles", text: item.text, sourceType: item.type });
      }
      const tokens = smilesListTokens(item.text);
      const candidates = smilesListCandidates(item.text);
      const firstTokenColumns = new Map<number, number>();
      for (const token of tokens) {
        if (!firstTokenColumns.has(token.line)) firstTokenColumns.set(token.line, token.column);
      }
      if (smilesListDecision({
        candidates: tokens.length,
        parsed: candidates.length,
        lineCount: item.text.split(/\r\n|\r|\n/).filter((line) => line.trim().length > 0).length,
        parsedFirstTokenLines: candidates.filter((candidate) => candidate.column === firstTokenColumns.get(candidate.line)).length
      })) {
        chemistryCandidates.push({ kind: "smiles-list", text: item.text, sourceType: item.type });
      }
    }
  }
  const firstCandidate = chemistryCandidates[0];
  if (firstCandidate) {
    let fallbackImage = !suppressPicture ? image : undefined;
    if (!suppressPicture && !image && pasteableSvgText) {
      const source = addMissingSvgNamespaces(pasteableSvgText.text);
      if (!svgClipboardError(source, clipboardTextByteLength(source), options, pasteableSvgText.text) && !validateSvgImage(source).error) {
        fallbackImage = svgTextImage(source);
      }
    }
    if (image?.type === "image/svg+xml" && fallbackImage) {
      try {
        const binary = atob(fallbackImage.bytesBase64);
        const original = new TextDecoder().decode(Uint8Array.from(binary, char => char.charCodeAt(0)));
        const source = addMissingSvgNamespaces(original);
        if (svgClipboardError(source, clipboardTextByteLength(source), options, original) || validateSvgImage(source).error) fallbackImage = undefined;
        else if (source !== original) fallbackImage = { ...fallbackImage, bytesBase64: svgTextImage(source).bytesBase64 };
      } catch {
        fallbackImage = undefined;
      }
    }
    return { kind: firstCandidate.kind === "smiles" ? "smiles" : "plain-text",
      text: firstCandidate.text, sourceType: firstCandidate.sourceType, warnings: [], chemistryCandidates,
      ...(fallbackImage ? { fallbackImage } : {}) };
  }
  if (image && !suppressPicture) {
    let pastedImage = image;
    try {
      const binary = atob(image.bytesBase64);
      if (binary.length > MAX_IMAGE_OBJECT_BYTES) {
        return refusedImage(`${image.type === "image/png" ? "PNG" : "SVG"} is ${(binary.length / (1024 * 1024)).toFixed(1)} MB; the limit is 25 MB.`);
      }
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      if (image.type === "image/png") {
        const result = validatePngImage(bytes);
        if (result.error) return refusedImage(result.error);
        const limitError = imagePixelLimitError(image.pixelWidth ?? result.info!.pixelWidth, image.pixelHeight ?? result.info!.pixelHeight);
        if (limitError) return refusedImage(limitError);
      } else {
        const original = new TextDecoder().decode(bytes);
        const source = addMissingSvgNamespaces(original);
        const svgError = svgClipboardError(source, clipboardTextByteLength(source), options, original);
        if (svgError) return refusedSvg(svgError);
        const result = validateSvgImage(source);
        if (result.error) return refusedSvg(result.error);
        const info = result.info;
        const limitError = imagePixelLimitError(image.pixelWidth ?? info?.pixelWidth ?? 0, image.pixelHeight ?? info?.pixelHeight ?? 0);
        if (limitError) return refusedImage(limitError);
        if (source !== original) pastedImage = { ...image, bytesBase64: svgTextImage(source).bytesBase64 };
      }
    } catch {
      return refusedImage(`the ${image.type === "image/png" ? "PNG" : "SVG"} has invalid data.`);
    }
    return { kind: "image", image: pastedImage, sourceType: image.type, warnings: [] };
  }
  if (pasteableSvgText && !suppressPicture) {
    const source = addMissingSvgNamespaces(pasteableSvgText.text);
    const byteLength = clipboardTextByteLength(source);
    if (byteLength > MAX_IMAGE_OBJECT_BYTES) {
      return refusedSvg("it exceeds the 25 MB picture limit.");
    }
    const svgError = svgClipboardError(source, byteLength, options, pasteableSvgText.text);
    if (svgError) return refusedSvg(svgError);
    const result = validateSvgImage(source);
    if (result.error) return refusedSvg(result.error);
    return { kind: "image", sourceType: pasteableSvgText.type, warnings: [], image: svgTextImage(source) };
  }
  if (skippedImage && !suppressPicture) return refusedImage(skippedImage.reason);
  if (firstPlainText && !looksLikeSvgDocument(firstPlainText.text)) {
    return {
      kind: "plain-text",
      text: firstPlainText.text,
      sourceType: firstPlainText.type,
      warnings: []
    };
  }

  const cdxmlType = payload.types.find(isCdxmlType);
  if (cdxmlType) {
    return { kind: "cdxml", text: "", sourceType: cdxmlType, warnings: [{
      code: "clipboard.cdxml_not_implemented",
      message: "The clipboard contains CDXML, but CDXML paste parsing is not implemented yet."
    }] };
  }

  const cdxType = payload.types.find(isCdxType);
  if (cdxType) {
    return {
      kind: "cdx",
      sourceType: cdxType,
      warnings: [
        {
          code: "clipboard.cdx_not_implemented",
          message: "The clipboard contains a CDX payload, but best-effort CDX paste parsing is not implemented yet."
        }
      ]
    };
  }

  const vectorType = svgText?.type ?? payload.types.find(isVectorArtworkType);
  if (vectorType) {
    return {
      kind: "vector-only",
      sourceType: vectorType,
      warnings: [
        {
          code: "clipboard.vector_only",
          message: "The clipboard contains vector artwork only; no editable chemistry payload was found."
        }
      ]
    };
  }

  return {
    kind: "empty",
    warnings: [
      {
        code: "clipboard.empty_or_unsupported",
        message: "The clipboard does not contain a supported ChemDraft paste payload."
      }
    ]
  };
}

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";
const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";

/** Discover namespaces with the bounded scanner, then edit only the root start tag. */
function addMissingSvgNamespaces(source: string): string {
  let root: { tag: string; nameEnd: number; attributes: ReadonlyMap<string, string> } | undefined;
  let usesXlink = false;
  svgDocumentError(source, (tag, nameEnd, attributes, namespaces) => {
    if (!root) {
      root = { tag, nameEnd, attributes };
    }
    if (!namespaces.has("xlink") && (tag.startsWith("xlink:") || [...attributes.keys()].some(name => name.startsWith("xlink:")))) {
      usesXlink = true;
      namespaces.set("xlink", XLINK_NAMESPACE); // Continue discovery through later scopes.
    }
    return false;
  });
  if (!root) return source;
  const declarations = (root.tag !== "svg" || root.attributes.has("xmlns") ? "" : ` xmlns="${SVG_NAMESPACE}"`)
    + (usesXlink && !root.attributes.has("xmlns:xlink") ? ` xmlns:xlink="${XLINK_NAMESPACE}"` : "");
  return declarations ? source.slice(0, root.nameEnd) + declarations + source.slice(root.nameEnd) : source;
}

function xmlError(problem: string): string {
  return `it isn't well-formed XML: ${problem.replace(/[.\s]+$/, "")}.`;
}

/** Bounded, non-executing fallback; a start-tag visitor may stop discovery early. */
function svgDocumentError(text: string, visitStartTag?: (
  tag: string, nameEnd: number, attributes: ReadonlyMap<string, string>, namespaces: Map<string, string>
) => boolean): string | undefined {
  const invalid = xmlError("invalid or incomplete markup");
  if (text.length > MAX_IMAGE_OBJECT_BYTES) return "it exceeds the 25 MB picture limit.";
  let offset = 0;
  const whitespace = /[\s\uFEFF]*/y;
  const name = /[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?/y;
  const skipWhitespace = () => {
    whitespace.lastIndex = offset;
    whitespace.exec(text);
    offset = whitespace.lastIndex;
  };
  const readName = () => {
    name.lastIndex = offset;
    const match = name.exec(text);
    if (!match) return;
    offset = name.lastIndex;
    return match[0];
  };
  const skipDelimited = (end: string) => {
    const index = text.indexOf(end, offset);
    if (index < 0) return false;
    offset = index + end.length;
    return true;
  };
  const commentError = () => {
    const end = text.indexOf("-->", offset + 4);
    if (end < 0) return xmlError("unterminated comment");
    const content = text.slice(offset + 4, end);
    if (content.includes("--") || content.endsWith("-")) {
      const line = text.slice(0, offset).split("\n").length;
      return xmlError(`a comment contains '--' or ends with '-' (line ${line})`);
    }
    offset = end + 3;
    return undefined;
  };
  skipWhitespace();
  while (true) {
    if (text.startsWith("<?", offset)) {
      if (!skipDelimited("?>")) return invalid;
    } else if (text.startsWith("<!--", offset)) {
      const error = commentError();
      if (error) return error;
    } else if (text.startsWith("<!DOCTYPE", offset) && /\s/.test(text[offset + 9] ?? "")) {
      offset += 9;
      let quote = "";
      let depth = 0;
      let ended = false;
      while (offset < text.length) {
        if (!quote && text.startsWith("<!--", offset)) {
          const error = commentError();
          if (error) return error;
          continue;
        }
        const char = text[offset++];
        if (quote) {
          if (char === quote) quote = "";
        } else if (char === '"' || char === "'") quote = char;
        else if (char === "[") depth += 1;
        else if (char === "]") depth -= 1;
        else if (char === ">" && depth === 0) { ended = true; break; }
      }
      if (!ended) return invalid;
    } else break;
    skipWhitespace();
  }
  const stack: { tag: string; namespaces: Map<string, string> }[] = [];
  let rootSeen = false;
  while (offset < text.length) {
    if (text.startsWith("<!--", offset)) {
      const error = commentError();
      if (error) return error;
      continue;
    }
    if (text.startsWith("<?", offset)) {
      if (!skipDelimited("?>")) return invalid;
      continue;
    }
    if (text.startsWith("<![CDATA[", offset) && stack.length) {
      if (!skipDelimited("]]>")) return invalid;
      continue;
    }
    if (text[offset] !== "<") {
      if (!stack.length) {
        skipWhitespace();
        if (offset === text.length) break;
        if (text[offset] !== "<") return invalid;
      } else {
        const next = text.indexOf("<", offset);
        if (next < 0 || invalidXmlText(text.slice(offset, next))) return invalid;
        offset = next;
      }
      continue;
    }
    offset += 1;
    const closing = text[offset] === "/";
    if (closing) offset += 1;
    const tag = readName();
    if (!tag) return invalid;
    const nameEnd = offset;
    if (closing) {
      skipWhitespace();
      const openTag = stack.pop()?.tag;
      if (text[offset++] !== ">" || openTag !== tag) {
        return xmlError(`mismatched closing tag </${tag}>${openTag ? `; expected </${openTag}>` : ""}`);
      }
      continue;
    }
    const isRoot = !rootSeen;
    if (!stack.length && rootSeen) return invalid;
    if (isRoot && tag !== "svg" && !tag.endsWith(":svg")) return invalid;
    const attributes = new Map<string, string>();
    const namespaces = new Map(stack.at(-1)?.namespaces ?? [["xml", XML_NAMESPACE]]);
    let selfClosed = false;
    while (true) {
      const beforeWhitespace = offset;
      skipWhitespace();
      if (text.startsWith("/>", offset)) { offset += 2; selfClosed = true; break; }
      if (text[offset] === ">") { offset += 1; break; }
      if (offset === beforeWhitespace) return invalid;
      const attribute = readName();
      if (!attribute) return invalid;
      if (attributes.has(attribute)) return xmlError(`duplicate attribute '${attribute}'`);
      skipWhitespace();
      if (text[offset++] !== "=") return invalid;
      skipWhitespace();
      const quote = text[offset++];
      if (quote !== '"' && quote !== "'") return invalid;
      const end = text.indexOf(quote, offset);
      if (end < 0 || text.slice(offset, end).includes("<") || invalidXmlText(text.slice(offset, end))) return invalid;
      const value = text.slice(offset, end).replace(/&#(x[\da-fA-F]+|\d+);|&(amp|lt|gt|quot|apos);/g, (_, code: string | undefined, entity: string) =>
        code ? String.fromCodePoint(Number.parseInt(code.startsWith("x") ? code.slice(1) : code, code.startsWith("x") ? 16 : 10))
          : ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[entity]);
      attributes.set(attribute, value);
      if (attribute === "xmlns" || attribute.startsWith("xmlns:")) {
        const prefix = attribute === "xmlns" ? "" : attribute.slice(6);
        if (prefix === "xmlns" || (prefix === "xml" && value !== XML_NAMESPACE) ||
            (prefix !== "xml" && value === XML_NAMESPACE) || value === "http://www.w3.org/2000/xmlns/" || (prefix && !value)) {
          return xmlError(`invalid namespace declaration '${attribute}'`);
        }
        namespaces.set(prefix, value);
      }
      offset = end + 1;
    }
    if (visitStartTag?.(tag, nameEnd, attributes, namespaces)) return undefined;
    const tagPrefix = tag.includes(":") ? tag.split(":")[0] : "";
    if (tagPrefix && !namespaces.get(tagPrefix)) return xmlError(`undeclared namespace prefix '${tagPrefix}' on <${tag}>`);
    const expandedAttributes = new Set<string>();
    for (const attribute of attributes.keys()) {
      if (attribute === "xmlns" || attribute.startsWith("xmlns:")) continue;
      const [prefix, localName] = attribute.includes(":") ? attribute.split(":") : ["", attribute];
      if (prefix && !namespaces.get(prefix)) return xmlError(`undeclared namespace prefix '${prefix}' on attribute '${attribute}'`);
      const expanded = `${prefix ? namespaces.get(prefix) : ""}|${localName}`;
      if (expandedAttributes.has(expanded)) return xmlError(`duplicate attribute '${attribute}'`);
      expandedAttributes.add(expanded);
    }
    if (isRoot && (tagPrefix ? namespaces.get(tagPrefix) !== SVG_NAMESPACE : namespaces.has("") && namespaces.get("") !== SVG_NAMESPACE)) {
      return "the root must be <svg> in the SVG namespace (http://www.w3.org/2000/svg).";
    }
    rootSeen = true;
    if (!selfClosed) stack.push({ tag, namespaces });
    if (stack.length > 256) return "it exceeds the 256-level nesting limit.";
  }
  return rootSeen && stack.length === 0 ? undefined : invalid;
}

function refusedImage(reason: string): ClipboardDetectedPayload {
  const message = reason.startsWith("Couldn't paste the picture:") ? reason : `Couldn't paste the picture: ${reason}`;
  return { kind: "image-refused", message: /[.!?]$/.test(message) ? message : `${message}.`, warnings: [] };
}

function refusedSvg(reason: string): ClipboardDetectedPayload {
  const detail = reason.replace(/^Couldn't paste the picture:\s*/, "");
  return { kind: "image-refused", message: `Couldn't paste the SVG: ${detail}`, warnings: [] };
}

function invalidXmlText(text: string): boolean {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|\]\]>/.test(text) ||
      /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)/.test(text)) return true;
  for (const match of text.matchAll(/&#(x[\da-fA-F]+|\d+);/g)) {
    const code = match[1].startsWith("x") ? Number.parseInt(match[1].slice(1), 16) : Number(match[1]);
    if (!(code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 0x10ffff)) ||
        (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff) return true;
  }
  return false;
}

function svgClipboardError(source: string, byteLength: number, options: ClipboardInspectionOptions, original = source): string | undefined {
  if (byteLength > MAX_IMAGE_OBJECT_BYTES) return "it exceeds the 25 MB picture limit.";
  // Refuse declarations before invoking any XML parser: never allow entity expansion.
  const declarationError = svgDeclarationError(source);
  if (declarationError) return declarationError;
  const parser = options.svgParser === undefined
    ? (typeof globalThis.DOMParser === "function" ? new globalThis.DOMParser() : undefined)
    : options.svgParser;
  if (parser) {
    try {
      const document = parser.parseFromString(source, "image/svg+xml");
      // WebKit nests parsererror inside the SVG; Chromium may make it the root.
      const error = document.getElementsByTagNameNS("*", "parsererror")[0];
      if (error) {
        const detail = (error.textContent ?? "XML parsing failed").slice(0, 1000)
          .replace(/^\s*This page contains the following errors:\s*/i, "")
          .replace(/Below is a rendering[\s\S]*/i, "").trim()
          .replace(/^(\d+):(\d+):\s*/, "line $1, column $2: ");
        const positioned = detail.replace(/line (\d+)( at|,)? column (\d+)/gi, (match, line: string, join: string, column: string) => {
          if (source === original) return match;
          let insertion = 0;
          while (insertion < original.length && source[insertion] === original[insertion]) insertion++;
          const before = original.slice(0, insertion).split("\n");
          if (Number(line) !== before.length || Number(column) <= before.at(-1)!.length) return match;
          const adjusted = Math.max(before.at(-1)!.length + 1, Number(column) - (source.length - original.length));
          return `line ${line}${join ?? ""} column ${adjusted}`;
        }).replace(/\s+/g, " ");
        return xmlError(positioned || "XML parsing failed");
      }
      const root = document.documentElement;
      if (root?.localName !== "svg" || root.namespaceURI !== SVG_NAMESPACE) {
        return "the root must be <svg> in the SVG namespace (http://www.w3.org/2000/svg).";
      }
    } catch (error) {
      return xmlError(error instanceof Error ? error.message : "XML parsing failed");
    }
  }
  return svgDocumentError(source) ?? svgContentError(source);
}

function svgDeclarationError(source: string): string | undefined {
  // Lex the raw input. A comment marker inside <?xml ...?> is not a comment.
  let offset = 0;
  while ((offset = source.indexOf("<", offset)) >= 0) {
    const tail = source.slice(offset, offset + 10);
    if (/^<!DOCTYPE/i.test(tail)) return "it contains a document type declaration that isn't allowed.";
    if (/^<!ENTITY/i.test(tail)) return "it contains an entity declaration that isn't allowed.";
    const ending = source.startsWith("<!--", offset) ? "-->" : source.startsWith("<![CDATA[", offset) ? "]]>"
      : source.startsWith("<?", offset) ? "?>" : undefined;
    if (source.startsWith("<?", offset) && !/^<\?xml\s/i.test(tail)) {
      return "it contains a processing instruction that isn't allowed.";
    }
    if (ending) {
      const end = source.indexOf(ending, offset + 2);
      if (end < 0) return xmlError("invalid or incomplete markup");
      offset = end + ending.length;
    } else offset++;
  }
  return undefined;
}

// Validate without rewriting: accepted picture bytes retain their original source.
// Completeness and size are checked before this bounded, non-executing sanitizer.
function svgContentError(source: string): string | undefined {
  const markup = source.replace(/<!--[\s\S]*?-->/g, "");
  const unsafeStyle = (value: string) => {
    const css = value.replace(/\/\*[\s\S]*?\*\//g, "");
    return /\\|@import\b|expression\s*\(/i.test(css) ||
      /url\s*\(/i.test(css.replace(/url\(\s*(["']?)#[A-Za-z_][\w.-]*\1\s*\)/gi, ""));
  };
  const decodeEntities = (value: string) => value.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi,
    (_, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
      if (name) return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[name] ?? "";
      const code = Number.parseInt(hex ?? decimal!, hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    });
  for (const style of markup.matchAll(/<(?:[\w.-]+:)?style\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?style\s*>/g)) {
    const content = style[1].replace(/<!\[CDATA\[|\]\]>/g, "");
    if (unsafeStyle(decodeEntities(content))) return "it contains external links or active content in styles, which isn't allowed.";
  }
  const tags = /<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<([A-Za-z_][\w.:-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/g;
  for (const match of markup.matchAll(tags)) {
    if (!match[1]) continue;
    const tag = match[1].split(":").at(-1)!;
    if (!safeSvgElements.has(tag)) return `it contains a <${tag}> element that isn't allowed.`;
    for (const attribute of match[2].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const name = attribute[1].split(":").at(-1)!.toLowerCase();
      const value = decodeEntities(attribute[2] ?? attribute[3]);
      if (name.startsWith("on")) return `it contains an event handler (${attribute[1]}) that isn't allowed.`;
      if (name === "base" || ((name === "href" || name === "src") && !/^#[A-Za-z_][\w.:-]*$/.test(value))) {
        return "it contains external links or embedded objects, which aren't allowed.";
      }
      if (unsafeStyle(value)) return "it contains external links or active content in styles, which isn't allowed.";
      if (/^xmlns(?::|$)/.test(attribute[1]) && ![
        "http://www.w3.org/2000/svg", "http://www.w3.org/1999/xlink", "http://www.w3.org/XML/1998/namespace"
      ].includes(value)) return "it contains an XML namespace that isn't allowed.";
    }
  }
  return undefined;
}

const safeSvgElements = new Set([
  "svg", "g", "defs", "symbol", "use", "switch", "title", "desc", "metadata", "style",
  "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "textPath", "a", "image", "clipPath", "mask", "marker", "pattern",
  "linearGradient", "radialGradient", "stop", "filter", "feBlend", "feColorMatrix",
  "feComponentTransfer", "feComposite", "feConvolveMatrix", "feDiffuseLighting",
  "feDisplacementMap", "feDistantLight", "feDropShadow", "feFlood", "feFuncA", "feFuncB",
  "feFuncG", "feFuncR", "feGaussianBlur", "feImage", "feMerge", "feMergeNode",
  "feMorphology", "feOffset", "fePointLight", "feSpecularLighting", "feSpotLight",
  "feTile", "feTurbulence"
]);

function svgTextImage(text: string): ClipboardImageItem {
  const bytes = new TextEncoder().encode(text);
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  }
  return { type: "image/svg+xml", bytesBase64: btoa(chunks.join("")), ...readSvgInfo(text) };
}

function looksLikeSvgDocument(text: string): boolean {
  return isSvgImageSource(text) || /^<(?:[A-Za-z_][\w.-]*:)?svg$/.test(text.trim()) || svgDocumentError(text) === undefined;
}

export function parseMolfileGraph(molfile: string, { includeZ = false } = {}): ParsedMolfileGraph {
  const normalized = normalizeClipboardText(molfile);
  const format = detectMolfileFormat(normalized);
  if (!format) {
    throw new Error("Clipboard text is not a supported V2000 or V3000 molfile.");
  }

  const ctab = readMolfileCtab(normalized, format);
  return format === "molfile-v3000"
    ? parseV3000Molfile(ctab, includeZ)
    : parseV2000Molfile(ctab, includeZ);
}

/**
 * One record of a MOL block's connection table, exactly as the structure readers, the 3D paste
 * table and the count check (`assertMolfilePasteCounts`) all read it.
 */
export interface MolfileCtabRecord {
  /** 1-based line number, in the text given to `readMolfileCtab`, of the record's first line. */
  line: number;
  /** V2000: the line verbatim. V3000: the text after "M  V30", continuation lines joined, trimmed. */
  text: string;
  /** V2000 only: the text line of the A (alias) or G (group) record before it; never a record itself. */
  data?: boolean;
}

/** The one connection table of a MOL block, found once; nothing after its first M  END is in it. */
export interface MolfileCtab {
  format: ClipboardMolfileFormat;
  /** Every line of the (normalized) text, for the header and the 3D engine source. */
  lines: string[];
  /** V2000: the counts line and the reading of it that holds (or why it cannot be read). */
  counts?: V2000CountsLocation;
  /** The counts line: V2000, or the V3000-tagged line before BEGIN CTAB; -1 when there is none. */
  countsIndex: number;
  /** Index of the line the table starts at (V2000 counts line, V3000 BEGIN CTAB); -1 when none was found. */
  begin: number;
  /** Index of the first M  END line after `begin` (the table's end), or -1 when there is none. */
  end: number;
  /** The table's records, in order. V3000 blank and empty M  V30 lines are not records. */
  records: MolfileCtabRecord[];
  /** V3000: some line in the table was blank or an empty M  V30 line (the 3D reader refuses those). */
  irregular: boolean;
}

const sdSeparatorLine = /^[ \t]*\$\$\$\$[ \t]*$/;
const v3000RecordLine = /^M {2}V30(?:\s|$)/;
const isMolEndLine = (line: string) => line.trim() === "M  END";
const multipleCtabsError = "The MOL block contains multiple connection tables before its terminator.";

function firstMolEndLine(lines: readonly string[], from: number): number {
  for (let index = Math.max(from, 0); index < lines.length; index++) {
    if (isMolEndLine(lines[index]!)) return index;
  }
  return -1;
}

/** The line as a refusal quotes it: verbatim, so leading whitespace shows, without trailing whitespace. */
function quotedMolLine(lines: readonly string[], index: number): string {
  return `line ${index + 1} ("${lines[index]!.trimEnd()}")`;
}

/**
 * Indices of V2000 property-block lines that are the text of the A (alias) or G (group abbreviation)
 * record before them. Such a line is data whatever it says ("M  V30 BEGIN CTAB" is a legal alias).
 */
function v2000TextLines(lines: readonly string[], propertyStart: number, stop: number): Set<number> {
  const text = new Set<number>();
  for (let index = propertyStart; index < stop - 1; index++) {
    if (/^[AG] {2}/.test(lines[index]!)) text.add(++index);
  }
  return text;
}

/** V3000 records inside a located V2000 table, before its M  END (A and G text excepted). */
function v2000TableHoldsV3000Records(lines: readonly string[], counts: V2000CountsLocation, end: number): boolean {
  const stop = end < 0 ? lines.length : end;
  const propertyStart = counts.error === undefined ? counts.index + 1 + counts.atomCount + counts.bondCount : stop;
  const text = v2000TextLines(lines, propertyStart, stop);
  for (let index = counts.index + 1; index < stop; index++) {
    if (!text.has(index) && v3000RecordLine.test(lines[index]!)) return true;
  }
  return false;
}

/**
 * A V2000-shaped table, its M  END included, inside the three header lines before a V3000 counts
 * line at the standard line 4 (after any leading blank lines): header text, not a table.
 */
function v2000TableIsV3000Header(lines: readonly string[], v2000Index: number, v2000End: number, v3000CountsIndex: number): boolean {
  let leadingBlank = 0;
  while (leadingBlank < lines.length && lines[leadingBlank]!.trim() === "") leadingBlank += 1;
  return v3000CountsIndex >= 0 && v3000CountsIndex === leadingBlank + 3 && v2000Index >= v3000CountsIndex - 3 &&
    v2000End >= 0 && v2000End < v3000CountsIndex;
}

/**
 * Lines that must not be interpreted inside a connection table of either version: an indented
 * M  V30 record (the readers would skip it with a warning, which the count check accepts), an
 * M  END not written with exactly two spaces (the table would run on into whatever follows it),
 * and an SD record separator (the record ended before its table did).
 */
function refuseMisreadCtabLine(lines: readonly string[], index: number): void {
  const line = lines[index]!;
  if (/^\s+M\s+V30(?:\s|$)/.test(line)) {
    throw new Error(`MOL paste refused: ${quotedMolLine(lines, index)} is an M  V30 record indented with whitespace ` +
      "inside the connection table; it is neither read nor skipped.");
  }
  if (/^\s*M\s+END\s*$/.test(line)) {
    throw new Error(`MOL paste refused: ${quotedMolLine(lines, index)} is not the M  END terminator (written "M  END", ` +
      "with two spaces); the connection table is not read past it.");
  }
  if (sdSeparatorLine.test(line)) {
    throw new Error(`MOL paste refused: the SD record separator on ${quotedMolLine(lines, index)} ends the record ` +
      "before its connection table reaches M  END.");
  }
}

/**
 * The connection table of a MOL block, and its record list: the only place a MOL block's records are
 * found. The V2000 and V3000 readers, the 3D paste table and the count check all read this list, so
 * the count check can never count a table the reader did not read (or the reverse).
 *
 * The table is found once and ends at the first M  END line after its start; nothing after that
 * (SD data fields, a later record, any M  V30 text in a data field) is structure. A whole SD item
 * keeps the flat reader's first-record boundary: for V3000, the table is looked for only before the
 * item's first M  END. Inside the table, a line the readers could misread is refused, naming its
 * line number and text, instead of being interpreted (`refuseMisreadCtabLine`, a second BEGIN CTAB,
 * a V3000 continuation not followed directly by an M  V30 line).
 */
export function readMolfileCtab(text: string, format = detectMolfileFormat(text)): MolfileCtab {
  if (!format) throw new Error("Clipboard text is not a supported V2000 or V3000 molfile.");
  const lines = normalizeClipboardText(text).split("\n");
  return format === "molfile-v3000" ? readV3000Ctab(lines) : readV2000Ctab(lines);
}

function readV2000Ctab(lines: string[]): MolfileCtab {
  const counts = locateV2000CountsLine(lines);
  const begin = counts?.index ?? -1;
  const end = firstMolEndLine(lines, begin + 1);
  const stop = end < 0 ? lines.length : end;
  // Only a table whose counts line was read is checked line by line; any other is refused by the reader.
  const located = counts !== undefined && counts.error === undefined;
  const text = v2000TextLines(lines, located ? begin + 1 + counts.atomCount + counts.bondCount : stop, stop);
  const records: MolfileCtabRecord[] = [];
  for (let index = begin + 1; index < stop; index++) {
    const line = lines[index]!;
    const data = text.has(index);
    if (located && !data) {
      refuseMisreadCtabLine(lines, index);
      if (/^M\s+V30(?:\s|$)/.test(line)) {
        throw new Error(`MOL paste refused: ${quotedMolLine(lines, index)} ` + (/^M\s+V30\s+BEGIN\s+CTAB\s*$/.test(line)
          ? "starts a second connection table before the first one's M  END."
          : "is a V3000 record inside a V2000 connection table."));
      }
      if (isTaggedMolCountsLine(line) || startsRxnMolTable(line, index + 1 < stop ? lines[index + 1] : "")) {
        throw new Error(multipleCtabsError);
      }
    }
    records.push({ line: index + 1, text: line, ...(data ? { data } : {}) });
  }
  return { format: "molfile-v2000", lines, counts, countsIndex: begin, begin, end, records, irregular: false };
}

/**
 * V3000 keeps lines within 80 columns by ending a wrapped one with "-" and continuing it on the next
 * M  V30 line; the "-" is the marker, not data, and the continuation's leading whitespace may
 * separate fields across the wrap. Splitting on newlines without rejoining dropped everything past
 * the wrap, so an atom whose CHG= or CFG= fell just past the limit pasted as neutral or unstereo.
 */
function readV3000Ctab(lines: string[]): MolfileCtab {
  // A whole SD item keeps the flat reader's first-record boundary: its structure ends at its first M  END.
  const sdEnd = lines.some(line => sdSeparatorLine.test(line)) ? firstMolEndLine(lines, 0) : -1;
  const searched = sdEnd >= 0 ? lines.slice(0, sdEnd) : lines;
  const located = locateV3000CountsLine(searched);
  // A table without BEGIN CTAB starts at its first M  V30 record.
  const begin = located.begin >= 0 ? located.begin : searched.findIndex(line => v3000RecordLine.test(line));
  const end = firstMolEndLine(lines, begin < 0 ? 0 : begin + 1);
  const records: MolfileCtabRecord[] = [];
  let irregular = false;
  if (begin >= 0) {
    // A V2000 table with rows of its own before BEGIN CTAB is a second table, not a header, unless
    // all of it (M  END included) is the block's header.
    const v2000 = locateV2000CountsLine(searched);
    if (v2000 && v2000.index < begin &&
      !v2000TableIsV3000Header(lines, v2000.index, firstMolEndLine(lines, v2000.index + 1), located.countsIndex)) {
      for (let index = v2000.index + 1; index < begin; index++) {
        if (/^\s*M\s+END\s*$/.test(lines[index]!)) refuseMisreadCtabLine(lines, index);
      }
      if (lines.slice(v2000.index + 1, begin).some(line => line.trim() !== "")) throw new Error(multipleCtabsError);
    }
    const stop = end < 0 ? lines.length : end;
    let tables = 0;
    let pending: { text: string; first: number; last: number } | undefined;
    const push = (first: number, text: string) => {
      if (/^BEGIN\s+CTAB$/.test(text) && tables++ > 0) {
        throw new Error(`MOL paste refused: ${quotedMolLine(lines, first)} starts a second connection table ` +
          "before the first one's M  END.");
      }
      records.push({ line: first + 1, text });
    };
    for (let index = begin; index < stop; index++) {
      const raw = lines[index]!;
      if (pending) {
        if (!v3000RecordLine.test(raw)) {
          throw new Error(`MOL paste refused: line ${pending.last + 1} ends with "-", continuing a V3000 record, ` +
            `but the next line, ${quotedMolLine(lines, index)}, is not an M  V30 line.`);
        }
        if (raw.slice(6).trim() === "") irregular = true;
        const merged = pending.text + raw.replace(/^M {2}V30 ?/, "").trimEnd();
        if (merged.endsWith("-")) {
          pending = { ...pending, text: merged.slice(0, -1), last: index };
          continue;
        }
        push(pending.first, merged.trim());
        pending = undefined;
        continue;
      }
      // A blank line (bare, or an empty M  V30 line) is not a record: it is neither read nor reported
      // as a skipped one, so it can never stand in for a declared atom or bond in the count check.
      if (raw.trim() === "") {
        irregular = true;
        continue;
      }
      refuseMisreadCtabLine(lines, index);
      if (!v3000RecordLine.test(raw)) {
        throw new Error(`MOL paste refused: ${quotedMolLine(lines, index)} is inside the V3000 connection table ` +
          "but is not an M  V30 record.");
      }
      const body = raw.replace(/^M {2}V30(?:\s+|$)/, "").trim();
      if (body.endsWith("-")) {
        pending = { text: body.slice(0, -1), first: index, last: index };
      } else if (body === "") {
        irregular = true;
      } else {
        push(index, body);
      }
    }
    if (pending) {
      throw new Error(`MOL paste refused: line ${pending.last + 1} ends with "-", continuing a V3000 record, ` +
        (end < 0 ? "but the block ends there." : `but the next line, ${quotedMolLine(lines, end)}, is not an M  V30 line.`));
    }
  }
  return { format: "molfile-v3000", lines, countsIndex: located.countsIndex, begin, end, records, irregular };
}

function molfileCountSummary(atoms: number, bonds: number): string {
  return `${atoms} atom${atoms === 1 ? "" : "s"} and ${bonds} bond${bonds === 1 ? "" : "s"}`;
}

function readMolfileDepth(field: string | undefined): number | undefined {
  if (!field?.trim() || field === '""') return undefined;
  const z = Number(field);
  return Number.isFinite(z) ? z : undefined;
}

export class MolfileAtomFieldError extends Error {
  constructor(readonly reason: string, detail?: string) {
    super(detail ? `MOL paste refused: ${detail}` : reason);
  }
}

function atomIntegerField(field: string | undefined): number {
  return field !== undefined && /^[+-]?\d+$/.test(field) && Number.isSafeInteger(Number(field)) ? Number(field) : NaN;
}

function parseMolfileDepth(field: string | undefined, atomNumber: number): number {
  const z = readMolfileDepth(field);
  if (z !== undefined) return z;
  const reason = field === undefined ? "missing" : field.trim() === "" || field === '""' ? "blank" : "nonfinite";
  throw new Error(`3D MOL paste refused: atom ${atomNumber} has ${reason} depth.`);
}

function v3000DepthField(field: string | undefined, mapField: string | undefined): string | undefined {
  // In a short row a lone integer after y could be the atom-map number.
  if (field?.includes("=") || ((mapField === undefined || mapField.includes("=")) && /^[+-]?\d+$/.test(field ?? ""))) {
    return undefined;
  }
  return field;
}

interface MolfilePasteAtomRow {
  number: number;
  element: string;
  z?: number;
  mapped: boolean;
}

interface MolfilePasteBondRow {
  number: number;
  fromIndex: number;
  toIndex: number;
  orderCode: number;
  stereoCode: number;
}

interface MolfilePasteTable {
  source?: string;
  format: ClipboardMolfileFormat;
  atoms: MolfilePasteAtomRow[];
  bonds: MolfilePasteBondRow[];
  unexpectedAtoms?: { z?: number }[];
  groupTypes: string[];
  enhancedStereoGroups: string[];
  atomLists: boolean;
  countMismatch: boolean;
  countError?: string;
  unreadRecords: boolean;
  stereoWitness(wedgeRow?: number): string;
}

const pasteMolfileHeader = (dimension: "2D" | "3D") => `ChemDraft MOL paste\n  ChemDraft         ${dimension}\n\n`;
const nonzeroMolfileField = (field: string | undefined) => /^[+-]?\d+$/.test(field?.trim() ?? "") && Number(field) !== 0;

/**
 * Inspect the source records before the editable-graph reader can discard or reject any of them.
 * The engine source keeps the original CTAB. Only the stereo witnesses rewrite atom and bond rows.
 */
export function readMolfilePasteTable(molfile: string, format: ClipboardMolfileFormat): MolfilePasteTable {
  const ctab = readMolfileCtab(molfile, format);
  return format === "molfile-v3000" ? readV3000PasteTable(ctab) : readV2000PasteTable(ctab);
}

function readV2000PasteTable(ctab: MolfileCtab): MolfilePasteTable {
  const { lines, counts, end } = ctab;
  const fallback = counts?.error === undefined ? undefined : v2000CountsReadings(lines[counts.index]!)[0];
  const atomCount = (counts?.error === undefined ? counts?.atomCount : undefined) ?? fallback?.atomCount ?? 0;
  const bondCount = (counts?.error === undefined ? counts?.bondCount : undefined) ?? fallback?.bondCount ?? 0;
  const records = ctab.records.map(record => record.text);
  // Alias and group text is data; only the records themselves are scanned for S-groups and atom lists.
  const recordLines = ctab.records.filter(record => !record.data).map(record => record.text);
  const atomLines = records.slice(0, atomCount);
  const bondLines = records.slice(atomCount, atomCount + bondCount);
  const properties = records.slice(atomCount + bondCount);
  const misplacedBondRows = atomLines.map(line => !isV2000AtomLine(line) && isV2000BondLine(line));
  const atoms = atomLines.map((line, index) => {
    const { element, depthField, mapField } = parseV2000AtomLine(line);
    return {
      number: index + 1,
      element,
      z: misplacedBondRows[index] ? undefined : readMolfileDepth(depthField),
      mapped: nonzeroMolfileField(mapField)
    };
  });
  const bonds = bondLines.map((line, index) => ({ number: index + 1, ...parseV2000BondLine(line) }));
  const groupTypes = recordLines.flatMap(line => {
    const [m, tag, , ...fields] = line.trim().split(/\s+/);
    if (m !== "M" || tag !== "STY") return [];
    const types = fields.filter((_field, index) => index % 2 === 1);
    return types.length ? types : [""];
  });
  const countsLine = counts && (counts.error === undefined || fallback) ? lines[counts.index] : undefined;
  const source = countsLine ? pasteMolfileHeader("3D") + [countsLine, ...records, "M  END", ""].join("\n") : undefined;
  const countMismatch = counts?.error !== undefined || atomLines.length !== atomCount || bondLines.length !== bondCount ||
    misplacedBondRows.some(Boolean) || bondLines.some(isV2000AtomLine);
  let countError = counts?.error;
  if (countMismatch && !countError) {
    const propertyStart = records.findIndex(line => v2000AfterTable.test(line));
    const table = propertyStart < 0 ? records : records.slice(0, propertyStart);
    const actualAtoms = table.filter(isV2000AtomLine).length;
    const actualBonds = table.filter(line => !isV2000AtomLine(line) && isV2000BondLine(line)).length;
    countError = `The block declares ${molfileCountSummary(atomCount, bondCount)} ` +
      `and its table contains ${molfileCountSummary(actualAtoms, actualBonds)}.`;
  }
  const unreadRecords = end === -1 || countMismatch ||
    atomLines.some(line => !isV2000AtomLine(line) ||
      (usesV2000AtomColumns(line) ? [42, 45, 51, 54, 57, 63, 66].some(start => nonzeroMolfileField(line.slice(start, start + 3)))
        : [7, 8, 10, 11, 12, 14, 15].some(index => nonzeroMolfileField(line.trim().split(/\s+/)[index])))) ||
    bondLines.some((line, index) => {
      const { fromIndex, toIndex, orderCode, stereoCode } = bonds[index]!;
      return ![fromIndex, toIndex, orderCode, stereoCode].every(Number.isInteger) ||
        ![0, 1, 3, 4, 6].includes(stereoCode) || /[^\s0]/.test(usesV2000BondColumns(line) ? line.slice(12)
          : line.trim().split(/\s+/).slice(4).join(" "));
    }) ||
    properties.some(line => {
      if (line.trim() === "") return false;
      const match = /^M {2}(?:CHG|ISO|RAD)\s+([1-8])((?:\s+[+-]?\d+)+)\s*$/.exec(line);
      return !match || match[2]!.trim().split(/\s+/).length !== Number(match[1]) * 2;
    });
  return {
    source, atoms, bonds, groupTypes, countMismatch, countError, unreadRecords, format: "molfile-v2000", enhancedStereoGroups: [],
    // A bad counts line can put a depth-bearing atom outside the declared atom rows.
    unexpectedAtoms: unreadRecords ? records.slice(atomCount).filter(isV2000AtomLine)
      .map(line => ({ z: readMolfileDepth(parseV2000AtomLine(line).depthField) })) : undefined,
    atomLists: recordLines.some(line => /^M {2}ALS\b/.test(line)),
    stereoWitness(wedgeRow) {
      const planar = wedgeRow !== undefined;
      return pasteMolfileHeader(planar ? "2D" : "3D") + [
        countsLine, ...atomLines.map(line => v2000PasteWitnessAtom(line, planar)),
        ...bondLines.map((line, index) => {
          if (index === wedgeRow || ![1, 6].includes(bonds[index]!.stereoCode)) return line;
          if (usesV2000BondColumns(line)) return line.slice(0, 9) + "  0" + line.slice(12);
          const fields = line.trim().split(/\s+/);
          fields[3] = "0";
          return fields.join(" ");
        }),
        ...properties, "M  END", ""
      ].join("\n");
    }
  };
}

function v2000PasteWitnessAtom(line: string, planar: boolean): string {
  if (usesV2000AtomColumns(line)) {
    const coordinates = planar ? line.slice(0, 20) + "    0.0000" : line.slice(0, 30);
    return coordinates + (line.length > 39 ? line.slice(30, 39) + "  0" + line.slice(42) : line.slice(30));
  }
  const fields = line.trim().split(/\s+/);
  if (planar) fields[2] = "0";
  if (fields[6] !== undefined) fields[6] = "0";
  return fields.join(" ");
}

export function locateV3000CountsLine(lines: readonly string[]) {
  let begin = -1;
  let previous = -1;
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    if (/^M {2}V30\s+BEGIN\s+CTAB\s*$/.test(line)) {
      if (previous >= 0 && v3000Tagged.test(lines[previous]!)) return { begin: index, countsIndex: previous };
      // A header comment can itself say BEGIN CTAB. Keep looking for the tagged
      // pair until the block starts, retaining the first marker for a malformed block.
      if (begin < 0) begin = index;
    } else if (begin >= 0 && (/^M {2}V30\s+COUNTS\b/.test(line) || line.trim() === "M  END")) {
      break;
    }
    previous = index;
  }
  return { begin, countsIndex: -1 };
}

function readV3000PasteTable(ctab: MolfileCtab): MolfilePasteTable {
  const { lines, countsIndex, end } = ctab;
  const ctabEnd = end === -1 ? undefined : end;
  const countsLine = countsIndex >= 0 ? lines[countsIndex] : undefined;
  const source = countsLine
    ? pasteMolfileHeader("3D") + [...lines.slice(countsIndex, ctabEnd), "M  END", ""].join("\n") : undefined;
  const body = ctab.records.map(record => record.text);
  const atoms: MolfilePasteAtomRow[] = [];
  const bonds: MolfilePasteBondRow[] = [];
  const groupTypes: string[] = [];
  const atomRows = new Map<number, { prefix: string; fields: string[] }>();
  const bondRows = new Map<number, number>();
  const enhancedStereoGroups = new Set<string>();
  const sections = new Set<string>();
  let section: string | undefined;
  let counts: RegExpExecArray | null | undefined;
  let unreadRecords = end === -1 || ctab.irregular;
  for (const [index, line] of body.entries()) {
    if ((index === 0 && line === "BEGIN CTAB") || (index === body.length - 1 && line === "END CTAB")) continue;
    if (line.startsWith("COUNTS ")) {
      if (index !== 1) unreadRecords = true;
      counts = /^COUNTS\s+(\d+)\s+(\d+)\s+(\d+)\s+0\s+[01]$/.exec(line);
    } else if (line.startsWith("BEGIN ")) {
      const name = line.slice(6);
      if (section || sections.has(name) || !["ATOM", "BOND", "SGROUP", "COLLECTION"].includes(name)) unreadRecords = true;
      sections.add(name);
      section = name;
    } else if (line.startsWith("END ")) {
      if (line !== `END ${section}`) unreadRecords = true;
      section = undefined;
    } else if (section === "ATOM") {
      const match = /^(\S+\s+(?:"(?:[^"]|"")*"|\S+))(?=\s|$)/.exec(line);
      const quoted = readQuotedV3000AtomType(line);
      const [id, type] = line.split(/\s+/);
      const fields = line.slice(match?.[0].length ?? 0).trim().split(/\s+/);
      const [x, y, z, map, ...properties] = fields;
      atoms.push({ number: Number(id), element: (quoted?.type ?? type ?? "").trim(),
        z: readMolfileDepth(v3000DepthField(z, map)),
        mapped: nonzeroMolfileField(map) || nonzeroMolfileField(/\bAAMAP\s*=\s*([+-]?\d+)/i.exec(quoted?.rest ?? line)?.[1]) });
      if (!match || (!quoted && type?.startsWith('"')) || !/^\d+$/.test(id ?? "") ||
        ![x, y].every(field => field !== undefined && field !== "" && Number.isFinite(Number(field))) ||
        !/^[+-]?\d+$/.test(map ?? "") || properties.some(field => !/^(?:CHG|MASS|RAD|VAL|CFG|AAMAP)=[+-]?\d+$/.test(field))) {
        unreadRecords = true;
      }
      if (match) atomRows.set(index, { prefix: match[0], fields });
    } else if (section === "BOND") {
      const [id, order, from, to, ...properties] = line.split(/\s+/);
      bondRows.set(index, bonds.length);
      bonds.push({ number: Number(id), orderCode: Number(order), fromIndex: Number(from), toIndex: Number(to),
        stereoCode: Number(/\bCFG=(\d+)/.exec(line)?.[1] ?? 0) });
      if (![id, order, from, to].every(field => /^[+-]?\d+$/.test(field ?? "")) ||
        properties.length > 1 || properties.some(field => !/^CFG=[0-3]$/.test(field))) unreadRecords = true;
    } else if (section === "COLLECTION") {
      const group = /^MDLV30\/(?:STEABS|STER(?:EL|AC)\d*)\b/.exec(line)?.[0];
      if (group) enhancedStereoGroups.add(group);
      if (!/^MDLV30\/STEABS\s+ATOMS=\(\d+(?:\s+\d+)+\)$/.test(line)) unreadRecords = true;
    } else {
      if (section === "SGROUP") groupTypes.push(line.split(/\s+/)[1] ?? "");
      unreadRecords = true;
    }
  }
  const countMismatch = !counts ||
    Number(counts?.[1]) !== atoms.length || Number(counts?.[2]) !== bonds.length || Number(counts?.[3]) !== groupTypes.length;
  unreadRecords ||= countMismatch || !sections.has("ATOM") || section !== undefined || body.at(-1) !== "END CTAB";
  if (!groupTypes.length && (sections.has("SGROUP") || Number(counts?.[3]) > 0)) groupTypes.push("");
  return {
    source, atoms, bonds, groupTypes, countMismatch, unreadRecords, atomLists: false, format: "molfile-v3000",
    countError: !countMismatch ? undefined : counts
      ? `The block declares ${molfileCountSummary(Number(counts[1]), Number(counts[2]))} and ${counts[3]} S-groups. ` +
        `Its table contains ${molfileCountSummary(atoms.length, bonds.length)} and ${groupTypes.length} S-groups.`
      : "The V3000 COUNTS record could not be read.",
    enhancedStereoGroups: [...enhancedStereoGroups],
    stereoWitness(wedgeRow) {
      const planar = wedgeRow !== undefined;
      const rewritten = body.map((line, index) => {
        const atom = atomRows.get(index);
        if (atom) {
          const [x, y, z, map, ...properties] = atom.fields;
          return [atom.prefix, x, y, planar ? "0" : z, map, ...properties.filter(field => !field.startsWith("CFG="))].join(" ");
        }
        const bondRow = bondRows.get(index);
        return bondRow === undefined || bondRow === wedgeRow ? line : line.replace(/\s+CFG=[13](?=\s|$)/g, "");
      });
      return pasteMolfileHeader(planar ? "2D" : "3D") + [countsLine, ...rewritten.map(line => `M  V30 ${line}`), "M  END", ""].join("\n");
    }
  };
}

function rxnCounts(line = "") {
  // CTfile counts occupy three columns each. Also accept separated, unpadded fields.
  const fields = /^\s*(\d{1,3})\s+(\d{1,3})(?:\s+(\d{1,3}))?\s*$/.exec(line)
    ?? /^([ \d]{3})([ \d]{3})([ \d]{3})?$/.exec(line.trimEnd());
  if (!fields || !fields.slice(1).every(field => field === undefined || /^ *\d+$/.test(field))) return undefined;
  return { reactants: Number(fields[1]), products: Number(fields[2]), agents: Number(fields[3] ?? 0) };
}

function startsRxnMolTable(line: string, next = ""): boolean {
  // The first record distinguishes a connection table from a counts-shaped title or comment.
  if (!v2000Tagged.test(line) && !v3000Tagged.test(line) && !shortV2000CountsLine.test(line)) return false;
  return /^M  V30\s+BEGIN\s+CTAB\s*$/.test(next) ||
    (!v2000Tagged.test(next) && !v3000Tagged.test(next) && isV2000AtomLine(next));
}

const rxnMolTerminator = /^M +END$/;

function molfileCountMismatch(version: string, counts: V2000CountsReading, atoms: number, bonds: number): string {
  return `The ${version} counts line declares ${molfileCountSummary(counts.atomCount, counts.bondCount)}, ` +
    `but the paste produced ${molfileCountSummary(atoms, bonds)}.`;
}

/**
 * Check the finished molecule against the source's declared counts. It reads the same record list
 * as the structure reader (`readMolfileCtab`), never the raw text on its own, so both always see the
 * same table; it trusts neither the reader's result nor the RXN splitter. A record the reader skipped
 * with a warning counts as accounted for; a blank line is never a record.
 */
export function assertMolfilePasteCounts(text: string, molecule: {
  atoms: readonly unknown[];
  bonds: readonly unknown[];
  warnings?: readonly ClipboardTransferWarning[];
  unreadAtom?: ParsedMolfileGraph["unreadAtom"];
}): void {
  const noDeclaration = "The MOL block has no readable atom and bond count declaration.";
  const format = detectMolfileFormat(text);
  if (!format) throw new Error(noDeclaration);
  const ctab = readMolfileCtab(text, format);
  const isV2000 = format === "molfile-v2000";
  let counts: V2000CountsReading | undefined;
  if (isV2000) {
    if (ctab.counts?.error !== undefined) throw new Error(ctab.counts.error);
    counts = ctab.counts;
  } else {
    const declarations = ctab.records.filter(record => /^COUNTS\b/.test(record.text));
    const fields = declarations[0]?.text.match(/^COUNTS\s+(\d+)\s+(\d+)(?:\s|$)/);
    if (declarations.length === 1 && fields) counts = { atomCount: Number(fields[1]), bondCount: Number(fields[2]) };
  }
  if (!counts) throw new Error(noDeclaration);
  const skips = isV2000 ? [] : molecule.warnings?.filter(warning =>
    warning.code === "clipboard.v3000_atom_skipped" || warning.code === "clipboard.v3000_bond_skipped") ?? [];
  const skippedAtoms = skips.filter(warning => warning.code === "clipboard.v3000_atom_skipped").length;
  const skippedBonds = skips.length - skippedAtoms;
  if (counts.atomCount !== molecule.atoms.length + skippedAtoms || counts.bondCount !== molecule.bonds.length + skippedBonds) {
    const unread = molecule.unreadAtom;
    throw new Error([molfileCountMismatch(isV2000 ? "V2000" : "V3000", counts, molecule.atoms.length, molecule.bonds.length),
      ...(unread ? [`V3000 atom ${unread.number} could not be read: ${unread.reason}.`] : []),
      ...skips.map(warning => warning.message)].join(" "));
  }
  // An empty graph still cannot be inserted. Identify the source atom that prevented the paste.
  if (molecule.atoms.length === 0 && molecule.unreadAtom) {
    const { number, reason } = molecule.unreadAtom;
    throw new Error(molfileCountMismatch("V3000", counts, 0, molecule.bonds.length) +
      ` Atom ${number} could not be read: ${reason}.`);
  }
}

/** Read every block in header order or refuse the reaction. A MOL title or comment may literally be "$MOL". */
export function extractRxnMolfileBlocks(rxnfile: string): ExtractedRxnMolfileBlock[] {
  return readRxnMolfile(rxnfile)?.blocks ?? [];
}

type RxnRole = "reactant" | "product" | "agent";
type RxnCounts = Record<RxnRole, number>;

export function readRxnMolfile(rxnfile: string): { declared: RxnCounts; blocks: ExtractedRxnMolfileBlock[] } | undefined {
  const lines = normalizeClipboardText(rxnfile).trimStart().split("\n");
  if (lines[0]?.trimEnd() !== "$RXN" || lines.length === 1) return undefined;
  // Length-prefixed clipboard RXNs can have just one program line before the counts.
  const fullHeaderCounts = rxnCounts(lines[4]);
  const nextNonblank = (index: number) => {
    while (index < lines.length && lines[index]!.trim() === "") index++;
    return index;
  };
  const compactHeader = !fullHeaderCounts && lines[nextNonblank(3)]?.trim() === "$MOL";
  const counts = compactHeader ? rxnCounts(lines[2]) : fullHeaderCounts;
  if (!counts) throw new Error("RXN paste refused: the header's reactant, product and agent counts could not be read.");
  const { reactants, products, agents } = counts;
  const declared = { reactant: reactants, product: products, agent: agents };
  const total = reactants + products + agents;
  const blocks: ExtractedRxnMolfileBlock[] = [];
  const unreadable: string[] = [];
  let cursor = compactHeader ? 3 : 5;
  let ambiguousHeader = "";
  for (let i = 0; i < total; i++) {
    const role = i < reactants ? "reactant" : i < reactants + products ? "product" : "agent";
    const label = i < reactants ? `reactant ${i + 1}` : i < reactants + products
      ? `product ${i - reactants + 1}` : `agent ${i - reactants - products + 1}`;
    cursor = nextNonblank(cursor);
    if (lines[cursor]?.trim() !== "$MOL") {
      // A marker in a header slot can also introduce a headerless table after a truncated block.
      const found = blocks.filter(block => block.role === role).length;
      throw new Error(`RXN paste refused: ${ambiguousHeader}${label} is missing its $MOL line. ` +
        `The header declares ${declared[role]} for this role, but ${found} were found.`);
    }
    const start = ++cursor;
    ambiguousHeader = "";
    // In a standard block the title, program and comment are arbitrary text, even "M  END".
    const standardCounts = lines[start + 3] ?? "";
    const compactTableFirst = [start, start + 1, start + 2].some(index =>
      startsRxnMolTable(lines[index] ?? "", lines[index + 1]));
    if (isTaggedMolCountsLine(standardCounts) || (!compactTableFirst && shortV2000CountsLine.test(standardCounts))) {
      if (lines[start + 2]?.trim() === "$MOL") {
        ambiguousHeader = rxnMolTerminator.test(lines[start + 1]?.trim() ?? "")
          ? `${label} could not be read as a MOL block, or ` : `${label} may be unterminated, or `;
      }
      cursor = start + 3;
    }
    let inTable = false;
    while (cursor < lines.length) {
      const token = lines[cursor]!.trim();
      if (rxnMolTerminator.test(token) || token === "$MOL") break;
      if (startsRxnMolTable(lines[cursor]!, lines[cursor + 1]) || isTaggedMolCountsLine(lines[cursor]!)) {
        if (inTable) break;
        inTable = true;
      }
      cursor++;
    }
    if (!rxnMolTerminator.test(lines[cursor]?.trim() ?? "")) {
      throw new Error(`RXN paste refused: ${label} is unterminated (missing M  END).`);
    }
    // The shared MOL readers expect the canonical end record. Keep every preceding line verbatim.
    lines[cursor++] = "M  END";
    const text = lines.slice(start, cursor).join("\n");
    const format = detectMolfileFormat(text);
    if (format) blocks.push({ format, text, blockIndex: i, role, label });
    else unreadable.push(label);
  }
  cursor = nextNonblank(cursor);
  if (lines[cursor]?.trim() === "$MOL") {
    throw new Error(`RXN paste refused: molecule block ${total + 1} starts after the ${total} molecule blocks declared by the header.`);
  }
  if (cursor < lines.length) {
    throw new Error(`RXN paste refused: unexpected data after the ${total} molecule blocks declared by the header.`);
  }
  if (unreadable.length) {
    const labels = unreadable.length === 1 ? unreadable[0] : unreadable.slice(0, -1).join(", ") + " and " + unreadable.at(-1);
    throw new Error(`RXN paste refused: ${labels} could not be read as ${unreadable.length === 1 ? "a MOL block" : "MOL blocks"}; ` +
      `pasting only ${blocks.length} of the ${total} molecules would change the reaction.`);
  }
  return { declared, blocks };
}

/** Check the molecules produced for each role against the original RXN header. */
export function rxnPasteCountMismatch(declared: RxnCounts, produced: RxnCounts, blockIndices: readonly number[] = []): string | undefined {
  for (const role of ["reactant", "product", "agent"] as const) {
    if (declared[role] !== produced[role]) {
      const number = Math.min(declared[role], produced[role]) + 1;
      return `RXN paste refused: ${role} ${number} does not match the header. ` +
        `The header declares ${declared[role]} for this role, but the paste produced ${produced[role]}.`;
    }
  }
  // Equal role totals can still hide an omitted block paired with a repeated one.
  const gap = blockIndices.findIndex((ordinal, index) => ordinal !== index);
  if (gap >= 0) return `RXN paste refused: molecule block ${gap + 1} was expected, but the paste produced block ${blockIndices[gap]! + 1}.`;
}

export function detectMolfileFormat(text: string): ClipboardMolfileFormat | undefined {
  const normalized = normalizeClipboardText(text);
  if (looksLikeRxnfile(normalized)) {
    return undefined;
  }

  // "V3000" alone is not evidence: it appears in ordinary prose (a spectrometer model, a filename),
  // and classifying prose as a molfile sent it to a parser that throws. Require the structural
  // marker a real V3000 molfile always carries — its "M  V30 " block lines, or at minimum the
  // "M  END" terminator the V2000 branch below already insists on.
  if (/^M  V30(?:\s|$)/m.test(normalized) || (/\bV3000\b/.test(normalized) && normalized.includes("M  END"))) {
    const lines = normalized.split("\n");
    // V30 records in the table take precedence even with an untagged outer counts line.
    // V30 text confined to the title, program or comment belongs to the header, and V30 text past
    // the V2000 table's M  END (an SD data field, a later record) is never structure. An A or G
    // record's text line is data too, whatever it says.
    const v3000 = locateV3000CountsLine(lines);
    const v2000 = normalized.includes("M  END") ? locateV2000CountsLine(lines) : undefined;
    if (v2000) {
      const end = firstMolEndLine(lines, v2000.index + 1);
      if (v2000.index > v3000.countsIndex ||
        (end >= 0 && v3000.countsIndex > end && !v2000TableIsV3000Header(lines, v2000.index, end, v3000.countsIndex))) {
        return v2000TableHoldsV3000Records(lines, v2000, end) ? "molfile-v3000" : "molfile-v2000";
      }
    }
    return "molfile-v3000";
  }
  if (/\bV2000\b/.test(normalized) && normalized.includes("M  END")) {
    return "molfile-v2000";
  }

  const countsLineIndex = findV2000CountsLineIndex(normalized.split("\n"));
  if (countsLineIndex !== -1 && normalized.includes("M  END")) {
    return "molfile-v2000";
  }

  return undefined;
}

interface SdClipboardRecord {
  /** The piece's lines, normalized and rejoined with LF; no line is trimmed, added or removed. */
  text: string;
  /** `detectMolfileFormat` of this piece alone. */
  format: ClipboardMolfileFormat | undefined;
  /** Detected, parsed without throwing, and has at least one atom. */
  readable: boolean;
  /** Some line holds a character other than a space or tab. */
  nonblank: boolean;
}

/** Recovery looks at no more pieces than this (the CLI's batch job cap); above it the whole-text refusal stands. */
const MAX_SD_RECOVERY_PIECES = 500;

/**
 * True when `text` (already normalized) has MAX_SD_RECOVERY_PIECES or more whole `$$$$` lines, the
 * same rule the split uses (spaces and tabs allowed around it). A bounded scan by index: it stops at
 * the cap and allocates no line or piece objects, so a huge run of separators never reaches the split.
 */
function hasTooManySdSeparatorLines(text: string): boolean {
  let separators = 0;
  let start = 0;
  while (start <= text.length) {
    let end = text.indexOf("\n", start);
    if (end === -1) end = text.length;
    let from = start;
    let to = end;
    while (from < to && (text.charCodeAt(from) === 32 || text.charCodeAt(from) === 9)) from += 1;
    while (to > from && (text.charCodeAt(to - 1) === 32 || text.charCodeAt(to - 1) === 9)) to -= 1;
    if (to - from === 4 && text.startsWith("$$$$", from)) {
      separators += 1;
      if (separators >= MAX_SD_RECOVERY_PIECES) return true;
    }
    start = end + 1;
  }
  return false;
}

/**
 * Split SD text at each whole `$$$$` line (spaces and tabs allowed around it) and classify every
 * nonblank piece on its own; blank pieces are dropped without being classified. The separator line
 * belongs to neither piece. Undefined without a separator, or when the text holds
 * MAX_SD_RECOVERY_PIECES or more separator lines (counted on the normalized text, the text the split
 * runs on, before any splitting; `$$$$` inside a field value is not a separator and is not counted).
 */
function readSdClipboardRecords(text: string): SdClipboardRecord[] | undefined {
  const normalized = normalizeClipboardText(text);
  if (hasTooManySdSeparatorLines(normalized)) return undefined;
  const lines = normalized.split("\n");
  const pieces: string[][] = [[]];
  let separated = false;
  for (const line of lines) {
    if (/^[ \t]*\$\$\$\$[ \t]*$/.test(line)) {
      separated = true;
      pieces.push([]);
    } else {
      pieces[pieces.length - 1]!.push(line);
    }
  }
  if (!separated) return undefined;
  const records: SdClipboardRecord[] = [];
  for (const pieceLines of pieces) {
    if (!pieceLines.some((line) => /[^ \t]/.test(line))) continue;
    const piece = pieceLines.join("\n");
    const format = detectMolfileFormat(piece);
    let readable = false;
    if (format) {
      try {
        readable = parseMolfileGraph(piece).atoms.length > 0;
      } catch {
        readable = false;
      }
    }
    records.push({ text: piece, format, readable, nonblank: true });
  }
  return records;
}

/**
 * The one readable MOL record in SD text whose every other piece goes undetected as MOL, with the
 * number of other nonblank pieces it leaves out. Undefined when there is no separator, no readable
 * piece, or any other piece is detected as MOL (readable or not).
 */
export function findSingleReadableSdRecord(
  text: string
): { text: string; format: ClipboardMolfileFormat; leftOut: number } | undefined {
  const records = readSdClipboardRecords(text);
  if (!records) return undefined;
  const readable = records.filter((record) => record.readable);
  if (readable.length !== 1) return undefined;
  const chosen = readable[0]!;
  const others = records.filter((record) => record !== chosen);
  if (others.some((record) => record.format !== undefined)) return undefined;
  return { text: chosen.text, format: chosen.format!, leftOut: others.filter((record) => record.nonblank).length };
}

export function isTextLikeType(type: string): boolean {
  const normalized = type.trim().toLowerCase();
  return textLikeTypePatterns.some((pattern) => normalized === pattern.toLowerCase()) ||
    normalized.includes("plain-text") ||
    normalized === "text";
}

/**
 * Rich-text flavors whose payload is MARKUP, not the text a person copied: `public.html`,
 * `public.rtf`, WebKit's web archive. Every app that publishes one also publishes a plain-text
 * flavor, so the markup is never the best reading of a clipboard — and taking it as text pastes
 * the source, which is how a copy inside the app's own WebView once pasted "<!DOCTYPE html>"
 * into the drawing as a text box.
 */
export function isMarkupType(type: string): boolean {
  const normalized = type.trim().toLowerCase();
  return (
    normalized.includes("html") ||
    normalized.includes("rtf") ||
    /web[\s-]?archive/.test(normalized)
  );
}

export function isVectorArtworkType(type: string): boolean {
  const normalized = type.trim().toLowerCase();
  return (
    normalized === "public.svg" ||
    normalized === "image/svg+xml" ||
    normalized === "public.pdf" ||
    normalized === "com.adobe.pdf" ||
    normalized === "public.png" ||
    normalized === "public.tiff" ||
    normalized === "public.jpeg" ||
    normalized.startsWith("image/")
  );
}

export function isCdxType(type: string): boolean {
  const normalized = type.trim().toLowerCase();
  // Match the known binary-CDX MIME/pasteboard identifiers exactly rather than any string
  // containing "cdx" (which would also catch e.g. a hypothetical "text/cdx-markdown" and
  // suppress the plain-text fallback). CDXML is explicitly excluded — it is XML, not CDX.
  return (
    normalized === "chemical/x-cdx" ||
    normalized === "application/x-cdx" ||
    normalized === "application/vnd.cambridgesoft.cdx" ||
    (normalized.includes("chemdraw") && normalized.includes("cdx") && !normalized.includes("cdxml")) ||
    normalized.includes("cambridgesoft") ||
    normalized.includes("perkinelmer") ||
    normalized.includes("revvity")
  );
}

// CTfile V2000 default isotope masses (the reference for its signed mass-difference field),
// not rounded standard atomic weights: notably Cl=35 and Br=79. Unlisted symbols are declined.
const mdlDefaultMass: Readonly<Record<string, number>> = {
  H: 1, He: 4, Li: 7, Be: 9, B: 11, C: 12, N: 14, O: 16, F: 19, Ne: 20,
  Na: 23, Mg: 24, Al: 27, Si: 28, P: 31, S: 32, Cl: 35, Ar: 40, K: 39, Ca: 40,
  Sc: 45, Ti: 48, V: 51, Cr: 52, Mn: 55, Fe: 56, Co: 59, Ni: 58, Cu: 63, Zn: 64,
  Ga: 69, Ge: 74, As: 75, Se: 80, Br: 79, Kr: 84, Rb: 85, Sr: 88, Y: 89, Zr: 90,
  Nb: 93, Mo: 98, Ru: 102, Rh: 103, Pd: 106, Ag: 107, Cd: 114, In: 115, Sn: 120,
  Sb: 121, Te: 130, I: 127, Xe: 132, Cs: 133, Ba: 138, La: 139, Ce: 140,
  Pr: 141, Nd: 142, Sm: 152, Eu: 153, Gd: 158, Tb: 159, Dy: 164, Ho: 165,
  Er: 166, Tm: 169, Yb: 174, Lu: 175, Hf: 180, Ta: 181, W: 184, Re: 187,
  Os: 192, Ir: 193, Pt: 195, Au: 197, Hg: 202, Tl: 205, Pb: 208, Bi: 209
};

function normalizeMolfileAtomIsotope(atom: ParsedClipboardAtom, version: string, number: number): ParsedClipboardAtom {
  try {
    return normalizeAtomIsotope(atom);
  } catch (error) {
    throw new Error(`MOL paste refused: ${version} atom ${number} (${atom.element}): ${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseV2000Molfile(ctab: MolfileCtab, includeZ: boolean): ParsedMolfileGraph {
  const { counts } = ctab;
  if (!counts) {
    throw new Error("V2000 molfile is missing its atom/bond counts line.");
  }
  if (counts.error !== undefined) {
    throw new Error(counts.error);
  }

  const { atomCount, bondCount } = counts;
  // The table's records end before its M  END, so nothing after it can supply an atom or bond row.
  const rows = ctab.records.map(record => record.text);
  // Property lines and bond rows cannot supply missing atoms.
  let atomEnd = 0;
  while (atomEnd < atomCount && atomEnd < rows.length) {
    const line = rows[atomEnd]!;
    if (!line.trim() || v2000AfterTable.test(line) || (!isV2000AtomLine(line) && isV2000BondLine(line))) break;
    atomEnd++;
  }
  let bondEnd = atomEnd;
  while (bondEnd < atomEnd + bondCount && bondEnd < rows.length &&
    rows[bondEnd]!.trim() && !v2000AfterTable.test(rows[bondEnd]!)) bondEnd++;
  if (atomEnd !== atomCount || bondEnd - atomEnd !== bondCount) {
    throw new Error(molfileCountMismatch("V2000", counts, atomEnd, bondEnd - atomEnd));
  }
  const atomLines = rows.slice(0, atomEnd);
  const bondLines = rows.slice(atomEnd, bondEnd);
  // Atom-block charges and M CHG charges are kept separate: per the V2000 spec, the
  // presence of ANY M CHG line means every atom-block charge must be treated as zero.
  const atomBlockCharges = new Map<number, number>();
  const atomBlockChargeCodes = new Map<number, number>();
  const chgLineCharges = new Map<number, number>();
  const massDifferences = new Map<number, number>();
  const isotopeMasses = new Map<number, number>();
  // Radical codes: atom-block charge code 4 (doublet), replaced per atom by an M  RAD entry.
  const atomBlockRadicals = new Map<number, number>();
  const radLineRadicals = new Map<number, number>();
  const valences = new Map<string, StatedValence>();
  let sawChgLine = false;
  let sawRadLine = false;
  const warnings: ClipboardTransferWarning[] = [];

  const atoms = atomLines.map((line, index): ParsedClipboardAtom => {
    const { x, y, depthField, element, chargeField, chargeCode, massDifference, valenceCode, mapField } = parseV2000AtomLine(line);
    const z = includeZ ? parseMolfileDepth(depthField, index + 1) : undefined;
    if (!isV2000AtomLabel(element)) {
      throw new MolfileAtomFieldError(`V2000 atom ${index + 1} has an unreadable atom label.`);
    }
    if (!validV2000Coordinates(x, y, depthField)) {
      throw new MolfileAtomFieldError(`V2000 atom ${index + 1} has invalid coordinates.`);
    }
    const chargeText = chargeField.trim();
    if (!Number.isFinite(chargeCode)) {
      throw new MolfileAtomFieldError(`V2000 atom ${index + 1} has an invalid charge code.`,
        `V2000 atom ${index + 1} (${element}) has atom-row charge "${chargeText}"; ` +
        "the charge must be an integer.");
    }
    if (chargeCode < 0 || chargeCode > 7) {
      throw new MolfileAtomFieldError(`V2000 atom ${index + 1} has an invalid charge code.`,
        `V2000 atom ${index + 1} (${element}) has atom-row charge code "${chargeText}"; ` +
        "the code must be between 0 and 7.");
    }
    if (!Number.isInteger(massDifference)) {
      throw new MolfileAtomFieldError(`V2000 atom ${index + 1} has an invalid mass difference.`);
    }
    if (mapField && (!/^\d+$/.test(mapField) || !Number.isSafeInteger(Number(mapField)))) {
      throw new MolfileAtomFieldError(`V2000 atom ${index + 1} has an invalid atom-map number.`);
    }
    if (massDifference !== 0) massDifferences.set(index + 1, massDifference);

    const atomLineCharge = chargeFromV2000AtomCode(chargeCode);
    if (atomLineCharge !== 0) {
      atomBlockCharges.set(index + 1, atomLineCharge);
      atomBlockChargeCodes.set(index + 1, chargeCode);
    }
    if (chargeCode === 4) atomBlockRadicals.set(index + 1, 2);
    // V2000 valence: 0 = not stated, 15 = zero valence, 1..14 = that valence.
    if (valenceCode !== 0) {
      if (Number.isInteger(valenceCode) && valenceCode >= 1 && valenceCode <= 15) {
        valences.set(atomId(index + 1), { atomNumber: index + 1, valence: valenceCode === 15 ? 0 : valenceCode });
      } else {
        warnings.push(invalidValenceWarning(index + 1, element, valenceCode));
      }
    }

    return {
      id: atomId(index + 1),
      element,
      x,
      y,
      ...(z === undefined ? {} : { z }),
      formalCharge: 0
    };
  });

  const bonds = bondLines.map((line, index): ParsedClipboardBond => {
    const { fromIndex, toIndex, orderCode, stereoCode } = parseV2000BondLine(line);
    if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) {
      throw new Error(`V2000 bond ${index + 1} has invalid atom references.`);
    }
    // A bond naming an atom the file does not have cannot be inserted; dropping it would silently
    // change the structure (C-00 C5), so the whole molfile is refused.
    for (const end of [fromIndex, toIndex]) {
      if (end < 1) {
        throw new Error(`V2000 bond ${index + 1} refers to atom ${end}, but atom numbers start at 1.`);
      }
      if (end > atoms.length) {
        throw new Error(`V2000 bond ${index + 1} refers to atom ${end}, but the molfile has ${atoms.length} atoms.`);
      }
    }
    if (fromIndex === toIndex) {
      throw new Error(`V2000 bond ${index + 1} joins atom ${fromIndex} to itself.`);
    }

    // Some writers use the V3000 coordination type in V2000 bond blocks. Preserve its dative
    // meaning exactly as the V3000 reader does, because treating it as an ordinary single bond
    // would silently change the interaction into a covalent bond.
    const bondStyle = orderCode === 9 ? "dashed" : stereoCode === 4
      ? (orderCode === 1 ? "wavy" : undefined) : bondStyleFromV2000Stereo(stereoCode);
    if (orderCode === 9) {
      warnings.push({
        code: "clipboard.v2000_coordination_bond",
        message: `V2000 bond ${index + 1} uses coordination type 9; read as a dative (dashed) single bond.`
      });
    }
    return {
      id: bondId(index + 1),
      fromAtomId: atomId(fromIndex),
      toAtomId: atomId(toIndex),
      order: bondOrderFromMolfile(orderCode),
      ...(orderCode === 2 && stereoCode === 3 ? { stereo: "either" as const } : {}),
      ...(bondStyle ? { bondStyle } : {})
    };
  });

  for (const { text: line, data } of ctab.records.slice(atomCount + bondCount)) {
    // An alias or group text line is data, even when it reads like "M  CHG  1   1   1".
    if (data) continue;
    const fields = line.trim().split(/\s+/);
    if (fields[0] === "M" && fields[1] === "ISO") {
      const pairCount = Number(fields[2]);
      if (!Number.isInteger(pairCount) || pairCount < 1 || pairCount > 8) {
        throw new Error("V2000 M ISO line has an invalid entry count.");
      }
      for (let index = 0; index < pairCount; index += 1) {
        const atomIndex = Number(fields[3 + index * 2]);
        const mass = atomIntegerField(fields[4 + index * 2]);
        if (!Number.isInteger(atomIndex) || !atoms[atomIndex - 1]) {
          throw new Error("V2000 M ISO line has an invalid atom reference.");
        }
        if (!Number.isFinite(mass)) throw new MolfileAtomFieldError(`V2000 atom ${atomIndex} has an invalid M ISO mass.`);
        // Validate even an entry subsequently superseded by another property line.
        normalizeMolfileAtomIsotope({ ...atoms[atomIndex - 1]!, isotope: mass }, "V2000", atomIndex);
        isotopeMasses.set(atomIndex, mass);
      }
      continue;
    }
    if (fields[0] === "M" && fields[1] === "RAD") {
      sawRadLine = true;
      const pairCount = Number(fields[2]);
      if (!Number.isInteger(pairCount) || pairCount < 1 || pairCount > 8) {
        throw new Error("V2000 M RAD line has an invalid entry count.");
      }
      for (let index = 0; index < pairCount; index += 1) {
        const atomIndex = Number(fields[3 + index * 2]);
        const code = Number(fields[4 + index * 2]);
        if (!Number.isInteger(atomIndex) || !atoms[atomIndex - 1]) {
          throw new Error("V2000 M RAD line has an invalid atom reference.");
        }
        if (!Number.isInteger(code) || code < 0 || code > 3) {
          throw new Error(`V2000 M RAD line has an invalid radical code for atom ${atomIndex}.`);
        }
        radLineRadicals.set(atomIndex, code);
      }
      continue;
    }
    if (fields[0] !== "M" || fields[1] !== "CHG") {
      continue;
    }

    sawChgLine = true;
    const pairCount = atomIntegerField(fields[2]);
    if (!(pairCount >= 1 && pairCount <= 8)) {
      throw new Error(`MOL paste refused: V2000 M  CHG entry count "${fields[2] ?? ""}" is invalid; atom charges cannot be read.`);
    }
    for (let index = 0; index < pairCount; index += 1) {
      const atomIndex = atomIntegerField(fields[3 + index * 2]);
      if (!atoms[atomIndex - 1]) throw new Error("V2000 M CHG line has an invalid atom reference.");
      const chargeField = fields[4 + index * 2];
      const charge = atomIntegerField(chargeField);
      if (!Number.isFinite(charge)) {
        throw new MolfileAtomFieldError(`V2000 atom ${atomIndex} has an invalid M CHG charge.`,
          `V2000 atom ${atomIndex} has M  CHG charge "${chargeField ?? ""}"; ` +
          "the charge must be an integer.");
      }
      chgLineCharges.set(atomIndex, charge);
    }
  }

  // Read as RDKit's MOL reader reads it (measured, see molRadicals.test.ts): any M  CHG or M  RAD
  // line supersedes EVERY atom's atom-block charge-field code (charge codes 1-3 and 5-7, and the
  // radical code 4), not only the atoms the line names; an M  ISO line supersedes neither (it only
  // replaces the mass-difference field). Without the rule an atom not named in an M  CHG entry
  // would keep a phantom atom-block charge.
  const superseding = [sawChgLine ? "M  CHG" : "", sawRadLine ? "M  RAD" : ""].filter(Boolean);
  const supersededBy = superseding.length === 0 ? ""
    : superseding.length === 1 ? `an ${superseding[0]} line supersedes`
    : `${superseding[0]} and ${superseding[1]} lines supersede`;
  atoms.forEach((atom, index) => {
    const i = index + 1;
    const blockCharge = atomBlockCharges.get(i) ?? 0;
    atom.formalCharge = superseding.length > 0 ? (chgLineCharges.get(i) ?? 0) : blockCharge;
    if (superseding.length > 0 && blockCharge !== 0 && atom.formalCharge !== blockCharge) {
      // Never silent: the file's atom block states a charge that its own property block overrides.
      warnings.push({
        code: "clipboard.charge_code_superseded",
        message: `Atom ${i} (${atom.element}) has atom-block charge code ${atomBlockChargeCodes.get(i)} ` +
          `(${blockCharge > 0 ? "+" : ""}${blockCharge}), but ${supersededBy} the atom block's charge codes ` +
          `(as RDKit reads it), so it was read as charge ${atom.formalCharge > 0 ? "+" : ""}${atom.formalCharge}.`
      });
    }
    // M ISO overrides the mass-difference field only on atoms named in an entry.
    let mass = isotopeMasses.get(i);
    const difference = massDifferences.get(i);
    if (mass === undefined && difference !== undefined) {
      const reference = mdlDefaultMass[atom.element];
      if (reference === undefined) {
        warnings.push({
          code: "clipboard.isotope_default_mass_unknown",
          message: `Atom ${i} (${atom.element}) has mass difference ${difference}; ` +
            "its MDL default mass is unknown."
        });
      } else {
        mass = reference + difference;
      }
    }
    if (mass !== undefined) {
      const normalized = normalizeMolfileAtomIsotope({ ...atom, isotope: mass }, "V2000", i);
      Object.assign(atom, normalized);
      if (normalized.isotope === undefined) delete atom.isotope;
    }
    const blockRadical = atomBlockRadicals.get(i);
    const radLineRadical = radLineRadicals.get(i);
    const superseded = superseding.length > 0;
    if (radLineRadical === undefined && blockRadical !== undefined && superseded) {
      // Never silent: the file's atom block states a radical that its own property block overrides.
      warnings.push({
        code: "clipboard.radical_code_superseded",
        message: `Atom ${i} (${atom.element}) has atom-block charge code 4 (radical), but ${supersededBy} ` +
          "the atom block's charge and radical codes (as RDKit reads it), so it was read as an ordinary atom."
      });
    }
    applyRadicalCode(atom, i, radLineRadical ?? (superseded ? 0 : blockRadical ?? 0), warnings);
  });
  readStatedHydrogens(atoms, bonds, valences, "V2000", warnings);

  if (atoms.length === 0) {
    warnings.push({
      code: "clipboard.molfile_empty",
      message: "The MOL payload did not contain any atoms."
    });
  }

  return {
    format: "molfile-v2000",
    atoms,
    bonds,
    warnings
  };
}

/** A valence a molfile states for one atom, already decoded: 0 is the zero-valence sentinel. */
interface StatedValence {
  atomNumber: number;
  valence: number;
}

function invalidValenceWarning(atomNumber: number, element: string, value: number | string): ClipboardTransferWarning {
  return {
    code: "clipboard.valence_not_read",
    message: `Atom ${atomNumber} (${element}) has a valence field of ${value}, which is not a valid CTfile valence; ` +
      "it was ignored, so the atom's hydrogen count may differ from the source."
  };
}

/**
 * CTfile radical code to the native radical count: doublet (2) is one unpaired electron, triplet (3)
 * two, the same reading the CDXML reader and the molfile writer use. A singlet (1) is a spin state
 * with no unpaired electron to draw, which the native model cannot hold, so it is reported rather
 * than dropped without a word.
 */
function applyRadicalCode(
  atom: ParsedClipboardAtom,
  atomNumber: number,
  code: number,
  warnings: ClipboardTransferWarning[]
): void {
  if (code === 2) atom.markRadicals = 1;
  else if (code === 3) atom.markRadicals = 2;
  else if (code === 1) {
    warnings.push({
      code: "clipboard.radical_singlet_unsupported",
      message: `Atom ${atomNumber} (${atom.element}) is marked as a singlet radical (paired electrons); ` +
        "ChemDraft cannot represent that, so it was read as an ordinary atom and its hydrogen count may differ."
    });
  }
}

const bondOrderValence: Readonly<Partial<Record<ParsedClipboardBond["order"], number>>> = {
  single: 1, double: 2, triple: 3
};

/**
 * Turn each stated valence into the hydrogen count it means: valence minus the atom's bond-order
 * sum. Where the sum is unknown (an aromatic or query bond, a V2000 coordination bond) or the
 * valence is smaller than the bonds, no count is invented; the atom gets a warning instead.
 * V3000 coordination bonds follow the writer's convention: the first atom is the donor and
 * contributes nothing to its own valence.
 */
function readStatedHydrogens(
  atoms: readonly ParsedClipboardAtom[],
  bonds: readonly ParsedClipboardBond[],
  valences: ReadonlyMap<string, StatedValence>,
  format: "V2000" | "V3000",
  warnings: ClipboardTransferWarning[]
): void {
  if (valences.size === 0) return;
  const sums = new Map<string, number>();
  const unreadable = new Map<string, string>();
  for (const bond of bonds) {
    let increments: [number, number] | undefined;
    let reason: string | undefined;
    if (bond.bondStyle === "dashed") {
      if (format === "V3000") increments = [0, 1];
      else reason = "it has a coordination bond, whose valence contribution V2000 does not define";
    } else if (bondOrderValence[bond.order] !== undefined) {
      increments = [bondOrderValence[bond.order]!, bondOrderValence[bond.order]!];
    } else {
      reason = bond.order === "aromatic" ? "it has an aromatic bond with no Kekulé order"
        : "it has a bond of unknown or query type";
    }
    const ends = [bond.fromAtomId, bond.toAtomId];
    ends.forEach((id, side) => {
      if (increments) sums.set(id, (sums.get(id) ?? 0) + increments[side]!);
      else if (reason && !unreadable.has(id)) unreadable.set(id, reason);
    });
  }
  for (const atom of atoms) {
    const stated = valences.get(atom.id);
    if (!stated) continue;
    const where = `Atom ${stated.atomNumber} (${atom.element}) states valence ${stated.valence}`;
    const reason = unreadable.get(atom.id);
    if (reason) {
      warnings.push({
        code: "clipboard.valence_not_read",
        message: `${where}, but its hydrogen count could not be worked out because ${reason}; ` +
          "the hydrogen count may differ from the source."
      });
      continue;
    }
    const count = stated.valence - (sums.get(atom.id) ?? 0);
    if (count < 0) {
      warnings.push({
        code: "clipboard.valence_not_read",
        message: `${where}, below the ${sums.get(atom.id)} its bonds already use; ` +
          "it was ignored, so the hydrogen count may differ from the source."
      });
      continue;
    }
    if (atom.element === "H" || atom.element === "D" || atom.element === "T") {
      if (count > 0) {
        warnings.push({
          code: "clipboard.valence_not_read",
          message: `${where}, which would give a hydrogen atom hydrogens of its own; it was ignored.`
        });
        continue;
      }
      // A neutral, unmarked hydrogen stating zero is the app's own reading of a lone H (one atom,
      // one radical electron, written with this very sentinel) or of a bonded H: no count to keep.
      if (atom.formalCharge === 0 && !atom.markRadicals) continue;
    }
    atom.hydrogenCount = count;
  }
}

/**
 * A V3000 atom line whose atom type is double-quoted ("NOT [C,N]" holds a space; a doubled quote
 * inside stands for one quote). The closing quote must end the field, followed by whitespace or the
 * end of the line; otherwise the line is malformed and undefined is returned. The type is returned
 * unquoted but untrimmed, with the rest of the line after it. Every other field keeps base's
 * whitespace split (C-00 C5).
 */
export function readQuotedV3000AtomType(line: string): { type: string; rest: string } | undefined {
  const match = line.match(/^\S+\s+"((?:[^"]|"")*)"(?=\s|$)/);
  return match ? { type: match[1]!.replace(/""/g, '"'), rest: line.slice(match[0].length) } : undefined;
}

/** Why an atom field could not be read; a field already in quotes ("") is shown as written. */
function unreadableV3000Field(name: string, value: string | undefined): string {
  if (value === undefined) return `it has no ${name}`;
  return `its ${name} ${/^".*"$/.test(value) ? value : `"${value}"`} is not a number`;
}

function parseV3000Molfile(ctab: MolfileCtab, includeZ: boolean): ParsedMolfileGraph {
  // The records of the one table `readMolfileCtab` found: continuation lines joined, blank lines
  // dropped, nothing from after its M  END.
  const lines = ctab.records.map(record => record.text);
  const warnings: ClipboardTransferWarning[] = [];
  let section: "atom" | "bond" | undefined;
  const atoms: ParsedClipboardAtom[] = [];
  const bonds: ParsedClipboardBond[] = [];
  const bondEnds: {
    number: number;
    fromIndex: number;
    toIndex: number;
    endpoints?: { text: string; atoms: number[] | undefined };
  }[] = [];
  // Why an atom line with a readable atom number was skipped, so a bond naming that atom says the
  // line could not be read instead of calling the atom missing (C-00 C5).
  const unreadAtoms = new Map<number, string>();
  const valences = new Map<string, StatedValence>();

  let beganCtab = false;
  for (const line of lines) {
    if (line === "BEGIN CTAB") {
      beganCtab = true;
      continue;
    }
    if (line === "BEGIN ATOM") {
      section = "atom";
      continue;
    }
    if (line === "BEGIN BOND") {
      section = "bond";
      continue;
    }
    if (line.startsWith("END ")) {
      section = undefined;
      continue;
    }
    if (section === "atom") {
      const fields = line.split(/\s+/);
      const index = Number(fields[0]);
      let element = fields[1] ?? "";
      let coordinateFields = fields.slice(2);
      // Only a quoted atom type is read differently from base; the properties are then read from
      // the rest of the line, so text inside the quotes is never taken for CHG=, MASS= and so on.
      let unreadable: string | undefined;
      const quotedType = element.startsWith('"');
      if (quotedType) {
        const quoted = readQuotedV3000AtomType(line);
        if (quoted === undefined) {
          unreadable = "its quoted atom type is not followed by a space or the end of the line";
        } else {
          const rest = quoted.rest.split(/\s+/).filter((field) => field !== "");
          element = quoted.type;
          coordinateFields = rest;
        }
      }
      // Trimmed for matching and storing alike; a blank type is skipped, as base skipped it.
      element = element.trim();
      const [xField, yField, depthField, mapField] = coordinateFields;
      const x = Number(xField);
      const y = Number(yField);
      const z = includeZ && Number.isInteger(index) && unreadable === undefined
        ? parseMolfileDepth(v3000DepthField(depthField, mapField), index) : undefined;
      if (unreadable === undefined && element === "") unreadable = "its atom type is blank";
      if (element !== "" && (!Number.isNaN(Number(element)) || !/[A-Za-z*?]/.test(element) || element.includes("="))) {
        throw new MolfileAtomFieldError(`V3000 atom ${index} has an unreadable atom label.`);
      }
      // A quoted type that opens a query list ("NOT [C,N") but never closes it is unreadable, as
      // base (which split it on whitespace) found it; it must not be stored as a literal element.
      if (unreadable === undefined && quotedType && /^(?:NOT\s*)?\[/i.test(element) && !element.endsWith("]")) {
        unreadable = `its quoted atom type "${element}" opens a query atom list that is never closed`;
      }
      if (unreadable === undefined && !Number.isFinite(x)) unreadable = unreadableV3000Field("x coordinate", xField);
      if (unreadable === undefined && !Number.isFinite(y)) unreadable = unreadableV3000Field("y coordinate", yField);
      if (!Number.isInteger(index) || unreadable !== undefined) {
        if (Number.isInteger(index) && unreadable !== undefined) unreadAtoms.set(index, unreadable);
        warnings.push({
          code: "clipboard.v3000_atom_skipped",
          message: `Skipped unsupported V3000 atom line: ${line}`
        });
        continue;
      }
      // A quoted atom list ("NOT [C,N]", quoted because of its space) is a query ChemDraft cannot
      // represent; base split it on whitespace and skipped the line, after which a bond to it was
      // dropped on insert. The molfile is refused naming the atom and its type (AGENTS.md §7).
      if (quotedType && /^(?:NOT\s*)?\[.*\]$/i.test(element)) {
        throw new Error(`V3000 atom ${index} is a query atom list ("${element}"), which ChemDraft cannot represent.`);
      }

      // A short row (as base read it) may end before the aamap field, or reach a KEY=value
      // property early ("1 O 0 0 0", "1 O 0 0 CHG=-1", "1 O 0 0 CHG = -1"): the positional fields
      // stop at the first property, and a missing aamap means unmapped. Properties are read from there on.
      const firstProperty = coordinateFields.findIndex((field, position) => field.includes("=") ||
        (/^[A-Za-z]\w*$/.test(field) && coordinateFields[position + 1]?.startsWith("=") === true));
      const propertyStart = firstProperty >= 0 ? Math.min(firstProperty, 4) : 4;
      const positionalMap = propertyStart > 3 ? mapField : undefined;
      if (positionalMap !== undefined && !(atomIntegerField(positionalMap) >= 0)) {
        throw new MolfileAtomFieldError(`V3000 atom ${index} has an invalid atom-map number.`);
      }
      const properties = coordinateFields.slice(propertyStart).join(" ");
      const values = new Map<string, number>();
      for (const match of properties.matchAll(/"(?:[^"]|"")*"|(?:^|\s)(CHG|MASS|AAMAP)\b(?:\s*=\s*(\S*))?/gi)) {
        if (!match[1]) continue;
        const name = match[1]!.toUpperCase();
        const value = match[2];
        const integer = atomIntegerField(value);
        if (!Number.isFinite(integer)) {
          const field = name === "CHG" ? "charge" : name === "MASS" ? "mass" : "map";
          throw new MolfileAtomFieldError(`V3000 atom ${index} has an invalid ${name} field.`,
            `V3000 atom ${index} (${element}) has ${name}=${value ?? ""}; ` +
            `the ${field} must be an integer.`);
        }
        if ((name === "AAMAP" && integer < 0) ||
          (name === "MASS" && (integer < 1 || integer > 999) && element !== "D" && element !== "T")) {
          throw new MolfileAtomFieldError(`V3000 atom ${index} has an invalid ${name} field.`);
        }
        if (values.has(name)) throw new Error(`MOL paste refused: V3000 atom ${index} (${element}) repeats ${name}.`);
        values.set(name, integer);
      }
      // The whole token, so a value that is not an integer (RAD=2.5, RAD=2x) is refused or warned
      // about below rather than truncated to its leading digits or skipped.
      const radMatch = properties.match(/\bRAD=(\S+)/);
      const valMatch = properties.match(/\bVAL=(\S+)/);
      const mass = values.get("MASS");
      const atom: ParsedClipboardAtom = normalizeMolfileAtomIsotope({
        id: atomId(index),
        element,
        ...(mass !== undefined ? { isotope: mass } : {}),
        x,
        y,
        ...(z === undefined ? {} : { z }),
        formalCharge: values.get("CHG") ?? 0
      }, "V3000", index);
      atoms.push(atom);
      if (radMatch) {
        const code = Number(radMatch[1]);
        if (!/^-?\d+$/.test(radMatch[1]!) || code < 0 || code > 3) {
          throw new Error(`V3000 atom ${index} has an invalid RAD= radical code.`);
        }
        applyRadicalCode(atom, index, code, warnings);
      }
      // V3000 VAL: 0 = not stated, -1 = zero valence, 1..14 = that valence.
      if (valMatch) {
        const value = Number(valMatch[1]);
        if (!/^-?\d+$/.test(valMatch[1]!)) {
          warnings.push(invalidValenceWarning(index, element, valMatch[1]!));
        } else if (value === -1 || (value >= 1 && value <= 14)) {
          valences.set(atom.id, { atomNumber: index, valence: value === -1 ? 0 : value });
        } else if (value !== 0) {
          warnings.push(invalidValenceWarning(index, element, value));
        }
      }
    }

    if (section === "bond") {
      const fields = line.split(/\s+/);
      const index = Number(fields[0]);
      const orderCode = Number(fields[1]);
      const fromIndex = Number(fields[2]);
      const toIndex = Number(fields[3]);
      if (!Number.isInteger(index) || !Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) {
        warnings.push({
          code: "clipboard.v3000_bond_skipped",
          message: `Skipped unsupported V3000 bond line: ${line}`
        });
        continue;
      }

      const endptsMatch = line.match(/\bENDPTS=\(([^)]*)\)/i) ?? line.match(/\bENDPTS=\S*/i);
      if (endptsMatch) {
        const values = endptsMatch[1]?.trim().split(/\s+/) ?? [];
        const valid = values.length >= 3 && Number(values[0]) === values.length - 1
          && values.every((value) => /^-?\d+$/.test(value));
        const endpoints = { text: endptsMatch[0], atoms: valid ? values.slice(1).map(Number) : undefined };
        bondEnds.push({ number: index, fromIndex, toIndex, endpoints });
        continue;
      }
      const attachMatch = line.match(/\bATTACH=\S*/i);
      if (attachMatch) {
        bondEnds.push({ number: index, fromIndex, toIndex, endpoints: { text: attachMatch[0], atoms: [] } });
        continue;
      }

      const cfgMatch = line.match(/\bCFG=(\d+)/);
      const cfg = cfgMatch ? Number(cfgMatch[1]) : 0;
      // Type 9 is a coordination (dative) bond: it reads back as a single bond with the dashed
      // display style, and a dative bond carries no wedge/hash stereo (CFG stays with real types).
      const bondStyle = orderCode === 9 ? "dashed" : cfg === 1 ? "wedge" : cfg === 3 ? "hashed"
        : cfg === 2 && orderCode === 1 ? "wavy" : undefined;
      bondEnds.push({ number: index, fromIndex, toIndex });
      bonds.push({
        id: bondId(index),
        fromAtomId: atomId(fromIndex),
        toAtomId: atomId(toIndex),
        order: bondOrderFromMolfile(orderCode),
        ...(orderCode === 2 && cfg === 2 ? { stereo: "either" as const } : {}),
        ...(bondStyle ? { bondStyle } : {})
      });
    }
  }

  // The flat whole-SD reader can reach the item's first M  END before any CTAB.
  if (ctab.end >= 0 && !beganCtab && atoms.length === 0) throw new Error("Cannot paste MOL payload: no atoms were found.");

  // Checked once both blocks are read: V3000 atom numbers need not run 1..N, and a bond naming an
  // atom the file does not define would otherwise be dropped on insert (C-00 C5).
  const atomNumbers = new Set(atoms.map((atom) => atom.id));
  const checkAtom = (bond: string, end: number): void => {
    if (end < 1) {
      throw new Error(`${bond} refers to atom ${end}, but atom numbers start at 1.`);
    }
    if (atomNumbers.has(atomId(end))) return;
    const unread = unreadAtoms.get(end);
    throw new Error(unread !== undefined
      ? `${bond} refers to atom ${end}, but atom ${end}'s line could not be read: ${unread}.`
      : `${bond} refers to atom ${end}, but the molfile has no atom ${end} (it has ${atoms.length} atoms).`);
  };
  for (const { number, fromIndex, toIndex, endpoints } of bondEnds) {
    for (const end of [fromIndex, toIndex]) checkAtom(`V3000 bond ${number}`, end);
    if (fromIndex === toIndex) {
      throw new Error(`V3000 bond ${number} joins atom ${fromIndex} to itself.`);
    }
    if (endpoints) {
      const { text, atoms: endpointAtoms } = endpoints;
      if (endpointAtoms === undefined) {
        throw new Error(`V3000 bond ${number} has an invalid ENDPTS list ("${text}").`);
      }
      for (const end of endpointAtoms) checkAtom(`V3000 bond ${number} ("${text}")`, end);
      throw new Error(`V3000 bond ${number} is a bond with several end points ("${text}"), which ChemDraft cannot represent.`);
    }
  }

  readStatedHydrogens(atoms, bonds, valences, "V3000", warnings);

  if (atoms.length === 0) {
    warnings.push({
      code: "clipboard.molfile_empty",
      message: "The MOL payload did not contain any atoms."
    });
  }

  const firstUnread = unreadAtoms.entries().next().value;
  return {
    format: "molfile-v3000",
    ...(firstUnread ? { unreadAtom: { number: firstUnread[0], reason: firstUnread[1] } } : {}),
    atoms,
    bonds,
    warnings
  };
}

/**
 * Clipboard text as the molfile readers here read it: one newline convention, a Mac length-prefixed
 * record stream decoded, NULs removed. Exported so other readers of the same text agree with them.
 */
export function normalizeClipboardMolfileText(text: string): string {
  return normalizeClipboardText(text);
}

function normalizeClipboardText(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return decodeMacLengthPrefixedMolfile(normalized) ?? normalized.replace(/\0/g, "");
}

function looksLikeRxnfile(text: string): boolean {
  return text.trimStart().startsWith("$RXN");
}

function looksLikeCdxml(text: string): boolean {
  return /<\s*CDXML\b/i.test(text);
}

/** True for a standard/non-standard InChI string (unambiguous `InChI=` prefix). */
export function looksLikeInchi(text: string): boolean {
  return /^InChI=1S?\//.test(text.trim());
}

/**
 * Cheap pre-filter for "this plain text might be a SMILES" — single whitespace-free
 * token, length ≥ 2, only SMILES grammar characters, and at least one ASCII letter
 * (an element). This NEVER asserts validity (that needs a real parser); the app layer
 * confirms by attempting an OpenChemLib depiction and falls back to plain text on
 * failure. `inspectClipboardPayload` uses the stricter pre-filter only when a picture
 * would otherwise hide a plain-text chemistry candidate; the host must still parse it.
 */
export function looksLikeSmiles(text: string): boolean {
  const token = text.trim();
  if (token.length < 2 || /\s/.test(token)) return false;
  if (looksLikeInchi(token)) return false;
  if (!/[A-Za-z]/.test(token)) return false;
  return /^[A-Za-z0-9@+\-[\]()=#$%./\\:*]+$/.test(token);
}

export function looksLikeSmilesStrict(text: string): boolean {
  // Outside bracket atoms and Cl/Br, lowercase letters can only name aromatic atoms.
  // This makes English words free to reject without loading a chemistry engine.
  return looksLikeSmiles(text)
    && !/[a-z]/.test(text.replace(/\[[^\]]*\]|Cl|Br/g, "").replace(/[bcnops]/g, ""));
}

export interface SmilesListCandidate {
  token: string;
  /** One-based position in the original clipboard text, after any surrounding quote. */
  line: number;
  column: number;
}

/** Keep prose tokens for the list decision's ratio and first-token checks, without parsing them. */
export function smilesListTokens(text: string): SmilesListCandidate[] {
  const candidates: SmilesListCandidate[] = [];
  for (const [lineIndex, line] of text.split(/\r\n|\r|\n/).entries()) {
    // Require a separator after bullets so a leading wildcard atom (*CC) stays intact.
    const marker = line.match(/^\s*(?:\d+[.)]|\(\d+\)|[-*•#])(?=\s|$)\s*/)?.[0] ?? "";
    const tokens = [...line.slice(marker.length).matchAll(/[^\s,;]+/g)];
    for (const [tokenIndex, match] of tokens.entries()) {
      let token = match[0];
      let column = marker.length + match.index + 1;
      // Peel CSV quotes and JSON array brackets, but preserve SMILES atom brackets, e.g.
      // [NH4+] and [13CH3]. Only unmatched brackets or brackets around quoted data are wrappers.
      while (token.length > 0) {
        const balance = [...token].reduce((sum, char) => sum + (char === "[" ? 1 : char === "]" ? -1 : 0), 0);
        if (/^["']/.test(token) || (token.startsWith("[") && (balance > 0 || /^\[\s*["'\[]/.test(token)))) {
          token = token.slice(1);
          column += 1;
        } else if (/["']$/.test(token) || (token.endsWith("]") && balance < 0)) {
          token = token.slice(0, -1);
        } else {
          break;
        }
      }
      // A bare atom is unambiguous enough at the start of a short .smi row, but "I like CCO"
      // is prose. Keep that exception here so single-paste detection keeps its length guard.
      const singleAtomRow = tokenIndex === 0 && tokens.length <= 2 && /^[BCNOPSFI]$/.test(token);
      if (looksLikeSmiles(token) || singleAtomRow) {
        candidates.push({ token, line: lineIndex + 1, column });
      }
    }
  }
  return candidates;
}

/** Only plausible atom spellings reach the app's SMILES parser. */
export function smilesListCandidates(text: string): SmilesListCandidate[] {
  // Single letters only reach this list after the row-position check in smilesListTokens.
  return smilesListTokens(text).filter(({ token }) => looksLikeSmilesStrict(token) || /^[BCNOPSFI]$/.test(token));
}

export function smilesListDecision(input: {
  candidates: number;
  parsed: number;
  lineCount: number;
  parsedFirstTokenLines: number;
}): boolean {
  // "Add the CO and CS" (2 of 5 parse) stays prose. A bare space-separated list qualifies
  // by its parse ratio; a .smi file (SMILES then name per line) can qualify by its first tokens.
  return input.parsed >= 2 && (input.parsed / input.candidates >= 0.5
    || (input.lineCount >= 2 && input.parsedFirstTokenLines === input.lineCount));
}

function parseV2000CountsLine(line: string): { atomCount: number; bondCount: number } | undefined {
  return v2000CountsReadings(line)[0];
}

interface V2000CountsReading { atomCount: number; bondCount: number }

/**
 * Every reading of a counts line's atom and bond counts. CTfile counts are aaabbb: two
 * right-justified 3-character integers, with no separator when both reach 100 (e.g. 266267), so
 * the columns are read first. Some writers omit padding, so separate fields of at most three
 * digits are a second reading when they differ ("100 100" is 100/10 by columns, 100/100 by
 * fields); a longer digit run may contain adjacent fixed-width counts and is never split. Which
 * reading holds is for the connection table after the line to decide (`locateV2000CountsLine`).
 */
function v2000CountsReadings(line: string): V2000CountsReading[] {
  const readings: V2000CountsReading[] = [];
  const atoms = line.slice(0, 3).trim();
  const bonds = line.slice(3, 6).trim();
  if (/^\d+$/.test(atoms) && /^\d+$/.test(bonds)) {
    readings.push({ atomCount: Number(atoms), bondCount: Number(bonds) });
  }
  const fields = line.match(/^\s*(\d{1,3})\s+(\d{1,3})(?=\s|$)/);
  if (fields && !readings.some((reading) => reading.atomCount === Number(fields[1]) && reading.bondCount === Number(fields[2]))) {
    readings.push({ atomCount: Number(fields[1]), bondCount: Number(fields[2]) });
  }
  return readings;
}

/**
 * The atom and bond counts of `line` when it has the shape of a V2000 counts line, in every form
 * this reader accepts: fixed-width "aaabbb" (abutting when both reach 100), or unpadded separate
 * fields, with or without the version tag. Undefined for anything else. This is the shape a
 * counts line must have when its position is unknown; at line 4 of a molfile a shorter line
 * ("  6  6") is a counts line too (`locateV2000CountsLine`).
 */
export function readV2000CountsLine(line: string): { atomCount: number; bondCount: number } | undefined {
  const counts = parseV2000CountsLine(line);
  // A V2000 counts line is "aaabbb...  V2000" (atoms, bonds, then 9 more fields + tag).
  // Requiring either the explicit V2000 tag or the full 6+ field shape avoids mis-reading
  // ordinary two-number text (e.g. "42 17 results found") as a counts line.
  return counts && (
    /\bV2000\b/.test(line) || line.trim().split(/\s+/).length >= 6 ||
    // Count the remaining fields separately when aaa and bbb abut.
    /^(?:\s+\d+){4,}\s*$/.test(line.slice(6))
  ) ? counts : undefined;
}

/** A counts line held only numbers (and the V2000 tag): "  6  6", "  6  6  0  0", "100 100". */
const shortV2000CountsLine = /^\s*\d+(?:\s+\d+)+(?:\s+V2000)?\s*$/i;
const v2000Tagged = /\bV2000\s*$/i;
const v3000Tagged = /\bV3000\s*$/i;

function isTaggedMolCountsLine(line: string): boolean {
  return (v2000Tagged.test(line) || v3000Tagged.test(line)) && v2000CountsReadings(line).length > 0;
}

/** Each ten-character coordinate column holds a single field. Adjacent coordinates may touch. */
function usesV2000AtomColumns(line: string): boolean {
  return (line[30] === " " || line[30] === "\t") &&
    [0, 10, 20].every(start => /^\s*\S*\s*$/.test(line.slice(start, start + 10)));
}

function isV2000AtomLabel(field: string | undefined): boolean {
  return /^[A-Za-z*?][A-Za-z0-9#*?]{0,2}$/.test(field ?? "");
}

function validV2000Coordinates(x: number, y: number, depthField: string | undefined): boolean {
  return Number.isFinite(x) && Number.isFinite(y) && (!depthField?.trim() || Number.isFinite(Number(depthField)));
}

/** What may follow a V2000 connection table: a property line, the record end, or nothing. */
const v2000AfterTable = /^(?:M {2}|A {2}|V {2}|G {2}|S {2}SKP|\$\$\$\$|> )/;

function isV2000AtomLine(line: string): boolean {
  return readV2000AtomLine(line) !== undefined;
}

/** Read the atom fields used by the graph and map readers, skipping malformed records in a scan. */
export function readV2000AtomLine(line: string) {
  const atom = parseV2000AtomLine(line);
  return isV2000AtomLabel(atom.element) && validV2000Coordinates(atom.x, atom.y, atom.depthField) ? atom : undefined;
}

function isV2000BondLine(line: string): boolean {
  const first = line.slice(0, 3), second = line.slice(3, 6), type = line.slice(6, 9);
  if ([first, second, type].every((field) => /^ *\d+$/.test(field)) && Number(first) > 0 && Number(second) > 0) return true;
  return /^\s*[1-9]\d*\s+[1-9]\d*\s+\d+(?:\s|$)/.test(line);
}

type V2000CountsLocation =
  | { index: number; atomCount: number; bondCount: number; error?: undefined }
  | { index: number; error: string };

/**
 * The counts line of a V2000 molfile and the reading of it that holds. A candidate counts line is
 * accepted in any numeric form RDKit reads, including a short one with no tag and fewer than six
 * fields ("  6  6"), and is preferred when its atom and bond lines and what follows them (blank, a
 * property line, the record end, or nothing) all fit its counts. Passes, in order:
 *
 * Pass 0 (headerless, tagged): the first non-blank line, when it is a V2000-tagged counts line
 * declaring atoms whose own blocks fit. It goes first so that a headerless CTAB with exactly three
 * atom lines is not read through its third atom line, which sits at the standard line-4 position.
 * Pass 1 (standard): line 4, shifted by the leading blank lines (lines 1-3 are the header: title,
 * program, comment), so a counts-shaped comment is never taken while a fitting line 4 exists.
 * Pass 2 (headerless, any form): only if pass 1 found nothing. Where a header is present, just the
 * first non-blank line qualifies, and only as a full-shaped counts line declaring atoms; with no
 * header, the first lines are tried (another drawing program's RXN block has a one-line header).
 * An atom record is never a counts line, at any position, unless it ends in the V2000 tag (a short
 * tagged counts line such as "  2  1  0 V2000" has the loose atom-record shape); where a header
 * seems present, a short untagged first line of two counts is taken only with a complete table.
 * The atom-map reader calls this same locator, so structure and map detection never choose different
 * counts lines.
 *
 * If no candidate fits, the first lenient reading is kept, except that a line with two readings
 * (unpadded "100 100": 100/10 by columns, 100/100 by fields) is refused rather than read as either,
 * since one of them would silently drop structure, and so is a reading followed directly by an
 * undeclared atom or bond record. Finally, a selected counts line declaring 0 atoms
 * while atom-record-shaped lines follow is refused, never returned as an empty molecule.
 */
export function locateV2000CountsLine(lines: readonly string[]): V2000CountsLocation | undefined {
  const found = locateV2000CountsLineUnguarded(lines);
  if (found && found.error === undefined && found.atomCount === 0 && lines.slice(found.index + 1).some(isV2000AtomLine)) {
    return {
      index: found.index,
      error: `V2000 counts line (line ${found.index + 1}, "${lines[found.index]!.trim()}") declares no atoms, ` +
        "but atom records follow it; refusing to read the structure as empty."
    };
  }
  return found;
}

function locateV2000CountsLineUnguarded(lines: readonly string[]): V2000CountsLocation | undefined {
  let leadingBlank = 0;
  while (leadingBlank < lines.length && lines[leadingBlank]!.trim() === "") leadingBlank += 1;
  const standard = Array.from({ length: leadingBlank + 1 }, (_, offset) => offset + 3).filter((index) => index < lines.length);
  const readingsAt = (index: number): V2000CountsReading[] => {
    const line = lines[index]!;
    if (v3000Tagged.test(line) || (readV2000CountsLine(line) === undefined && !shortV2000CountsLine.test(line))) return [];
    // An atom record is never a counts line, at any position: "2 0 0 N 0 0 0" has a counts line's
    // shape (2 atoms, 0 bonds). A line ending in the V2000 tag is exempt, because a short tagged
    // counts line ("  2  1  0 V2000") has the loose atom-record shape.
    if (!v2000Tagged.test(line) && isV2000AtomLine(line)) return [];
    return v2000CountsReadings(line);
  };
  const fits = (index: number, reading: V2000CountsReading): boolean => {
    const atomStart = index + 1;
    const bondStart = atomStart + reading.atomCount;
    const atoms = lines.slice(atomStart, bondStart);
    const bonds = lines.slice(bondStart, bondStart + reading.bondCount);
    const after = lines[bondStart + reading.bondCount];
    return atoms.length === reading.atomCount && atoms.every(isV2000AtomLine) &&
      bonds.length === reading.bondCount && bonds.every(isV2000BondLine) &&
      (after === undefined || after.trim() === "" || v2000AfterTable.test(after));
  };
  // Pass 0: a tagged counts line at the first non-blank line whose own blocks fit.
  if (leadingBlank < lines.length && v2000Tagged.test(lines[leadingBlank]!)) {
    const reading = readingsAt(leadingBlank).find((candidate) => candidate.atomCount > 0 && fits(leadingBlank, candidate));
    if (reading) return { index: leadingBlank, ...reading };
  }
  // Pass 1: the standard counts-line positions (line 4, shifted by leading blank lines).
  for (const index of standard) {
    const reading = readingsAt(index).find((candidate) => fits(index, candidate));
    if (reading) return { index, ...reading };
  }
  const hasHeader = standard.some((index) =>
    readingsAt(index).length > 0 || v2000Tagged.test(lines[index]!) || v3000Tagged.test(lines[index]!));
  // Pass 2: a headerless CTAB (counts line first), tagged or not, with or without leading blank
  // lines. Its line 4 may hold an atom or bond record that merely looks like a counts line
  // (a bond "  1  2  1  0  0  0  0" reads as 1 atom and 2 bonds), so a headerless candidate must
  // have its whole atom and bond block fit, which no bond record can: the lines after a bond are
  // never atom records. Where a header is present, only a full-shaped counts line declaring atoms
  // at the first non-blank line qualifies, so a counts-shaped title (even a zero-atom one) is never
  // preferred over a malformed header's own counts line; with no header, the first lines are tried
  // (another drawing program's one-line RXN header).
  const headerless = hasHeader
    ? Array.from({ length: Math.min(leadingBlank + 1, lines.length) }, (_, index) => index)
    : Array.from({ length: Math.min(leadingBlank + 3, lines.length) }, (_, index) => index);
  // A short untagged first line of exactly two counts ("  2  1") is admitted where a header seems
  // present only when it proves itself: one reading, declaring atoms, whose atom and bond blocks
  // fit, whose bonds join declared atoms only, and after which only property lines lead to M  END.
  // A two-atom table's bond record sits at line 4 and makes `hasHeader` true; this reads it.
  const completeShortTable = (index: number): boolean => {
    if (index !== leadingBlank || !/^\s*\d{1,3}\s+\d{1,3}\s*$/.test(lines[index]!)) return false;
    const readings = readingsAt(index);
    const reading = readings[0];
    if (readings.length !== 1 || reading === undefined || reading.atomCount === 0 || !fits(index, reading)) return false;
    const bondStart = index + 1 + reading.atomCount;
    const tableEnd = bondStart + reading.bondCount;
    const bondsJoinDeclaredAtoms = lines.slice(bondStart, tableEnd).every((line) => {
      const { fromIndex, toIndex } = parseV2000BondLine(line);
      return [fromIndex, toIndex].every((end) => Number.isInteger(end) && end >= 1 && end <= reading.atomCount);
    });
    const end = lines.findIndex((line, lineIndex) => lineIndex >= tableEnd && line.trim() === "M  END");
    return bondsJoinDeclaredAtoms && end >= 0 && lines.slice(tableEnd, end).every((line) => /^M {2}/.test(line));
  };
  for (const index of headerless) {
    const shaped = !hasHeader || readV2000CountsLine(lines[index]!) !== undefined || completeShortTable(index);
    const reading = readingsAt(index).find((candidate) => (!hasHeader || candidate.atomCount > 0) && shaped && fits(index, candidate));
    if (reading) return { index, ...reading };
  }
  const positions = hasHeader ? standard : headerless;

  // No reading fits its connection table exactly. Keep the lenient reading of the first counts
  // line (its atom and bond lines are checked one by one as they are parsed) unless it has two
  // readings, where taking either could silently change the structure.
  for (const index of positions) {
    // Without a header, a first line is only taken unchecked when it has a counts line's full shape.
    if (!hasHeader && readV2000CountsLine(lines[index]!) === undefined) continue;
    const readings = readingsAt(index);
    const line = lines[index]!.trim();
    if (readings.length === 1) {
      // The record right after the declared blocks must not be one more atom or bond: the parser
      // would skip it as an unknown property line and silently drop it. Only this first record is
      // inspected, so property payloads are never taken for connection-table rows. A zero-atom
      // reading followed by atom records is left to the zero-atom guard in locateV2000CountsLine.
      const reading = readings[0]!;
      const atomRows = lines.slice(index + 1, index + 1 + reading.atomCount);
      const blankRow = atomRows.findIndex(atomRow => atomRow.trim() === "");
      if (blankRow >= 0) return {
        index, error: `MOL paste refused: the counts line declares ${reading.atomCount} atoms but only ${blankRow} atom rows were read.`
      };
      const recordIndex = index + 1 + reading.atomCount + reading.bondCount;
      const next = lines[recordIndex];
      const unexpected = next === undefined ? undefined
        : isV2000AtomLine(next) ? (reading.atomCount === 0 ? undefined : "atom")
        : isV2000BondLine(next) ? "bond" : undefined;
      if (unexpected !== undefined) {
        return {
          index,
          error: `V2000 counts line (line ${index + 1}, "${line}") declares ${reading.atomCount} atoms and ` +
            `${reading.bondCount} bonds, but an undeclared ${unexpected} record follows them (line ${recordIndex + 1}); ` +
            "refusing to drop it."
        };
      }
      return { index, ...reading };
    }
    if (readings.length > 1) {
      const options = readings.map((reading) => `${reading.atomCount} atoms and ${reading.bondCount} bonds`).join(" or ");
      return {
        index,
        error: `V2000 counts line (line ${index + 1}, "${line}") is ambiguous: its unpadded counts read as ${options}, ` +
          "and the atom and bond lines after it match neither."
      };
    }
    if (v2000Tagged.test(line)) {
      return {
        index,
        error: `V2000 counts line (line ${index + 1}, "${line}") has no readable atom and bond counts: ` +
          "they must be two integers of at most three digits each."
      };
    }
  }
  return undefined;
}

export function findV2000CountsLineIndex(lines: readonly string[]): number {
  return locateV2000CountsLine(lines)?.index ?? -1;
}

function decodeMacLengthPrefixedMolfile(text: string): string | undefined {
  if (text.includes("\n") || !/(V2000|V3000|M  END|\$RXN)/.test(text)) {
    return undefined;
  }

  const records: string[] = [];
  let index = 0;
  while (index < text.length) {
    while (index < text.length && text.charCodeAt(index) === 0) {
      index += 1;
    }
    if (index >= text.length) {
      break;
    }

    const recordLength = text.charCodeAt(index);
    const recordStart = index + 1;
    const recordEnd = recordStart + recordLength;
    if (recordLength <= 0 || recordLength > 255 || recordEnd > text.length) {
      return undefined;
    }

    records.push(text.slice(recordStart, recordEnd));
    index = recordEnd;
  }

  const decoded = records.join("\n");
  if (records[0]?.trim() === "$RXN") return decoded;
  if (!/(V2000|V3000)/.test(decoded) || !decoded.includes("M  END")) {
    return undefined;
  }

  return decoded;
}

function isCdxmlType(type: string): boolean {
  return type.trim().toLowerCase().includes("cdxml");
}

function isSmilesType(type: string): boolean {
  const normalized = type.trim().toLowerCase();
  return normalized.includes("smiles") || normalized.includes("daylight");
}

function atomId(index: number): string {
  return `atom_${String(index).padStart(3, "0")}`;
}

function bondId(index: number): string {
  return `bond_${String(index).padStart(3, "0")}`;
}

// V2000 is a COLUMNAR fixed-width format, not whitespace-delimited. Two coordinates at
// magnitude ≥100 (e.g. "-123.4567-123.4567") abut with no separator, and atom indices ≥100
// in bond lines ("100200") abut too — both break a naive whitespace split. Parse by column
// offset, falling back to whitespace only for non-conforming writers that under-pad.
function parseV2000AtomLine(line: string): {
  x: number; y: number; depthField: string | undefined;
  element: string; mapField: string | undefined; chargeField: string; chargeCode: number; massDifference: number; valenceCode: number
} {
  if (usesV2000AtomColumns(line)) {
    // x[0,10) y[10,20) z[20,30) symbol[31,34) … charge[36,39)
    return {
      x: Number(line.slice(0, 10).trim() || NaN),
      y: Number(line.slice(10, 20).trim() || NaN),
      depthField: line.slice(20, 30),
      element: line.slice(31, 34).trim(),
      mapField: line.slice(60, 63).trim(),
      massDifference: atomIntegerField(line.slice(34, 36).trim() || "0"),
      chargeField: line.slice(36, 39),
      chargeCode: atomIntegerField(line.slice(36, 39).trim() || "0"),
      // parity[39,42) hydrogen-count[42,45) stereo-care[45,48) valence[48,51)
      valenceCode: Number(line.slice(48, 51).trim() || "0")
    };
  }
  const fields = line.trim().split(/\s+/);
  // A loose row can omit z. The mass difference following the label is numeric when present.
  const labelIndex = isV2000AtomLabel(fields[2]) && !isV2000AtomLabel(fields[3]) ? 2 : 3;
  return {
    x: Number(fields[0]),
    y: Number(fields[1]),
    depthField: labelIndex === 2 ? undefined : fields[2],
    element: fields[labelIndex] ?? "",
    mapField: fields[labelIndex + 10],
    massDifference: atomIntegerField(fields[labelIndex + 1] ?? "0"),
    chargeField: fields[labelIndex + 2] ?? "",
    chargeCode: atomIntegerField(fields[labelIndex + 2] ?? "0"),
    valenceCode: Number(fields[labelIndex + 6] ?? "0")
  };
}

function parseV2000BondLine(line: string): { fromIndex: number; toIndex: number; orderCode: number; stereoCode: number } {
  // atom1[0,3) atom2[3,6) type[6,9) stereo[9,12), each a 3-char field.
  const columnFrom = Number(line.slice(0, 3));
  const columnTo = Number(line.slice(3, 6));
  if (usesV2000BondColumns(line)) {
    return {
      fromIndex: columnFrom,
      toIndex: columnTo,
      orderCode: Number(line.slice(6, 9).trim() || "0"),
      stereoCode: Number(line.slice(9, 12).trim() || "0")
    };
  }
  const fields = line.trim().split(/\s+/);
  return {
    fromIndex: Number(fields[0]),
    toIndex: Number(fields[1]),
    orderCode: Number(fields[2]),
    stereoCode: Number(fields[3] ?? "0")
  };
}

function usesV2000BondColumns(line: string): boolean {
  const from = Number(line.slice(0, 3)), to = Number(line.slice(3, 6));
  return line.length >= 9 && Number.isInteger(from) && Number.isInteger(to) && from > 0 && to > 0;
}

function bondStyleFromV2000Stereo(code: number): ParsedClipboardBond["bondStyle"] {
  if (code === 1) {
    return "wedge"; // up
  }
  if (code === 6) {
    return "hashed"; // down
  }
  return undefined; // either is handled with its bond order at the call site
}

function bondOrderFromMolfile(code: number): ParsedClipboardBond["order"] {
  if (code === 1) {
    return "single";
  }
  if (code === 2) {
    return "double";
  }
  if (code === 3) {
    return "triple";
  }
  if (code === 4) {
    return "aromatic";
  }
  // Bond type 9 is the coordination (dative) bond. The native model carries dative as the dashed
  // display style on a single bond, not as a bond order — each format-specific caller adds the style.
  if (code === 9) {
    return "single";
  }
  return "unknown";
}

function chargeFromV2000AtomCode(code: number): number {
  if (code === 1) {
    return 3;
  }
  if (code === 2) {
    return 2;
  }
  if (code === 3) {
    return 1;
  }
  if (code === 5) {
    return -1;
  }
  if (code === 6) {
    return -2;
  }
  if (code === 7) {
    return -3;
  }
  return 0;
}

export { readClipboardHtmlTable, readClipboardTsvTable } from "./tables";
export type {
  ClipboardTableAlign,
  ClipboardTableCell,
  ClipboardTableResult,
  ClipboardTableSpan,
  ClipboardTableSpec
} from "./tables";
