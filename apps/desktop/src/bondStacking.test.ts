import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import {
  applyPatch,
  nativeDrawingStyleFromObjectStyle,
  undo,
  type ChemDraftDocument,
  type DocumentHistory,
  type MoleculeBond,
  type MoleculeObject
} from "@chemdraft/chem-core";
import {
  applyNativeBondDisplayStyleTarget,
  applyNativeChainTool,
  applyNativeMoleculeBondOrderTarget,
  applyNativeMoleculeBondOrderValueTarget,
  applySingleBondToolAtPoint,
  createPhase4Document,
  getSelectedMolecule,
  insertSmilesMolecule,
  nativeFreeformSingleBondToolAtPoint,
  nativeSingleBondHotkeyAtAtomTarget,
  normalizeCommittedDocument,
  previewNativeMoleculeFreeformBondGrowth,
  type NativeBondOrderTarget,
  type NativeBondToolOptions
} from "./documentWorkflow";
import { NativeFreeformBondPreview } from "./documentWindow/canvas/nativeBondPreviews";

type FixtureId = "isopentane" | "ethane" | "ring-methyl";
type ToolId = "single" | "double" | "wedge" | "hashed";

const fixtureSmiles: Record<FixtureId, string> = {
  isopentane: "CCC(C)C",
  ethane: "CC",
  "ring-methyl": "CC1CCCCC1"
};

function bondTarget(molecule: MoleculeObject, bond: MoleculeBond): NativeBondOrderTarget {
  return {
    objectId: molecule.id,
    kind: "bond",
    bondId: bond.id,
    fromAtomId: bond.fromAtomId,
    toAtomId: bond.toAtomId,
    distanceToPointer: 0
  };
}

function fixture(id: FixtureId) {
  const smiles = fixtureSmiles[id];
  const inserted = insertSmilesMolecule(createPhase4Document(id), { x: 300, y: 300 }, depictSmiles2D(smiles), smiles);
  const initial = getSelectedMolecule(inserted)!;
  const degree = (atomId: string) => initial.bonds.filter(bond => bond.fromAtomId === atomId || bond.toAtomId === atomId).length;
  const source = id === "ethane" ? initial.atoms[0]! : initial.atoms.find(atom => degree(atom.id) === 3)!;
  const target = initial.atoms.find(atom => atom.id !== source.id && degree(atom.id) === 1 &&
    initial.bonds.some(bond =>
      (bond.fromAtomId === source.id && bond.toAtomId === atom.id) ||
      (bond.fromAtomId === atom.id && bond.toAtomId === source.id)))!;
  const atoms = initial.atoms.map(atom => atom.id === source.id ? { ...atom, x: 300, y: 300 }
    : atom.id === target.id ? { ...atom, x: 340, y: 300 } : atom);
  const document = normalizeCommittedDocument(applyPatch(inserted, {
    op: "updateObject", objectId: initial.id, changes: { atoms }
  }));
  const molecule = getSelectedMolecule(document)!;
  const movedSource = molecule.atoms.find(atom => atom.id === source.id)!;
  const movedTarget = molecule.atoms.find(atom => atom.id === target.id)!;
  const bond = molecule.bonds.find(candidate =>
    (candidate.fromAtomId === source.id && candidate.toAtomId === target.id) ||
    (candidate.fromAtomId === target.id && candidate.toAtomId === source.id))!;
  return { document, molecule, source: movedSource, target: movedTarget, bond };
}

function toolOptions(tool: ToolId): NativeBondToolOptions {
  switch (tool) {
    case "double": return { bondOrder: "double" };
    case "wedge": return { bondOrder: "single", bondStyle: "wedge" };
    case "hashed": return { bondOrder: "single", bondStyle: "hashed" };
    default: return { bondOrder: "single" };
  }
}

function clickWithTool(document: ChemDraftDocument, molecule: MoleculeObject, bond: MoleculeBond, tool: ToolId) {
  const target = bondTarget(molecule, bond);
  switch (tool) {
    case "double": return applyNativeMoleculeBondOrderValueTarget(document, target, "double");
    case "wedge": return applyNativeBondDisplayStyleTarget(document, target, "wedge");
    case "hashed": return applyNativeBondDisplayStyleTarget(document, target, "hashed");
    default: return applyNativeMoleculeBondOrderTarget(document, target);
  }
}

function expectOneUndo(before: ChemDraftDocument, after: ChemDraftDocument) {
  const history: DocumentHistory = { past: [before], present: after, future: [] };
  expect(history.past).toHaveLength(1);
  expect(undo(history).present).toEqual(before);
}

describe("bond-tool drags onto an existing neighbor", () => {
  it.each(["isopentane", "ethane", "ring-methyl"] as const)(
    "%s keeps its atom count and matches a click with each bond tool",
    id => {
      for (const tool of ["single", "double", "wedge", "hashed"] as const) {
        const before = fixture(id);
        const clicked = clickWithTool(before.document, before.molecule, before.bond, tool);
        const clickedMolecule = getSelectedMolecule(clicked)!;
        const result = nativeFreeformSingleBondToolAtPoint(
          before.document,
          before.molecule.id,
          before.source.id,
          before.target,
          { ...toolOptions(tool), placementAltKey: false }
        );
        const after = getSelectedMolecule(result.document)!;
        const changedBond = after.bonds.find(bond => bond.id === before.bond.id)!;
        const clickedBond = clickedMolecule.bonds.find(bond => bond.id === before.bond.id)!;

        expect(result.refusal, `${id} ${tool}`).toBeUndefined();
        expect(after.atoms, `${id} ${tool}`).toEqual(before.molecule.atoms);
        expect(after.bonds, `${id} ${tool}`).toHaveLength(before.molecule.bonds.length);
        expect(after.chemistry?.formula, `${id} ${tool}`).toBe(clickedMolecule.chemistry?.formula);
        expect(after.structure, `${id} ${tool}`).toBe(clickedMolecule.structure);
        expect(changedBond.order, `${id} ${tool}`).toBe(clickedBond.order);
        expect(changedBond.display?.bondStyle, `${id} ${tool}`).toBe(clickedBond.display?.bondStyle);
        if (tool === "wedge" || tool === "hashed") {
          expect(changedBond.fromAtomId, `${id} ${tool}`).toBe(before.source.id);
        }
        expectOneUndo(before.document, result.document);
      }
    }
  );

  it("adds an atom one 15-degree grid step away from the existing bond", () => {
    const before = fixture("isopentane");
    const end = {
      x: before.source.x + Math.cos(Math.PI / 12) * 40,
      y: before.source.y + Math.sin(Math.PI / 12) * 40
    };
    const after = getSelectedMolecule(nativeFreeformSingleBondToolAtPoint(
      before.document, before.molecule.id, before.source.id, end,
      { bondOrder: "single", placementAltKey: false }
    ).document)!;

    expect(after.atoms).toHaveLength(before.molecule.atoms.length + 1);
    expect(after.chemistry?.formula).toBe("C6H14");
    expect(after.structure).toBe("CCC(C)(C)C");
  });

  it("previews the existing bond without a ghost endpoint atom", () => {
    const before = fixture("ethane");
    const page = before.document.pages[0]!;
    const preview = previewNativeMoleculeFreeformBondGrowth(
      before.molecule, before.source.id, before.target, page.width, page.height, { placementAltKey: false }
    )!;

    expect(preview).toMatchObject({
      atomId: before.source.id,
      targetAtomId: before.target.id,
      existingBondId: before.bond.id,
      newAtomPoint: { x: before.target.x, y: before.target.y }
    });
    const markup = renderToStaticMarkup(createElement(NativeFreeformBondPreview, {
      atom: before.source,
      targetAtom: before.target,
      newAtomPoint: preview.newAtomPoint,
      object: before.molecule
    }));
    expect(markup).toContain("native-freeform-target-atom");
    expect(markup).not.toContain("native-freeform-endpoint");
  });

  it("refuses a dative dash on a double bond with the click refusal", () => {
    const initial = fixture("ethane");
    const document = applyNativeMoleculeBondOrderValueTarget(
      initial.document, bondTarget(initial.molecule, initial.bond), "double"
    );
    const molecule = getSelectedMolecule(document)!;
    let refusal: string | undefined;
    const result = nativeFreeformSingleBondToolAtPoint(document, molecule.id, initial.source.id, initial.target, {
      bondOrder: "single", bondStyle: "dashed", placementAltKey: false,
      onRefusal: reason => { refusal = reason; }
    });

    expect(result.document).toBe(document);
    expect(refusal).toBe("Dashed (dative) display needs a single bond");
  });
});

describe("other directed atom growth", () => {
  it("connects to a non-neighbor atom in custom-length mode", () => {
    const inserted = insertSmilesMolecule(createPhase4Document("ring closure"), { x: 300, y: 300 },
      depictSmiles2D("CCC"), "CCC");
    const molecule = getSelectedMolecule(inserted)!;
    const source = molecule.atoms[0]!;
    const target = molecule.atoms[2]!;
    const after = getSelectedMolecule(nativeFreeformSingleBondToolAtPoint(
      inserted, molecule.id, source.id, target, { forceCustomLength: true }
    ).document)!;

    expect(after.atoms).toEqual(molecule.atoms);
    expect(after.bonds).toHaveLength(molecule.bonds.length + 1);
    expect(after.chemistry?.formula).toBe("C3H6");
    expect(after.structure).toBe("C1CC1");
  });

  it("keeps click growth and the single-bond hotkey from stacking on a neighbor", () => {
    const before = fixture("ethane");
    for (const after of [
      applySingleBondToolAtPoint(before.document, before.target),
      nativeSingleBondHotkeyAtAtomTarget(before.document, {
        objectId: before.molecule.id, kind: "atom", atomId: before.source.id, distanceToPointer: 0
      }).document
    ]) {
      const molecule = getSelectedMolecule(after)!;
      expect(molecule.atoms).toHaveLength(3);
      expect(molecule.atoms.some((atom, index) => molecule.atoms.slice(0, index).some(other =>
        Math.hypot(atom.x - other.x, atom.y - other.y) < 0.01))).toBe(false);
    }
  });

  it("changes the existing bond when an anchored chain's first vertex is its neighbor", () => {
    const initial = fixture("ethane");
    const bondLength = nativeDrawingStyleFromObjectStyle(initial.molecule.style).bondLengthPx;
    const document = normalizeCommittedDocument(applyPatch(initial.document, {
      op: "updateObject", objectId: initial.molecule.id,
      changes: { atoms: initial.molecule.atoms.map(atom => atom.id === initial.target.id
        ? { ...atom, x: initial.source.x + bondLength, y: initial.source.y } : atom) }
    }));
    const molecule = getSelectedMolecule(document)!;
    const source = molecule.atoms.find(atom => atom.id === initial.source.id)!;
    const result = applyNativeChainTool(
      document,
      source,
      { x: source.x + Math.cos(Math.PI / 6) * bondLength, y: source.y + Math.sin(Math.PI / 6) * bondLength },
      { objectId: molecule.id, atomId: source.id },
      { placementAltKey: false }
    );
    const after = getSelectedMolecule(result)!;

    expect(after.atoms).toEqual(molecule.atoms);
    expect(after.bonds).toHaveLength(molecule.bonds.length);
    expect(after.bonds[0]?.order).toBe("double");
    expect(after.chemistry?.formula).toBe("C2H4");
    expect(after.structure).toBe("C=C");
    expectOneUndo(document, result);
  });
});
