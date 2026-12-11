import { childElements, elementView, type OrderedXmlTree, type XmlElementView } from "./cdxmlXml";

/**
 * Text that a CDXML atom carries inside an <objecttag> (Crystal Builder writes its oxidation-state
 * numerals this way: a superscript <t> run inside the atom's own <n>). ChemDraft reads an atom's
 * label from the atom's direct <t> child only, so this text is not imported. It is never dropped
 * silently (AGENTS.md §7): the importer reports it with `cdxml.atom_objecttag_text_dropped`.
 */

/** Longest stretch of one atom's dropped text quoted in the warning. */
export const OBJECT_TAG_TEXT_QUOTE_LIMIT = 40;

export interface AtomObjectTagText {
  cdxmlId: string;
  atomId: string;
  text: string;
}

export interface AtomObjectTagWarning {
  code: "cdxml.atom_objecttag_text_dropped";
  sourceObjectId: string;
  atomIds: string[];
  message: string;
}

function collectText(nodes: OrderedXmlTree, parts: string[]): void {
  for (const node of nodes) {
    const text = node["#text"];
    if (typeof text === "string") {
      parts.push(text);
      continue;
    }
    const element = elementView(node);
    if (element) collectText(element.children, parts);
  }
}

/** The text of every <t> inside the atom's <objecttag> children, whitespace collapsed and trimmed. */
export function atomObjectTagText(atomElement: XmlElementView): string {
  const parts: string[] = [];
  for (const tag of childElements(atomElement, "objecttag")) {
    for (const text of childElements(tag, "t")) collectText(text.children, parts);
  }
  return parts.join("").replace(/\s+/g, " ").trim();
}

function quoted(text: string): string {
  const shown = text.length > OBJECT_TAG_TEXT_QUOTE_LIMIT ? `${text.slice(0, OBJECT_TAG_TEXT_QUOTE_LIMIT)}…` : text;
  return `"${shown}"`;
}

/** One warning for the fragment, or undefined when no atom carries object-tag text. */
export function atomObjectTagTextWarning(
  atoms: readonly { element: XmlElementView; cdxmlId: string; atomId: string }[],
  sourceObjectId: string,
  sourceFormat: string
): AtomObjectTagWarning | undefined {
  const affected: AtomObjectTagText[] = atoms.flatMap(({ element, cdxmlId, atomId }) => {
    const text = atomObjectTagText(element);
    return text ? [{ cdxmlId, atomId, text }] : [];
  });
  if (affected.length === 0) return undefined;
  const single = affected.length === 1;
  return {
    code: "cdxml.atom_objecttag_text_dropped",
    sourceObjectId,
    atomIds: affected.map(({ atomId }) => atomId),
    message: `${sourceFormat} ${single ? "atom" : "atoms"} ${affected.map(({ cdxmlId }) => cdxmlId).join(", ")} ` +
      `${single ? "carries" : "carry"} object-tag text (${affected.map(({ text }) => quoted(text)).join(", ")}) ` +
      "that ChemDraft does not import; it was dropped."
  };
}
