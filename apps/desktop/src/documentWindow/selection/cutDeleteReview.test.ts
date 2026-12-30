// Review of step Q, round 5: a part selection never widens to the group its host sits in; the stereo warning of a Cut says
// what the clipboard cannot carry, once, without naming centres (the one warning Cut, Copy and Copy As share).
import { describe, expect, it } from "vitest";
import { applyPatches, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import {
  deleteDocumentSelection, groupSelectedDocumentObjects, insertNativeSingleBondMolecule, insertNativeTextObject, selectDocumentObjects
} from "../../documentWorkflow";
import {
  copyAsMolfile, copyAsScopeMolecules
} from "../../documentWorkflow";
import { metalLigand, stereoBonds } from "../../pointerGrid/drawings";
import {
  clipboardScopedSelection, copyAsSelectionDocument, flipSelection, selectionClipboardContents, selectionDeleteTargets,
  unresolvedSelectionPartRefusal
} from "./nativeSelectionParts";

const objectsOf = (document: ChemDraftDocument) => document.pages[0]!.objects;
const moleculeOf = (document: ChemDraftDocument, id = "m1") =>
  objectsOf(document).find((object): object is MoleculeObject => object.type === "molecule" && object.id === id)!;

/** The metal-ligand molecule m1 and a text note in one group, which is what is selected (an atom's open-warning row selects it so). */
function groupedWithNote() {
  const base = insertNativeTextObject(metalLigand.build(), { x: 420, y: 400 }, "note");
  const note = objectsOf(base).find(object => object.type === "text")!;
  const pageId = base.pages[0]!.id;
  const grouped = groupSelectedDocumentObjects(selectDocumentObjects(base, pageId, ["m1", note.id]));
  const group = objectsOf(grouped).find(object => object.type === "group")!;
  expect(grouped.selection.objectIds).toEqual([group.id]);
  return { document: grouped, noteId: note.id, groupId: group.id };
}

describe("a part selection never widens to the group its molecule is in", () => {
  const cl = { objectId: "m1", kind: "atom" as const, atomId: "cl" };
  const c1 = { objectId: "m1", kind: "atom" as const, atomId: "c1" };

  it("the delete targets do not name the group", () => {
    const { document } = groupedWithNote();
    expect(selectionDeleteTargets(document, [c1]).wholeObjectIds).toEqual([]);
  });

  it("deleting the atom keeps the molecule, the note and the group", () => {
    const { document, noteId, groupId } = groupedWithNote();
    const result = deleteDocumentSelection(document, selectionDeleteTargets(document, [c1]));
    expect(result.kind).toBe("parts");
    expect(objectsOf(result.document).map(({ id }) => id).sort()).toEqual(["m1", noteId, groupId].sort());
    expect(moleculeOf(result.document).atoms.map(({ id }) => id)).not.toContain("c1");
    expect(moleculeOf(result.document).atoms).toHaveLength(moleculeOf(document).atoms.length - 1);
  });

  it("clearing the label of a lone labelled atom keeps all three too", () => {
    const { document, noteId, groupId } = groupedWithNote();
    const result = deleteDocumentSelection(document, selectionDeleteTargets(document, [cl]));
    expect(result.kind).toBe("atom-label");
    expect(objectsOf(result.document).map(({ id }) => id).sort()).toEqual(["m1", noteId, groupId].sort());
  });

  it("Copy and Cut copy the atom's fragment, not the group with its note", () => {
    const { document } = groupedWithNote();
    for (const mode of ["copy", "cut"] as const) {
      const payload = selectionClipboardContents(document, [c1], mode);
      expect(payload!.objects.map(({ type }) => type)).toEqual(["molecule"]);
      const [copy] = payload!.objects;
      expect(copy!.type === "molecule" ? copy.atoms.map(({ id }) => id) : []).toEqual(["c1"]);
    }
    expect(clipboardScopedSelection(document, [c1]).document.selection.objectIds).toEqual([]);
  });

  it("a group selected on its own, beside a part of another molecule, still goes whole", () => {
    const { document, groupId } = groupedWithNote();
    const withOther = insertNativeSingleBondMolecule(document, { x: 120, y: 120 });
    const other = objectsOf(withOther).find((object): object is MoleculeObject => object.type === "molecule" && object.id !== "m1")!;
    const selected = selectDocumentObjects(withOther, withOther.pages[0]!.id, [groupId, other.id]);
    const part = { objectId: other.id, kind: "atom" as const, atomId: other.atoms[0]!.id };
    expect(selectionDeleteTargets(selected, [part]).wholeObjectIds).toEqual([groupId]);
  });
});

/** The metal-ligand molecule with `stereochemistry` as its chemistry records, and `structure` (a SMILES) as the source stored with it. */
function stereoDrawingWith(stereochemistry: string[], stored?: string): ChemDraftDocument {
  const base = metalLigand.build();
  const pageId = base.pages[0]!.id;
  const molecule = moleculeOf(base);
  const changes: MoleculeObject = {
    ...molecule,
    chemistry: { formula: "C3H9ClPPd", isotopeLabels: [], stereochemistry, warnings: [] },
    ...(stored === undefined ? {} : { structureFormat: "smiles" as const, structure: stored })
  };
  return selectDocumentObjects(applyPatches(base, [{ op: "updateObject", objectId: "m1", changes }]), pageId, []);
}

describe("the one stereo warning of a part taken from a molecule", () => {
  // Two bonds of P: the part holds P and the two carbons, which is a real part of the molecule.
  const parts = [{ objectId: "m1", kind: "bond" as const, bondId: "b4" }, { objectId: "m1", kind: "bond" as const, bondId: "b5" }];
  const wholeMolecule = (document: ChemDraftDocument) =>
    moleculeOf(document).bonds.map(bond => ({ objectId: "m1", kind: "bond" as const, bondId: bond.id }));

  it("a Cut says what the clipboard cannot carry, once, without naming a centre or saying what is left", () => {
    const payload = selectionClipboardContents(stereoDrawingWith(["p:R"]), parts, "cut");
    expect(payload!.warnings).toHaveLength(1);
    const text = payload!.warnings!.join(" ");
    expect(text).toMatch(/cut part/i);
    expect(text).toMatch(/stored stereochemistry/);
    expect(text).not.toMatch(/p:R|neither|what is left/i);
  });

  it("a Copy says it too", () => {
    const payload = selectionClipboardContents(stereoDrawingWith(["p:R"]), parts, "copy");
    expect(payload!.warnings).toHaveLength(1);
    expect(payload!.warnings![0]).toMatch(/^Copied part of a molecule/);
  });

  it("the stored source of the molecule is enough: a stereo SMILES stored with a part that holds none of the records", () => {
    const payload = selectionClipboardContents(stereoDrawingWith([], "C[C@H](F)Cl"), parts, "copy");
    expect(payload!.warnings).toHaveLength(1);
  });

  it("says nothing when the molecule holds no stereo", () => {
    expect(selectionClipboardContents(stereoDrawingWith([], "CC"), parts, "cut")!.warnings ?? []).toEqual([]);
    expect(selectionClipboardContents(stereoDrawingWith([]), parts, "cut")!.warnings ?? []).toEqual([]);
  });

  it("says nothing when the selection covers the whole molecule, which is copied whole with everything stored", () => {
    const document = stereoDrawingWith(["p:R"], "C[C@H](F)Cl");
    expect(selectionClipboardContents(document, wholeMolecule(document), "copy")!.warnings ?? []).toEqual([]);
  });

  it("never reads the records an opened file keeps beside the molecule (`compatibility.unknown`)", () => {
    const base = stereoDrawingWith([]);
    const imported = applyPatches(base, [{ op: "updateObject", objectId: "m1", changes: { ...moleculeOf(base),
      compatibility: { unknown: { cdxmlAtomStereochemistryByAtomId: { p: { assignment: "R", cdxmlAtomId: "9" } } }, warnings: [] } } }]);
    expect(selectionClipboardContents(imported, parts, "cut")!.warnings ?? []).toEqual([]);
  });

  it("a Cut's committed delete adds no second stereo note: the payload's warning is the one", () => {
    const before = stereoDrawingWith(["p:R"]);
    const targets = selectionDeleteTargets(before, parts);
    const after = deleteDocumentSelection(before, targets).document;
    expect(after).not.toBe(before);
    expect(selectionClipboardContents(before, parts, "cut")!.warnings).toHaveLength(1);
  });
});

describe("molfile bond stereo stored with a molecule triggers the fragment warning (round 8)", () => {
  // The part holds a3, a4 and a5 (two bonds of the chain), a real part of the seven-atom molecule; the wedge and hash are elsewhere.
  const parts = [{ objectId: "m1", kind: "bond" as const, bondId: "b3" }, { objectId: "m1", kind: "bond" as const, bondId: "b4" }];

  /** The stereo-bonds molecule with ChemDraft's own `flavor` molfile as its stored source and no stereo records at all. */
  function storedMolfile(flavor: "v2000" | "v3000", bondStyles: "kept" | "plain"): { document: ChemDraftDocument; text: string } {
    const base = stereoBonds.build();
    const drawn = moleculeOf(base);
    const plain: MoleculeObject = { ...drawn, bonds: drawn.bonds.map(bond => ({ ...bond, display: undefined })) };
    const written = copyAsMolfile(bondStyles === "kept" ? base : applyPatches(base, [{ op: "updateObject", objectId: "m1", changes: plain }]), flavor)!;
    const changes: MoleculeObject = {
      ...drawn,
      chemistry: { formula: "C7H12", isotopeLabels: [], stereochemistry: [], warnings: [] },
      structureFormat: flavor === "v2000" ? "molfile-v2000" : "molfile-v3000",
      structure: written
    };
    const document = selectDocumentObjects(applyPatches(base, [{ op: "updateObject", objectId: "m1", changes }]), base.pages[0]!.id, []);
    return { document, text: written };
  }

  it.each(["v2000", "v3000"] as const)("a %s molfile with a wedge and a hash: Copy and Cut each warn once", flavor => {
    const { document, text } = storedMolfile(flavor, "kept");
    // The writer's own output carries the bond stereo this test is about.
    expect(flavor === "v2000" ? /^ *\d+ +\d+ +1 +[16] +0 +0 +0$/m.test(text) : /CFG=[13]/.test(text)).toBe(true);
    for (const mode of ["copy", "cut"] as const) {
      expect(selectionClipboardContents(document, parts, mode)!.warnings).toHaveLength(1);
    }
    expect(copyAsSelectionDocument(document, parts).warnings).toHaveLength(1);
  });

  it.each(["v2000", "v3000"] as const)("a %s molfile with plain bonds only says nothing", flavor => {
    const { document, text } = storedMolfile(flavor, "plain");
    expect(/CFG=[1-9]/.test(text)).toBe(false);
    expect(selectionClipboardContents(document, parts, "copy")!.warnings ?? []).toEqual([]);
    expect(copyAsSelectionDocument(document, parts).warnings).toEqual([]);
  });

  it.each(["v2000", "v3000"] as const)("a %s molfile, the whole molecule selected: nothing is left behind, so nothing is said", flavor => {
    const { document } = storedMolfile(flavor, "kept");
    const every = moleculeOf(document).bonds.map(bond => ({ objectId: "m1", kind: "bond" as const, bondId: bond.id }));
    expect(selectionClipboardContents(document, every, "copy")!.warnings ?? []).toEqual([]);
  });
});

describe("a part that names nothing refuses Copy As and Flip, and widens to nothing (round 8)", () => {
  /** The metal-ligand molecule m1, and a text note selected on its own beside the stale part. */
  function withSelectedNote() {
    const base = insertNativeTextObject(metalLigand.build(), { x: 420, y: 400 }, "note");
    const note = objectsOf(base).find(object => object.type === "text")!;
    return { document: selectDocumentObjects(base, base.pages[0]!.id, [note.id]), noteId: note.id };
  }
  const stale = [
    ["a lone atom that is gone", { objectId: "m1", kind: "atom" as const, atomId: "gone" }],
    ["a lone atom of a molecule that is missing", { objectId: "missing", kind: "atom" as const, atomId: "c1" }],
    ["a bond that is gone", { objectId: "m1", kind: "bond" as const, bondId: "gone" }],
    ["a fragment that names no atom or bond", { objectId: "m1", kind: "parts" as const, atomIds: [], bondIds: [] }]
  ] as const;

  it.each(stale)("Copy As refuses %s, with a note selected beside it, and never reads the page", (_name, part) => {
    const { document } = withSelectedNote();
    const scope = copyAsSelectionDocument(document, [part]);
    expect(scope.document).toBeUndefined();
    expect(scope.refusal).toMatch(/^Copy As refused: .*no longer in the drawing/);
    // The refusal is what keeps a caller from `copyAsScopeMolecules`, which falls back to every molecule on the page.
    expect(copyAsScopeMolecules(document).length).toBeGreaterThan(0);
  });

  it.each(stale)("Flip refuses %s: nothing flips, the note and the molecule stay", (_name, part) => {
    const { document } = withSelectedNote();
    for (const axis of ["horizontal", "vertical"] as const) expect(flipSelection(document, [part], axis)).toBe(document);
    expect(unresolvedSelectionPartRefusal(document, [part], "Flip")).toMatch(/^Flip refused: /);
  });

  it("one stale part among resolving ones refuses the whole request", () => {
    const { document } = withSelectedNote();
    const good = { objectId: "m1", kind: "atom" as const, atomId: "c1" };
    const bad = { objectId: "m1", kind: "atom" as const, atomId: "gone" };
    expect(copyAsSelectionDocument(document, [good, bad]).refusal).toBeDefined();
    expect(flipSelection(document, [good, bad], "horizontal")).toBe(document);
  });

  it("parts that resolve are not refused", () => {
    const { document } = withSelectedNote();
    const good = { objectId: "m1", kind: "atom" as const, atomId: "c1" };
    expect(unresolvedSelectionPartRefusal(document, [good], "Copy As")).toBeUndefined();
    expect(copyAsSelectionDocument(document, [good]).refusal).toBeUndefined();
  });
});
