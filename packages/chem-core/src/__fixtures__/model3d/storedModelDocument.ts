import { createEmptyDocument } from "../../document";
import { buildModel3dRecord, withModel3d, type Model3dAtom, type Model3dBond, type Model3dRecordV1 } from "../../model3d";
import type { ChemDraftDocument, MoleculeObject } from "../../schemas";

// A wedged stereocenter with a drawn trans double bond and a methoxy label:
// a small molecule every surface (app, CLI, MCP, released readers) can read, holding a 3D model.

export const storedModelMolecule: MoleculeObject = {
  id: "mol", type: "molecule", x: 70, y: 60, width: 140, height: 60, rotation: 0, style: {},
  structureFormat: "molfile-v2000", structure: "",
  atoms: [
    { id: "c1", element: "C", x: 100, y: 100, formalCharge: 0 },
    { id: "f", element: "F", x: 100, y: 70, formalCharge: 0 },
    { id: "cl", element: "Cl", x: 74, y: 115, formalCharge: 0 },
    { id: "c2", element: "C", x: 126, y: 115, formalCharge: 0 },
    { id: "c3", element: "C", x: 152, y: 100, formalCharge: 0 },
    { id: "c4", element: "C", x: 178, y: 115, formalCharge: 0 },
    { id: "o", element: "OMe", x: 204, y: 100, formalCharge: 0 }
  ],
  bonds: [
    { id: "b1", fromAtomId: "c1", toAtomId: "f", order: "single", display: { bondStyle: "wedge" } },
    { id: "b2", fromAtomId: "c1", toAtomId: "cl", order: "single" },
    { id: "b3", fromAtomId: "c1", toAtomId: "c2", order: "single" },
    { id: "b4", fromAtomId: "c2", toAtomId: "c3", order: "double" },
    { id: "b5", fromAtomId: "c3", toAtomId: "c4", order: "single" },
    { id: "b6", fromAtomId: "c4", toAtomId: "o", order: "single" }
  ],
  superatoms: [], rGroups: []
};

const modelAtoms: Model3dAtom[] = [
  { element: "C", id: "c1" }, { element: "F", id: "f" }, { element: "Cl", id: "cl" }, { element: "C", id: "c2" },
  { element: "C", id: "c3" }, { element: "C", id: "c4" }, { element: "O", id: "o" }, { element: "C", parent: 6 },
  { element: "H", parent: 0 }, { element: "H", parent: 7 }, { element: "H", parent: 7 }, { element: "H", parent: 7 }
];
const modelBonds: Model3dBond[] = [[0, 1, "single"], [0, 2, "single"], [0, 3, "single"], [3, 4, "double"], [4, 5, "single"],
  [5, 6, "single"], [6, 7, "single"], [0, 8, "single"], [7, 9, "single"], [7, 10, "single"], [7, 11, "single"]];

export function storedModelFor(molecule: MoleculeObject = storedModelMolecule): Model3dRecordV1 {
  return buildModel3dRecord({
    molecule, atoms: modelAtoms, bonds: modelBonds,
    coords3d: modelAtoms.flatMap((_, i) => [Math.cos(i) * 1.5, Math.sin(i) * 1.5, (i % 3) * 0.41234567]),
    view: { rotation: { w: 0.9, x: 0.1, y: 0.4, z: 0 }, unitsPerAngstrom: 20, offset: { x: 0, y: 90 } },
    show: "both", settings: { style: "stick", look: "flat" },
    engine: { name: "test", version: "0", forceField: "MMFF94" }, updatedAt: "2026-12-25T08:00:00.000Z"
  });
}

/** The same document without and with the model. */
export function storedModelDocuments(): { plain: ChemDraftDocument; withModel: ChemDraftDocument; model: Model3dRecordV1 } {
  const plain = createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "page_1" });
  plain.pages[0]!.objects.push(storedModelMolecule);
  const model = storedModelFor();
  const withModel = { ...plain, pages: [{ ...plain.pages[0]!, objects: [withModel3d(storedModelMolecule, model)] }] };
  return { plain, withModel, model };
}
