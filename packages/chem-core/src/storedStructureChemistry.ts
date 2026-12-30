import { isNativeRecord } from "./nativeCompatibilityState";

/**
 * What chemistry a stored structure states that its label alone does not: an isotope, a charge, a radical, stereo, an
 * R-group, a query or a reaction. Read for the warning given when such a structure is retired with the record that held
 * it (deletedPartRecords.ts), so the user learns what was not kept. It is asked for only by a caller that collects the
 * retired records (an opened file); an edit never reads a structure.
 *
 * Each format is read by its own fields, never by searching its text for a name: a CDXML source node (a tree) by its
 * attribute names and values, a molfile by its atom and bond lines and property lines, a SMILES by one pass over its
 * atoms and bonds. A value that says nothing (`Charge="0"`, `Radical="None"`, an atom map of 0) is no chemistry.
 * Where it cannot tell (a value it does not know, a text in no format it reads, an extension it does not read), it says
 * there may be some: a warning too many costs a glance, one too few loses chemistry without a word. It never throws: a
 * structure that makes the reading fail is one it cannot read.
 */
export function storedStructureChemistry(structure: unknown, format?: string): string | undefined {
  return storedStructuresChemistry([[structure, format]]);
}

/**
 * The same, for a record that keeps one structure in more than one form (a CDXML source node and the parser's view of
 * it, of which the writer prefers the second): whatever either states.
 */
export function storedStructuresChemistry(structures: readonly (readonly [structure: unknown, format?: string])[]): string | undefined {
  const found = new Set<Found>();
  for (const [structure, format] of structures) {
    // Stored text is whatever a file holds, and this is asked while the file is opened: a failure here is not the file's.
    try {
      if (typeof structure === "string") readText(structure, format, found);
      else if (structure !== null && typeof structure === "object") readTree(structure, found);
    } catch {
      found.add(UNREADABLE);
    }
  }
  const named = ORDER.filter(kind => found.has(kind));
  return named.length ? named.join(", ") : undefined;
}

const UNREADABLE = "content ChemDraft cannot read";
type Found = "an isotope" | "a charge" | "a radical" | "stereochemistry" | "an R-group" | "a query" | "a reaction"
  | typeof UNREADABLE;
const ORDER: readonly Found[] = ["an isotope", "a charge", "a radical", "stereochemistry", "an R-group", "a query", "a reaction",
  UNREADABLE];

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
/** The other node types of cdx-compat's `cdxTags.ts`, which say nothing: Unspecified, Element, Nickname, Fragment,
 * Formula, ExternalConnectionPoint, Monomer. A node type in none of these three lists is one not known here. */
const PLAIN_NODE_TYPES = new Set(["Unspecified", "0", "Element", "1", "Nickname", "4", "Fragment", "5", "Formula", "6",
  "ExternalConnectionPoint", "12", "Monomer", "14"]);
/** Attributes that state a query whatever their value. */
const QUERY_ATTRIBUTES = ["ElementList", "GenericList", "AltGroupID", "SubstituentsUpTo", "SubstituentsExactly", "LinkCountLow",
  "LinkCountHigh", "FreeSites"];
/** Bond displays that mark stereo (a wedge, a hash, a wavy bond), in both spellings. */
const STEREO_DISPLAYS = new Set(["Hash", "2", "WedgedHashBegin", "3", "WedgedHashEnd", "4", "WedgeBegin", "6", "WedgeEnd", "7", "Wavy", "8",
  "HollowWedgeBegin", "9", "HollowWedgeEnd", "10", "WavyWedgeBegin", "11", "WavyWedgeEnd", "12"]);
/** The other bond displays of cdx-compat's `cdxTags.ts` (`Display`, `Display2`), which say nothing. A display in neither
 * list is one not known here. */
const PLAIN_DISPLAYS = new Set(["Solid", "0", "Dash", "1", "Bold", "5", "Dot", "13", "DashDot", "14", "DottedHydrogen", "19"]);
/**
 * Bond orders CDXML writes for one plain order, compared in lower case (the reader does: `aromatic` is a known order, read
 * as ChemDraft's aromatic bond, and says nothing a query would); any other (a list such as "1 2", or a value unknown
 * here) is a query.
 */
const PLAIN_ORDERS = new Set(["1", "2", "3", "4", "5", "6", "0.5", "1.5", "2.5", "3.5", "4.5", "5.5", "aromatic", "dative", "ionic", "hydrogen",
  "threecenter"]);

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

  add(UNREADABLE, (nodeType !== "" && ![PLAIN_NODE_TYPES, QUERY_NODE_TYPES, R_GROUP_NODE_TYPES].some(known => known.has(nodeType)))
    || display.some(value => value !== undefined && !PLAIN_DISPLAYS.has(value) && !STEREO_DISPLAYS.has(value)));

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
    || (read("Order") !== undefined && !PLAIN_ORDERS.has(read("Order")!.toLowerCase()))
    || Object.keys(attributes).some(name => name.startsWith("Restrict")));
  add("a reaction", states("RxnChange", "no", "0") || states("RxnStereo", "Unspecified", "0")
    || states("RxnParticipation", "Unspecified", "0"));
}

// ── Text: molfile or SMILES ─────────────────────────────────────────────────

function readText(text: string, format: string | undefined, found: Set<Found>): void {
  const trimmed = text.trim();
  if (trimmed === "") return;
  if (format === "smiles") return readSmiles(trimmed, found);
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.some(line => line.startsWith("M  V30 ")) || /V3000\s*$/m.test(text)) return readV3000(lines, found);
  if (/V2000\s*$/m.test(text)) return readV2000(lines, found);
  if ((format === undefined || format === "unknown") && !/\s/.test(trimmed)) return readSmiles(trimmed, found);
  found.add(UNREADABLE);
}

/** Molfile V2000: the atom and bond blocks by their columns, then the property lines. */
function readV2000(lines: readonly string[], found: Set<Found>): void {
  const counts = lines.findIndex(line => /V2000\s*$/.test(line));
  const header = lines[counts] ?? "";
  const digits = (text: string) => /^\d+$/.test(text.trim());
  // Without both counts the blocks cannot be told apart.
  if (!digits(header.slice(0, 3)) || !digits(header.slice(3, 6))) { found.add(UNREADABLE); return; }
  const atomCount = Number(header.slice(0, 3)), bondCount = Number(header.slice(3, 6));
  const atomLines = lines.slice(counts + 1, counts + 1 + atomCount);
  const bondLines = lines.slice(counts + 1 + atomCount, counts + 1 + atomCount + bondCount);
  const propertyLines = lines.slice(counts + 1 + atomCount + bondCount);
  // A block shorter than its count or no end line (the text is cut off), or a line of numbers after the bonds (the block
  // is longer than its count, and the line would not be read).
  if (atomLines.length < atomCount || bondLines.length < bondCount || !propertyLines.some(line => /^M {2}END\s*$/.test(line))
    || propertyLines.some(line => /^\s*\d+\s+\d/.test(line))) {
    found.add(UNREADABLE);
  }
  /** A fixed-width integer field; blank is 0, and one that is no number may be anything. */
  const field = (line: string, from: number, to: number) => {
    const text = line.slice(from, to).trim();
    if (text === "") return 0;
    const value = Number(text);
    if (Number.isFinite(value)) return value;
    found.add(UNREADABLE);
    return 0;
  };
  for (const line of atomLines) {
    // x, y and z take ten columns each, a space, the symbol three, then the mass difference, the charge code and the
    // stereo parity.
    const symbol = line.slice(31, 34).trim();
    const placed = [0, 10, 20].every(from => {
      const coordinate = line.slice(from, from + 10).trim();
      return coordinate !== "" && Number.isFinite(Number(coordinate));
    });
    if (!placed || symbol === "") found.add(UNREADABLE);
    if (symbol === "D" || symbol === "T" || field(line, 34, 36)) found.add("an isotope");
    const charge = field(line, 36, 39);
    // Charge codes 1 to 3 and 5 to 7 are +3 to -3; 4 is a doublet radical.
    if (charge === 4) found.add("a radical");
    else if (charge) found.add("a charge");
    if (field(line, 39, 42)) found.add("stereochemistry");
    if (symbol === "R#") found.add("an R-group");
    if (["L", "A", "Q", "*"].includes(symbol)) found.add("a query");
    // Columns 61 to 63 hold the atom-to-atom mapping number (0 is none), 64 to 66 the inversion or retention flag, and
    // 67 to 69 the exact change flag: each states what a reaction does with the atom.
    if (field(line, 60, 63) || field(line, 63, 66) || field(line, 66, 69)) found.add("a reaction");
  }
  for (const line of bondLines) {
    // First atom, second atom, type, stereo, unused, topology, reacting center: three columns each.
    const type = field(line, 6, 9);
    if (![0, 3, 6].every(from => digits(line.slice(from, from + 3))) || type < 1 || type > 10) found.add(UNREADABLE);
    if (field(line, 9, 12)) found.add("stereochemistry");
    if (type >= 5 && type <= 8) found.add("a query");
    if (field(line, 15, 18)) found.add("a query");
    if (field(line, 18, 21)) found.add("a reaction");
  }
  for (const line of propertyLines) {
    const property = /^M {2}([A-Z0-9]{3})(.*)$/.exec(line);
    if (!property) continue;
    const [, name, rest] = property as unknown as [string, string, string];
    // "M  CHG  2   1   1   3  -1": a count, then pairs of an atom and its value.
    const anyValue = () => rest.trim().split(/\s+/).slice(1).some((value, index) => index % 2 === 1 && Number(value) !== 0);
    if (["ISO", "CHG", "RAD", "SUB", "UNS", "RBC"].includes(name)) {
      const [count, ...pairs] = rest.trim().split(/\s+/);
      if (pairs.length !== 2 * Number(count) || !pairs.every(value => /^-?\d+$/.test(value))) found.add(UNREADABLE);
    }
    if (name === "ISO" && anyValue()) found.add("an isotope");
    if (name === "CHG" && anyValue()) found.add("a charge");
    if (name === "RAD" && anyValue()) found.add("a radical");
    if (name === "RGP" || name === "APO" || name === "LOG") found.add("an R-group");
    if (name === "ALS" || ((name === "SUB" || name === "UNS" || name === "RBC") && anyValue())) found.add("a query");
  }
}

/** The atom and bond keywords read below (`VAL`, a valence, says nothing). Any other may state anything. */
const V3000_ATOM_KEYS: ReadonlySet<string> = new Set(["CHG", "RAD", "CFG", "MASS", "VAL", "HCOUNT", "INVRET", "EXACHG", "SUBST",
  "UNSAT", "RBCNT", "ATTCHPT", "RGROUPS"]);
const V3000_BOND_KEYS: ReadonlySet<string> = new Set(["CFG", "TOPO", "RXCTR"]);

/** Whether what follows the fields of an atom or bond line is all `KEY=value` with keys that are read. A value is a word,
 * a list in parentheses or a quoted text. */
function onlyKnownKeys(rest: string, known: ReadonlySet<string>): boolean {
  const property = /\s+([A-Za-z0-9_]+)=(?:\([^()]*\)|"(?:[^"]|"")*"|[^\s()"]+)(?=\s|$)/y;
  const end = rest.trimEnd().length;
  while (property.lastIndex < end) {
    const key = property.exec(rest)?.[1];
    if (key === undefined || !known.has(key)) return false;
  }
  return true;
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
  // The blocks that are open, the innermost last; and for the connection table being read, the counts it states and the
  // atom and bond lines it has. A text that does not close what it opens, or has fewer or more lines than it says, is
  // not all read.
  const open: string[] = [];
  let tables = 0, atoms = 0, bonds = 0, counts: [number, number] | undefined;
  for (const line of joined) {
    const edge = /^(BEGIN|END) (\w+)/.exec(line);
    if (edge) {
      const [, side, name] = edge as unknown as [string, string, string];
      if (side === "BEGIN") {
        if (name === "RGROUP") found.add("an R-group");
        if (name === "CTAB") { atoms = 0; bonds = 0; counts = undefined; }
        open.push(name);
        continue;
      }
      if (open.pop() !== name) found.add(UNREADABLE);
      if (name === "CTAB") {
        tables += 1;
        if (counts ? counts[0] !== atoms || counts[1] !== bonds : atoms === 0) found.add(UNREADABLE);
      }
      continue;
    }
    if (/^MDLV30\/STE/.test(line)) found.add("stereochemistry");
    const block = open[open.length - 1];
    if (block === "CTAB" && /^COUNTS\b/.test(line)) {
      const stated = /^COUNTS\s+(\d+)\s+(\d+)/.exec(line);
      if (stated) counts = [Number(stated[1]), Number(stated[2])];
      else found.add(UNREADABLE);
    }
    if (block !== "ATOM" && block !== "BOND") continue;
    /** A keyword set to something other than 0. */
    const keyword = (key: string) => new RegExp(`(?:^|\\s)${key}=(?!0(?:\\s|$))`).test(line);
    if (block === "ATOM") {
      atoms += 1;
      // index, type (an element, a list in brackets, or NOT and a list), x, y, z, atom-to-atom mapping number.
      const atom = /^\d+\s+(NOT\s*\[[^\]]*\]|\[[^\]]*\]|\S+)\s+\S+\s+\S+\s+\S+\s+(\d+)(?=\s|$)/.exec(line);
      if (!atom || !onlyKnownKeys(line.slice(atom[0].length), V3000_ATOM_KEYS)) found.add(UNREADABLE);
      const type = atom?.[1] ?? "";
      if (type === "D" || type === "T" || keyword("MASS")) found.add("an isotope");
      if (keyword("CHG")) found.add("a charge");
      if (keyword("RAD")) found.add("a radical");
      if (keyword("CFG")) found.add("stereochemistry");
      if (type === "R#" || keyword("RGROUPS") || keyword("ATTCHPT")) found.add("an R-group");
      if (type.includes("[") || ["A", "Q", "*", "L"].includes(type) || ["HCOUNT", "SUBST", "UNSAT", "RBCNT"].some(keyword)) found.add("a query");
      if (Number(atom?.[2]) || keyword("INVRET") || keyword("EXACHG")) found.add("a reaction");
    } else {
      bonds += 1;
      // index, type, first atom, second atom.
      const bond = /^\d+\s+(\d+)\s+\d+\s+\d+(?=\s|$)/.exec(line);
      const type = Number(bond?.[1]);
      if (!bond || type < 1 || type > 10 || !onlyKnownKeys(line.slice(bond[0].length), V3000_BOND_KEYS)) found.add(UNREADABLE);
      // 9 and 10 are coordination and hydrogen bonds, no queries.
      if ((type >= 5 && type <= 8) || keyword("TOPO")) found.add("a query");
      if (keyword("CFG")) found.add("stereochemistry");
      if (keyword("RXCTR")) found.add("a reaction");
    }
  }
  if (pending || open.length || !tables || !lines.some(line => /^M {2}END\s*$/.test(line))) found.add(UNREADABLE);
}

/**
 * The lowest normal valence of the elements whose bracket atoms are judged for a radical: a bracket atom of one, without
 * a charge, that states fewer hydrogens and bonds together than this has an unpaired electron. Any other element, any
 * charged or aromatic atom and any query is not judged (this is a warning, not a second valence engine).
 */
const NORMAL_VALENCE: Readonly<Record<string, number>> = { H: 1, B: 3, C: 4, N: 3, O: 2, P: 3, S: 2, F: 1, Cl: 1, Br: 1, I: 1 };

/** Whether a character is an ASCII letter or digit, by its code. */
const isDigit = (code: number) => code >= 48 && code <= 57;
const isUpper = (code: number) => code >= 65 && code <= 90;
const isLower = (code: number) => code >= 97 && code <= 122;

/**
 * SMILES in one pass over the characters, each read once and none twice (no pattern is searched for, so a text of
 * 50,000 "[" costs 50,000 steps): its atoms as they come, the bonds between them (branches and ring closures
 * included) and the marks it carries. What follows the first white space is a name, unless it opens a CXSMILES
 * extension ("|…|"), which holds atom labels, radicals, coordinates and stereo groups that are not read here.
 */
function readSmiles(text: string, found: Set<Found>): void {
  let end = 0;
  while (end < text.length && !isSpace(text.charCodeAt(end))) end += 1;
  let rest = end;
  while (rest < text.length && isSpace(text.charCodeAt(rest))) rest += 1;
  if (text.charCodeAt(rest) === 124) found.add(UNREADABLE);

  // Per atom: the bonds it has so far (a double bond counts 2), and for a bracket atom to judge, how many bonds it needs.
  const bonded: number[] = [], needed: number[] = [];
  const rings = new Map<string, { atom: number; order: number }>();
  const branches: number[] = [];
  let previous = -1, order = 0;
  /** A bond mark has been read, and the atom or ring closure it leads to has not. */
  const bondAwaits = () => { if (order) found.add(UNREADABLE); };
  const bond = (from: number, to: number, bondOrder: number) => { bonded[from]! += bondOrder; bonded[to]! += bondOrder; };
  const atom = (need: number) => {
    const index = bonded.length;
    bonded.push(0);
    needed.push(need);
    // A bond mark with no atom before it joins nothing.
    if (previous >= 0) bond(previous, index, order || 1); else bondAwaits();
    previous = index;
    order = 0;
  };
  const ring = (id: string) => {
    const opened = rings.get(id);
    if (previous < 0) found.add(UNREADABLE);
    else if (opened) { rings.delete(id); bond(opened.atom, previous, order || opened.order || 1); }
    else rings.set(id, { atom: previous, order });
    order = 0;
  };

  for (let index = 0; index < end; index += 1) {
    const char = text[index]!, code = text.charCodeAt(index);
    if (char === "[") {
      const close = text.indexOf("]", index + 1);
      if (close < 0 || close >= end) { found.add(UNREADABLE); break; }
      atom(readBracketAtom(text, index + 1, close, found));
      index = close;
    } else if (isUpper(code)) {
      // The organic subset: B, C, N, O, P, S, F, Cl, Br, I.
      const two = char === "C" ? text[index + 1] === "l" : char === "B" ? text[index + 1] === "r" : false;
      if (!"BCNOPSFI".includes(char)) found.add(UNREADABLE);
      atom(0);
      if (two) index += 1;
    } else if (isLower(code)) {
      if (!"bcnops".includes(char)) found.add(UNREADABLE);
      atom(0);
    } else if (isDigit(code)) ring(char);
    else if (char === "%") {
      // %nn or %(nnn)
      if (text[index + 1] === "(") {
        const close = text.indexOf(")", index + 2);
        if (close < 0 || close >= end) { found.add(UNREADABLE); break; }
        ring(text.slice(index + 2, close));
        index = close;
      } else {
        if (index + 2 >= end || !isDigit(text.charCodeAt(index + 1)) || !isDigit(text.charCodeAt(index + 2))) { found.add(UNREADABLE); break; }
        ring(text.slice(index + 1, index + 3));
        index += 2;
      }
    } else if (char === "(") { bondAwaits(); branches.push(previous); }
    else if (char === ")") {
      bondAwaits();
      if (branches.length) previous = branches.pop()!; else found.add(UNREADABLE);
      order = 0;
    } else if (char === ".") { bondAwaits(); previous = -1; order = 0; }
    else if (char === ">") { bondAwaits(); found.add("a reaction"); previous = -1; order = 0; }
    else if (char === "*") { found.add("an R-group"); atom(0); }
    else if (char === "=") order = 2;
    else if (char === "#") order = 3;
    else if (char === "$") order = 4;
    else if (char === "-" || char === ":") order = 1;
    else if (char === "/" || char === "\\" || char === "@") { found.add("stereochemistry"); order = 1; }
    else if (char === "~" || char === "?") { found.add("a query"); order = 1; }
    else found.add(UNREADABLE);
  }
  // A bond or a branch still waiting at the end, or a ring never closed.
  bondAwaits();
  if (branches.length || rings.size) found.add(UNREADABLE);
  if (needed.some((need, index) => need > bonded[index]!)) found.add("a radical");
}

const isSpace = (code: number) => code === 32 || (code >= 9 && code <= 13);

/**
 * One bracket atom, `text[from, to)`: isotope, symbol, chirality, hydrogens, charge, atom class. Adds what it states and
 * returns how many bonds it would need to have no unpaired electron, or 0 when it is not judged (see `NORMAL_VALENCE`).
 */
function readBracketAtom(text: string, from: number, to: number, found: Set<Found>): number {
  let at = from;
  const code = (index: number) => index < to ? text.charCodeAt(index) : 0;
  const number = () => {
    const start = at;
    while (isDigit(code(at))) at += 1;
    return at > start ? Number(text.slice(start, at)) : undefined;
  };
  let query = false;
  for (let index = from; index < to; index += 1) if (",;!&".includes(text[index]!)) query = true;
  if (query) found.add("a query");

  if ((number() ?? 0) !== 0) found.add("an isotope");
  let symbol = "", aromatic = false;
  if (text[at] === "*") { symbol = "*"; at += 1; found.add("an R-group"); }
  else if (isUpper(code(at))) {
    symbol = text[at++]!;
    if (isLower(code(at))) symbol += text[at++]!;
  } else if (isLower(code(at))) {
    aromatic = true;
    symbol = text[at++]!;
    if ((symbol === "s" && text[at] === "e") || (symbol === "a" && text[at] === "s")) symbol += text[at++]!;
  } else if (!query) found.add(UNREADABLE);
  if (symbol === "D" || symbol === "T") found.add("an isotope");
  if (symbol === "R") { found.add("an R-group"); number(); }

  while (text[at] === "@" && at < to) {
    found.add("stereochemistry");
    at += 1;
    const kind = text.slice(at, at + 2);
    if (["TH", "AL", "SP", "TB", "OH"].includes(kind)) { at += 2; number(); }
  }
  let hydrogens = 0;
  if (text[at] === "H" && at < to) { at += 1; hydrogens = number() ?? 1; }
  let charge = 0;
  while ((text[at] === "+" || text[at] === "-") && at < to) {
    const sign = text[at] === "+" ? 1 : -1;
    at += 1;
    const digits = number();
    if (digits !== undefined) { charge += sign * digits; continue; }
    charge += sign;
  }
  if (charge !== 0) found.add("a charge");
  if (text[at] === ":" && at < to) {
    at += 1;
    const map = number();
    if (map === undefined) found.add(UNREADABLE);
    else if (map !== 0) found.add("a reaction");
  }
  if (at < to && !query) found.add(UNREADABLE);
  const normal = NORMAL_VALENCE[symbol];
  return !query && !aromatic && charge === 0 && normal !== undefined ? Math.max(normal - hydrogens, 0) : 0;
}
