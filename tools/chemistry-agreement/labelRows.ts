import { applyPatch, createEmptyDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { nativeSingleBondGraphMetadata, refreshNativeSingleBondGraph } from "@chemdraft/document-workflow-core";

/**
 * A stereocentre bearing a label that names a group when typed ("Ac" acetyl, "Pr" propyl, "Ts" tosyl) and an element
 * when it is the atom's element (actinium, praseodymium). What each drawing means is written by hand: its formula, a
 * SMILES of it (RDKit reads only that text, never the drawing) and its centre's R or S.
 */
export interface LabelReadingRow {
  readonly id: string;
  readonly document: ChemDraftDocument;
  readonly molecule: MoleculeObject;
  /** The stereocentre the right-click menu is asked about. */
  readonly centreAtomId: string;
  readonly formula: string;
  readonly smiles: string;
  /** Undefined where the drawing has no stereocentre. */
  readonly descriptor?: "R" | "S";
  /**
   * Hand-written answers where a reader does not state the drawing's own structure, one for each reader; `formula` and
   * `smiles` are then the structure with that label as a placeholder, as Copy As writes it.
   */
  readonly answers?: Readonly<Record<LabelReaderId, string>>;
  /**
   * The same structure drawn so that render-document's own dispatch reaches the render check of a diagnosed drawing: the
   * radical label as unrecognized text, a placeholder that is diagnosed rather than a radical. Production answers a radical
   * label before that check, so the fallback reader is driven through this drawing, never through the radical one.
   */
  readonly diagnosed?: Pick<LabelReadingRow, "molecule" | "document">;
}

/** The readers the label's one reading reaches: Copy As SMILES, and each reader switched onto it. */
export const LABEL_READER_IDS = [
  "Copy As SMILES", "R/S menu", "assistant summary", "get_structure SMILES", "get_structure molfile", "CLI render check",
  "CLI render check fallback"
] as const;
export type LabelReaderId = typeof LABEL_READER_IDS[number];

const atom = (id: string, element: string, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom =>
  ({ id, element, x, y, formalCharge: 0, ...extra });

/**
 * Drawn as a Y: methyl upper left, chlorine upper right, the label below on a wedge toward the reader, its H behind. From
 * the front Cl, the label, CH3 run clockwise: R where Cl outranks the label (acetyl and propyl attach by C, tosyl by S),
 * S where the label outranks Cl.
 */
function wedgedCentre(id: string, label: string, typed: boolean, formula: string, smiles: string, descriptor: "R" | "S"): LabelReadingRow {
  const atoms = [atom("c", "C", 100, 100), atom("m", "C", 65.36, 80), atom("cl", "Cl", 134.64, 80),
    atom("x", label, 100, 140, typed ? { labelLiteral: true } : {})];
  const bonds: MoleculeBond[] = [{ id: "m-c", fromAtomId: "m", toAtomId: "c", order: "single" },
    { id: "c-cl", fromAtomId: "c", toAtomId: "cl", order: "single" },
    { id: "c-x", fromAtomId: "c", toAtomId: "x", order: "single", display: { bondStyle: "wedge" } }];
  return { ...drawing(id, atoms, bonds), centreAtomId: "c", formula, smiles, descriptor };
}

/** The atoms and bonds as one selected molecule of a new document. */
function drawing(id: string, atoms: MoleculeAtom[], bonds: MoleculeBond[]): Pick<LabelReadingRow, "id" | "molecule" | "document"> {
  const base: MoleculeObject = { id: "mol", type: "molecule", x: 100, y: 100, width: 100, height: 60, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds, chemistry: nativeSingleBondGraphMetadata(atoms, bonds) };
  const molecule = refreshNativeSingleBondGraph(base, atoms, bonds) as MoleculeObject;
  const document = applyPatch(createEmptyDocument({ title: id, now: "2026-12-29T00:00:00.000Z" }),
    { op: "addObject", pageId: "page_001", object: molecule });
  return { id, molecule, document: { ...document, selection: { pageId: "page_001", objectIds: [molecule.id] } } };
}

/**
 * A typed Ac bonded to a label that names its hydrogens and carries one radical ("CH2•"). Copy As writes that label's atom
 * as a placeholder, since its stated hydrogen count cannot be kept beside the radical; a reader states the same
 * placeholder structure or declines, and never a carbon radical or closed-shell acetone read past the label.
 */
function radicalLabel(id: string, label: string): LabelReadingRow {
  const atoms = [atom("r", label, 60, 100, { labelLiteral: true, markRadicals: 1 }), atom("x", "Ac", 100, 100, { labelLiteral: true })];
  const bonds: MoleculeBond[] = [{ id: "r-x", fromAtomId: "r", toAtomId: "x", order: "single" }];
  // The placeholder Copy As writes for the radical label, drawn as text that names no element or group ("Foo"): diagnosed.
  const { molecule, document } = drawing(id, [atom("r", "Foo", 60, 100, { labelLiteral: true }), atoms[1]!], bonds);
  return { ...drawing(id, atoms, bonds), centreAtomId: "x", formula: "C2H3*O", smiles: "*C(C)=O", diagnosed: { molecule, document }, answers: {
    "Copy As SMILES": "C2H3*O: *C(C)=O; no centre",
    "R/S menu": "no row",
    "assistant summary": "declined: radical label",
    "get_structure SMILES": "declined: radical label",
    // The assistant's spelling of a placeholder is a numbered R-group.
    "get_structure molfile": "C2H3O[1*]: [1*]C(C)=O; no centre",
    // render-document cannot verify the drawing, so it writes it as "unverified" with the radical warning, whether the label's
    // own hydrogens fit its carbon (CH2) or overfill it (CH3). Its check of a diagnosed drawing (below) never runs for it: it
    // is read from the same structure with the label as diagnosed text.
    "CLI render check": "unverified",
    "CLI render check fallback": "C2H3*O: *C(C)=O; no centre"
  } };
}

export function buildLabelReadingRows(): LabelReadingRow[] {
  return [
    wedgedCentre("typed Ac on a wedged stereocenter", "Ac", true, "C4H7ClO", "C[C@@H](Cl)C(C)=O", "R"),
    wedgedCentre("typed Pr on a wedged stereocenter", "Pr", true, "C5H11Cl", "C[C@@H](Cl)CCC", "R"),
    wedgedCentre("typed Ts on a wedged stereocenter", "Ts", true, "C9H11ClO2S", "C[C@@H](Cl)S(=O)(=O)c1ccc(C)cc1", "R"),
    wedgedCentre("actinium on a wedged stereocenter", "Ac", false, "C2H4AcCl", "C[C@@H](Cl)[Ac]", "S"),
    wedgedCentre("praseodymium on a wedged stereocenter", "Pr", false, "C2H4ClPr", "C[C@@H](Cl)[Pr]", "S"),
    radicalLabel("typed Ac beside a CH2 radical label", "CH2"),
    radicalLabel("typed Ac beside a CH3 radical label", "CH3")
  ];
}
