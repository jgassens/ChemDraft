import { ChemDraftSyntheticStylePreset, applyPatch, atomicNumberForElementSymbol, createEmptyDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { abbreviationForLabel, type AbbreviationDefinition } from "@chemdraft/template-library";
import { exportDocumentToCdxml, openChemDraftPayload } from "./index";

/**
 * What ChemDraft's own writer stores for a group label, so that chem-core can tell a structure that is certainly
 * ChemDraft's own empty output (it states nothing the label does not) from one that may hold chemistry. chem-core must
 * not import this package, so the app hands `isOwnEmptyGroupStructure` to chem-core's edit-time cleanup
 * (`deletedPartRecords.ts`, `isOwnEmptyStructure`).
 *
 * The forms are not written down here. They are what the writer produces now: a canonical molecule for the label goes
 * out through the CDXML export and comes back through the CDXML import, and what the import stores for it (a group's
 * `expandedStructure`, and the whole record it keeps for each node) is the form. So a change to the writer changes the
 * forms with it, and a structure an older writer made no longer counts as ChemDraft's own: it is warned about, which
 * costs a sentence, where a structure taken for empty and not would lose chemistry without a word.
 *
 * Which forms there are for a label:
 * - the record ChemDraft writes for a typed label ("OMe", "CONH"), which holds the text and no structure;
 * - for a label of the abbreviation table, the records it writes for the group opened into its atoms (the group's, and one
 *   for each atom of it), and the molfile the import stores for those atoms, at the table's own coordinates;
 * - for a label that is an element, the record of an atom inside a group.
 * A label with no entry in the table has no group structure of its own: only the typed record is its own.
 *
 * A molfile is compared whole, after line ends are made LF: a coordinate written in another form, a property, a line
 * more or less is not the writer's.
 *
 * A CDXML record is compared whole, by deep equality with the writer's: every field of the record, every attribute, run
 * of text and child of its node, in order, and the same values; the only change made to what is stored is that CRLF and
 * a bare CR in text read as LF. A field, attribute, child, text, a coordinate relation or a depth that the writer's record
 * lacks or has otherwise makes it not the writer's. Exactly these values vary from one place of the writer's output to
 * another, and no other:
 * - the ids of the node, its bonds and its body (`id`, `B`, `E`): the writer numbers every id of a document in one count, so
 *   they depend on what else the document holds, not on the group's own atoms. They are accepted only as one consistent
 *   renaming of the writer's ids (the same stored id for the same writer id, in both directions, whole numbers only), which
 *   states nothing;
 * - the positions of the nodes (`p`): the group's place on the page. They are accepted only as the writer's positions all
 *   moved by one and the same amount, so the group's layout is the table's own;
 * - the record's `atomIds` (the ids of the group's own atoms: the same count and each different), its `superatomIndex`
 *   (the group's place in the molecule's list, a whole number), and the `x` and `y` of its `nativeState` (the atom's own
 *   place, numbers).
 * Anything else, including a position or id the writer does not write at all (`xyz`, `BoundingBox`, `color`, `Z`), is a
 * difference.
 */

/** The format a record of a group's source is offered under (`isOwnEmptyGroupStructure`). */
export const CDXML_SOURCE_FORMAT = "cdxml-source";

export interface OwnGroupStructures {
  /** The molfile (V3000) the import stores for the group, with LF line ends; none for a label the table lacks. */
  molfile?: string;
  /** The records the import keeps for the label's writer output, whole (`recordsMatch`). */
  records: readonly unknown[];
}

const LINE_ENDS = /\r\n|\r/g;
const lf = (text: string) => text.replace(LINE_ENDS, "\n");

/** Attributes of a node that name it or a bond by id. */
const ID_ATTRIBUTES = new Set(["id", "B", "E"]);
const MAX_DEPTH = 64;
/** The most one position moves from another to count as the same moved: the writer keeps four decimals. */
const POSITION_TOLERANCE = 0.001;
const NUMBER = /^-?\d+(?:\.\d+)?$/;

const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};
/** The keys of a record that hold a value: a key holding undefined is no field (JSON has none). */
const fieldsOf = (record: Record<string, unknown>) => Object.keys(record).filter(key => record[key] !== undefined).sort();

interface Variation {
  ids: Map<string, string>;
  written: Map<string, string>;
  shift?: [number, number];
}

/** Whether the stored string `stored` is what the writer wrote as `written`, at `path` of the record. */
function sameText(stored: string, written: string, path: readonly string[], variation: Variation): boolean {
  const key = path[path.length - 1], parent = path[path.length - 2];
  if (path[0] === "source" && parent === "attrs" && key !== undefined) {
    if (ID_ATTRIBUTES.has(key)) {
      const have = stored.trim().split(/\s+/), wrote = written.trim().split(/\s+/);
      if (have.length !== wrote.length) return false;
      return have.every((id, index) => {
        const ours = wrote[index]!;
        if (!/^\d+$/.test(id) || !/^\d+$/.test(ours)) return false;
        const known = variation.ids.get(id), back = variation.written.get(ours);
        if (known === undefined && back === undefined) { variation.ids.set(id, ours); variation.written.set(ours, id); return true; }
        return known === ours && back === id;
      });
    }
    if (key === "p") {
      const have = stored.trim().split(/\s+/), wrote = written.trim().split(/\s+/);
      if (have.length !== wrote.length || !have.every(part => NUMBER.test(part)) || !wrote.every(part => NUMBER.test(part))) return false;
      const moved = have.map((part, index) => Number(part) - Number(wrote[index]));
      if (!variation.shift) { variation.shift = moved as [number, number]; return true; }
      return moved.length === variation.shift.length && moved.every((move, index) => Math.abs(move - variation.shift![index]!) <= POSITION_TOLERANCE);
    }
  }
  return lf(stored) === lf(written);
}

function same(stored: unknown, written: unknown, path: readonly string[], variation: Variation): boolean {
  if (path.length > MAX_DEPTH) return false;
  const here = path.join(".");
  if (path.length === 1 && path[0] === "atomIds") {
    return Array.isArray(stored) && Array.isArray(written) && stored.length === written.length
      && stored.every(id => typeof id === "string" && id !== "") && new Set(stored).size === stored.length;
  }
  if (here === "superatomIndex") return typeof stored === "number" && Number.isInteger(stored) && stored >= 0 && typeof written === "number";
  if (here === "nativeState.x" || here === "nativeState.y") return typeof stored === "number" && Number.isFinite(stored) && typeof written === "number";
  if (typeof written === "string") return typeof stored === "string" && sameText(stored, written, path, variation);
  if (Array.isArray(written)) {
    return Array.isArray(stored) && stored.length === written.length && written.every((item, index) => same(stored[index], item, [...path, String(index)], variation));
  }
  if (isPlain(written)) {
    if (!isPlain(stored)) return false;
    const keys = fieldsOf(written);
    const have = fieldsOf(stored);
    return keys.length === have.length && keys.every((key, index) => key === have[index] && same(stored[key], written[key], [...path, key], variation));
  }
  return stored === written;
}

/**
 * Whether `stored`, a record of a group's source as the import keeps it, is the writer's record `written`: equal whole,
 * but for the values that vary from place to place (see the top of this file). Throws on a hostile value; the caller
 * answers no for one.
 */
export function recordsMatch(stored: unknown, written: unknown): boolean {
  return same(stored, written, [], { ids: new Map(), written: new Map() });
}

const ownForms = new Map<string, OwnGroupStructures | undefined>();
/** The most labels asked about that are remembered. */
const MAX_REMEMBERED = 256;

/**
 * What the writer produces now for `label`: its group's molfile and records. Undefined when the writer cannot be run
 * for the label, which then has no form of its own. Never throws.
 */
export function ownGroupStructures(label: string): OwnGroupStructures | undefined {
  if (ownForms.has(label)) return ownForms.get(label);
  let forms: OwnGroupStructures | undefined;
  try {
    forms = writtenForms(label);
  } catch {
    forms = undefined;
  }
  // Bounded, so a caller asking about many labels cannot grow it without end: the one asked about longest ago goes.
  while (ownForms.size >= MAX_REMEMBERED) ownForms.delete(ownForms.keys().next().value!);
  ownForms.set(label, forms);
  return forms;
}

/** The longest label asked about; a group label is a few characters. */
const MAX_LABEL = 64;

/**
 * Whether `structure`, stored for a group labelled `group.label` (a group's `expandedStructure` in its
 * `expandedStructureFormat`, or a whole record of `cdxmlAbbreviations` under `CDXML_SOURCE_FORMAT`), is exactly what
 * ChemDraft's writer produces for that label. `group.within` is the label of the group a record's atom is in, for the
 * record of an atom inside a group. Never throws; a label, structure or format it does not know is not the writer's, and
 * is refused before the writer is run.
 */
export function isOwnEmptyGroupStructure(group: { label: string | undefined; within?: string }, structure: unknown, format: string | undefined): boolean {
  try {
    // Refused before any export or import: only these two formats and shapes are ever the writer's.
    if (format !== "molfile-v3000" && format !== CDXML_SOURCE_FORMAT) return false;
    if (format === "molfile-v3000" ? typeof structure !== "string" : !isPlain(structure)) return false;
    const labels = [group.label, group.within].filter((label): label is string => label !== undefined);
    if (typeof group.label !== "string" || group.label.trim() === "" || labels.some(label => typeof label !== "string" || label.length > MAX_LABEL)) return false;
    const forms = ownGroupStructures(group.label);
    if (!forms) return false;
    if (format === "molfile-v3000") return forms.molfile !== undefined && lf(structure as string) === forms.molfile;
    const within = group.within === undefined || group.within === group.label ? undefined : ownGroupStructures(group.within);
    return [...forms.records, ...(within?.records ?? [])].some(written => recordsMatch(structure, written));
  } catch {
    return false;
  }
}

// ── Running the writer ──────────────────────────────────────────────────────

const OBJECT_ID = "own_group";

/** The group's atoms as the table lays them out: the attachment atom at the origin, y up in bond lengths. */
function bodyOf(definition: AbbreviationDefinition, length: number): { atoms: MoleculeAtom[]; bonds: MoleculeBond[]; ids: string[] } {
  const ids = definition.atoms.map((_, index) => `body_${index + 1}`);
  const atoms = definition.atoms.map((part, index): MoleculeAtom => ({ id: ids[index]!, element: part.element,
    x: OFFSET + part.x * length, y: OFFSET - part.y * length, formalCharge: part.charge ?? 0 }));
  const bonds = definition.bonds.map(([from, to, order], index): MoleculeBond => ({ id: `body_bond_${index + 1}`,
    fromAtomId: ids[from]!, toAtomId: ids[to]!, order: order === 1 ? "single" : order === 2 ? "double" : "triple" }));
  return { atoms, bonds, ids };
}

/** Keeps every coordinate on the page. */
const OFFSET = 200;

const molecule = (atoms: MoleculeAtom[], bonds: MoleculeBond[], superatoms: MoleculeObject["superatoms"] = []): MoleculeObject => ({
  id: OBJECT_ID, type: "molecule", x: 0, y: 0, width: 400, height: 400, rotation: 0, style: {}, structure: "", structureFormat: "unknown",
  atoms, bonds, superatoms, rGroups: [], compatibility: { warnings: [], unknown: {} }
});

/** The molecule through the CDXML export and import, as ChemDraft itself writes and reads it. */
function roundTrip(object: MoleculeObject): MoleculeObject {
  const empty = createEmptyDocument();
  const document = applyPatch(empty, { op: "addObject", pageId: empty.pages[0]!.id, object });
  const written = exportDocumentToCdxml(document, { embedNativePayload: false }).contents;
  const read = openChemDraftPayload(written).document;
  const back = read?.pages[0]?.objects.find((item): item is MoleculeObject => item.type === "molecule");
  if (!back) throw new Error("the written group did not read back");
  return back;
}

/**
 * The molecules the writer's output for `label` reads back as: the typed label; for a label of the table the opened group; and
 * for a label that is an element ("C", "O") the plain node the writer keeps for an atom inside a group.
 */
export function writtenGroupMolecules(label: string): { typed: MoleculeObject; opened?: MoleculeObject; plain?: MoleculeObject } {
  const length = ChemDraftSyntheticStylePreset.drawing.bondLengthPx;
  const neighbour: MoleculeAtom = { id: "neighbour", element: "C", x: OFFSET - length, y: OFFSET, formalCharge: 0 };
  const join = (id: string): MoleculeBond => ({ id: "join", fromAtomId: "neighbour", toAtomId: id, order: "single" });
  // The typed label: one atom that is the text, bonded to a carbon.
  const typed = roundTrip(molecule([neighbour, { id: "typed", element: label, x: OFFSET, y: OFFSET, formalCharge: 0, labelLiteral: true }],
    [{ id: "typed_bond", fromAtomId: "neighbour", toAtomId: "typed", order: "single" }]));
  // The table is asked by the label's own spelling (its label or an alias, case-sensitive); what a label means is not read here.
  const definition = abbreviationForLabel(label);
  if (definition === undefined && atomicNumberForElementSymbol(label) !== undefined) {
    // An atom inside a group, which the import keeps a node of beside the group's.
    const plain = roundTrip(molecule([neighbour, { id: "inner", element: label, x: OFFSET, y: OFFSET, formalCharge: 0 }], [join("inner")],
      [{ label: "Grp", atomIds: ["inner"], attachmentPoints: [{ kind: "atom", objectId: OBJECT_ID, atomId: "inner" }], warnings: [] }]));
    return { typed, plain };
  }
  if (definition === undefined) return { typed };
  // The group opened into the atoms of its definition.
  const body = bodyOf(definition, length);
  const opened = roundTrip(molecule([neighbour, ...body.atoms], [...body.bonds, join(body.ids[0]!)],
    [{ label, atomIds: body.ids, attachmentPoints: [{ kind: "atom", objectId: OBJECT_ID, atomId: body.ids[0]! }], warnings: [] }]));
  return { typed, opened };
}

/** The records of `molecule` the import kept, whole. */
function recordsOf(molecule: MoleculeObject | undefined): unknown[] {
  const records = molecule?.compatibility?.unknown.cdxmlAbbreviations;
  return Array.isArray(records) ? [...records] : [];
}

function writtenForms(label: string): OwnGroupStructures {
  const { typed, opened, plain } = writtenGroupMolecules(label);
  // The typed label's record; the opened group's records (its own, and the one of each atom in it); an element's atom in a group.
  const records = [...recordsOf(typed), ...recordsOf(opened), ...recordsOf(plain).filter(record => (record as { expanded?: unknown })?.expanded === false)];
  const group = opened?.superatoms[0];
  return {
    ...(group?.expandedStructureFormat === "molfile-v3000" && group.expandedStructure ? { molfile: lf(group.expandedStructure) } : {}),
    records
  };
}
