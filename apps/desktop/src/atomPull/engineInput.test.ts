// The engine's own input for a zinc complex, the hydrogens its donors have, and which metals are refused.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { ZincDrawing, twoZincCore, zincWith, zincWithFourWaters } from "../model3d/zincTestKit";
import { AtomPullUnavailable, assertPullableAtoms, atomPullEngineInput, atomPullStandIns, drawnHydrogenCounts } from "./engineInput";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const bondLines = (molfile: string) => {
  const lines = molfile.split("\n");
  const atoms = Number(lines[3]!.slice(0, 3));
  return lines.slice(4 + atoms, 4 + atoms + Number(lines[3]!.slice(3, 6)));
};
const refusal = (molecule: MoleculeObject): AtomPullUnavailable | undefined => {
  try {
    assertPullableAtoms(molecule, atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, [])).molfile);
    return undefined;
  } catch (error) {
    if (error instanceof AtomPullUnavailable) return error;
    throw error;
  }
};

describe("a zinc complex as the engine gets it", () => {
  it("has plain bonds where the 3D molfile has coordination bonds, and nothing else changed", () => {
    const molecule = twoZincCore();
    const molfile = serializeEngine3dMolfile(molecule, []);
    const parents = drawnHydrogenCounts(molecule).flatMap((count, atom) => new Array<number>(count ?? 0).fill(atom));
    const { input } = atomPullEngineInput(molecule, molfile, { coords: new Float64Array(3 * parents.length), parents });
    const before = bondLines(molfile);
    const after = bondLines(input.molfile);
    expect(before.filter(line => line.slice(6, 9) === "  9")).toHaveLength(8);
    expect(after.slice(0, before.length)).toEqual(before.map(line => line.replace(/^(.{6}) {2}9/, "$1  1")));
    expect(after).toHaveLength(before.length + parents.length);
  });

  it("gives a plain N and a typed NH3 on a dative bond three hydrogens, and pyridine N and zinc none", () => {
    const molecule = twoZincCore();
    const counts = drawnHydrogenCounts(molecule);
    const of = (element: string) => molecule.atoms.flatMap((atom, index) => atom.element === element ? [counts[index]] : []);
    expect(of("N").sort()).toEqual([0, 0, 3, 3]);
    expect(of("NH3")).toEqual([3, 3]);
    expect(of("Zn")).toEqual([0, 0]);
    expect(of("O")).toEqual([0]);
  });
});

describe("the metals pulling takes", () => {
  it("takes a zinc the zinc rules allow", () => {
    expect(refusal(twoZincCore())).toBeUndefined();
    expect(refusal(zincWithFourWaters())).toBeUndefined();
  });

  it("refuses copper as before", () => {
    const zinc = zincWithFourWaters();
    const copper = { ...zinc, atoms: zinc.atoms.map(atom => atom.element === "Zn" ? { ...atom, element: "Cu" } : atom) };
    expect(refusal(copper)).toMatchObject({ code: "metal", message: "pulling a molecule with a metal (Cu) isn't supported" });
  });

  it("refuses any other zinc with the zinc rules' reason", () => {
    expect(refusal(zincWith("O", 7))).toMatchObject({ code: "metal", message: "Zn1 has 7 partners; zinc is modeled with 4 to 6" });
    expect(refusal(zincWith("C", 4))).toMatchObject({ code: "metal", message: "zinc bound to C isn't supported yet" });
  });

  it("takes a zinc with fewer than four partners, which is being built, and a carbon on it", () => {
    expect(refusal(zincWith("O", 3))).toBeUndefined();
    expect(refusal(zincWith("O", 1, { charge: 0 }))).toBeUndefined();
  });

  it("counts no valence for the bond to zinc of a label an atom stands in for", () => {
    const d = new ZincDrawing();
    const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
    for (const [x, y] of [[70, 100], [100, 130], [100, 70]]) d.dative(d.atom({ element: "O", x: x!, y: y! }), zinc);
    const donor = d.atom({ element: "NMe2", labelLiteral: true, x: 130, y: 100 });
    d.bond(donor, d.atom({ element: "C", x: 160, y: 100 }));
    d.dative(donor, zinc);
    expect(refusal(d.molecule())).toBeUndefined();
  });
});
