// Which atoms a pull holds on their side, from the shape and the ring bonds alone: three ring bonds and a
// clear tetrahedron or a clear pyramid, and what the engine names as not held.
import { ensureRdkit, resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { Engine3DUnheldStereo } from "@chemdraft/engine3d-api";
import { placeHydrogensOnShape } from "../chemistry3d/hydrogens";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { drawSmiles, otherKekule, spin3dShape } from "./atomPullTestKit";
import { lockedCenterChange, lockedCenters } from "./lockedCenters";

let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  rdkit = await ensureRdkit();
}, 30_000);
afterAll(() => resetRdkitForTesting());

async function held(smiles: string | MoleculeObject, unheld: readonly number[] = []) {
  const molecule = typeof smiles === "string" ? drawSmiles(rdkit, smiles) : smiles;
  const drawn = await spin3dShape(molecule);
  const placed = placeHydrogensOnShape(rdkit, serializeEngine3dMolfile(molecule, []), drawn);
  const shape = Float64Array.from([...drawn, ...placed.coords]);
  const named: Engine3DUnheldStereo[] = unheld.map(atom => ({ kind: "stereocenter", atomIds: [molecule.atoms[atom]!.id] }));
  const centers = lockedCenters(molecule, placed.parents, shape, named);
  return { molecule, shape, centers, labels: centers.map(center => `${molecule.atoms[center.atom]!.element}${center.atom + 1}`) };
}

describe("lockedCenters", () => {
  it("holds the bridgehead nitrogens of Tröger's base and of quinuclidine", async () => {
    expect((await held("Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3")).labels).toEqual(["N9", "N18"]);
    expect((await held("C1CN2CCC1CC2")).labels).toEqual(["N3", "C6"]);
  });

  it("holds the same nitrogens whichever way the aromatic ring beside one is drawn", async () => {
    const aza = drawSmiles(rdkit, "Cc1ccc2c(c1)CN3c4ncc(C)cc4CN2C3");
    const spellings = [aza, otherKekule(aza, [9, 10, 11, 12, 14, 15])];
    // One of the two draws the C=N on the carbon bonded to N9.
    const beside = (molecule: MoleculeObject) => molecule.bonds.some(bond => bond.order === "double" &&
      [bond.fromAtomId, bond.toAtomId].sort().join() === [molecule.atoms[9]!.id, molecule.atoms[10]!.id].sort().join());
    expect(spellings.map(beside).sort()).toEqual([false, true]);
    for (const spelling of spellings) expect((await held(spelling)).labels).toEqual(["N9", "N18"]);
  });

  it("holds a fused amine's nitrogen and carbon: a pull does not make the other form", async () => {
    expect((await held("C1CCN2CCCCC2C1")).labels).toEqual(["N4", "C9"]);
  });

  // These turn over freely, and held, pulls stuck on them: julolidine, two enamines, a fused lactam, and
  // two fused anilines as pyramidal as an alkyl amine (lilolidine, a pyrroloindoline).
  it.each([
    "c1cc2c3c(c1)CCCN3CCC2", "C1CCN2C=CCCC2C1", "C1=C2CCCN2CCC1", "C1CCN2CCCC3=CC=CC1=C23", "O=C1CCC2CCCN12",
    "c1cc2c3c(c1)CCN3CCC2", "c1ccc2c(c1)CC1CCCN21"
  ])("leaves the flattened ring nitrogen of %s free", async smiles => {
    expect((await held(smiles)).labels.filter(label => label.startsWith("N"))).toEqual([]);
  });

  it("still holds an aniline nitrogen that a bridge cages", async () => {
    expect((await held("c1ccc2c(c1)C1CCN2CC1")).labels).toContain("N10");
  });

  it("holds both bridgeheads of bicyclo[2.1.0]pentane and the junctions of decalin, not a flat junction", async () => {
    expect((await held("C[C@@]12CC[C@@H]1C2")).labels).toEqual(["C2", "C5"]);
    expect((await held("C1CC[C@H]2CCCC[C@@H]2C1")).labels).toEqual(["C4", "C9"]);
    expect((await held("c1ccc2ccccc2c1")).labels).toEqual([]);
  });

  it("leaves flat junctions alone: aromatic and alkene carbons, a flat lactam nitrogen", async () => {
    // Strychnine: its lactam N13 is free, its cage amine N3 and sp3 junctions are held.
    const strychnine = (await held("C1CN2CC3=CCO[C@H]4CC(=O)N5[C@H]6[C@H]4[C@H]3C[C@H]2[C@@]61C7=CC=CC=C75")).labels;
    expect(strychnine).toContain("N3");
    expect(strychnine).not.toContain("N13");
    // Morphine: its aromatic junctions C6, C7 and C12 are free, its sp3 junctions held.
    expect((await held("CN1CC[C@]23c4c5ccc(O)c4O[C@H]2[C@@H](O)C=C[C@H]3[C@H]1C5")).labels).toEqual(["C14", "C19", "C20"]);
    expect((await held("C1CC2=CCCCC2C1")).labels).toEqual(["C8"]);
  });

  it("holds a center the engine names as not held, if it shows a clear side", async () => {
    expect((await held("C[C@H](N)C(=O)O")).labels).toEqual([]);
    expect((await held("C[C@H](N)C(=O)O", [1])).labels).toEqual(["C2"]);
    // Flat: no side to hold.
    expect((await held("CC(=O)O", [1])).labels).toEqual([]);
  });

  it("is linear in the molecule: 34 quinolizidine units, 852 atoms, in well under a second", () => {
    const chain = drawSmiles(rdkit, "C1CN2CCCCC2CC1".repeat(34));
    // Atoms along a helix: only the bonds matter here, not a sensible shape.
    const drawn = Float64Array.from(chain.atoms.flatMap((_, i) => [3 * Math.cos(i * 0.7), 3 * Math.sin(i * 0.7), i * 0.4]));
    const placed = placeHydrogensOnShape(rdkit, serializeEngine3dMolfile(chain, []), drawn);
    const shape = Float64Array.from([...drawn, ...placed.coords]);
    expect(shape.length / 3).toBe(852);
    const started = performance.now();
    const centers = lockedCenters(chain, placed.parents, shape);
    expect(performance.now() - started).toBeLessThan(500);
    expect(centers.length).toBeGreaterThan(30);
  });

  it("says which junction a mirrored shape turns over, and nothing for the shape itself", async () => {
    const { molecule, shape, centers } = await held("Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3");
    expect(lockedCenterChange(molecule, centers, shape)).toBeUndefined();
    const mirrored = shape.map((value, i) => i % 3 === 2 ? -value : value);
    expect(lockedCenterChange(molecule, centers, mirrored)).toBe("the ring junction at N9 would turn over");
  });
});
