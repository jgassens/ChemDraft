import { isNativeRecord } from "./nativeCompatibilityState";

/**
 * What a group's hidden structure is known to state, for the warning an edit gives when it removes one
 * (deletedPartRecords.ts). Only naming: whether a structure goes without a word is not decided here but by what the
 * caller of the edit hands in (`isOwnEmptyStructure`: only a structure that is exactly what ChemDraft's writer produces
 * for the group's label is silent, and chem-core alone has no such writer). A warning too many costs little; one too few
 * loses chemistry without a word.
 *
 * Both never throw: stored content is whatever a file holds, and this is asked in the middle of an edit.
 */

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

/** What the stored text of a group (`expandedStructure`) states of chemistry that the label does not, as one text; undefined when nothing is known. */
export function storedStructureNames(structure: unknown): string | undefined {
  try {
    return joined(typeof structure === "string" ? v3000Names(structure) : []);
  } catch {
    return undefined;
  }
}

/** What the source node an opened file kept for a group states, as one text; undefined when nothing is known. */
export function storedSourceNames(record: Record<string, unknown>): string | undefined {
  try {
    return joined(cdxmlNames([record.source, record.sourceNode]));
  } catch {
    return undefined;
  }
}

const joined = (names: readonly string[]): string | undefined => names.length ? [...new Set(names)].join(", ") : undefined;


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
