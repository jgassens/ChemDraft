// delete-leaves-charge-mark: which marks a delete removes with its atoms. Owner is the commit's rule
// (`committedElectronMarkAssignments`) read once, on the page as the gesture found it.
import { describe, expect, it } from "vitest";
import {
  applyPatches, createEmptyDocument, DocumentObjectSchema, type ChemDraftDocument, type DocumentObject, type ElectronMarkObject,
  type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { nativeSingleBondGraphMetadata, nativeSingleBondGraphSmiles } from "@chemdraft/document-workflow-core";
import {
  applyNativeMoleculeDeleteTarget, applyNativeMoleculePartDeleteTargets, deleteSelectedDocumentObjects, normalizeCommittedDocument
} from "./documentWorkflow";
import { applyEraserSweep } from "./documentWindow/selection/regionSelection";
import { electronMarkOwnerKeys, removedElectronMarks } from "./electronMarkDeleteScope";

const now = "2026-12-10T00:00:00.000Z";

function molecule(id: string, atoms: readonly MoleculeAtom[], bonds: readonly MoleculeBond[]): MoleculeObject {
  const xs = atoms.map(atom => atom.x), ys = atoms.map(atom => atom.y);
  return {
    id, type: "molecule", x: Math.min(...xs), y: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys),
    rotation: 0, style: {}, structureFormat: "smiles", structure: nativeSingleBondGraphSmiles(atoms, bonds),
    chemistry: nativeSingleBondGraphMetadata(atoms, bonds), atoms: [...atoms], bonds: [...bonds], superatoms: [], rGroups: []
  };
}

function mark(id: string, center: { x: number; y: number }, fields: Partial<ElectronMarkObject> = {}): ElectronMarkObject {
  return {
    id, type: "electron-mark", markKind: "charge", charge: 1, atomAssociation: "explicit",
    anchor: { kind: "point", point: center }, x: center.x - 6, y: center.y - 6, width: 12, height: 12, rotation: 0, style: {}, ...fields
  };
}

function page(objects: readonly DocumentObject[]): ChemDraftDocument {
  const empty = createEmptyDocument({ now });
  const pageId = empty.pages[0]!.id;
  return normalizeCommittedDocument(applyPatches(empty, objects.map(object => ({ op: "addObject", pageId, object }) as const), { now }));
}

const ids = (document: ChemDraftDocument) => document.pages[0]!.objects.map(object => object.id);
const atomOf = (document: ChemDraftDocument, moleculeId: string, atomId: string) =>
  (document.pages[0]!.objects.find(object => object.id === moleculeId) as MoleculeObject).atoms.find(atom => atom.id === atomId)!;

// A chain C(c0)-C(c1)-N+(n) with the + on n, an ethane E beside it, and a free + far away.
const chain = molecule("A", [
  { id: "c0", element: "C", x: 100, y: 200, formalCharge: 0 }, { id: "c1", element: "C", x: 122, y: 200, formalCharge: 0 },
  { id: "n", element: "N", x: 144, y: 200, formalCharge: 1, markCharge: 1 }
], [
  { id: "a01", fromAtomId: "c0", toAtomId: "c1", order: "single" }, { id: "a12", fromAtomId: "c1", toAtomId: "n", order: "single" }
]);
const ethane = molecule("E", [{ id: "e0", element: "C", x: 170, y: 200, formalCharge: 0 }, { id: "e1", element: "C", x: 192, y: 200, formalCharge: 0 }],
  [{ id: "ee", fromAtomId: "e0", toAtomId: "e1", order: "single" }]);
const nPlus = mark("plus", { x: 156, y: 190 }, { anchor: { kind: "atom", objectId: "A", atomId: "n" } });
const free = mark("free", { x: 500, y: 500 });

describe("delete builders remove the marks the deleted atoms owned", () => {
  const before = page([chain, ethane, nPlus, free]);

  it("each builder removes n's + with n and leaves the free mark", () => {
    const results = [
      applyNativeMoleculeDeleteTarget(before, { kind: "bond", objectId: "A", bondId: "a12", fromAtomId: "c1", toAtomId: "n", terminalAtomId: "n", distanceToPointer: 0 }),
      applyNativeMoleculePartDeleteTargets(before, [{ kind: "parts", objectId: "A", atomIds: ["n"], bondIds: [] }]),
      applyEraserSweep(before, { objectIds: [], moleculeParts: [{ objectId: "A", kind: "parts", atomIds: ["n"], bondIds: ["a12"] }] }),
      deleteSelectedDocumentObjects(before, ["A"])
    ];
    for (const after of results) {
      expect(ids(after)).not.toContain("plus");
      expect(ids(after)).toContain("free");
      const committed = normalizeCommittedDocument(after);
      expect(atomOf(committed, "E", "e0").formalCharge ?? 0).toBe(0);
    }
  });

  it("a delete that keeps n keeps its +", () => {
    const after = applyNativeMoleculePartDeleteTargets(before, [{ kind: "parts", objectId: "A", atomIds: ["c0"], bondIds: [] }]);
    expect(ids(after)).toContain("plus");
    expect(atomOf(normalizeCommittedDocument(after), "A", "n").formalCharge).toBe(1);
  });

  it("a multi-target delete decides ownership once, on the starting page", () => {
    // Deleting c1 first leaves n alone; the second target then deletes n. The + goes, decided on the
    // page the gesture started from, and the free mark is never touched.
    const after = applyNativeMoleculePartDeleteTargets(before, [
      { kind: "parts", objectId: "A", atomIds: ["c1"], bondIds: [] },
      { kind: "parts", objectId: "A", atomIds: ["n"], bondIds: [] }
    ]);
    expect(ids(after)).not.toContain("plus");
    expect(ids(after)).toContain("free");
  });

  it("an arrow drawn to a removed mark is left as it was, and the delete does not throw", () => {
    const arrow = DocumentObjectSchema.parse({ id: "arrow", type: "mechanism-arrow", arrowKind: "full-headed",
      x: 140, y: 150, width: 20, height: 40, source: { kind: "object", objectId: "plus" },
      target: { kind: "atom", objectId: "E", atomId: "e0" }, controlPoints: [{ x: 160, y: 150 }] });
    const withArrow = page([chain, ethane, nPlus, free, arrow]);
    const after = deleteSelectedDocumentObjects(withArrow, ["A"]);
    expect(ids(after)).toStrictEqual(["E", "free", "arrow"]);
  });
});

describe("electronMarkOwnerKeys", () => {
  const before = page([chain, ethane, nPlus, free]);

  it("names the surviving owner of a removed mark, and none for a removed owner or a free mark", () => {
    const markOnly = deleteSelectedDocumentObjects(before, ["plus"]);
    expect(removedElectronMarks(before, markOnly).map(({ mark }) => mark.id)).toStrictEqual(["plus"]);
    expect(electronMarkOwnerKeys(before, markOnly)).toStrictEqual([{ pageId: before.pages[0]!.id, moleculeId: "A" }]);
    expect(electronMarkOwnerKeys(before, deleteSelectedDocumentObjects(before, ["A"]))).toStrictEqual([]);
    expect(electronMarkOwnerKeys(before, deleteSelectedDocumentObjects(before, ["free"]))).toStrictEqual([]);
  });
});
