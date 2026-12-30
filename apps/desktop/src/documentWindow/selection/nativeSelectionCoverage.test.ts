import { moleculeToMolfileV2000, moleculeToMolfileV3000, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { readMolfilePasteTable } from "@chemdraft/clipboard-adapter";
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

  describe("Copy As and a stored molfile's double bonds that cannot carry E/Z", () => {
    /** A V2000 molfile of the atoms `[element, x, y]` and bonds `[from, to, order]` (1-based atoms), every bond stereo code 0. */
    const molfile = (atoms: [string, number, number][], bonds: [number, number, number][]) => [
      "", "  test", "",
      `${String(atoms.length).padStart(3)}${String(bonds.length).padStart(3)}  0  0  0  0  0  0  0  0999 V2000`,
      ...atoms.map(([element, x, y]) => `${x.toFixed(4).padStart(10)}${y.toFixed(4).padStart(10)}${(0).toFixed(4).padStart(10)} ${element.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`),
      ...bonds.map(([from, to, order]) => `${String(from).padStart(3)}${String(to).padStart(3)}${String(order).padStart(3)}  0`),
      "M  END"
    ].join("\n");
    const stored = (structure: string): ChemDraftDocument => ({
      ...drawing, pages: [{ ...drawing.pages[0]!, objects: drawing.pages[0]!.objects.map(object =>
        object.type === "molecule" ? { ...object, structureFormat: "molfile-v2000" as const, structure } : object) }]
    });
    const ring = (size: number): [string, number, number][] => Array.from({ length: size }, (_, index) =>
      ["C", Math.cos(2 * Math.PI * index / size) * 1.4, Math.sin(2 * Math.PI * index / size) * 1.4]);
    const around = (size: number, doubles: number[]): [number, number, number][] => Array.from({ length: size }, (_, index) =>
      [index + 1, (index + 1) % size + 1, doubles.includes(index) ? 2 : 1]);
    const warnings = (structure: string) => ({
      copyAs: copyAsSelectionDocument(stored(structure), [ligandAndBond]).warnings,
      copy: selectionClipboardContents(stored(structure), [ligandAndBond])?.warnings ?? []
    });

    it("stay silent for a Kekule benzene, a cyclohexene and an ethylene with explicit hydrogens", () => {
      const kekule = molfile(ring(6), around(6, [0, 2, 4]));
      const cyclohexene = molfile(ring(6), around(6, [0]));
      const ethylene = molfile([["C", 0, 0], ["C", 1.3, 0], ["H", -0.5, 0.9], ["H", -0.5, -0.9], ["H", 1.8, 0.9], ["H", 1.8, -0.9]],
        [[1, 2, 2], [1, 3, 1], [1, 4, 1], [2, 5, 1], [2, 6, 1]]);
      for (const structure of [kekule, cyclohexene, ethylene]) expect(warnings(structure)).toEqual({ copyAs: [], copy: [] });
    });

    it("stay silent for a double bond in a ring of 3 to 7 atoms, and warn for one in a ring of 8", () => {
      for (const size of [3, 4, 5, 6, 7]) expect(warnings(molfile(ring(size), around(size, [0]))), `ring of ${size}`).toEqual({ copyAs: [], copy: [] });
      const cyclooctene = warnings(molfile(ring(8), around(8, [0])));
      expect(cyclooctene.copyAs).toHaveLength(1);
      expect(cyclooctene.copy).toHaveLength(1);
    });

    it("still warn for an acyclic double bond with a carbon at each end, with or without explicit hydrogens", () => {
      const butene = molfile([["C", 0, 0], ["C", 1.2, 0.6], ["C", 2.4, 0], ["C", 3.6, 0.6]], [[1, 2, 1], [2, 3, 2], [3, 4, 1]]);
      const withHydrogens = molfile(
        [["C", 0, 0], ["C", 1.2, 0.6], ["C", 2.4, 0], ["C", 3.6, 0.6], ["H", 1.2, 1.6], ["H", 2.4, -1]],
        [[1, 2, 1], [2, 3, 2], [3, 4, 1], [2, 5, 1], [3, 6, 1]]);
      for (const structure of [butene, withHydrogens]) {
        expect(warnings(structure).copyAs).toHaveLength(1);
        expect(warnings(structure).copy).toHaveLength(1);
      }
    });

    it("stay silent for a double bond with only hydrogens at one end, as in propene with explicit hydrogens", () => {
      // Propene with explicit hydrogens: the terminal CH2 has only hydrogens besides the double bond.
      const propene = molfile([["C", 0, 0], ["C", 1.2, 0.6], ["C", 2.4, 0], ["H", 1.2, 1.6], ["H", 2.4, -1]],
        [[1, 2, 1], [2, 3, 2], [2, 4, 1], [3, 5, 1]]);
      expect(warnings(propene)).toEqual({ copyAs: [], copy: [] });
    });

    it("warns for a partly read molfile, which cannot be shown to hold no stereo", () => {
      const propene = molfile([["C", 0, 0], ["C", 1.2, 0.6], ["C", 2.4, 0]], [[1, 2, 2], [2, 3, 1]]);
      expect(warnings(propene)).toEqual({ copyAs: [], copy: [] });
      // One bond line carries a nonzero field the reader does not take, and the counts line names a third bond that is absent.
      const unreadBond = propene.replace("  2  3  1  0", "  2  3  1  0  0  1");
      const wrongCount = propene.replace("  3  2  0", "  3  3  0");
      for (const structure of [unreadBond, wrongCount]) {
        expect(warnings(structure).copyAs).toHaveLength(1);
        expect(warnings(structure).copy).toHaveLength(1);
      }
    });

    it("stays silent for a part copy of an app-written molfile with a charge or an abbreviation S-group, in V2000 and V3000", () => {
      const host = moleculeOf(drawing);
      const charged: MoleculeObject = { ...host, atoms: host.atoms.map(atom => atom.id === "cl" ? { ...atom, formalCharge: -1 } : atom) };
      const options = { kekuleBondOrders: new Map<string, number>(), superatomGroups: [{ label: "PMe3", atomIds: ligandAtoms }] };
      for (const [write, format] of [[moleculeToMolfileV2000, "molfile-v2000"], [moleculeToMolfileV3000, "molfile-v3000"]] as const) {
        for (const molecule of [charged, host]) {
          const structure = write(molecule, options).contents;
          // The writer's S-group lines are skipped records, yet no atom or bond record is unread.
          const table = readMolfilePasteTable(structure, format);
          expect(table.unreadRecords, `${format} S-group`).toBe(true);
          expect(table.unreadStructure, format).toBe(false);
          const asStored = { ...drawing, pages: [{ ...drawing.pages[0]!, objects: drawing.pages[0]!.objects.map(object =>
            object.type === "molecule" ? { ...object, structureFormat: format, structure } : object) }] };
          expect(copyAsSelectionDocument(asStored, [ligandAndBond]).warnings, format).toEqual([]);
          expect(selectionClipboardContents(asStored, [ligandAndBond])?.warnings ?? [], format).toEqual([]);
        }
      }
    });

    it("warns for a V3000 molfile with an unreadable bond line and for a V3000 count mismatch", () => {
      const v3000 = moleculeToMolfileV3000(moleculeOf(drawing), { kekuleBondOrders: new Map() }).contents;
      const asStored = (structure: string) => ({ ...drawing, pages: [{ ...drawing.pages[0]!, objects: drawing.pages[0]!.objects.map(object =>
        object.type === "molecule" ? { ...object, structureFormat: "molfile-v3000" as const, structure } : object) }] });
      const badBond = v3000.replace(/^(M {2}V30 1 1 \d+ \d+)/m, "$1 CFG=9");
      const badCount = v3000.replace(/^(M {2}V30 COUNTS )\d+/m, "$1 99");
      for (const structure of [badBond, badCount]) {
        expect(structure).not.toBe(v3000);
        expect(copyAsSelectionDocument(asStored(structure), [ligandAndBond]).warnings).toHaveLength(1);
      }
    });

    it("does not close a ring through a hydrogen bond (bond type 10) when exempting small rings", () => {
      const atoms: [string, number, number][] = [["C", 0, 0], ["C", 1.2, 0.6], ["C", 2.4, 0], ["C", 3.6, 0.6]];
      const butene = molfile(atoms, [[1, 2, 1], [2, 3, 2], [3, 4, 1]]);
      expect(warnings(butene).copyAs).toHaveLength(1);
      const closedByHydrogenBond = molfile(atoms, [[1, 2, 1], [2, 3, 2], [3, 4, 1], [1, 4, 10]]);
      expect(warnings(closedByHydrogenBond).copyAs).toHaveLength(1);
      expect(warnings(closedByHydrogenBond).copy).toHaveLength(1);
    });

    it("warns for CHD=CH-CH3, whether the deuterium is spelled D or is an H with a mass difference", () => {
      // C1(=C2) carries one hydrogen and one deuterium, C2 carries a hydrogen and the methyl: a real E/Z double bond.
      const atoms = (heavy: string): [string, number, number][] =>
        [["C", 0, 0], ["C", 1.2, 0.6], ["C", 2.4, 0], ["H", -0.5, 0.9], [heavy, -0.5, -0.9], ["H", 1.2, 1.6]];
      const bonds: [number, number, number][] = [[1, 2, 2], [2, 3, 1], [1, 4, 1], [1, 5, 1], [2, 6, 1]];
      const spelled = molfile(atoms("D"), bonds);
      // The same molfile with the fifth atom written as H with mass difference +1 (columns 35-36).
      const massDifference = molfile(atoms("H"), bonds).split("\n").map((line, index) =>
        index === 4 + 4 ? line.slice(0, 34) + " 1" + line.slice(36) : line).join("\n");
      const isotopeRecord = molfile(atoms("H"), bonds).replace("M  END", "M  ISO  1   5   2\nM  END");
      for (const structure of [spelled, massDifference, isotopeRecord]) {
        expect(warnings(structure).copyAs).toHaveLength(1);
        expect(warnings(structure).copy).toHaveLength(1);
      }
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

  describe("partial Flip mirrors along the page's axes, not the molecule's own", () => {
    const turnedBy = (rotation: number): ChemDraftDocument => {
      const base = metalLigand.build();
      return { ...base, pages: [{ ...base.pages[0]!, objects: base.pages[0]!.objects.map(object =>
        object.type === "molecule" ? { ...object, rotation } : object) }] };
    };
    const onScreen = (document: ChemDraftDocument, id: string) => {
      const molecule = moleculeOf(document);
      return transformPointForObject(molecule, molecule.atoms.find(atom => atom.id === id)!);
    };

    it.each([0, 45, 90, 135, -30])("at %s degrees Flip Horizontal mirrors left-right on screen and Flip Vertical top-bottom", rotation => {
      const tilted = turnedBy(rotation);
      const pivot = onScreen(tilted, "p");
      for (const axis of ["horizontal", "vertical"] as const) {
        const flipped = flipSelection(tilted, [ligandAndBond], axis);
        expect(flipped).not.toBe(tilted);
        for (const id of ligandAtoms) {
          const was = onScreen(tilted, id), now = onScreen(flipped, id);
          expect(now.x).toBeCloseTo(axis === "horizontal" ? 2 * pivot.x - was.x : was.x, 6);
          expect(now.y).toBeCloseTo(axis === "vertical" ? 2 * pivot.y - was.y : was.y, 6);
        }
        for (const id of ["pd", "cl"]) {
          expect(onScreen(flipped, id).x).toBeCloseTo(onScreen(tilted, id).x, 6);
          expect(onScreen(flipped, id).y).toBeCloseTo(onScreen(tilted, id).y, 6);
        }
      }
    });

    it.each([30, 90])("a partial Flip with no single junction atom, twice, returns every atom at %s degrees", rotation => {
      // Pd and P each have an unselected neighbour (Cl, the third carbon): two junctions, so no junction pivot. The atoms are
      // not in a line, so their box in the molecule's own frame is not their box on the page once the molecule is turned.
      const selected = ["pd", "p", "c1", "c2"];
      const midChain: NativeMoleculeSelectionPart = { objectId: "m1", kind: "parts", atomIds: selected, bondIds: ["b2", "b3", "b4"] };
      const tilted = turnedBy(rotation);
      for (const axis of ["horizontal", "vertical"] as const) {
        const once = flipSelection(tilted, [midChain], axis);
        expect(once).not.toBe(tilted);
        const twice = flipSelection(once, [midChain], axis);
        for (const atom of moleculeOf(tilted).atoms) {
          const back = moleculeOf(twice).atoms.find(candidate => candidate.id === atom.id)!;
          expect(back.x, `${atom.id} x, ${axis}`).toBeCloseTo(atom.x, 6);
          expect(back.y, `${atom.id} y, ${axis}`).toBeCloseTo(atom.y, 6);
        }
        // The selected atoms' page box is where the mirror stands: it maps onto itself.
        const box = (document: ChemDraftDocument) => {
          const at = selected.map(id => onScreen(document, id));
          return { x: [Math.min(...at.map(p => p.x)), Math.max(...at.map(p => p.x))], y: [Math.min(...at.map(p => p.y)), Math.max(...at.map(p => p.y))] };
        };
        expect(box(once).x[0]).toBeCloseTo(box(tilted).x[0]!, 6);
        expect(box(once).x[1]).toBeCloseTo(box(tilted).x[1]!, 6);
        expect(box(once).y[0]).toBeCloseTo(box(tilted).y[0]!, 6);
        expect(box(once).y[1]).toBeCloseTo(box(tilted).y[1]!, 6);
      }
    });

    it("leaves an unrotated molecule's partial Flip exactly as the molecule's own frame had it", () => {
      const plain = turnedBy(0);
      const p = places(plain, ["p"])[0]!;
      const flipped = flipSelection(plain, [ligandAndBond], "horizontal");
      expect(places(flipped, ligandAtoms)).toEqual(places(plain, ligandAtoms).map(at => ({ ...at, x: 2 * p.x - at.x })));
      expect(places(flipped, ["pd", "cl"])).toEqual(places(plain, ["pd", "cl"]));
    });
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
