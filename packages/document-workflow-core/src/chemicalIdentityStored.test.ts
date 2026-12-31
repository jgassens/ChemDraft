// A stored structure is written as it was before typed group labels were read as their groups: the policy that leaves a
// radical beside a label's stated hydrogens as a placeholder belongs to the answers handed out (Copy As, the assistant,
// the CLI), never to what a document stores.
import { describe, expect, it } from "vitest";
import { applyPatch, createEmptyDocument, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import {
  chemicalAnswerSource, chemicalIdentitySource, refreshNativeSingleBondGraph, withImpliedRadicalChemistryRederivedOnOpen
} from "./index";

const atom = (id: string, element: string, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom =>
  ({ id, element, x, y, formalCharge: 0, ...extra });

/**
 * A carbon with a wedge to Br, bonded to Cl, O and a literal "CH2" carrying one radical, its O hydrogen-bonded to a water,
 * beside a stored copy that is not this drawing.
 */
function stale(): MoleculeObject {
  const atoms = [atom("c", "C", 100, 100), atom("br", "Br", 100, 66), atom("cl", "Cl", 70, 117),
    atom("r", "CH2", 130, 117, { labelLiteral: true, markRadicals: 1 }), atom("o", "O", 100, 134), atom("w", "O", 100, 180)];
  const bonds: MoleculeObject["bonds"] = [
    { id: "c-br", fromAtomId: "c", toAtomId: "br", order: "single", display: { bondStyle: "wedge" } },
    { id: "c-cl", fromAtomId: "c", toAtomId: "cl", order: "single" }, { id: "c-r", fromAtomId: "c", toAtomId: "r", order: "single" },
    { id: "c-o", fromAtomId: "c", toAtomId: "o", order: "single" }, { id: "o-w", fromAtomId: "o", toAtomId: "w", order: "hydrogen" }];
  const base: MoleculeObject = { id: "mol", type: "molecule", x: 60, y: 56, width: 90, height: 134, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds };
  return { ...refreshNativeSingleBondGraph(base, atoms, bonds) as MoleculeObject, structureFormat: "smiles", structure: "CC" };
}

/** The V3000 atom lines' symbol and attributes, in order. */
const writtenAtoms = (molfile: string) => molfile.split("\n").flatMap((line) => {
  const match = /^M {2}V30 \d+ (\S+) -?[\d.]+ -?[\d.]+ -?[\d.]+ \d+(.*)$/.exec(line);
  return match ? [`${match[1]}${match[2]}`] : [];
});

/** The table b2998efcc stores for this drawing, byte for byte: the radical carbon itself. */
const STORED = ["", "  ChemDraft", "", "  0  0  0  0  0  0  0  0  0  0999 V3000", "M  V30 BEGIN CTAB", "M  V30 COUNTS 6 4 0 0 1",
  "M  V30 BEGIN ATOM", "M  V30 1 C 100 -100 0 0", "M  V30 2 Br 100 -66 0 0", "M  V30 3 Cl 70 -117 0 0",
  "M  V30 4 C 130 -117 0 0 RAD=2 VAL=3", "M  V30 5 O 100 -134 0 0", "M  V30 6 O 100 -180 0 0", "M  V30 END ATOM",
  "M  V30 BEGIN BOND", "M  V30 1 1 1 2 CFG=1", "M  V30 2 1 1 3", "M  V30 3 1 1 4", "M  V30 4 1 1 5", "M  V30 END BOND",
  "M  V30 END CTAB", "M  END", ""].join("\n");

describe("the stored copy of a hydrogen-bonded molecule with a radical on a spelled label", () => {
  it("is written again on open with the radical carbon, never a placeholder", () => {
    const document = applyPatch(createEmptyDocument({ title: "stored", now: "2026-12-29T00:00:00.000Z" }),
      { op: "addObject", pageId: "page_001", object: stale() });
    const opened = withImpliedRadicalChemistryRederivedOnOpen(document).document.pages[0]!.objects[0] as MoleculeObject;
    expect(opened.structureFormat).toBe("molfile-v3000");
    expect(opened.structure).toBe(STORED);
  });

  it("is what the writer of stored structures writes", () => {
    const warnings: string[] = [];
    expect(chemicalIdentitySource(stale(), warnings, "v3000").molfile).toBe(STORED);
    expect(warnings.join(" ")).not.toContain("radical");
  });

  it("is not what the assistant is answered, which is the warned placeholder Copy As writes", () => {
    const warnings: string[] = [];
    const answer = chemicalAnswerSource(stale(), warnings, "v3000");
    expect(answer.radicalLabelAtomIds).toEqual(["r"]);
    expect(writtenAtoms(answer.molfile)[3]).toMatch(/^R#/);
    expect(warnings.join(" ")).toContain("radical electrons");
  });
});
