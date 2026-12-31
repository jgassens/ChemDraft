// An atom an erase leaves without neighbors gets its own hydrogens: tetrahedral, one along the bond that went.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { declaredChange } from "./declaredChange";
import { engineMolecule, type EditShape, type EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { erase, erasePlan, type EraseTarget } from "./erase";
import { at, dist, hydrogenLength, sub, unit } from "./geometry";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));
const LIMIT = { timeout: 120_000 };
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => resetRdkitForTesting());

type Model = { molecule: MoleculeObject; shape: EditShape };
const canonical = (text: string) => { const mol = rdkit.get_mol(text)!; try { return mol.get_smiles!(); } finally { mol.delete(); } };
const smiles = (molecule: MoleculeObject) => canonical(serializeEngine3dMolfile(molecule, []));

// [name, SMILES, the target by atom index (or the bond between two, with its lit end), what is left, the atom left alone]
const CASES: [string, string, { atom: number } | { bond: [number, number]; lit: number }, string, number][] = [
  ["ethene, one carbon", "C=C", { atom: 0 }, "C", 1],
  ["propene, its CH", "C=CC", { atom: 1 }, "C.C", 0],
  ["formaldehyde, its carbon", "C=O", { atom: 0 }, "O", 1],
  ["methylamine, its carbon", "CN", { atom: 0 }, "N", 1],
  ["methylamine, its nitrogen", "CN", { atom: 1 }, "C", 0],
  ["hydrogen cyanide, the nitrogen", "C#N", { atom: 1 }, "C", 0],
  ["hydrogen cyanide, the carbon", "C#N", { atom: 0 }, "N", 1],
  ["acetylene, one end", "C#C", { atom: 0 }, "C", 1],
  ["ethene, the bond's lit end", "C=C", { bond: [0, 1], lit: 1 }, "C", 0]
];

const variants: [string, () => { tools: EditTools; timeLimitMs: number }][] = [
  ["with RDKit's places", () => ({ tools, timeLimitMs: 15_000 })],
  ["without them", () => ({ tools: { ...tools, placeHydrogens: async () => { throw new Error("no placer"); } }, timeLimitMs: 15_000 })],
  ["with the time used up", () => ({ tools, timeLimitMs: 1 })]
];

describe("an atom left alone by an erase", () => {
  for (const [name, text, what, expected, alone] of CASES) for (const [variant, make] of variants) {
    it(`${name}, ${variant}`, LIMIT, async () => {
      const now: Model = await workshopModel(tools, rdkit, text);
      const target: EraseTarget = "atom" in what ? { atomId: now.molecule.atoms[what.atom]!.id }
        : { bondId: now.molecule.bonds.find(({ fromAtomId, toAtomId }) => [fromAtomId, toAtomId].sort().join() ===
          what.bond.map(i => now.molecule.atoms[i]!.id).sort().join())!.id, litAtomId: now.molecule.atoms[what.lit]!.id };
      expect(erasePlan(now.molecule, now.shape, target).status).toBe("erases");
      const { tools: editTools, timeLimitMs } = make();
      const result = await erase({ ...now, target, tools: editTools, settle: true, timeLimitMs });
      if (result.status !== "erased") throw new Error(result.reason);
      expect(smiles(result.molecule)).toBe(canonical(expected));
      expect(declaredChange(now.molecule, result.molecule, result.declared)).toBeUndefined();
      const id = now.molecule.atoms[alone]!.id;
      const index = result.molecule.atoms.findIndex(atom => atom.id === id);
      const graph = engineMolecule(result.molecule, result.shape.hydrogenParents).graph;
      const full = Float64Array.from([...result.shape.drawn, ...result.shape.hydrogens]);
      const own = graph.neighbors[index]!;
      expect(own.length).toBeGreaterThan(0);
      expect(own.length).toBeLessThanOrEqual(4);
      for (const h of own) expect(dist(full, index, h)).toBeCloseTo(hydrogenLength(graph.elements[index]!), 1);
      for (const [k, h] of own.entries()) for (const g of own.slice(k + 1)) expect(dist(full, h, g)).toBeGreaterThan(1);
      // One of them stands where the erased neighbor did: along the bond that went.
      const gone = now.molecule.atoms.findIndex(atom => !result.molecule.atoms.some(each => each.id === atom.id));
      const way = unit(sub(at(now.shape.drawn, gone), at(now.shape.drawn, alone)));
      const best = Math.max(...own.map(h => way.reduce((sum, v, k) => sum + v * unit(sub(at(full, h), at(full, index)))[k]!, 0)));
      expect(best).toBeGreaterThan(Math.cos(0.5 * Math.PI / 180));
    });
  }
});
