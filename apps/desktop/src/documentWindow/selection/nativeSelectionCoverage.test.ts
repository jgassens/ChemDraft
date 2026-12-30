import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";

import { transformPointForObject } from "@chemdraft/layout-engine";
import { createSelectionClipboardPayload, moveNativeMoleculeParts } from "../../documentWorkflow";
import { metalLigand } from "../../pointerGrid/drawings";
import type { NativeMoleculeSelectionPart } from "../types/selectionTypes";
import {
  copyAsSelectionDocument, coveredFragmentSelections, flipSelection, nativeSelectionContextContainsHit,
  nativeSelectionCoveredAtomIds, nativeTransformTarget, partScopedSelection, rotateSelection90, selectionClipboardContents
} from "./nativeSelectionParts";

/** PMe3 and its bond to Pd, as a box over the ligand takes them: P, the carbons, and every bond at P. */
const ligandAndBond: NativeMoleculeSelectionPart = {
  objectId: "m1", kind: "parts", atomIds: ["p", "c1", "c2", "c3"], bondIds: ["b2", "b3", "b4", "b5"]
};
const ligandAtoms = ["p", "c1", "c2", "c3"];

const moleculeOf = (document: ChemDraftDocument): MoleculeObject =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;

const places = (document: ChemDraftDocument, atomIds: readonly string[]) =>
  moleculeOf(document).atoms.filter(atom => atomIds.includes(atom.id)).map(atom => ({ id: atom.id, x: atom.x, y: atom.y }));

/** A click on a part also selects the molecule it is in. */
function selectingHost(document: ChemDraftDocument): ChemDraftDocument {
  return { ...document, selection: { ...document.selection, objectIds: ["m1"] } };
}

describe("which atoms a selection covers", () => {
  const molecule = moleculeOf(metalLigand.build());
  const covered = (part: NativeMoleculeSelectionPart) => nativeSelectionCoveredAtomIds(molecule, part);

  it("takes both ends of a selected bond with neither end selected", () => {
    expect(covered({ objectId: "m1", kind: "bond", bondId: "b2" })).toEqual(["pd", "p"]);
    expect(covered({ objectId: "m1", kind: "parts", atomIds: ["c1"], bondIds: ["b1"] })).toEqual(["pd", "cl", "c1"]);
  });

  it("adds nothing for a selected bond with one end selected", () => {
    expect(covered(ligandAndBond)).toEqual(ligandAtoms);
    expect(covered({ objectId: "m1", kind: "parts", atomIds: ["cl"], bondIds: ["b1"] })).toEqual(["cl"]);
  });

  it("hands the transforms only bonds between covered atoms, so none brings its far atom along", () => {
    expect(nativeTransformTarget(molecule, ligandAndBond)).toEqual({
      objectId: "m1", kind: "parts", atomIds: ligandAtoms, bondIds: ["b3", "b4", "b5"]
    });
    const whole: NativeMoleculeSelectionPart = { objectId: "m1", kind: "bond", bondId: "b2" };
    expect(nativeTransformTarget(molecule, whole)).toBe(whole);
  });

  it("leaves the metal out of the atoms a context menu counts as selected", () => {
    const hit = (atomId: string) =>
      nativeSelectionContextContainsHit(molecule, ligandAndBond, { kind: "atom", atomId, distanceToPointer: 0 });
    expect(hit("p")).toBe(true);
    expect(hit("pd")).toBe(false);
  });
});

describe("a ligand selected with its bond to the metal", () => {
  const drawing = metalLigand.build();

  it("drags without the metal or the other ligand", () => {
    const target = nativeTransformTarget(moleculeOf(drawing), ligandAndBond)!;
    const moved = moveNativeMoleculeParts(drawing, target, { x: 10, y: 5 });
    expect(places(moved, ["pd", "cl"])).toEqual(places(drawing, ["pd", "cl"]));
    expect(places(moved, ligandAtoms)).toEqual(places(drawing, ligandAtoms).map(at => ({ ...at, x: at.x + 10, y: at.y + 5 })));
  });

  it.each([["clicked", selectingHost(drawing)], ["box-selected", drawing]])(
    "turns alone by Rotate 90 when %s: the Pd and Cl stay, and the selection is unchanged", (_how, document) => {
      const turned = rotateSelection90(document, [ligandAndBond]);
      expect(places(turned, ["pd", "cl"])).toEqual(places(document, ["pd", "cl"]));
      expect(places(turned, ligandAtoms)).not.toEqual(places(document, ligandAtoms));
      expect(turned.selection.objectIds).toEqual(document.selection.objectIds);
      // A quarter turn: the lengths within the ligand are kept.
      const length = (of: ChemDraftDocument, a: string, b: string) => {
        const [from, to] = places(of, [a, b]);
        return Math.hypot(from!.x - to!.x, from!.y - to!.y);
      };
      expect(length(turned, "p", "c1")).toBeCloseTo(length(document, "p", "c1"), 6);
    });

  it("turns the whole molecule when the molecule itself is selected", () => {
    const turned = rotateSelection90(selectingHost(drawing), []);
    expect(places(turned, ["pd", "cl"])).not.toEqual(places(drawing, ["pd", "cl"]));
  });

  it("copies the ligand alone, never the whole molecule", () => {
    const scoped = partScopedSelection(selectingHost(drawing), [ligandAndBond]);
    expect(scoped.fragments).toEqual(coveredFragmentSelections(drawing, [ligandAndBond]));
    const payload = createSelectionClipboardPayload(scoped.document, scoped.fragments)!;
    const copied = payload.objects.filter((object): object is MoleculeObject => object.type === "molecule");
    expect(copied).toHaveLength(1);
    expect(copied[0]!.atoms.map(atom => atom.element).sort()).toEqual(["C", "C", "C", "P"]);
    expect(copied[0]!.bonds).toHaveLength(3);
  });

  it.each([["clicked", selectingHost(drawing)], ["box-selected", drawing]])(
    "flips alone when %s, about the P that joins it to the metal, as Rotate 90 turns it: the Pd and Cl stay", (_how, document) => {
      for (const axis of ["horizontal", "vertical"] as const) {
        const flipped = flipSelection(document, [ligandAndBond], axis);
        expect(places(flipped, ["pd", "cl"])).toEqual(places(document, ["pd", "cl"]));
        expect(flipped.selection.objectIds).toEqual(document.selection.objectIds);
        const p = places(document, ["p"])[0]!;
        const mirrored = places(document, ligandAtoms).map(at => axis === "horizontal"
          ? { ...at, x: 2 * p.x - at.x } : { ...at, y: 2 * p.y - at.y });
        places(flipped, ligandAtoms).forEach((at, index) => {
          expect(at.x).toBeCloseTo(mirrored[index]!.x, 6);
          expect(at.y).toBeCloseTo(mirrored[index]!.y, 6);
        });
      }
    });

  it("flips as a whole object when the molecule is selected, or when the parts cover all of it", () => {
    const whole = flipSelection(selectingHost(drawing), [], "horizontal");
    expect(places(whole, ["pd", "cl"])).not.toEqual(places(drawing, ["pd", "cl"]));
    const every: NativeMoleculeSelectionPart = {
      objectId: "m1", kind: "parts", atomIds: ["pd", "cl", ...ligandAtoms], bondIds: []
    };
    expect(places(flipSelection(drawing, [every], "horizontal"), ["pd", "cl", ...ligandAtoms]))
      .toEqual(places(whole, ["pd", "cl", ...ligandAtoms]));
  });

  it("is read by Copy As as the ligand alone; with no part selected the drawing is untouched", () => {
    for (const document of [selectingHost(drawing), drawing]) {
      const scope = copyAsSelectionDocument(document, [ligandAndBond]);
      expect(scope.refusal).toBeUndefined();
      const scoped = scope.document!;
      expect(moleculeOf(scoped).atoms.map(atom => atom.id).sort()).toEqual(["c1", "c2", "c3", "p"]);
      expect(moleculeOf(scoped).bonds.map(bond => bond.id).sort()).toEqual(["b3", "b4", "b5"]);
      expect(scoped.selection.objectIds).toEqual(["m1"]);
      expect(scope.warnings).toEqual([]);
    }
    expect(copyAsSelectionDocument(drawing, [])).toEqual({ document: drawing, warnings: [] });
    expect(copyAsSelectionDocument(drawing, []).document).toBe(drawing);
  });

  it("Copy As warns once of stored stereochemistry the ligand cannot carry, as Copy does", () => {
    const stored: ChemDraftDocument = { ...drawing, pages: [{ ...drawing.pages[0]!, objects: drawing.pages[0]!.objects.map(object =>
      object.type === "molecule" ? { ...object, chemistry: { formula: "C3H9ClPPd", isotopeLabels: [], stereochemistry: ["p:R"], warnings: [] } } : object) }] };
    const scope = copyAsSelectionDocument(stored, [ligandAndBond]);
    expect(scope.warnings).toHaveLength(1);
    expect(scope.warnings[0]).toMatch(/stored stereochemistry/);
    expect(scope.warnings[0]).not.toMatch(/p:R/);
    expect(copyAsSelectionDocument(drawing, [ligandAndBond]).warnings).toEqual([]);
  });

  describe("Copy As and the stored molfile's E/Z, which a molfile may give by coordinates alone", () => {
    const v2000 = (bonds: string[], atomCount: number) => [
      "", "  test", "",
      `${String(atomCount).padStart(3)}${String(bonds.length).padStart(3)}  0  0  0  0  0  0  0  0999 V2000`,
      ...[[0, 0], [1.2, 0.6], [2.4, 0], [3.6, 0.6]].slice(0, atomCount)
        .map(([x, y]) => `${x!.toFixed(4).padStart(10)}${y!.toFixed(4).padStart(10)}${(0).toFixed(4).padStart(10)} C   0  0  0  0  0  0  0  0  0  0  0  0`),
      ...bonds, "M  END"
    ].join("\n");
    const v3000 = (bonds: string[], atomCount: number) => [
      "", "  test", "", "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB", `M  V30 COUNTS ${atomCount} ${bonds.length} 0 0 0`,
      "M  V30 BEGIN ATOM",
      ...[[0, 0], [1.2, 0.6], [2.4, 0], [3.6, 0.6]].slice(0, atomCount).map(([x, y], index) => `M  V30 ${index + 1} C ${x} ${y} 0 0`),
      "M  V30 END ATOM", "M  V30 BEGIN BOND", ...bonds.map((bond, index) => `M  V30 ${index + 1} ${bond}`), "M  V30 END BOND",
      "M  V30 END CTAB", "M  END"
    ].join("\n");
    // but-2-ene, the double bond between the middle atoms, with every bond stereo code 0; and propene, whose double bond is terminal.
    const butene = { v2000: v2000(["  1  2  1  0", "  2  3  2  0", "  3  4  1  0"], 4), v3000: v3000(["1 1 2", "2 2 3", "1 3 4"], 4) };
    const propene = { v2000: v2000(["  1  2  2  0", "  2  3  1  0"], 3), v3000: v3000(["2 1 2", "1 2 3"], 3) };
    const withSource = (format: "molfile-v2000" | "molfile-v3000", structure: string): ChemDraftDocument => ({
      ...drawing, pages: [{ ...drawing.pages[0]!, objects: drawing.pages[0]!.objects.map(object =>
        object.type === "molecule" ? { ...object, structureFormat: format, structure } : object) }]
    });
    it.each(["v2000", "v3000"] as const)("warns once of a %s source whose double bond has a substituent at each end", format => {
      const stored = withSource(`molfile-${format}`, butene[format]);
      expect(copyAsSelectionDocument(stored, [ligandAndBond]).warnings).toHaveLength(1);
      expect(selectionClipboardContents(stored, [ligandAndBond])?.warnings).toHaveLength(1);
    });
    it.each(["v2000", "v3000"] as const)("stays silent for a %s source whose only double bond is terminal", format => {
      const stored = withSource(`molfile-${format}`, propene[format]);
      expect(copyAsSelectionDocument(stored, [ligandAndBond]).warnings).toEqual([]);
      expect(selectionClipboardContents(stored, [ligandAndBond])?.warnings ?? []).toEqual([]);
    });
  });

  it.each([
    ["Rotate 90", (document: ChemDraftDocument) => rotateSelection90(document, [ligandAndBond])],
    ["Flip horizontal", (document: ChemDraftDocument) => flipSelection(document, [ligandAndBond], "horizontal")],
    ["Flip vertical", (document: ChemDraftDocument) => flipSelection(document, [ligandAndBond], "vertical")]
  ])("%s of the ligand of a molecule with a frame rotation leaves the unselected atoms where they are drawn", (_name, run) => {
    const base = metalLigand.build();
    const tilted: ChemDraftDocument = { ...base, pages: [{ ...base.pages[0]!, objects: base.pages[0]!.objects.map(object =>
      object.type === "molecule" ? { ...object, rotation: 45 } : object) }] };
    const drawn = (document: ChemDraftDocument, id: string) => {
      const molecule = moleculeOf(document);
      return transformPointForObject(molecule, molecule.atoms.find(atom => atom.id === id)!);
    };
    const turned = run(tilted);
    expect(turned).not.toBe(tilted);
    for (const id of ["pd", "cl"]) {
      expect(drawn(turned, id).x).toBeCloseTo(drawn(tilted, id).x, 6);
      expect(drawn(turned, id).y).toBeCloseTo(drawn(tilted, id).y, 6);
    }
  });

  it("Copy As refuses a part it cannot build, never copying the whole molecule or the whole page instead", () => {
    // A part naming atoms the molecule does not have builds no fragment.
    const nothingBuilt: NativeMoleculeSelectionPart = { objectId: "m1", kind: "parts", atomIds: ["nope"], bondIds: [] };
    const refused = copyAsSelectionDocument(selectingHost(drawing), [nothingBuilt]);
    expect(refused.document).toBeUndefined();
    expect(refused.refusal).toMatch(/^Copy As refused/);
    // A part of a molecule that is not on the page is not copied as the page either.
    const missing = copyAsSelectionDocument(drawing, [{ objectId: "ghost", kind: "atom", atomId: "x" }]);
    expect(missing.document).toBeUndefined();
    expect(missing.refusal).toMatch(/^Copy As refused/);
  });
});
