// Which ring junctions a pull holds on their side: bridged ones (a nitrogen included) and fused carbons,
// never a fused nitrogen that inverts by itself, and never a flat one.
import { ensureRdkit, resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { placeHydrogensOnShape } from "../chemistry3d/hydrogens";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { drawSmiles, spin3dShape } from "./atomPullTestKit";
import { lockedCenterChange, lockedCenters } from "./lockedCenters";

let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  rdkit = await ensureRdkit();
}, 30_000);
afterAll(() => resetRdkitForTesting());

async function held(smiles: string) {
  const molecule = drawSmiles(rdkit, smiles);
  const drawn = await spin3dShape(molecule);
  const placed = placeHydrogensOnShape(rdkit, serializeEngine3dMolfile(molecule, []), drawn);
  const shape = Float64Array.from([...drawn, ...placed.coords]);
  const centers = lockedCenters(molecule, placed.parents, shape);
  return { molecule, shape, centers, labels: centers.map(center => `${molecule.atoms[center.atom]!.element}${center.atom + 1}`) };
}

describe("lockedCenters", () => {
  it("holds the bridgehead nitrogens of Tröger's base and of quinuclidine", async () => {
    expect((await held("Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3")).labels).toEqual(["N9", "N18"]);
    expect((await held("C1CN2CCC1CC2")).labels).toEqual(["N3", "C6"]);
  });

  it("leaves a fused nitrogen free to invert, and holds the fused carbon beside it", async () => {
    expect((await held("C1CCN2CCCCC2C1")).labels).toEqual(["C9"]);
  });

  it("holds both bridgeheads of bicyclo[2.1.0]pentane and the junctions of decalin, not a flat junction", async () => {
    expect((await held("C[C@@]12CC[C@@H]1C2")).labels).toEqual(["C2", "C5"]);
    expect((await held("C1CC[C@H]2CCCC[C@@H]2C1")).labels).toEqual(["C4", "C9"]);
    expect((await held("c1ccc2ccccc2c1")).labels).toEqual([]);
  });

  it("leaves sp2 junctions alone: aromatic and alkene carbons, a lactam nitrogen", async () => {
    // Strychnine: its lactam N13 is free, its cage amine N3 and sp3 junctions are held.
    const strychnine = (await held("C1CN2CC3=CCO[C@H]4CC(=O)N5[C@H]6[C@H]4[C@H]3C[C@H]2[C@@]61C7=CC=CC=C75")).labels;
    expect(strychnine).toContain("N3");
    expect(strychnine).not.toContain("N13");
    // Morphine: its aromatic junctions C6, C7 and C12 are free, its sp3 junctions held.
    expect((await held("CN1CC[C@]23c4c5ccc(O)c4O[C@H]2[C@@H](O)C=C[C@H]3[C@H]1C5")).labels).toEqual(["C14", "C19", "C20"]);
    expect((await held("C1CC2=CCCCC2C1")).labels).toEqual(["C8"]);
  });

  it("says which junction a mirrored shape turns over, and nothing for the shape itself", async () => {
    const { molecule, shape, centers } = await held("Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3");
    expect(lockedCenterChange(molecule, centers, shape)).toBeUndefined();
    const mirrored = shape.map((value, i) => i % 3 === 2 ? -value : value);
    expect(lockedCenterChange(molecule, centers, mirrored)).toBe("the ring junction at N9 would turn over");
  });
});
