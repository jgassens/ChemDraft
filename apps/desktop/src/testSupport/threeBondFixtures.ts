// What the three bond tools' tests share: small molecules built straight from atoms and bonds, and the
// table of what each tool does to each kind of bond. Test support only; nothing here ships.
import { inspectClipboardPayload } from "@chemdraft/clipboard-adapter";
import { applyPatches, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { applyClipboardPastePayload, createPhase4Document, refreshNativeSingleBondGraph, type NativeBondOrderTarget } from "../documentWorkflow";

export const atom = (id: string, element: string, x: number, y: number): MoleculeAtom => ({ id, element, x, y, formalCharge: 0 });
export const bond = (id: string, from: string, to: string, extra: Partial<MoleculeBond> = {}): MoleculeBond =>
  ({ id, fromAtomId: from, toAtomId: to, order: "single", ...extra });
export function molecule(id: string, atoms: MoleculeAtom[], bonds: MoleculeBond[]): MoleculeObject {
  return refreshNativeSingleBondGraph({
    id, type: "molecule", x: 250, y: 250, width: 160, height: 100, rotation: 0, style: {},
    structure: "", structureFormat: "smiles", atoms: [], bonds: [], superatoms: [], rGroups: []
  } as MoleculeObject, atoms, bonds);
}
export function pageOf(objects: MoleculeObject[], selected = objects[0]!.id): ChemDraftDocument {
  const empty = createPhase4Document("Three bond tools");
  const pageId = empty.pages[0]!.id;
  return applyPatches(empty, [
    ...objects.map(object => ({ op: "addObject" as const, pageId, object })),
    { op: "setSelection", pageId, objectIds: [selected] }
  ]);
}
export const molecules = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
export const moleculeIn = (document: ChemDraftDocument, id: string) => molecules(document).find(object => object.id === id)!;
export const targetOf = (objectId: string, edge: MoleculeBond): NativeBondOrderTarget =>
  ({ objectId, kind: "bond", bondId: edge.id, fromAtomId: edge.fromAtomId, toAtomId: edge.toAtomId, distanceToPointer: 0 });

export type Kind = "plain" | "double" | "dashed single" | "arrow" | "old dative" | "hydrogen";
// N and Pt, a metal at one end; the stored direction runs N to Pt except for the old dative bond, which
// was drawn from the metal (the V3000 writer writes N as its donor all the same).
export const kindBond: Record<Kind, Partial<MoleculeBond>> = {
  plain: {},
  double: { order: "double" },
  "dashed single": { display: { bondStyle: "dashed-single" } },
  arrow: { display: { bondStyle: "dashed", dativeArrow: true } },
  "old dative": { display: { bondStyle: "dashed" } },
  hydrogen: { order: "hydrogen" }
};
export function nitrogenPlatinum(kind: Kind): { document: ChemDraftDocument; target: NativeBondOrderTarget } {
  const edge = kind === "old dative"
    ? bond("x", "pt", "n", kindBond[kind])
    : bond("x", "n", "pt", kindBond[kind]);
  const drawn = molecule("m", [atom("n", "N", 300, 300), atom("pt", "Pt", 322, 300)], [edge]);
  return { document: pageOf([drawn]), target: targetOf("m", edge) };
}
export const described = (document: ChemDraftDocument) => {
  const [edge] = moleculeIn(document, "m").bonds;
  return [edge!.order, edge!.display?.bondStyle, edge!.display?.dativeArrow ? "arrow" : undefined, `${edge!.fromAtomId}>${edge!.toAtomId}`]
    .filter(Boolean).join(" ");
};
export const formulaOf = (document: ChemDraftDocument) => moleculeIn(document, "m").chemistry?.formula;


// The bond after, as `order style arrow from>to`; "unchanged" when the tool leaves it as it was.
export const toolTable: Record<"dashed-single" | "dative" | "hydrogen", Record<Kind, { click: string; fromN: string; fromPt: string }>> = {
  "dashed-single": {
    plain: { click: "single dashed-single n>pt", fromN: "single dashed-single n>pt", fromPt: "single dashed-single n>pt" },
    double: { click: "unchanged", fromN: "unchanged", fromPt: "unchanged" },
    "dashed single": { click: "unchanged", fromN: "unchanged", fromPt: "unchanged" },
    arrow: { click: "single dashed-single n>pt", fromN: "single dashed-single n>pt", fromPt: "single dashed-single n>pt" },
    "old dative": { click: "single dashed-single pt>n", fromN: "single dashed-single pt>n", fromPt: "single dashed-single pt>n" },
    hydrogen: { click: "single dashed-single n>pt", fromN: "single dashed-single n>pt", fromPt: "single dashed-single n>pt" }
  },
  // With one metal at an end a new arrow points at it, whichever way the drag goes. An arrow clicked turns
  // round; dragged, it turns round only against its own direction. An old dative bond becomes the arrow
  // its donor N already gave it, and a drag does not turn it.
  dative: {
    plain: { click: "single dashed arrow n>pt", fromN: "single dashed arrow n>pt", fromPt: "single dashed arrow n>pt" },
    double: { click: "unchanged", fromN: "unchanged", fromPt: "unchanged" },
    "dashed single": { click: "single dashed arrow n>pt", fromN: "single dashed arrow n>pt", fromPt: "single dashed arrow n>pt" },
    arrow: { click: "single dashed arrow pt>n", fromN: "unchanged", fromPt: "single dashed arrow pt>n" },
    "old dative": { click: "single dashed arrow n>pt", fromN: "single dashed arrow n>pt", fromPt: "single dashed arrow n>pt" },
    hydrogen: { click: "single dashed arrow n>pt", fromN: "single dashed arrow n>pt", fromPt: "single dashed arrow n>pt" }
  },
  hydrogen: {
    plain: { click: "hydrogen n>pt", fromN: "hydrogen n>pt", fromPt: "hydrogen n>pt" },
    double: { click: "hydrogen n>pt", fromN: "hydrogen n>pt", fromPt: "hydrogen n>pt" },
    "dashed single": { click: "hydrogen n>pt", fromN: "hydrogen n>pt", fromPt: "hydrogen n>pt" },
    arrow: { click: "hydrogen n>pt", fromN: "hydrogen n>pt", fromPt: "hydrogen n>pt" },
    "old dative": { click: "hydrogen pt>n", fromN: "hydrogen pt>n", fromPt: "hydrogen pt>n" },
    hydrogen: { click: "unchanged", fromN: "unchanged", fromPt: "unchanged" }
  }
};

/** Racemic butan-2-ol (the AND1 group on atom 2) and a water, in one V3000 table, as another program copies them. */
export const racemicButanolAndWater = ["", "  test", "", "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB", "M  V30 COUNTS 6 4 0 0 1", "M  V30 BEGIN ATOM",
  "M  V30 1 C 0 0 0 0", "M  V30 2 C 1.3 0.75 0 0", "M  V30 3 C 2.6 0 0 0", "M  V30 4 C 3.9 0.75 0 0", "M  V30 5 O 1.3 2.25 0 0", "M  V30 6 O 3.6 3.2 0 0",
  "M  V30 END ATOM", "M  V30 BEGIN BOND", "M  V30 1 1 1 2", "M  V30 2 1 2 3", "M  V30 3 1 3 4", "M  V30 4 1 2 5 CFG=1", "M  V30 END BOND",
  "M  V30 BEGIN COLLECTION", "M  V30 MDLV30/STERAC1 ATOMS=(1 2)", "M  V30 END COLLECTION", "M  V30 END CTAB", "M  END", ""].join("\n");
/** A page with that text pasted: one molecule object that keeps the text as its source. */
export const pastedRacemicButanolAndWater = () => applyClipboardPastePayload(createPhase4Document("Racemic"), inspectClipboardPayload({
  types: ["chemical/x-mdl-molfile"], textItems: [{ type: "chemical/x-mdl-molfile", text: racemicButanolAndWater }]
}), { x: 300, y: 300 }).document;
