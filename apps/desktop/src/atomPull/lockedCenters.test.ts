// Which atoms a pull holds on their side: three ring bonds and a clear side, a nitrogen only where its
// rings forbid it to turn over, and what the engine names as not held.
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

async function shaped(smiles: string | MoleculeObject) {
  const molecule = typeof smiles === "string" ? drawSmiles(rdkit, smiles) : smiles;
  const drawn = await spin3dShape(molecule);
  const placed = placeHydrogensOnShape(rdkit, serializeEngine3dMolfile(molecule, []), drawn);
  return { molecule, placed, shape: Float64Array.from([...drawn, ...placed.coords]) };
}

async function held(smiles: string | MoleculeObject, unheld: readonly number[] = []) {
  const { molecule, placed, shape } = await shaped(smiles);
  const named: Engine3DUnheldStereo[] = unheld.map(atom => ({ kind: "stereocenter", atomIds: [molecule.atoms[atom]!.id] }));
  const centers = lockedCenters(molecule, placed.parents, shape, named);
  return { molecule, shape, centers, labels: centers.map(center => `${molecule.atoms[center.atom]!.element}${center.atom + 1}`) };
}

/** The shape with each three-bonded nitrogen well clear of its neighbors' plane, so only its rings decide. */
function raised(molecule: MoleculeObject, shape: Float64Array): Float64Array {
  const out = shape.slice();
  molecule.atoms.forEach((atom, n) => {
    const near = molecule.bonds.flatMap(bond => [bond.fromAtomId, bond.toAtomId].includes(atom.id)
      ? [molecule.atoms.findIndex(a => a.id === (bond.fromAtomId === atom.id ? bond.toAtomId : bond.fromAtomId))] : []);
    if (atom.element !== "N" || near.length !== 3) return;
    const [a, b, c] = near.map(i => [0, 1, 2].map(axis => shape[3 * i + axis]!));
    const [u, v] = [b!, c!].map(p => p.map((x, axis) => x - a![axis]!));
    const normal = [0, 1, 2].map(i => u![(i + 1) % 3]! * v![(i + 2) % 3]! - u![(i + 2) % 3]! * v![(i + 1) % 3]!);
    const length = Math.hypot(...normal);
    normal.forEach((x, axis) => { out[3 * n + axis] = (a![axis]! + b![axis]! + c![axis]!) / 3 + x / length; });
  });
  return out;
}

describe("lockedCenters", () => {
  // Bridgeheads and small rings are held; an amine its rings let turn over is not.
  it.each([
    ["1-azabicyclo[2.2.1]heptane", "C1CN2CCC1C2", 1],
    ["quinuclidine, [2.2.2]", "C1CN2CCC1CC2", 1],
    ["DABCO", "C1CN2CCN1CC2", 2],
    ["1-azabicyclo[3.2.1]octane", "C1CC2CCN(C1)C2", 1],
    ["1-azabicyclo[3.3.1]nonane", "C1CC2CCCN(C1)C2", 1],
    ["its lactam", "O=C1CCC2CCCN1C2", 1],
    ["1-azabicyclo[4.3.1]decane", "C1CCN2CCCC(C1)C2", 1],
    ["its lactam", "O=C1CCCC2CCCN1C2", 1],
    ["manxine, [3.3.3]", "C1CC2CCCN(C1)CCC2", 1],
    ["1-azaadamantane", "C1C2CC3CC1CN(C2)C3", 1],
    ["hexamethylenetetramine", "C1N2CN3CN1CN(C2)C3", 4],
    ["perhydro-9-azatriptycene", "C1CCC2C(C1)C1C3CCCCC3N2C2CCCCC21", 1],
    ["Tröger's base", "Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3", 2],
    ["ethano-bridged Tröger's base", "c1ccc2c(c1)CN1CCN2Cc2ccccc21", 2],
    ["benzoquinuclidine", "c1ccc2c(c1)C1CCN2CC1", 1],
    ["strychnine (its amine, not its lactam)", "C1CN2CC3=CCO[C@H]4CC(=O)N5[C@H]6[C@H]4[C@H]3C[C@H]2[C@@]61C7=CC=CC=C75", 1],
    ["a penicillin core", "O=C1C[C@@H]2SCCN12", 1],
    ["a carbapenem core", "O=C1C[C@@H]2CC=C(C(=O)O)N12", 1],
    ["a cephem core", "O=C1C[C@@H]2SCC=C(C(=O)O)N12", 1],
    ["an azirino-indoline", "c1ccc2c(c1)CC1CN12", 1],
    ["1-azabicyclo[3.1.0]hex-2-ene", "C1C=CN2CC12", 1],
    ["a cyclazine", "C1=CC2=CC=CC3=CC=CC(=C1)N23", 0],
    ["perhydro-9b-azaphenalene", "C1CC2CCCC3CCCC(C1)N23", 0],
    ["sparteine", "C1CCN2C[C@@H]3C[C@H]([C@H]2C1)CN1CCCC[C@@H]13", 0],
    ["morphine", "CN1CC[C@]23c4c5ccc(O)c4O[C@H]2[C@@H](O)C=C[C@H]3[C@H]1C5", 0],
    ["quinolizidine", "C1CCN2CCCCC2C1", 0],
    ["indolizidine", "C1CCN2CCCC2C1", 0],
    ["julolidine", "c1cc2c3c(c1)CCCN3CCC2", 0],
    ["lilolidine", "c1cc2c3c(c1)CCN3CCC2", 0],
    ["a fused enamine", "C1CCN2C=CCCC2C1", 0],
    ["a fused indoline", "c1ccc2c(c1)CC1CCCN21", 0],
    ["a fused lactam", "O=C1CCC2CCCN12", 0],
    ["pyrrolo[2,1-a]isoquinoline", "c1ccc2c(c1)C=Cn1cccc1-2", 0],
    ["isoindoline fused to piperidine", "c1ccc2c(c1)CN1CCCCC21", 0],
    // Bridgeheads, but in a cage large enough to turn inside out.
    ["a cryptand", "C1COCCOCCN2CCOCCOCCN1CCOCCOCC2", 0]
  ])("holds the nitrogens %s cannot turn over", async (_name, smiles, count) => {
    const { molecule, shape, placed } = await shaped(smiles);
    const centers = lockedCenters(molecule, placed.parents, raised(molecule, shape));
    expect(centers.filter(center => molecule.atoms[center.atom]!.element === "N")).toHaveLength(count);
  });

  it("holds the same nitrogens whichever way the aromatic ring beside one is drawn", async () => {
    const aza = drawSmiles(rdkit, "Cc1ccc2c(c1)CN3c4ncc(C)cc4CN2C3");
    for (const spelling of [aza, otherKekule(aza, [9, 10, 11, 12, 14, 15])]) {
      expect((await held(spelling)).labels).toEqual(["N9", "N18"]);
    }
  });

  it("holds a fused amine's carbon, not its nitrogen, and a fused phosphine's phosphorus", async () => {
    expect((await held("C1CCN2CCCCC2C1")).labels).toEqual(["C9"]);
    expect((await held("C1CCP2CCCCC2C1")).labels).toEqual(["P4", "C9"]);
  });

  it("holds both bridgeheads of bicyclo[2.1.0]pentane and the junctions of decalin, not a flat junction", async () => {
    expect((await held("C[C@@]12CC[C@@H]1C2")).labels).toEqual(["C2", "C5"]);
    expect((await held("C1CC[C@H]2CCCC[C@@H]2C1")).labels).toEqual(["C4", "C9"]);
    expect((await held("c1ccc2ccccc2c1")).labels).toEqual([]);
    // Morphine: its aromatic junctions are flat, its sp3 junctions held.
    expect((await held("CN1CC[C@]23c4c5ccc(O)c4O[C@H]2[C@@H](O)C=C[C@H]3[C@H]1C5")).labels).toEqual(["C14", "C19", "C20"]);
    expect((await held("C1CC2=CCCCC2C1")).labels).toEqual(["C8"]);
  });

  it("holds a center the engine names as not held, if it shows a clear side", async () => {
    expect((await held("C[C@H](N)C(=O)O")).labels).toEqual([]);
    expect((await held("C[C@H](N)C(=O)O", [1])).labels).toEqual(["C2"]);
    // Flat: no side to hold.
    expect((await held("CC(=O)O", [1])).labels).toEqual([]);
  });

  // Atoms along a helix: only the bonds matter for time, not a sensible shape.
  const helix = (molecule: MoleculeObject) => Float64Array.from(molecule.atoms.flatMap((_, i) =>
    [3 * Math.cos(i * 0.7), 3 * Math.sin(i * 0.7), i * 0.4]));

  it("is linear in the molecule: 34 quinolizidine units, 852 atoms, in well under a second", () => {
    const chain = drawSmiles(rdkit, "C1CN2CCCCC2CC1".repeat(34));
    const drawn = helix(chain);
    const placed = placeHydrogensOnShape(rdkit, serializeEngine3dMolfile(chain, []), drawn);
    const shape = Float64Array.from([...drawn, ...placed.coords]);
    expect(shape.length / 3).toBe(852);
    const started = performance.now();
    const centers = lockedCenters(chain, placed.parents, shape);
    expect(performance.now() - started).toBeLessThan(500);
    expect(centers.length).toBeGreaterThan(30);
  });

  it("is linear with many ring nitrogens: 800 atoms of bridged diamines", () => {
    // 100 DABCO units in a row, each bonded to the next.
    const unit = drawSmiles(rdkit, "C1CN2CCN1CC2");
    const chain: MoleculeObject = {
      ...unit,
      atoms: Array.from({ length: 100 }, (_, k) => unit.atoms.map(atom => ({ ...atom, id: `${atom.id}-${k}` }))).flat(),
      bonds: Array.from({ length: 100 }, (_, k) => [
        ...unit.bonds.map(bond => ({ ...bond, id: `${bond.id}-${k}`, fromAtomId: `${bond.fromAtomId}-${k}`, toAtomId: `${bond.toAtomId}-${k}` })),
        ...k ? [{ ...unit.bonds[0]!, id: `link-${k}`, fromAtomId: `${unit.atoms[0]!.id}-${k - 1}`, toAtomId: `${unit.atoms[1]!.id}-${k}` }] : []
      ]).flat()
    };
    const shape = raised(chain, helix(chain));
    const started = performance.now();
    const centers = lockedCenters(chain, [], shape);
    expect(performance.now() - started).toBeLessThan(500);
    expect(centers).toHaveLength(200);
  });

  it("says which junction a mirrored shape turns over, and nothing for the shape itself", async () => {
    const { molecule, shape, centers } = await held("Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3");
    expect(lockedCenterChange(molecule, centers, shape)).toBeUndefined();
    const mirrored = shape.map((value, i) => i % 3 === 2 ? -value : value);
    expect(lockedCenterChange(molecule, centers, mirrored)).toBe("the ring junction at N9 would turn over");
  });
});
