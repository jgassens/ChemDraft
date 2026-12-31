// A drawing with an overfull atom (five lines at a carbon, three at a neutral oxygen) as the 3D editor and 3D Workshop
// read its stereo and place its hydrogens, on the real RDKit. Each such drawing is made the way the flat drawing makes
// it: a molecule RDKit draws, and one more bond.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drawSmiles } from "../atomPull/atomPullTestKit";
import { atomPullStandIns, drawnHydrogenCounts } from "../atomPull/engineInput";
import { placeHydrogensOnShape } from "../chemistry3d/hydrogens";
import { refreshNativeSingleBondGraph } from "../documentWorkflow";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { drawingStereo } from "./edit/drawingStereo";
import { overfullAtoms, withReadableValences } from "./fullAtoms";
import { model3dStereoReference } from "./zincStereo";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  rdkit = await ensureRdkit();
}, 60_000);
afterAll(() => resetRdkitForTesting());

/** `smiles` as RDKit draws it, with a single bond added from atom `a` to atom `b` (RDKit's numbering). */
function joined(smiles: string, a: number, b: number): MoleculeObject {
  const molecule = drawSmiles(rdkit, smiles);
  const bonds = [...molecule.bonds, { id: "bond_extra", fromAtomId: molecule.atoms[a]!.id, toAtomId: molecule.atoms[b]!.id, order: "single" as const }];
  return refreshNativeSingleBondGraph(molecule, molecule.atoms, bonds);
}

const idOf = (molecule: MoleculeObject, index: number) => molecule.atoms[index]!.id;
const withAtom = (molecule: MoleculeObject, index: number, change: Partial<MoleculeObject["atoms"][number]>) =>
  ({ ...molecule, atoms: molecule.atoms.map((atom, i) => i === index ? { ...atom, ...change } : atom) });
/** The drawing with every wedge turned to a hash and back: the other hand at each stated center. */
const mirrored = (molecule: MoleculeObject) => ({ ...molecule, bonds: molecule.bonds.map(bond => {
  const style = bond.display?.bondStyle;
  return style === "wedge" || style === "hashed" ? { ...bond, display: { ...bond.display, bondStyle: style === "wedge" ? "hashed" as const : "wedge" as const } } : bond;
}) });

// What was measured: each of these threw "RDKit couldn't verify the drawing's stereochemistry." before.
const OVERFULL: [string, string, number, number, number][] = [
  ["a carbon with five lines", "CC(C)(C)CCC", 1, 6, 1],
  ["a carbonyl carbon with a fourth neighbor", "CC(=O)CCC", 1, 5, 1],
  ["a carbonyl oxygen with three lines", "CC(=O)CCC", 2, 5, 2],
  ["a fluorine with two lines", "FCCCC", 0, 4, 0],
  ["an N+ with five lines", "C[N+](C)(C)CCC", 1, 6, 1],
  ["an O- with two lines", "[O-]CCCC", 0, 4, 0]
];

describe("the stereo reading of a drawing with an overfull atom", () => {
  it.each(OVERFULL)("reads %s: check, centers, double bonds and differs", (_name, smiles, a, b, full) => {
    const molecule = joined(smiles, a, b);
    expect([...overfullAtoms(molecule).keys()]).toEqual([idOf(molecule, full)]);
    const stereo = drawingStereo(rdkit, molecule);
    expect(stereo.centers.size).toBe(0);
    expect(stereo.doubles.size).toBe(0);
    expect(stereo.possibleDoubles!().size).toBe(0);
    expect(stereo.differs!(molecule)).toBeUndefined();
    // Nothing is stated, so any shape passes, a flat one included.
    expect(stereo.check(Float64Array.from(molecule.atoms.flatMap(atom => [atom.x / 30, -atom.y / 30, 0])))).toBeUndefined();
  });

  it.each([["an ammonium with two lines", "C[NH2+]CCC", 1, 4], ["an alkyne end with a fourth line", "C#CCCC", 0, 4]] as const)(
    "reads %s, which is not overfull, as it is: the very same drawing", (_name, smiles, a, b) => {
    const molecule = joined(smiles, a, b);
    expect(overfullAtoms(molecule).size).toBe(0);
    expect(withReadableValences(molecule)).toBe(molecule);
    expect(model3dStereoReference(rdkit, molecule).source).toBe(molecule);
  });

  it("reads wedges and E/Z elsewhere as it reads them without the extra bond", () => {
    // The quaternary carbon (atom 9) takes a fifth line, to a methyl drawn apart (atom 12).
    const smiles = "C/C=C/C[C@H](F)CC(C)(C)C.C";
    const without = drawSmiles(rdkit, smiles);
    const molecule = joined(smiles, 7, 11);
    expect([...overfullAtoms(molecule).keys()]).toEqual([idOf(molecule, 7)]);
    const [before, after] = [drawingStereo(rdkit, without), drawingStereo(rdkit, molecule)];
    expect([...after.centers]).toEqual([idOf(molecule, 4)]);
    expect([...after.centers]).toEqual([...before.centers]);
    expect(after.doubles.size).toBe(1);
    expect([...after.doubles]).toEqual([...before.doubles]);
    expect([...after.possibleDoubles!()]).toEqual([...before.possibleDoubles!()]);
    // The other hand, or the other side of the double bond, is another compound, as it is without the extra bond.
    expect(after.differs!(mirrored(molecule))).toBe("the stereocenter at C5 would invert");
    expect(before.differs!(mirrored(without))).toBe("the stereocenter at C5 would invert");
  });

  it("never reads an overfull atom as a stereocenter, though its stand-in could be one and a wedge starts there", () => {
    // An oxygen with three different neighbors and a wedge from it: as P (its stand-in) RDKit would read a chiral phosphine.
    const smiles = "CCOC.CCC";
    const plain = joined(smiles, 2, 6);
    const wedge = plain.bonds.findIndex(bond => bond.fromAtomId === idOf(plain, 2) && bond.toAtomId === idOf(plain, 3));
    expect(wedge).toBeGreaterThanOrEqual(0);
    const molecule = { ...plain, bonds: plain.bonds.map((bond, i) => i === wedge ? { ...bond, display: { ...bond.display, bondStyle: "wedge" as const } } : bond) };
    expect([...overfullAtoms(molecule).keys()]).toEqual([idOf(molecule, 2)]);
    const stereo = drawingStereo(rdkit, molecule);
    expect(stereo.centers.size).toBe(0);
    expect(stereo.differs!(mirrored(molecule))).toBeUndefined();
    // The same drawing with a real P there is a stereocenter: the stand-in alone, with its wedge, would have lied.
    expect([...drawingStereo(rdkit, withAtom(molecule, 2, { element: "P" })).centers]).toEqual([idOf(molecule, 2)]);
  });

  it("tells two different overfull ligands apart, and an overfull carbon from a drawn P, so a center between them stays one", () => {
    // Atom 1 bears H, a methyl and two groups that differ only in their overfull atom.
    const carbonAndNitrogen = joined("C[C@H](C(C)(C)C)[N+](C)(C)C.C.C", 2, 10);
    const both = { ...carbonAndNitrogen, bonds: [...carbonAndNitrogen.bonds,
      { id: "bond_extra2", fromAtomId: idOf(carbonAndNitrogen, 6), toAtomId: idOf(carbonAndNitrogen, 11), order: "single" as const }] };
    const molecule = refreshNativeSingleBondGraph(both, both.atoms, both.bonds);
    expect([...overfullAtoms(molecule).keys()]).toEqual([idOf(molecule, 2), idOf(molecule, 6)]);
    expect([...drawingStereo(rdkit, molecule).centers]).toEqual([idOf(molecule, 1)]);
    // A carbon with five lines against a phosphorus with five, which is whole: still two different groups.
    const phosphorus = joined("C[C@H](C(C)(C)C)P(C)(C)(C)C.C", 2, 10);
    expect([...overfullAtoms(phosphorus).keys()]).toEqual([idOf(phosphorus, 2)]);
    expect([...drawingStereo(rdkit, phosphorus).centers]).toEqual([idOf(phosphorus, 1)]);
  });

  it("tells an overfull carbon from an overfull nitrogen, and a changed charge, in a drawing that is otherwise the same", () => {
    const molecule = joined("CC(C)(C)CCC", 1, 6);
    const stereo = drawingStereo(rdkit, molecule);
    expect(stereo.differs!(withAtom(molecule, 1, { element: "N", formalCharge: 1 }))).toBe("an atom with more bonds than it can have would change");
    expect(stereo.differs!(withAtom(molecule, 1, { formalCharge: -1 }))).toBe("an atom with more bonds than it can have would change");
    expect(stereo.differs!(withAtom(molecule, 4, { x: molecule.atoms[4]!.x + 3 }))).toBeUndefined();
  });

  it("names an overfull atom as drawn in its messages", () => {
    // The oxygen of C=O takes a second neighbor: the C=O bond now has a side, read from the drawing as any other's.
    const molecule = joined("C/C=C/C(C)=O.C", 5, 6);
    expect([...overfullAtoms(molecule).keys()]).toEqual([idOf(molecule, 5)]);
    expect(model3dStereoReference(rdkit, molecule).source.atoms[5]!.element).toBe("P");
    const stereo = drawingStereo(rdkit, molecule);
    expect(stereo.doubles.size).toBe(2);
    // Its new neighbor drawn on the other side of the C=O bond: the message names the O as drawn, never its stand-in.
    const [c, o, p] = [3, 5, 6].map(i => molecule.atoms[i]!);
    const [dx, dy] = [o!.x - c!.x, o!.y - c!.y];
    const along = ((p!.x - c!.x) * dx + (p!.y - c!.y) * dy) / (dx * dx + dy * dy);
    const other = withAtom(molecule, 6, { x: 2 * (c!.x + along * dx) - p!.x, y: 2 * (c!.y + along * dy) - p!.y });
    expect(stereo.differs!(other)).toMatch(/^the C4=O6 double bond would change its [EZ] geometry$/);
  });
});

describe("RDKit's hydrogens on a shape with an overfull atom", () => {
  it.each(OVERFULL)("give %s none, and every other atom the drawing's count", (_name, smiles, a, b, full) => {
    const molecule = joined(smiles, a, b);
    const molfile = atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, [])).molfile;
    // Before: RDKit refused the molfile.
    expect(rdkit.get_mol(molfile, JSON.stringify({ removeHs: false }))).toBeFalsy();
    const coords = Float64Array.from(molecule.atoms.flatMap((atom, i) => [atom.x / 20, -atom.y / 20, 0.3 * Math.sin(i)]));
    const placed = placeHydrogensOnShape(rdkit, molfile, coords);
    const counts = molecule.atoms.map((_, i) => placed.parents.filter(parent => parent === i).length);
    expect(counts[full]).toBe(0);
    expect(counts).toEqual(drawnHydrogenCounts(molecule));
  });
});
