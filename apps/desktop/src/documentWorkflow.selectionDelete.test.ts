// The one selection delete (`deleteDocumentSelection`) that selection Delete and Cut share: what it removes is named by
// the captured targets, never by a clipboard payload; marks go only with the atoms that own them; a lone labelled atom
// loses its label first; parts and whole objects go together; everything resolves on the selection's page.
import { describe, expect, it } from "vitest";
import { applyPatches, type ChemDraftDocument, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import { deleteDocumentSelection, insertNativeTextObject, insertNativeSingleBondMolecule, selectDocumentObjects } from "./documentWorkflow";
import { metalLigand } from "./pointerGrid/drawings";

const lonePair = (id: string, atomId: string, center: { x: number; y: number }): ElectronMarkObject => ({
  id, type: "electron-mark", markKind: "lone-pair", atomAssociation: "explicit", anchor: { kind: "atom", objectId: "m1", atomId },
  x: center.x - 6, y: center.y - 6, width: 12, height: 12, rotation: 0, style: {}
});

/** The metal-ligand drawing with lone pairs owned by Pd and P. */
function marked(): ChemDraftDocument {
  const base = metalLigand.build();
  const pageId = base.pages[0]!.id;
  return applyPatches(base, [
    { op: "addObject", pageId, object: lonePair("pd-pair", "pd", { x: 300, y: 286 }) },
    { op: "addObject", pageId, object: lonePair("p-pair", "p", { x: 324, y: 314 }) }
  ]);
}
const objectsOf = (document: ChemDraftDocument, page = 0) => document.pages[page]!.objects;
const markIds = (document: ChemDraftDocument, page = 0) =>
  objectsOf(document, page).filter(object => object.type === "electron-mark").map(object => object.id).sort();
const moleculeOf = (document: ChemDraftDocument, page = 0) =>
  objectsOf(document, page).find((object): object is MoleculeObject => object.type === "molecule" && object.id === "m1");
const atomIds = (document: ChemDraftDocument, page = 0) => moleculeOf(document, page)?.atoms.map(({ id }) => id).sort();

describe("deleteDocumentSelection", () => {
  it("a bond between two atoms that stay keeps the marks both of them own", () => {
    const result = deleteDocumentSelection(marked(), { wholeObjectIds: [], partTargets: [{ objectId: "m1", kind: "bond", bondId: "b2" }] });
    expect(result.kind).toBe("parts");
    expect(moleculeOf(result.document)!.bonds.map(({ id }) => id)).not.toContain("b2");
    expect(markIds(result.document)).toEqual(["p-pair", "pd-pair"]);
  });

  it("an atom's mark goes with the atom, and only that mark", () => {
    const result = deleteDocumentSelection(marked(), { wholeObjectIds: [],
      partTargets: [{ objectId: "m1", kind: "parts", atomIds: ["p", "c1", "c2", "c3"], bondIds: ["b2"] }] });
    expect(atomIds(result.document)).toEqual(["cl", "pd"]);
    expect(markIds(result.document)).toEqual(["pd-pair"]);
  });

  it("a terminal bond takes the end it names", () => {
    const document = insertNativeSingleBondMolecule(metalLigand.build(), { x: 100, y: 100 });
    const molecule = objectsOf(document).find((object): object is MoleculeObject => object.type === "molecule" && object.id !== "m1")!;
    const [from, to] = [molecule.bonds[0]!.fromAtomId, molecule.bonds[0]!.toAtomId];
    for (const [terminalAtomId, kept] of [[from, to], [to, from]] as const) {
      const result = deleteDocumentSelection(document, { wholeObjectIds: [],
        partTargets: [{ objectId: molecule.id, kind: "bond", bondId: molecule.bonds[0]!.id, terminalAtomId }] });
      const left = objectsOf(result.document).find(object => object.id === molecule.id) as MoleculeObject;
      expect(left.atoms.map(({ id }) => id)).toEqual([kept]);
    }
  });

  it("a lone selected bonded labelled atom loses its label; with another object selected it goes, and the object too", () => {
    const document = insertNativeTextObject(marked(), { x: 450, y: 450 }, "note");
    const noteId = objectsOf(document).find(object => object.type === "text")!.id;
    const lone = deleteDocumentSelection(document, { wholeObjectIds: [], partTargets: [{ objectId: "m1", kind: "atom", atomId: "cl" }] });
    expect(lone.kind).toBe("atom-label");
    expect(moleculeOf(lone.document)!.atoms.find(({ id }) => id === "cl")!.element).toBe("C");
    const mixed = deleteDocumentSelection(document, { wholeObjectIds: [noteId], partTargets: [{ objectId: "m1", kind: "atom", atomId: "cl" }] });
    expect(mixed.kind).toBe("parts");
    expect(atomIds(mixed.document)).not.toContain("cl");
    expect(objectsOf(mixed.document).some(object => object.id === noteId)).toBe(false);
  });

  it("whole objects alone are removed as Delete removes them", () => {
    const document = insertNativeTextObject(marked(), { x: 450, y: 450 }, "note");
    const noteId = objectsOf(document).find(object => object.type === "text")!.id;
    const result = deleteDocumentSelection(document, { wholeObjectIds: [noteId], partTargets: [] });
    expect(result.kind).toBe("objects");
    expect(objectsOf(result.document).some(object => object.id === noteId)).toBe(false);
    const nothing = deleteDocumentSelection(document, { wholeObjectIds: [], partTargets: [] });
    expect(nothing).toEqual({ document, kind: "none", removedWholeObjectIds: [], appliedPartTargets: [] });
    expect(nothing.document).toBe(document);
  });

  it("resolves parts, labels and mark ownership on the selection's page, not the first", () => {
    const second = marked();
    const first = insertNativeSingleBondMolecule(metalLigand.build(), { x: 100, y: 100 });
    const firstPage = { ...first.pages[0]!, objects: first.pages[0]!.objects.filter(object => object.id !== "m1") };
    const twoPages: ChemDraftDocument = { ...first, pages: [firstPage, { ...second.pages[0]!, id: "page-2" }] };
    const onSecond = selectDocumentObjects(twoPages, "page-2", []);
    const parts = deleteDocumentSelection(onSecond, { wholeObjectIds: [],
      partTargets: [{ objectId: "m1", kind: "parts", atomIds: ["p", "c1", "c2", "c3"], bondIds: [] }] });
    expect(atomIds(parts.document, 1)).toEqual(["cl", "pd"]);
    expect(markIds(parts.document, 1)).toEqual(["pd-pair"]);
    expect(objectsOf(parts.document, 0)).toEqual(objectsOf(onSecond, 0));
    const label = deleteDocumentSelection(onSecond, { wholeObjectIds: [], partTargets: [{ objectId: "m1", kind: "atom", atomId: "cl" }] });
    expect(label.kind).toBe("atom-label");
    expect(moleculeOf(label.document, 1)!.atoms.find(({ id }) => id === "cl")!.element).toBe("C");
  });
});
