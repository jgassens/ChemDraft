import { atomicNumberForElementSymbol, elementSymbolForAtomicNumber } from "@chemdraft/chem-core";
import { bondedElementLabelMeaning } from "@chemdraft/template-library";
import { nativeTypedLabelIsAcylium } from "@chemdraft/layout-engine";
import { PROPS } from "./cdxTags";

/**
 * How a CDXML node's NodeType and Element are read. The CDXML import and the binary CDX writer both
 * call these functions, so they agree on a node's NodeType and on whether its Element is an element
 * or a label (AGENTS.md §7, §11). Everything here is pure: callers decide what to warn about.
 *
 * One known gap: a numeric Element is passed to the CDX codec as written, and the codec reads a
 * spelling the import rejects ("+6") as that atomic number, so such a node reopens from CDX as
 * carbon where the CDXML import read no element ("*"). That mismatch predates this module and is
 * tracked separately.
 */

const nodeTypeEntry = PROPS.find(([, name]) => name === "NodeType");
if (!nodeTypeEntry?.[3]) throw new Error("cdxTags is missing the NodeType enumeration");

/** NodeType enumeration names, exactly as the CDX tag table spells them, with their values. */
const nodeTypeValues: ReadonlyMap<string, number> = new Map(nodeTypeEntry[3].split(",").map((pair) => {
  const [value, name] = pair.split("=");
  return [name, Number(value)] as const;
}));

/** The NodeType values the import treats specially. */
export const CdxmlNodeType = {
  Unspecified: 0,
  Nickname: 4,
  Fragment: 5,
  Formula: 6,
  GenericNickname: 7,
  AnonymousAlternativeGroup: 8,
  NamedAlternativeGroup: 9,
  ExternalConnectionPoint: 12,
  Monomer: 14
} as const;

for (const [name, value] of Object.entries(CdxmlNodeType)) {
  if (nodeTypeValues.get(name) !== value) throw new Error(`cdxTags gives NodeType ${name} a different value`);
}

const NODE_TYPE_MAX = 0xffff;

/**
 * The NodeType value a CDXML node states, or undefined when it states none the import reads.
 *
 * A NodeType is read when it is exactly an enumeration name ("ExternalConnectionPoint", case and
 * spacing as written in the CDX tag table) or a plain decimal number with no sign, no surrounding
 * whitespace and no leading zero ("12", "0"), up to 65535. Any other spelling ("012", " 12",
 * "nickname", "+12") is no NodeType at all: the node reads as an ordinary node, as if the attribute
 * were absent. This is the reading the CDXML import has always given, so no file that imports today
 * changes; the CDX writer follows it rather than parsing "012" as 12.
 */
export function cdxmlNodeTypeValue(nodeType: string | undefined): number | undefined {
  if (nodeType === undefined) return undefined;
  const named = nodeTypeValues.get(nodeType);
  if (named !== undefined) return named;
  if (!/^(?:0|[1-9]\d{0,4})$/.test(nodeType)) return undefined;
  const value = Number(nodeType);
  return value <= NODE_TYPE_MAX ? value : undefined;
}

/** Whether a node's NodeType reads as one of the given values. */
export function cdxmlNodeTypeIs(attributes: Record<string, string>, ...values: number[]): boolean {
  const value = cdxmlNodeTypeValue(attributes.NodeType);
  return value !== undefined && values.includes(value);
}

/** An ExternalConnectionPoint: where an abbreviation's nested fragment attaches to the drawing. */
export function isCdxmlConnectionPoint(attributes: Record<string, string>): boolean {
  return cdxmlNodeTypeIs(attributes, CdxmlNodeType.ExternalConnectionPoint);
}

/** Node kinds whose text is a label (an abbreviation or formula), not an element symbol. */
export function cdxmlNodeTypeIsLabel(attributes: Record<string, string>): boolean {
  return cdxmlNodeTypeIs(attributes, CdxmlNodeType.Nickname, CdxmlNodeType.Fragment, CdxmlNodeType.Formula,
    CdxmlNodeType.GenericNickname, CdxmlNodeType.Monomer);
}

/** Missing Element defaults to carbon; numeric-looking invalid values never do. */
export function elementFromCdxmlAtom(element: string | undefined): string | undefined {
  if (element === undefined) return "C";
  const trimmed = element.trim();
  if (/^\d+$/.test(trimmed)) return elementSymbolForAtomicNumber(Number(trimmed));
  if (trimmed === "" || /^[+-]?\.?\d/.test(trimmed)) return undefined;
  return trimmed;
}

/** What a node's Element attribute says. */
type CdxmlElementReading =
  /** No Element attribute: carbon. */
  | { kind: "absent" }
  /** Element="" or only whitespace: names nothing. */
  | { kind: "empty" }
  /** A number; `elementFromCdxmlAtom` decides whether it is an atomic number. */
  | { kind: "number"; text: string }
  /** A symbol read as that element. */
  | { kind: "element"; symbol: string; atomicNumber: number }
  /** D or T: hydrogen-2 or hydrogen-3. */
  | { kind: "hydrogenIsotope"; symbol: "D" | "T"; isotope: 2 | 3 }
  /**
   * Text read as a label rather than an element (the import reads text that merely starts with a
   * digit, such as "1x", as naming no element; the CDX writer keeps it as a label). `groupMeaning` is set for an element symbol
   * chemists write on bonds as a group ("Ar" is aryl, "Ac" acetyl).
   */
  | { kind: "label"; text: string; groupMeaning?: string };

const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d{1,3})?$/;

/**
 * How a node's Element is read. An element symbol that is also a group label ("Ar", "Ac", "Pr",
 * "Ts") is the group, except on a node that states an Isotope (an isotope belongs to an atom; see
 * `cdxmlNodeIsIsotopicElement`) and on a connection point inside an abbreviation's fragment, which
 * is never imported as an atom or a label and whose Element can only name an atom.
 *
 * `insideAbbreviation` is true for a node nested in another node's fragment.
 */
export function cdxmlElementReading(attributes: Record<string, string>, insideAbbreviation = false): CdxmlElementReading {
  return elementReading(attributes, attributes.Isotope !== undefined || (insideAbbreviation && isCdxmlConnectionPoint(attributes)));
}

/**
 * How a connection point's Element is read, for a caller that already knows the node is a
 * connection point: an element symbol that is also a group label ("Ar") is always the element,
 * whatever the node's NodeType says. A connection point is never a label, so its Element can only
 * name an atom.
 */
export function cdxmlConnectionPointElementReading(attributes: Record<string, string>): CdxmlElementReading {
  return elementReading(attributes, true);
}

/** `atomOnly`: an element symbol that is also a group label is the element. */
function elementReading(attributes: Record<string, string>, atomOnly: boolean): CdxmlElementReading {
  const raw = attributes.Element;
  if (raw === undefined) return { kind: "absent" };
  const text = raw.trim();
  if (text === "") return { kind: "empty" };
  if (NUMERIC.test(text)) return { kind: "number", text };
  if (text === "D" || text === "T") return { kind: "hydrogenIsotope", symbol: text, isotope: text === "D" ? 2 : 3 };
  const atomicNumber = atomicNumberForElementSymbol(text);
  const groupMeaning = bondedElementLabelMeaning(text);
  if (atomicNumber !== undefined && (groupMeaning === undefined || atomOnly)) return { kind: "element", symbol: text, atomicNumber };
  return { kind: "label", text, ...(groupMeaning === undefined ? {} : { groupMeaning }) };
}

/** Whether an Element reading names a real element (a symbol, or a number that is an atomic number). */
export function cdxmlElementReadingIsElement(reading: CdxmlElementReading): boolean {
  if (reading.kind === "element") return true;
  if (reading.kind !== "number") return false;
  const symbol = elementFromCdxmlAtom(reading.text);
  return symbol !== undefined && atomicNumberForElementSymbol(symbol) !== undefined;
}

/**
 * Whether a node's Element reads as the acylium ion: the group label "Ac" with charge +1. The CDXML
 * import marks such a node as a group (`labelAsGroup`) when it has no label of its own; the CDX
 * writer, which cannot write a textual Element, warns that the reading is lost.
 */
export function cdxmlElementLabelIsAcylium(attributes: Record<string, string>, insideAbbreviation = false): boolean {
  const reading = cdxmlElementReading(attributes, insideAbbreviation);
  const charge = Number(attributes.Charge);
  return reading.kind === "label" && reading.groupMeaning !== undefined &&
    nativeTypedLabelIsAcylium(reading.text, Number.isInteger(charge) ? charge : 0);
}
