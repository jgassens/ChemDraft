// The measurement's judge finds the nitrogens that cannot turn over from RDKit's rings, on its own. Here
// it and the pull's rule are asked the same molecules.
import { ensureRdkit, resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { placeHydrogensOnShape } from "../chemistry3d/hydrogens";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { stereoJudge } from "./atomPullStereoJudge";
import { drawSmiles, raised, spin3dShape } from "./atomPullTestKit";
import { lockedCenters } from "./lockedCenters";

let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  rdkit = await ensureRdkit();
}, 30_000);
afterAll(() => resetRdkitForTesting());

describe("the judge's caged nitrogens", () => {
  it.each([
    // Two of its rings share a path that runs through the nitrogen: it turns freely.
    ["C1CC2CCC13CCCN23", "C1CC2CCC13CCCN23", 0],
    ["quinuclidine", "C1CN2CCC1CC2", 1],
    ["DABCO", "C1CN2CCN1CC2", 2],
    ["1-azabicyclo[3.3.1]nonane", "C1CC2CCCN(C1)C2", 1],
    ["hexamethylenetetramine", "C1N2CN3CN1CN(C2)C3", 4],
    ["Tröger's base", "Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3", 2],
    ["a penicillin core", "O=C1C[C@@H]2SCCN12", 1],
    ["1-azabicyclo[3.1.0]hex-2-ene", "C1C=CN2CC12", 1],
    ["quinolizidine", "C1CCN2CCCCC2C1", 0],
    ["julolidine", "c1cc2c3c(c1)CCCN3CCC2", 0],
    ["a cyclazine", "C1=CC2=CC=CC3=CC=CC(=C1)N23", 0],
    ["perhydro-9b-azaphenalene", "C1CC2CCCC3CCCC(C1)N23", 0],
    ["sparteine", "C1CCN2C[C@@H]3C[C@H]([C@H]2C1)CN1CCCC[C@@H]13", 0],
    // Its smallest rings have 18 atoms, past what either looks at: the cage turns inside out.
    ["the [2.2.2] cryptand", "C1COCCOCCN2CCOCCOCCN1CCOCCOCC2", 0]
  ])("agrees with the pull's rule on %s", async (_name, smiles, count) => {
    const molecule = drawSmiles(rdkit, smiles);
    const molfile = serializeEngine3dMolfile(molecule, []);
    const drawn = await spin3dShape(molecule);
    const placed = placeHydrogensOnShape(rdkit, molfile, drawn);
    // Each nitrogen well out of plane, so only the rings decide.
    const shape = raised(molecule, Float64Array.from([...drawn, ...placed.coords]));
    const judged = [...stereoJudge(rdkit, molfile, shape)(shape.slice(0, drawn.length)).keys()]
      .flatMap(key => key.startsWith("nitrogen ") ? [Number(key.slice(9))] : []);
    const ruled = lockedCenters(molecule, placed.parents, shape)
      .flatMap(center => molecule.atoms[center.atom]!.element === "N" ? [center.atom] : []);
    expect(judged).toHaveLength(count);
    expect(judged).toEqual(ruled);
  });
});
