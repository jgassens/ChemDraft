import { elementSymbols } from "./elements";
import { isNativeRecord } from "./nativeCompatibilityState";

/**
 * Whether the hidden structure of a group may go without a word when an edit deletes atoms it described
 * (deletedPartRecords.ts). The structure goes either way; a verdict that is not `deletable` makes the edit warn.
 *
 * It is an allow-list: a structure is deletable only when it is positively recognized as a form ChemDraft itself writes,
 * read to its last line, attribute and value, and that form holds no chemistry the label alone does not state. Everything
 * else is warned about: an unknown format, anything more or less than the writer emits, chemistry, a structure whose
 * reading fails. A warning too many costs little; one too few loses chemistry without a word. So a form is added here
 * only when a writer of ChemDraft emits it.
 *
 * The forms:
 * - a group's `expandedStructure` with format "molfile-v3000", as the CDXML and CDX import writes it
 *   (`moleculeToMolfileV3000` with no Kekulé orders): elements only, bond types 1 to 4, no properties, no other blocks;
 * - the CDXML source node an import keeps for an opened node (`cdxmlAbbreviations`, `source`), with the elements,
 *   attributes and values in `CDXML_FORM`.
 *
 * It never throws. `found` names what is known to be in a structure that is not recognized as empty, for the warning
 * only: the decision never depends on it.
 */
export type StoredStructureVerdict = { deletable: true } | { deletable: false; found: string | undefined };

const DELETABLE: StoredStructureVerdict = { deletable: true };

/** A group's stored structure and its format. No text at all is nothing to lose. */
export function storedStructureVerdict(structure: unknown, format: unknown): StoredStructureVerdict {
  if (structure === undefined || structure === "") return DELETABLE;
  return verdict(() => format === "molfile-v3000" && typeof structure === "string" && isWrittenV3000(structure),
    () => typeof structure === "string" ? v3000Names(structure) : []);
}

/** The fields of a source record as cdx-compat writes it (`abbreviationRecords`); `source` is the hidden structure. */
const SOURCE_RECORD_FIELDS: ReadonlySet<string> = new Set(["atomIds", "expanded", "depth", "nativeState", "superatomIndex",
  "labelDefaults", "source", "outside", "mirrored"]);

/** A source record of an opened node (`cdxmlAbbreviations`). One with a field that is not written now is not recognized. */
export function storedSourceVerdict(record: Record<string, unknown>): StoredStructureVerdict {
  return verdict(() => Object.keys(record).every(key => SOURCE_RECORD_FIELDS.has(key)) && isWrittenSourceNode(record.source),
    () => cdxmlNames([record.source, record.sourceNode]));
}

/** Stored content is whatever a file holds, and this is asked in the middle of an edit: it must not fail the edit. */
function verdict(recognized: () => boolean, names: () => readonly string[]): StoredStructureVerdict {
  try {
    if (recognized()) return DELETABLE;
    const found = [...new Set(names())];
    return { deletable: false, found: found.length ? found.join(", ") : undefined };
  } catch {
    return { deletable: false, found: undefined };
  }
}

// ── Molfile V3000 ───────────────────────────────────────────────────────────

const ELEMENTS: ReadonlySet<string> = new Set(elementSymbols);

/** A coordinate as the writer writes it (`round4`). */
const COORDINATE = String.raw`-?\d+(?:\.\d+)?`;
/** Index, element, x, y, z of 0, atom map of 0, and no property. */
const ATOM_LINE = new RegExp(`^M {2}V30 (\\d+) ([A-Z][a-z]?) ${COORDINATE} ${COORDINATE} 0 0$`);
/** Index, type (single, double, triple or aromatic), the two atoms, and no property. */
const BOND_LINE = /^M {2}V30 (\d+) [1-4] (\d+) (\d+)$/;

/**
 * Whether `text` is, line for line, what `moleculeToMolfileV3000` writes for a molecule of plain elements and bonds: its
 * header, a counts line with no S-groups or chirality, exactly the atom and bond lines counted, and nothing else.
 */
function isWrittenV3000(text: string): boolean {
  const lines = text.split("\n");
  const counts = /^M {2}V30 COUNTS (\d+) (\d+) 0 0 0$/.exec(lines[5] ?? "");
  if (!counts) return false;
  const atomCount = Number(counts[1]), bondCount = Number(counts[2]);
  // Thirteen lines besides the atoms and bonds, the empty one after the last line end included.
  if (lines.length !== 13 + atomCount + bondCount) return false;
  const bondStart = 9 + atomCount, end = bondStart + bondCount;
  const fixed: [number, string][] = [[0, ""], [1, "  ChemDraft"], [2, ""], [3, "  0  0  0  0  0  0  0  0  0  0999 V3000"],
    [4, "M  V30 BEGIN CTAB"], [6, "M  V30 BEGIN ATOM"], [7 + atomCount, "M  V30 END ATOM"], [8 + atomCount, "M  V30 BEGIN BOND"],
    [end, "M  V30 END BOND"], [end + 1, "M  V30 END CTAB"], [end + 2, "M  END"], [end + 3, ""]];
  return fixed.every(([index, line]) => lines[index] === line)
    && lines.slice(7, 7 + atomCount).every((line, index) => {
      const atom = ATOM_LINE.exec(line);
      return !!atom && Number(atom[1]) === index + 1 && ELEMENTS.has(atom[2]!);
    })
    && lines.slice(bondStart, end).every((line, index) => {
      const bond = BOND_LINE.exec(line);
      if (!bond || Number(bond[1]) !== index + 1) return false;
      const from = Number(bond[2]), to = Number(bond[3]);
      return from >= 1 && from <= atomCount && to >= 1 && to <= atomCount && from !== to;
    });
}

/** What an unrecognized molfile is known to state, by the V3000 keywords, atom symbols and blocks that say it. */
const V3000_STATEMENTS: readonly [RegExp, string][] = [
  [/ MASS=(?!0\b)|^M {2}V30 \d+ [DT] /m, "an isotope"],
  [/ CHG=(?!0\b)/, "a charge"],
  [/ RAD=(?!0\b)/, "a radical"],
  [/ CFG=(?!0\b)|MDLV30\/STE/, "stereochemistry"],
  [/ (?:RGROUPS|ATTCHPT)=|BEGIN RGROUP|^M {2}V30 \d+ (?:R#|\*) /m, "an R-group"],
  [/ (?:HCOUNT|SUBST|UNSAT|RBCNT|TOPO)=(?!0\b)/, "a query"],
  [/ (?:RXCTR|INVRET|EXACHG)=(?!0\b)/, "a reaction"],
  [/ VAL=/, "a stated hydrogen count"]
];

const v3000Names = (text: string): string[] => text.includes("M  V30 ")
  ? V3000_STATEMENTS.flatMap(([pattern, name]) => pattern.test(text) ? [name] : []) : [];

// ── CDXML source node ───────────────────────────────────────────────────────

type Value = (value: string) => boolean;

const matching = (pattern: RegExp): Value => value => pattern.test(value);
const among = (...values: string[]): Value => value => values.includes(value);

const id = matching(/^\d+$/), ids = matching(/^\d+(?: \d+)*$/);
const number = String.raw`-?\d+(?:\.\d+)?`;
const numbers = (count: number) => matching(new RegExp(`^${number}(?: ${number}){${count - 1}}$`));

/** Each element of a source node that ChemDraft writes: what it may hold, and its attributes with their values. None of
 * these states an isotope, a charge, a radical, a hydrogen count, stereo, an R-group, a query or a reaction. */
interface Form { children: readonly string[]; attributes: Readonly<Record<string, Value>> }
const CDXML_FORM: ReadonlyMap<string, Form> = new Map<string, Form>([
  ["n", { children: ["t", "fragment"], attributes: { id, p: numbers(2), color: id, BondOrdering: ids, Charge: among("0"),
    Element: value => /^[1-9]\d*$/.test(value) && Number(value) <= elementSymbols.length,
    NodeType: among("Fragment", "Nickname", "ExternalConnectionPoint") } }],
  ["fragment", { children: ["n", "b"], attributes: { id, BoundingBox: numbers(4), MarginWidth: numbers(1), ConnectionOrder: ids } }],
  ["b", { children: [], attributes: { id, B: id, E: id, color: id, Order: among("1", "2", "3", "1.5"), Display: among("Dash", "Bold"),
    Display2: among("Dash"), DoublePosition: among("Left", "Right", "Center"), BeginAttach: id, EndAttach: id, CrossingBonds: ids,
    Z: matching(/^-?\d+$/) } }],
  ["t", { children: ["s"], attributes: { id, p: numbers(2), BoundingBox: numbers(4), color: id,
    Justification: among("Left", "Center", "Right", "Full", "Auto") } }],
  ["s", { children: [], attributes: { font: id, size: numbers(1), face: id, color: id } }]
]);

/** The fields of an element of the codec's tree. */
const ELEMENT_FIELDS: ReadonlySet<string> = new Set(["name", "attrs", "kids", "text"]);

interface Element { name: string; attrs: Record<string, unknown>; kids: unknown[]; text: string }

const isElement = (node: unknown): node is Element => isNativeRecord(node) && Object.keys(node).every(key => ELEMENT_FIELDS.has(key))
  && typeof node.name === "string" && isNativeRecord(node.attrs) && Array.isArray(node.kids) && typeof node.text === "string";

const isBlank = (text: string) => text.trim() === "";

/** Whether `source` is a node in the codec's tree with nothing in it but `CDXML_FORM`. Without recursion, so a deep tree
 * cannot overflow the stack. */
function isWrittenSourceNode(source: unknown): boolean {
  if (!isElement(source) || source.name !== "n") return false;
  const pending: Element[] = [source];
  while (pending.length) {
    const node = pending.pop()!;
    const form = CDXML_FORM.get(node.name);
    if (!form) return false;
    // Only a run of a label holds text; elsewhere there is only the file's indentation.
    if (node.name !== "s" && !isBlank(node.text)) return false;
    for (const [name, value] of Object.entries(node.attrs)) {
      if (!Object.hasOwn(form.attributes, name) || typeof value !== "string" || !form.attributes[name]!(value)) return false;
    }
    // A connection point that declares an atom says more than where the group is bonded.
    if (node.attrs.NodeType === "ExternalConnectionPoint"
      && (node.kids.length || Object.keys(node.attrs).some(name => !["id", "p", "NodeType"].includes(name)))) return false;
    const children: Element[] = [];
    for (const child of node.kids) {
      if (!isElement(child)) return false;
      if (child.name === "#text") {
        if (!isBlank(child.text) || child.kids.length || Object.keys(child.attrs).length) return false;
      } else if (form.children.includes(child.name)) children.push(child);
      else return false;
    }
    // Each bond joins two different nodes of its own fragment.
    if (node.name === "fragment") {
      const nodes = new Set(children.filter(child => child.name === "n").map(child => child.attrs.id));
      if (children.some(({ name, attrs: { B, E } }) => name === "b"
        && (B === undefined || E === undefined || B === E || !nodes.has(B) || !nodes.has(E)))) return false;
    }
    for (const child of children) pending.push(child);
  }
  return true;
}

/** What an attribute of an unrecognized source node is known to state, unless its value is one that says nothing. */
const CDXML_STATEMENTS: ReadonlyMap<string, readonly [name: string, ...saysNothing: string[]]> = new Map([
  ["Isotope", ["an isotope", "0"]], ["Charge", ["a charge", "0"]], ["Radical", ["a radical", "None", "0"]],
  ["AS", ["stereochemistry", "N", "U"]], ["BS", ["stereochemistry", "N", "U"]],
  ["EnhancedStereoType", ["stereochemistry", "None", "Unspecified"]], ["ElementList", ["a query"]], ["GenericList", ["a query"]],
  ["NumHydrogens", ["a stated hydrogen count"]], ["RxnParticipation", ["a reaction", "Unspecified"]],
  ["RxnStereo", ["a reaction", "Unspecified"]]
]);

/** The names for the warning, from every attribute holder in the trees, whichever shape they are kept in. */
function cdxmlNames(trees: readonly unknown[]): string[] {
  const found: string[] = [];
  const pending = [...trees];
  while (pending.length) {
    const node = pending.pop();
    if (node === null || typeof node !== "object") continue;
    for (const [key, value] of Object.entries(node)) {
      if ((key !== "attrs" && key !== "attributes" && key !== ":@") || !isNativeRecord(value)) {
        pending.push(value);
        continue;
      }
      for (const [name, stated] of Object.entries(value)) {
        const statement = CDXML_STATEMENTS.get(name);
        if (statement && !statement.slice(1).includes(String(stated))) found.push(statement[0]);
        if ((name === "Display" || name === "Display2") && /Wedge|Hash|Wavy/.test(String(stated))) found.push("stereochemistry");
      }
    }
  }
  return found;
}
