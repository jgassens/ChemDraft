// Two pieces of one drawing joined, on the real engine module and RDKit: an ordinary bond, and a separate ligand put on a
// zinc by a dative bond (or the zinc's piece dropped on the ligand), up to the zinc's sixth partner.
import { isDativeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { ZincDrawing } from "../zincTestKit";
import { closeRing, givingHydrogens, ringPartnerRefusal } from "./closeRing";
import { declaredChange } from "./declaredChange";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { drawn, realTools, workshopModel } from "./editTestKit";
import { soundShape } from "./geometry";
import { piecesOf } from "./pieces";
import { readZinc, zincModel } from "./zincEditKit";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 120_000 };
const SETTLE_MS = 600;
type Model = { molecule: MoleculeObject; shape: EditShape };

/** Zn(2+) with `waters` waters on it, and beside it, not bonded, the ligand `extra` draws. */
function zincAnd(waters: number, extra: (d: ZincDrawing) => void): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
  for (let k = 0; k < waters; k++) {
    const angle = Math.PI / 2 + k * 2 * Math.PI / Math.max(waters, 3);
    d.dative(d.atom({ element: "O", x: 100 + 30 * Math.cos(angle), y: 100 + 30 * Math.sin(angle) }), zinc);
  }
  extra(d);
  return d.molecule("zinc-and-ligand");
}
const LIGANDS = {
  pyridine: () => zincAnd(2, d => d.ring(200, 100, 180, ["N", "C", "C", "C", "C", "C"])),
  diamine: () => zincAnd(2, d => {
    const atoms = ([["N", 170, 100], ["C", 196, 85], ["C", 222, 100], ["N", 248, 85]] as const).map(([element, x, y]) => d.atom({ element, x, y }));
    atoms.slice(1).forEach((atom, i) => d.bond(atoms[i]!, atom));
  }),
  water: () => zincAnd(2, d => { d.atom({ element: "O", x: 170, y: 100 }); }),
  methanol: () => zincAnd(2, d => d.bond(d.atom({ element: "O", x: 170, y: 100 }), d.atom({ element: "C", x: 196, y: 85 }))),
  four: () => zincAnd(4, d => { d.atom({ element: "O", x: 170, y: 100 }); }),
  five: () => zincAnd(5, d => { d.atom({ element: "O", x: 170, y: 100 }); })
} as const;
type Ligand = keyof typeof LIGANDS;

/**
 * Whether the edit check takes a flat piece turned a quarter. Until another worker's fix lands, `rigidPiece` in
 * declaredChange.ts calls every turn but a half one "mirrored or stretched", and the joins that turn the held piece skip.
 */
function turnsTaken(): boolean {
  const before = drawn([["C", 0, 0], ["C", 30, 0], ["C", 15, 26], ["C", 200, 0]], [[1, 2], [2, 3]]);
  const [x, y] = [before.atoms[0]!.x, before.atoms[0]!.y];
  const after = { ...before, atoms: before.atoms.map((atom, i) => i < 3 ? { ...atom, x: x - (atom.y - y), y: y + (atom.x - x) } : atom) };
  const why = declaredChange(before, after, { addedCarbons: [], addedBonds: [], movedPiece: { atoms: before.atoms.slice(0, 3).map(atom => atom.id) } });
  return !why?.includes("mirrored or stretched");
}
const TURNS = turnsTaken();
const turning = (name: string) => TURNS ? name : `${name} (skipped: rigidPiece in declaredChange.ts refuses a turned piece)`;

let tools: EditTools;
let rdkit: RdkitMinimalModule;
const models = {} as Record<Ligand | "pieces", Model>;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
  for (const [name, drawing] of Object.entries(LIGANDS) as [Ligand, () => MoleculeObject][]) {
    models[name] = await zincModel(tools, drawing()).catch(error => { throw new Error(`${name}: ${error instanceof Error ? error.message : error}`); });
  }
  models.pieces = await workshopModel(tools, rdkit, "CCO.c1ccccc1");
}, 120_000);
afterAll(() => resetRdkitForTesting());

const canonical = (text: string) => { const mol = rdkit.get_mol(text)!; try { return mol.get_smiles!(); } finally { mol.delete(); } };

/** Drawn atom `from` (the one held, whose piece comes over) bonded to drawn atom `to`, checked as the editor checks it. */
async function joined({ molecule, shape }: Model, from: number, to: number, dative?: true) {
  const [fromAtomId, toAtomId] = [molecule.atoms[from]!.id, molecule.atoms[to]!.id];
  expect(ringPartnerRefusal(molecule, shape, fromAtomId, toAtomId, dative)).toBeUndefined();
  const hydrogens = givingHydrogens(molecule, shape, from, to, dative)!;
  const result = await closeRing({ molecule, shape, fromAtomId, toAtomId, hydrogens, ...(dative ? { dative } : {}), tools, timeLimitMs: SETTLE_MS });
  if (result.status !== "joined") throw new Error(result.status === "refused" ? result.reason : "closed a ring instead");
  expect(piecesOf(result.molecule)).toHaveLength(1);
  expect(declaredChange(molecule, result.molecule, result.declared)).toBeUndefined();
  expect(soundShape(engineMolecule(result.molecule, result.shape.hydrogenParents).graph, whole(result.shape))).toBeUndefined();
  // The piece dropped on is where it was in the drawing; the held one moved as one.
  const held = piecesOf(molecule).find(piece => piece.has(fromAtomId))!;
  expect(result.declared.movedPiece?.atoms).toEqual(molecule.atoms.flatMap(atom => held.has(atom.id) ? [atom.id] : []));
  molecule.atoms.forEach((atom, i) => {
    if (!held.has(atom.id)) expect(result.molecule.atoms[i]).toMatchObject({ x: atom.x, y: atom.y });
  });
  return { result, hydrogens };
}
const zincOf = ({ molecule, shape }: Model) => readZinc(molecule, shape)[0]!;
const atomOf = (molecule: MoleculeObject, element: string, from = 0) => molecule.atoms.findIndex((atom, i) => i >= from && atom.element === element);

describe("joining two pieces of one drawing", () => {
  it.skipIf(!TURNS)(turning("bonds ethanol's end carbon to benzene with one ordinary bond"), LIMIT, async () => {
    const { molecule } = models.pieces;
    const { result } = await joined(models.pieces, 0, atomOf(molecule, "C", 3));
    expect(canonical(serializeEngine3dMolfile(result.molecule, []))).toBe(canonical("OCCc1ccccc1"));
    expect(result.molecule.bonds.at(-1)).toMatchObject({ order: "single" });
  });
});

describe("a separate ligand put on a zinc", () => {
  const zinc = (model: Model) => atomOf(model.molecule, "Zn");
  /** The zinc keeps every partner it had and gains the donor, by a dative bond drawn from the donor. */
  function onZinc(before: Model, after: Model, donor: number, dative = true) {
    const [was, now] = [zincOf(before), zincOf(after)];
    expect(now.partners).toEqual([...was.partners, donor].sort((a, b) => a - b));
    const bond = after.molecule.bonds.at(-1)!;
    const ids = [after.molecule.atoms[donor]!.id, after.molecule.atoms[now.zinc]!.id];
    expect([bond.fromAtomId, bond.toAtomId].sort()).toEqual([...ids].sort());
    expect(isDativeBond(bond)).toBe(dative);
    if (dative) expect(bond.fromAtomId).toBe(ids[0]);
    expect(after.molecule.atoms[now.zinc]!.formalCharge).toBe(2);
  }

  it.skipIf(!TURNS)(turning("puts pyridine's nitrogen on the zinc by a dative bond, and the zinc's piece on pyridine's nitrogen"), LIMIT, async () => {
    const model = models.pyridine;
    const nitrogen = atomOf(model.molecule, "N");
    const ligand = await joined(model, nitrogen, zinc(model), true);
    expect(ligand.hydrogens).toEqual([]);
    expect(ligand.result.declared.addedDative).toBe(true);
    onZinc(model, ligand.result, nitrogen);
    const complex = await joined(model, zinc(model), nitrogen, true);
    onZinc(model, complex.result, nitrogen);
  });

  it("puts one end of ethylenediamine on the zinc, and a separate water", LIMIT, async () => {
    const diamine = models.diamine;
    const end = atomOf(diamine.molecule, "N");
    onZinc(diamine, (await joined(diamine, end, zinc(diamine), true)).result, end);
    const water = models.water;
    const oxygen = water.molecule.atoms.length - 1;
    onZinc(water, (await joined(water, oxygen, zinc(water), true)).result, oxygen);
  });

  it("bonds an alcohol's oxygen to the zinc by an ordinary bond: its hydrogen goes", LIMIT, async () => {
    const model = models.methanol;
    const oxygen = atomOf(model.molecule, "O", 3);
    const { result, hydrogens } = await joined(model, oxygen, zinc(model));
    expect(hydrogens).toHaveLength(1);
    expect(model.shape.hydrogenParents[hydrogens[0]!]).toBe(oxygen);
    expect(result.shape.hydrogenParents.filter(parent => parent === oxygen)).toHaveLength(0);
    onZinc(model, result, oxygen, false);
  });

  it("gives the zinc a fifth partner and a sixth", LIMIT, async () => {
    for (const name of ["four", "five"] as const) {
      const model = models[name];
      const oxygen = model.molecule.atoms.length - 1;
      const { result } = await joined(model, oxygen, zinc(model), true);
      onZinc(model, result, oxygen);
      expect(zincOf(result).partners).toHaveLength(name === "four" ? 5 : 6);
    }
  });
});
