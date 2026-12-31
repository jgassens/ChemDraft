// Erasing beside stated centers: each neighbor, the wedge on the erased bond, on another, and with two marks.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { declaredChange } from "./declaredChange";
import { drawingStereo } from "./drawingStereo";
import type { EditShape, EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { erase } from "./erase";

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
const marked = (style?: string) => style === "wedge" || style === "hashed";

/** Move the drawing's marks without changing the compound or its agreement with this model. */
function marks(now: Model, target: string, variant: "erased" | "another" | "two"): Model {
  const center = now.molecule.bonds.find(bond => bond.id === target)!.fromAtomId;
  const other = now.molecule.bonds.find(bond => bond.id !== target && bond.fromAtomId === center)!.id;
  const wanted = variant === "erased" ? [target] : variant === "another" ? [other] : [target, other];
  const plain = now.molecule.bonds.map(({ display, ...bond }) => {
    const { bondStyle: _style, ...rest } = display ?? {};
    return { ...bond, ...(Object.keys(rest).length ? { display: rest } : {}) };
  });
  for (const first of ["wedge", "hashed"] as const) for (const second of ["wedge", "hashed"] as const) {
    const molecule = {
      ...now.molecule,
      bonds: plain.map(bond => wanted.includes(bond.id) ? { ...bond, display: { ...bond.display, bondStyle: bond.id === target ? first : second } } : bond)
    };
    if (smiles(molecule) === smiles(now.molecule) && drawingStereo(rdkit, molecule).check(now.shape.drawn) === undefined) return { molecule, shape: now.shape };
  }
  throw new Error(`no ${variant} mark arrangement keeps the starting center`);
}

describe("erase beside a stated center", () => {
  const cases = [
    { text: "[C@H](F)(Cl)Br", neighbors: ["F", "Cl", "Br"], expected: { F: "C(Cl)Br", Cl: "C(F)Br", Br: "C(F)Cl" } },
    { text: "[C@](C)(F)(Cl)Br", neighbors: ["C", "F", "Cl", "Br"], expected: { C: "[C@H](F)(Cl)Br", F: "[C@@H](C)(Cl)Br", Cl: "[C@H](C)(F)Br", Br: "[C@@H](C)(F)Cl" } }
  ];
  for (const { text, neighbors, expected } of cases) for (const element of neighbors) for (const variant of ["erased", "another", "two"] as const) {
    it(`${text}, erase ${element}, mark ${variant}`, LIMIT, async () => {
      const opening = await workshopModel(tools, rdkit, text);
      const bond = opening.molecule.bonds.find(({ fromAtomId, toAtomId }) =>
        (fromAtomId === opening.molecule.atoms[0]!.id && opening.molecule.atoms.find(atom => atom.id === toAtomId)?.element === element) ||
        (toAtomId === opening.molecule.atoms[0]!.id && opening.molecule.atoms.find(atom => atom.id === fromAtomId)?.element === element))!;
      const now = marks(opening, bond.id, variant);
      const result = await erase({ ...now, target: { bondId: bond.id, litAtomId: element === "C" && text.startsWith("[C@H]") ? undefined : bond.fromAtomId === opening.molecule.atoms[0]!.id ? bond.toAtomId : bond.fromAtomId }, tools, settle: true, timeLimitMs: 15_000 });
      if (result.status !== "erased") throw new Error(result.reason);
      expect(smiles(result.molecule)).toBe(canonical(expected[element as keyof typeof expected]!));
      expect(declaredChange(now.molecule, result.molecule, result.declared)).toBeUndefined();
      expect(drawingStereo(rdkit, result.molecule).check(result.settled!.drawn)).toBeUndefined();
      const lostElsewhere = now.molecule.bonds.filter(old => marked(old.display?.bondStyle) && old.id !== bond.id &&
        !result.declared.erased!.marked?.includes(old.id) && !marked(result.molecule.bonds.find(bond => bond.id === old.id)?.display?.bondStyle)).map(old => old.id);
      const restored = result.declared.erased!.marked ?? [];
      expect(lostElsewhere.sort()).toEqual([...result.declared.erased!.marksGone].filter(id => !restored.includes(id)).sort());
    });
  }
});
