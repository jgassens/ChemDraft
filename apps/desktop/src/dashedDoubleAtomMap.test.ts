import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { moleculeSourceHasAtomMaps } from "@chemdraft/document-workflow-core";
import { perceiveDoubleBondStereoFromMolfile } from "@chemdraft/ocl-adapter";
import {
  applyMoleculeBondStereo, applyNativeMoleculeBondOrderTarget, applyNativeMoleculeBondOrderValueTarget, mappedCrossedBondRefusal,
  nativeBondOrderTargetRefusal, nativeBondStereoAvailability, openNativeDocument,
  type NativeBondOrderTarget, type NativeBondOrderValue, type NativeDoubleBondToolStyle
} from "./documentWorkflow";

// Atom maps live only in the stored source, and the E/Z lock reads them there. A bond tool that wrote a
// new source first took the maps with it, so the lock never saw them.

const refusal = "Bond not changed: Atom mapping must be removed before changing E/Z";
const fixture = readFileSync(new URL("../../../packages/fixtures/open-double-bonds/atom-mapped.chemdraft", import.meta.url), "utf8");
const moleculeOf = (document: ChemDraftDocument) => document.pages[0]!.objects[0] as MoleculeObject;
/** The atom-mapped but-2-ene with a crossed double bond, its stored molfile put through `edit`. */
const open = (edit: (lines: string[]) => string[] = lines => lines) => {
  const saved = JSON.parse(fixture) as ChemDraftDocument;
  const molecule = moleculeOf(saved);
  molecule.structure = edit(molecule.structure.split("\n")).join("\n");
  return openNativeDocument(JSON.stringify(saved)).document!;
};
const crossed = (document: ChemDraftDocument): NativeBondOrderTarget => {
  const molecule = moleculeOf(document);
  const bond = molecule.bonds.find(candidate => candidate.stereo === "either")!;
  return { objectId: molecule.id, kind: "bond", bondId: bond.id, fromAtomId: bond.fromAtomId, toAtomId: bond.toAtomId, distanceToPointer: 0 };
};
const titled = (lines: string[]) => ["Butene V2000", ...lines.slice(1)];
const unmapped = (lines: string[]) => lines.map((line, index) => index > 3 && index < 8 ? `${line.slice(0, 60)}  0${line.slice(63)}` : line);
const radical = (lines: string[]) => lines.flatMap(line => line === "M  END" ? ["M  RAD  1   1   2", line] : [line]);

describe.each([["with no title", undefined], ["titled Butene V2000", titled]] as const)(
  "the crossed double bond of an atom-mapped molecule %s", (_title, edit) => {
    it.each<[string, NativeBondOrderValue, NativeDoubleBondToolStyle | undefined]>([
      ["the double bond with one dashed line", "double", "dashed-second-line"],
      ["the Double Bond tool", "double", undefined],
      ["the Single Bond order", "single", undefined],
      ["the Triple Bond tool", "triple", undefined]
    ])("refuses %s with the lock's message and stays unchanged", (_name, order, style) => {
      const document = open(edit);
      const before = structuredClone(document);
      expect(applyNativeMoleculeBondOrderValueTarget(document, crossed(document), order, undefined, style)).toBe(document);
      expect(nativeBondOrderTargetRefusal(document, crossed(document), order, style)).toBe(refusal);
      expect(document).toEqual(before);
    });

    it("refuses the order cycle of the Bond tool, which shows the same reason", () => {
      const document = open(edit);
      expect(applyNativeMoleculeBondOrderTarget(document, crossed(document))).toBe(document);
      expect(mappedCrossedBondRefusal(moleculeOf(document), crossed(document).bondId)).toBe(refusal);
    });
  });

describe("the lock holds nothing else", () => {
  it.each([["with no title", undefined], ["titled Butene V2000", titled]] as const)("changes an unmapped crossed bond %s", (_title, edit) => {
    const document = open(lines => (edit ?? (same => same))(unmapped(lines)));
    expect(moleculeSourceHasAtomMaps(moleculeOf(document))).toBe(false);
    expect(mappedCrossedBondRefusal(moleculeOf(document), crossed(document).bondId)).toBeUndefined();
    const single = applyNativeMoleculeBondOrderValueTarget(document, crossed(document), "single");
    expect(moleculeOf(single).bonds.map(bond => bond.order)).toEqual(["single", "single", "single"]);
  });

  it("changes an uncrossed bond of the mapped molecule as before", () => {
    const document = open();
    const { id, bonds } = moleculeOf(document);
    const first = { ...bonds[0]!, bondId: bonds[0]!.id, objectId: id, kind: "bond" as const, distanceToPointer: 0 };
    expect(mappedCrossedBondRefusal(moleculeOf(document), first.bondId)).toBeUndefined();
    expect(moleculeOf(applyNativeMoleculeBondOrderValueTarget(document, first, "double")).bonds[0]!.order).toBe("double");
  });
});

describe("changing E/Z in a molecule whose radical is in the stored MOL alone", () => {
  const changed = (edit: (lines: string[]) => string[]) => {
    const document = open(lines => edit(radical(unmapped(lines))));
    return moleculeOf(applyMoleculeBondStereo(document, [crossed(document)], "geometry", perceiveDoubleBondStereoFromMolfile)).structure;
  };

  it("keeps the radical of a MOL that has no title line", () => {
    expect(changed(lines => lines.slice(1))).toBe(changed(lines => lines));
    expect(changed(lines => lines.slice(1))).toContain("M  RAD  1   1   2");
  });

  it("never writes a radical that only a comment line spells", () => {
    const document = open(lines => titled(unmapped(lines)).map((line, index) => index === 2 ? "M  RAD  1   1   2" : line));
    expect(nativeBondStereoAvailability(document, [crossed(document)], perceiveDoubleBondStereoFromMolfile).geometryDisabledReason)
      .toBe("Cannot preserve all stored properties while changing E/Z");
  });
});
