import { isNativeRecord } from "./nativeCompatibilityState";

/**
 * What chemistry a stored structure states that its label alone does not: an isotope, a charge, a radical, stereo, an
 * R-group, a query or a reaction. Read for the warning given when such a structure is retired with the record that held
 * it (deletedPartRecords.ts), so the user learns what was not kept.
 *
 * Each format is read by its own fields, never by searching its text for a name: a CDXML source node (a tree) by its
 * attribute names and values, a molfile by its atom and bond lines and property lines, a SMILES by its bracket atoms and
 * bond marks. A value that says nothing (`Charge="0"`, `Radical="None"`, `EnhancedStereoType="None"`) is no chemistry.
 * Where it cannot tell (a value it does not know, a text in no format it reads), it says there may be some: a warning
 * too many costs a glance, one too few loses chemistry without a word.
 */
export function storedStructureChemistry(structure: unknown, format?: string): string | undefined {
  const found = new Set<Found>();
  if (typeof structure === "string") readText(structure, format, found);
  else if (structure !== null && typeof structure === "object") readTree(structure, found);
  const named = ORDER.filter(kind => found.has(kind));
  return named.length ? named.join(", ") : undefined;
}

type Found = "an isotope" | "a charge" | "a radical" | "stereochemistry" | "an R-group" | "a query" | "a reaction"
  | "content ChemDraft cannot read";
const ORDER: readonly Found[] = ["an isotope", "a charge", "a radical", "stereochemistry", "an R-group", "a query", "a reaction",
  "content ChemDraft cannot read"];

// ── CDXML ───────────────────────────────────────────────────────────────────

/**
 * Every node of a stored CDXML tree, in each shape one is kept in: the codec's element (`{ name, attrs, kids }`), the
 * parser's view (`{ name, attributes, children }`) and the ordered parser's (`{ [tag]: [...], ":@": attributes }`).
 * Without recursion, so a deep tree cannot overflow the stack.
 */
function readTree(tree: object, found: Set<Found>): void {
  const pending: unknown[] = [tree];
  while (pending.length) {
    const node = pending.pop();
    if (Array.isArray(node)) {
      for (const child of node) pending.push(child);
      continue;
    }
    if (!isNativeRecord(node)) continue;
    for (const [key, value] of Object.entries(node)) {
      if (ATTRIBUTE_HOLDERS.has(key) && isNativeRecord(value)) readAttributes(value, found);
      else if (value !== null && typeof value === "object") pending.push(value);
    }
  }
}

const ATTRIBUTE_HOLDERS = new Set(["attrs", "attributes", ":@"]);

/*
 * The attribute names and enumerated values below are those of cdx-compat's `cdxTags.ts` (`PROPS`: NodeType, Element,
 * ElementList, Isotope, Charge, Radical, FreeSites, ImplicitHydrogens, RingBondCount, UnsaturatedBonds, RxnChange,
 * RxnStereo, HDot, HDash, GenericNickname, AltGroupID, SubstituentsUpTo, SubstituentsExactly, AS, Translation,
 * LinkCountLow, LinkCountHigh, IsotopicAbundance, GenericList, EnhancedStereoType, Order, Display, Display2, Topology,
 * RxnParticipation, BS), copied here because chem-core imports no format package. A value is read as the text CDXML
 * writes or as the number CDX stores for it.
 */
/** Node types that are queries: ElementList, ElementListNickname, GenericNickname, AnonymousAlternativeGroup,
 * MultiAttachment, VariableAttachment, LinkNode. NamedAlternativeGroup is an R-group. */
const QUERY_NODE_TYPES = new Set(["ElementList", "2", "ElementListNickname", "3", "GenericNickname", "7", "AnonymousAlternativeGroup", "8",
  "MultiAttachment", "10", "VariableAttachment", "11", "LinkNode", "13"]);
const R_GROUP_NODE_TYPES = new Set(["NamedAlternativeGroup", "9"]);
/** Attributes that state a query whatever their value. */
const QUERY_ATTRIBUTES = ["ElementList", "GenericList", "AltGroupID", "SubstituentsUpTo", "SubstituentsExactly", "LinkCountLow",
  "LinkCountHigh", "FreeSites"];
/** Bond displays that mark stereo (a wedge, a hash, a wavy bond), in both spellings. */
const STEREO_DISPLAYS = new Set(["Hash", "2", "WedgedHashBegin", "3", "WedgedHashEnd", "4", "WedgeBegin", "6", "WedgeEnd", "7", "Wavy", "8",
  "HollowWedgeBegin", "9", "HollowWedgeEnd", "10", "WavyWedgeBegin", "11", "WavyWedgeEnd", "12"]);
/** Bond orders CDXML writes for one plain order; any other (a list such as "1 2", or a value unknown here) is a query. */
const PLAIN_ORDERS = new Set(["1", "2", "3", "4", "5", "6", "0.5", "1.5", "2.5", "3.5", "4.5", "5.5", "dative", "ionic", "hydrogen", "threecenter"]);

function readAttributes(attributes: Record<string, unknown>, found: Set<Found>): void {
  const read = (name: string): string | undefined => {
    const value = attributes[name];
    if (typeof value === "number") return String(value);
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  };
  /** Set to something other than the values that say nothing. */
  const states = (name: string, ...nothing: string[]) => {
    const value = read(name);
    return value !== undefined && !nothing.includes(value);
  };
  /** A number other than zero; a value that is no number may be anything, so it counts. */
  const nonZero = (name: string) => {
    const value = read(name);
    return value !== undefined && Number(value) !== 0;
  };
  const add = (kind: Found, holds: boolean) => { if (holds) found.add(kind); };
  const element = read("Element"), nodeType = read("NodeType") ?? "", display = [read("Display"), read("Display2")];

  add("an isotope", nonZero("Isotope") || element === "D" || element === "T");
  add("a charge", nonZero("Charge"));
  add("a radical", states("Radical", "None", "0"));
  add("stereochemistry", states("AS", "U", "N", "0", "1") || states("BS", "U", "N", "0", "1")
    || display.some(value => value !== undefined && STEREO_DISPLAYS.has(value))
    || states("EnhancedStereoType", "Unspecified", "None", "0", "1") || nonZero("HDot") || nonZero("HDash"));
  const nickname = read("GenericNickname");
  add("an R-group", R_GROUP_NODE_TYPES.has(nodeType) || (nickname !== undefined && /^R(?![a-z])/.test(nickname)));
  add("a query", QUERY_NODE_TYPES.has(nodeType) || QUERY_ATTRIBUTES.some(name => read(name) !== undefined)
    || (nickname !== undefined && !/^R(?![a-z])/.test(nickname))
    || states("RingBondCount", "Unspecified", "-1") || states("UnsaturatedBonds", "Unspecified", "0")
    || states("Translation", "Equal", "0") || states("IsotopicAbundance", "Unspecified", "0")
    || states("ImplicitHydrogens", "no", "0") || states("Topology", "Unspecified", "0")
    || (read("Order") !== undefined && !PLAIN_ORDERS.has(read("Order")!))
    || Object.keys(attributes).some(name => name.startsWith("Restrict")));
  add("a reaction", states("RxnChange", "no", "0") || states("RxnStereo", "Unspecified", "0")
    || states("RxnParticipation", "Unspecified", "0"));
}

// ── Text: molfile or SMILES ─────────────────────────────────────────────────

function readText(text: string, format: string | undefined, found: Set<Found>): void {
  if (text.trim() === "") return;
  const lines = text.split(/\r?\n/);
  // A SMILES line may go on with a name after a space: only the first word is the structure.
  if (format === "smiles") return readSmiles(text.trim().split(/\s+/)[0]!, found);
  if (lines.some(line => line.startsWith("M  V30 ")) || /V3000\s*$/m.test(text)) return readV3000(lines, found);
  if (/V2000\s*$/m.test(text)) return readV2000(lines, found);
  if (format === undefined || format === "unknown") {
    const line = text.trim();
    if (!/\s/.test(line)) return readSmiles(line, found);
  }
  found.add("content ChemDraft cannot read");
}

/** Molfile V2000: the atom and bond blocks by their columns, then the property lines. */
function readV2000(lines: readonly string[], found: Set<Found>): void {
  const counts = lines.findIndex(line => /V2000\s*$/.test(line));
  const atomCount = Number(lines[counts]!.slice(0, 3)) || 0, bondCount = Number(lines[counts]!.slice(3, 6)) || 0;
  const field = (line: string, from: number, to: number) => Number(line.slice(from, to).trim()) || 0;
  for (const line of lines.slice(counts + 1, counts + 1 + atomCount)) {
    // x, y and z take ten columns each, a space, the symbol three, then the mass difference, the charge code and the
    // stereo parity.
    const symbol = line.slice(31, 34).trim();
    if (symbol === "D" || symbol === "T" || field(line, 34, 36)) found.add("an isotope");
    const charge = field(line, 36, 39);
    // Charge codes 1 to 3 and 5 to 7 are +3 to -3; 4 is a doublet radical.
    if (charge === 4) found.add("a radical");
    else if (charge) found.add("a charge");
    if (field(line, 39, 42)) found.add("stereochemistry");
    if (symbol === "R#") found.add("an R-group");
    if (["L", "A", "Q", "*"].includes(symbol)) found.add("a query");
  }
  for (const line of lines.slice(counts + 1 + atomCount, counts + 1 + atomCount + bondCount)) {
    // First atom, second atom, type, stereo, unused, topology, reacting center: three columns each.
    const type = field(line, 6, 9);
    if (field(line, 9, 12)) found.add("stereochemistry");
    if (type >= 5 && type <= 8) found.add("a query");
    if (field(line, 15, 18)) found.add("a query");
    if (field(line, 18, 21)) found.add("a reaction");
  }
  for (const line of lines.slice(counts + 1 + atomCount + bondCount)) {
    const property = /^M {2}([A-Z0-9]{3})(.*)$/.exec(line);
    if (!property) continue;
    const [, name, rest] = property as unknown as [string, string, string];
    // "M  CHG  2   1   1   3  -1": a count, then pairs of an atom and its value.
    const anyValue = () => rest.trim().split(/\s+/).slice(1).some((value, index) => index % 2 === 1 && Number(value) !== 0);
    if (name === "ISO" && anyValue()) found.add("an isotope");
    if (name === "CHG" && anyValue()) found.add("a charge");
    if (name === "RAD" && anyValue()) found.add("a radical");
    if (name === "RGP" || name === "APO" || name === "LOG") found.add("an R-group");
    if (name === "ALS" || ((name === "SUB" || name === "UNS" || name === "RBC") && anyValue())) found.add("a query");
  }
}

/** Molfile V3000: the atom and bond lines by their fields and keywords, and the stereo collections. */
function readV3000(lines: readonly string[], found: Set<Found>): void {
  const joined: string[] = [];
  let pending = "";
  for (const line of lines) {
    if (!line.startsWith("M  V30 ")) continue;
    const content = pending + line.slice(7);
    if (content.endsWith("-")) pending = content.slice(0, -1);
    else { joined.push(content); pending = ""; }
  }
  let block = "";
  for (const line of joined) {
    const edge = /^(BEGIN|END) (\w+)/.exec(line);
    if (edge) {
      if (edge[1] === "BEGIN" && edge[2] === "RGROUP") found.add("an R-group");
      block = edge[1] === "BEGIN" ? edge[2]! : "";
      continue;
    }
    if (/^MDLV30\/STE/.test(line)) found.add("stereochemistry");
    if (block !== "ATOM" && block !== "BOND") continue;
    /** A keyword set to something other than 0. */
    const keyword = (key: string) => new RegExp(`(?:^|\\s)${key}=(?!0(?:\\s|$))`).test(line);
    if (block === "ATOM") {
      // index, type (an element, a list in brackets, or NOT and a list), x, y, z, atom-to-atom mapping number.
      const atom = /^\d+\s+(NOT\s*\[[^\]]*\]|\[[^\]]*\]|\S+)\s+\S+\s+\S+\s+\S+\s+(\d+)/.exec(line);
      const type = atom?.[1] ?? "";
      if (type === "D" || type === "T" || keyword("MASS")) found.add("an isotope");
      if (keyword("CHG")) found.add("a charge");
      if (keyword("RAD")) found.add("a radical");
      if (keyword("CFG")) found.add("stereochemistry");
      if (type === "R#" || keyword("RGROUPS") || keyword("ATTCHPT")) found.add("an R-group");
      if (type.includes("[") || ["A", "Q", "*", "L"].includes(type) || ["HCOUNT", "SUBST", "UNSAT", "RBCNT"].some(keyword)) found.add("a query");
      if (Number(atom?.[2]) || keyword("INVRET") || keyword("EXACHG")) found.add("a reaction");
    } else {
      const type = Number(/^\d+\s+(\d+)/.exec(line)?.[1]);
      // 9 and 10 are coordination and hydrogen bonds, no queries.
      if ((type >= 5 && type <= 8) || keyword("TOPO")) found.add("a query");
      if (keyword("CFG")) found.add("stereochemistry");
      if (keyword("RXCTR")) found.add("a reaction");
    }
  }
}

/** SMILES: its bracket atoms, and the bond marks outside them. */
function readSmiles(text: string, found: Set<Found>): void {
  if (text.includes(">")) found.add("a reaction");
  for (const [, atom = ""] of text.matchAll(/\[([^\]]*)\]/g)) {
    if (/^\d/.test(atom) || /^(D|T)(?![a-z])/.test(atom)) found.add("an isotope");
    if (/[+-](?!0(?!\d))/.test(atom)) found.add("a charge");
    if (atom.includes("@")) found.add("stereochemistry");
    if (/^\d*(\*|R(?![a-z]))/.test(atom)) found.add("an R-group");
    if (/[,;!&]/.test(atom)) found.add("a query");
    if (/:\d+$/.test(atom)) found.add("a reaction");
  }
  const outside = text.replace(/\[[^\]]*\]/g, "");
  if (/[\\/@]/.test(outside)) found.add("stereochemistry");
  if (outside.includes("*")) found.add("an R-group");
  if (/[~?]/.test(outside)) found.add("a query");
}
