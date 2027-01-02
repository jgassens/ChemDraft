// Overfull atoms, as the flat drawing's badge tells them, and their stand-ins for reading. A fake RDKit that answers the
// probe (a tiny molfile of one atom and its carbons) by a rule: what the real one reads is in fullAtoms.real.test.ts.
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { describe, expect, it } from "vitest";
import { nativeMoleculeInvalidAtomStates } from "../documentWorkflow";
import { drawn } from "./edit/editTestKit";
import { overfullAtoms, overfullChange, withReadableValences } from "./fullAtoms";

/** A center (atom 1) with `ligands` around it on the page, each bonded to it singly; `charge` on the center. */
function star(center: string, ligands: string[], charge = 0, extra: [number, number, number?, number?][] = []): MoleculeObject {
  const atoms: [string, number, number][] = [[center, 0, 0], ...ligands.map((element, i): [string, number, number] =>
    [element, 30 * Math.cos((2 * Math.PI * i) / ligands.length), 30 * Math.sin((2 * Math.PI * i) / ligands.length)])];
  const chg = charge ? `M  CHG  1   1${String(charge).padStart(4)}` : "";
  return drawn(atoms, [...ligands.map((_, i): [number, number] => [1, i + 2]), ...extra], chg);
}

/** A fake RDKit: the molfiles it was asked, and a refusal for every probe unless `reads` says the probe's center is read. */
function fakeRdkit(reads: (molfile: string) => boolean = () => false) {
  const asked: string[] = [];
  const rdkit = { get_mol: (molfile: string) => {
    asked.push(molfile);
    return reads(molfile) ? { delete: () => undefined } : null;
  } } as unknown as RdkitMinimalModule;
  return { rdkit, asked };
}
/** The element symbol of the first atom of a probe molfile. */
const centerOf = (molfile: string) => molfile.split("\n")[4]!.slice(31, 34).trim();

const ids = (molecule: MoleculeObject, ...indices: number[]) => indices.map(i => molecule.atoms[i]!.id);

describe("overfull atoms", () => {
  it("are the atoms the badge refuses for more lines than their element and charge can have, with their lines", () => {
    const cases: [MoleculeObject, number][] = [
      [star("C", ["C", "C", "C", "C", "C"]), 5],
      [star("O", ["C", "C", "C"]), 3],
      [star("F", ["C", "C"]), 2],
      [star("N", ["C", "C", "C", "C", "C"], 1), 5],
      [star("O", ["C", "C"], -1), 2],
      // A carbonyl carbon with a fourth neighbor: four lines and a double bond.
      [drawn([["C", 0, 0], ["O", 0, -30], ["C", 30, 0], ["C", -30, 0], ["C", 0, 30]], [[1, 2, 2], [1, 3], [1, 4], [1, 5]]), 5]
    ];
    for (const [molecule, lines] of cases) {
      expect([...overfullAtoms(molecule)]).toEqual([[molecule.atoms[0]!.id, lines]]);
      expect(nativeMoleculeInvalidAtomStates(molecule).map(state => state.atomId)).toEqual([molecule.atoms[0]!.id]);
    }
  });

  it("are none where the drawing is whole: an ammonium, hypervalent P and S, an alkyne end, a lone atom", () => {
    for (const molecule of [
      star("N", ["C", "C"], 1), star("N", ["C", "C", "C", "C"], 1), star("P", ["C", "C", "C", "C", "C"]),
      star("S", ["C", "C", "C", "C"]), star("S", ["C", "C", "C", "C", "C", "C"]),
      drawn([["C", 0, 0], ["C", 30, 0], ["C", 60, 10]], [[1, 2, 3], [2, 3]]), drawn([["C", 0, 0]], [])
    ]) expect(overfullAtoms(molecule).size).toBe(0);
  });

  it("are not a label with too many bonds, a metal, or an atom badged for something else", () => {
    // A typed "OH" with two bonds is a label Spin 3D refuses with its own words; an iron with four is no badge at all.
    const oh = star("C", ["C", "C"]);
    const typed = { ...oh, atoms: oh.atoms.map((atom, i) => i === 1 ? { ...atom, element: "OH", labelLiteral: true } : atom) };
    expect(overfullAtoms(typed).size).toBe(0);
    expect(overfullAtoms(star("Fe", ["C", "C", "C", "C"])).size).toBe(0);
    const stated = star("C", ["C", "C"]);
    const withCount = { ...stated, atoms: stated.atoms.map((atom, i) => i === 0 ? { ...atom, hydrogenCount: 1 } : atom) };
    expect(nativeMoleculeInvalidAtomStates(withCount)).toHaveLength(1);
    expect(overfullAtoms(withCount).size).toBe(0);
  });
});

describe("the reading of a drawing with overfull atoms", () => {
  it("is the very same object for a drawing without one", () => {
    const molecule = star("C", ["C", "C", "C", "C"]);
    const { rdkit, asked } = fakeRdkit();
    expect(withReadableValences(rdkit, molecule)).toBe(molecule);
    expect(asked).toEqual([]);
  });

  it("has the same atoms in the same order, ids and places, each overfull one written as P or S with no hydrogen", () => {
    const molecule = star("C", ["C", "C", "C", "C", "C"]);
    const read = withReadableValences(fakeRdkit().rdkit, molecule);
    expect(read.atoms.map(atom => [atom.id, atom.x, atom.y])).toEqual(molecule.atoms.map(atom => [atom.id, atom.x, atom.y]));
    expect(read.bonds).toEqual(molecule.bonds);
    expect(read.atoms[0]).toMatchObject({ element: "P", formalCharge: 0, hydrogenCount: 0, isotope: 1000 });
    expect(read.atoms.slice(1)).toEqual(molecule.atoms.slice(1));
    // An even number of lines: S. A charge and radicals go into the mass number, not the atom.
    const oxide = withReadableValences(fakeRdkit().rdkit, star("O", ["C", "C"], -1)).atoms[0]!;
    expect(oxide).toMatchObject({ element: "S", formalCharge: 0, hydrogenCount: 0, isotope: 1000 });
    expect(oxide.markRadicals).toBeUndefined();
  });

  it("gives each kind of overfull atom its own mass number, above every mass drawn, and one kind one number", () => {
    // Four carbons with five lines each, far apart: a plain one, an N+, another plain one and a 13C.
    const atoms: [string, number, number][] = [];
    const bonds: [number, number][] = [];
    for (let k = 0; k < 4; k++) {
      atoms.push([k === 1 ? "N" : "C", 200 * k, 0]);
      for (let i = 0; i < 5; i++) {
        atoms.push(["C", 200 * k + 30 * Math.cos((2 * Math.PI * i) / 5), 30 * Math.sin((2 * Math.PI * i) / 5)]);
        bonds.push([6 * k + 1, atoms.length]);
      }
    }
    const molecule = drawn(atoms, bonds, ["M  CHG  1   7   1", "M  ISO  1  19  13"].join("\n"));
    expect([...overfullAtoms(molecule).keys()]).toEqual(ids(molecule, 0, 6, 12, 18));
    // Sorted by kind: "C", then "C" (isotope 13), then "N" (charge +1).
    const masses = (each: MoleculeObject) => [0, 6, 12, 18].map(i => withReadableValences(fakeRdkit().rdkit, each).atoms[i]!.isotope);
    expect(masses(molecule)).toEqual([1000, 1002, 1000, 1001]);
    // A drawn mass at or above the first stand-in's moves them all above it.
    const heavy = { ...molecule, atoms: molecule.atoms.map((atom, i) => i === 3 ? { ...atom, isotope: 1200 } : atom) };
    expect(masses(heavy)).toEqual([1201, 1203, 1201, 1202]);
  });

  it("leaves out a wedge or hash that starts at an overfull atom, and keeps one that only ends there", () => {
    const molecule = drawn([["O", 0, 0], ["C", 30, 0], ["C", -30, 0], ["C", 0, 30], ["C", 10, -30], ["F", 40, -40]],
      [[1, 2, 1, 1], [1, 3], [1, 4], [5, 1, 1, 6], [5, 6]]);
    expect([...overfullAtoms(molecule).keys()]).toEqual(ids(molecule, 0));
    const read = withReadableValences(fakeRdkit().rdkit, molecule);
    expect(read.bonds[0]!.display?.bondStyle).toBeUndefined();
    expect(molecule.bonds[0]!.display?.bondStyle).toBe("wedge");
    expect(molecule.bonds[3]!.display?.bondStyle).toBe("hashed");
    expect(read.bonds.slice(1)).toEqual(molecule.bonds.slice(1));
  });
});

describe("the reading of an overfull atom RDKit reads as it stands", () => {
  // A sulfoxonium's S+: five lines (a double bond and three single ones, the badge says), wedge from the sulfur.
  const sulfoxonium = () => drawn([["S", 0, 0], ["C", 30, 0], ["C", -30, 0], ["O", 0, 30], ["C", 0, -30]],
    [[1, 2, 1, 1], [1, 3], [1, 4, 2], [1, 5]], "M  CHG  1   1   1");

  it("is left exactly as drawn, wedge too, and is asked of RDKit with its own lines", () => {
    const molecule = sulfoxonium();
    expect([...overfullAtoms(molecule).keys()]).toEqual(ids(molecule, 0));
    const { rdkit, asked } = fakeRdkit(molfile => centerOf(molfile) === "S");
    expect(withReadableValences(rdkit, molecule)).toBe(molecule);
    expect(molecule.bonds[0]!.display?.bondStyle).toBe("wedge");
    // One carbon at each line, by the bond order it has: three singles and a double; charge and no radical.
    expect(asked).toHaveLength(1);
    const lines = asked[0]!.split("\n");
    expect(lines[3]).toMatch(/^  5  4/);
    expect(lines.slice(4, 9).map(line => line.slice(31, 34).trim())).toEqual(["S", "C", "C", "C", "C"]);
    expect(lines.slice(9, 13).map(line => line.slice(0, 9))).toEqual(["  1  2  1", "  1  3  1", "  1  4  2", "  1  5  1"]);
    expect(lines).toContain("M  CHG  1   1   1");
    expect(lines.some(line => line.startsWith("M  RAD"))).toBe(false);
  });

  it("stays as drawn when another atom of the molecule is stood in for, which loses its own wedge only", () => {
    // The sulfoxonium and, apart from it, a carbon with five lines and a wedge of its own.
    const near = sulfoxonium();
    const far = drawn([["C", 300, 0], ["C", 330, 0], ["C", 270, 0], ["C", 300, 30], ["C", 300, -30], ["C", 330, 30]],
      [[1, 2, 1, 1], [1, 3], [1, 4], [1, 5], [1, 6]]);
    const molecule: MoleculeObject = { ...near, atoms: [...near.atoms, ...far.atoms.map(atom => ({ ...atom, id: `far_${atom.id}` }))],
      bonds: [...near.bonds, ...far.bonds.map(bond => ({ ...bond, id: `far_${bond.id}`, fromAtomId: `far_${bond.fromAtomId}`, toAtomId: `far_${bond.toAtomId}` }))] };
    expect([...overfullAtoms(molecule).keys()]).toEqual([near.atoms[0]!.id, `far_${far.atoms[0]!.id}`]);
    const read = withReadableValences(fakeRdkit(molfile => centerOf(molfile) === "S").rdkit, molecule);
    expect(read.atoms[0]).toBe(molecule.atoms[0]);
    expect(read.bonds[0]).toBe(molecule.bonds[0]);
    expect(read.atoms[5]).toMatchObject({ element: "P", isotope: 1000 });
    expect(read.bonds[4]!.display?.bondStyle).toBeUndefined();
  });

  it("is asked once for a kind of atom, though many in the molecule, or many molecules, have it", () => {
    const { rdkit, asked } = fakeRdkit();
    const five = star("C", ["C", "C", "C", "C", "C"]);
    withReadableValences(rdkit, five);
    withReadableValences(rdkit, five);
    withReadableValences(rdkit, star("C", ["C", "C", "C", "C", "C"]));
    expect(asked).toHaveLength(1);
    // Another charge, other bond orders or radicals are other kinds; the neighbors are not.
    withReadableValences(rdkit, star("N", ["C", "C", "C", "C", "C"], 1));
    withReadableValences(rdkit, drawn([["C", 0, 0], ["O", 0, -30], ["C", 30, 0], ["C", -30, 0], ["C", 0, 30]], [[1, 2, 2], [1, 3], [1, 4], [1, 5]]));
    withReadableValences(rdkit, star("C", ["N", "O", "F", "C", "C"]));
    expect(asked).toHaveLength(3);
    // The answers belong to one RDKit module.
    withReadableValences(fakeRdkit().rdkit, five);
    expect(asked).toHaveLength(3);
  });
});

describe("a change of overfull atoms", () => {
  it("is none for the same drawing, and said for another element or charge in the same place", () => {
    const carbon = star("C", ["C", "C", "C", "C", "C"]);
    expect(overfullChange(carbon, carbon)).toBeUndefined();
    expect(overfullChange(carbon, { ...carbon, atoms: carbon.atoms.map((atom, i) => i === 1 ? { ...atom, x: atom.x + 5 } : atom) })).toBeUndefined();
    const nitrogen = { ...carbon, atoms: carbon.atoms.map((atom, i) => i === 0 ? { ...atom, element: "N", formalCharge: 1 } : atom) };
    expect(overfullChange(carbon, nitrogen)).toBe("an atom with more bonds than it can have would change");
    const cation = { ...carbon, atoms: carbon.atoms.map((atom, i) => i === 0 ? { ...atom, formalCharge: 1 } : atom) };
    expect(overfullChange(carbon, cation)).toBeDefined();
  });
});
