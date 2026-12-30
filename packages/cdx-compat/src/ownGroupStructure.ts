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
 * `expandedStructure`, and the source node it keeps for the node) is the form. So a change to the writer changes the
 * forms with it, and a structure an older writer made no longer counts as ChemDraft's own: it is warned about, which
 * costs a sentence, where a structure taken for empty and not would lose chemistry without a word.
 *
 * Which forms there are for a label:
 * - the node ChemDraft writes for a typed label ("OMe", "CONH"), which holds the text and no structure;
 * - for a label of the abbreviation table, the node it writes for the group opened into its atoms, and the molfile the
 *   import stores for those atoms, at the table's own coordinates.
 * A label with no entry in the table has no group structure of its own: only the typed node is its own.
 *
 * A molfile is compared whole, after line ends are made LF: a coordinate written in another form, a property, a line
 * more or less is not the writer's. A source node is compared whole too, after the ids it names its parts by are
 * numbered in order of appearance and what only places it (`p`, `xyz`, `BoundingBox`, `color`, `Z`) and the file's
 * indentation are set aside: those say where the node was drawn, not what it holds.
 */

/** The format name a source node is offered under (`isOwnEmptyGroupStructure`). */
export const CDXML_SOURCE_FORMAT = "cdxml-source";

export interface OwnGroupStructures {
  /** The molfile (V3000) the import stores for the group, with LF line ends; none for a label the table lacks. */
  molfile?: string;
  /** The source nodes the import keeps, normalized (`normalizedSourceNode`). */
  sources: readonly string[];
}

const LINE_ENDS = /\r\n|\r/g;
const lf = (text: string) => text.replace(LINE_ENDS, "\n");

/** Attributes that name a node or bond by id, or list such ids. */
const ID_ATTRIBUTES = new Set(["id", "B", "E", "ConnectionOrder", "BondOrdering", "BondCircularOrdering", "CrossingBonds"]);
/** Attributes that only say where a node was drawn, or how it was coloured and stacked. */
const PLACEMENT_ATTRIBUTES = new Set(["p", "xyz", "BoundingBox", "color", "Z"]);

interface Tree { name?: unknown; attrs?: unknown; kids?: unknown; text?: unknown }

/**
 * A source node as a text that two nodes share exactly when they hold the same: ids numbered by first appearance,
 * placement attributes and the whitespace between elements left out, everything else kept. A value that is no node of
 * the codec's tree gives undefined, so it is never taken for the writer's.
 */
export function normalizedSourceNode(source: unknown): string | undefined {
  const ids = new Map<string, number>();
  const number = (id: string) => {
    if (id === "0") return id;
    if (!ids.has(id)) ids.set(id, ids.size);
    return `#${ids.get(id)}`;
  };
  const visit = (node: unknown, depth: number): unknown[] | undefined => {
    if (depth > 64 || node === null || typeof node !== "object") return undefined;
    const { name, attrs, kids, text } = node as Tree;
    if (typeof name !== "string" || typeof text !== "string" || !Array.isArray(kids) || attrs === null || typeof attrs !== "object") return undefined;
    const attributes: [string, string][] = [];
    for (const key of Object.keys(attrs).sort()) {
      const value = (attrs as Record<string, unknown>)[key];
      if (typeof value !== "string") return undefined;
      if (PLACEMENT_ATTRIBUTES.has(key)) continue;
      attributes.push([key, ID_ATTRIBUTES.has(key) ? value.trim().split(/\s+/).map(number).join(" ") : value]);
    }
    const children: unknown[] = [];
    for (const kid of kids) {
      const child = visit(kid, depth + 1);
      if (!child) return undefined;
      // The file's indentation is only formatting.
      if (child[0] === "#text" && String(child[2]).trim() === "" && (child[3] as unknown[]).length === 0) continue;
      children.push(child);
    }
    // Only a run of text, and the text between elements, holds characters; the rest is the file's indentation.
    return [name, attributes, name === "#text" || name === "s" ? lf(text) : "", children];
  };
  const tree = visit(source, 0);
  return tree ? JSON.stringify(tree) : undefined;
}

const ownForms = new Map<string, OwnGroupStructures | undefined>();

/**
 * What the writer produces now for `label`: its group's molfile and source nodes. Undefined when the writer cannot be run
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
  // Bounded, so a caller asking about many labels cannot grow it without end.
  if (ownForms.size >= 256) ownForms.clear();
  ownForms.set(label, forms);
  return forms;
}

/**
 * Whether `structure`, stored for a group labelled `group.label` (a group's `expandedStructure` in its
 * `expandedStructureFormat`, or the `source` node of its record under `CDXML_SOURCE_FORMAT`), is exactly what ChemDraft's
 * writer produces for that label. Never throws; a label, structure or format it does not know is not the writer's.
 */
export function isOwnEmptyGroupStructure(group: { label: string | undefined }, structure: unknown, format: string | undefined): boolean {
  try {
    if (typeof group.label !== "string" || group.label.trim() === "") return false;
    const forms = ownGroupStructures(group.label);
    if (!forms) return false;
    if (format === "molfile-v3000") return typeof structure === "string" && forms.molfile !== undefined && lf(structure) === forms.molfile;
    if (format === CDXML_SOURCE_FORMAT) {
      const normalized = normalizedSourceNode(structure);
      return normalized !== undefined && forms.sources.includes(normalized);
    }
    return false;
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

/** The source nodes of the records of `molecule` that are `expanded` or not. */
function sourcesOf(molecule: MoleculeObject | undefined, expanded: boolean): unknown[] {
  const records = molecule?.compatibility?.unknown.cdxmlAbbreviations;
  return Array.isArray(records) ? (records as { expanded?: unknown; source?: unknown }[]).filter(record => record?.expanded === expanded)
    .map(record => record.source) : [];
}

function writtenForms(label: string): OwnGroupStructures {
  const { typed, opened, plain } = writtenGroupMolecules(label);
  const nodes = [...sourcesOf(typed, false), ...sourcesOf(opened, true), ...sourcesOf(plain, false)];
  const group = opened?.superatoms[0];
  return {
    ...(group?.expandedStructureFormat === "molfile-v3000" && group.expandedStructure ? { molfile: lf(group.expandedStructure) } : {}),
    sources: [...new Set(nodes.flatMap(node => normalizedSourceNode(node) ?? []))]
  };
}
