// The 3D edits there are, made elsewhere in a model whose drawing has an overfull atom, on the real engine and RDKit:
// 2,2-dimethylpentane with a bond from C2 to C6 (a carbon with five neighbors, which the engine can't settle from this
// start) and pentan-2-one with a bond from C2 to C5 (four neighbors, one of them double, which it settles). None is
// refused for the overfull atom, and each changes the drawing only as it says.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drawSmiles, spin3dShape } from "../../atomPull/atomPullTestKit";
import { atomPullStandIns, drawnHydrogenCounts } from "../../atomPull/engineInput";
import { refreshNativeSingleBondGraph } from "../../documentWorkflow";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { overfullAtoms } from "../fullAtoms";
import { changeElement } from "./changeElement";
import { drawingStereo } from "./drawingStereo";
import { budget, cannotSettle, engineMolecule, engineShape, whole, type EditShape, type EditTools } from "./editEngine";
import { openingEngine } from "./editInput";
import { realTools } from "./editTestKit";
import { erase } from "./erase";
import { add, at, type Vec3 } from "./geometry";
import { growCarbon } from "./growCarbon";
import { moveAtom } from "./moveAtom";
import { setBondOrder } from "./setBondOrder";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 180_000 };
const SLOW = 30_000;
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => resetRdkitForTesting());

type Model = { molecule: MoleculeObject; shape: EditShape };

/**
 * `smiles` with a single bond added from atom `a` to atom `b`, and a shape for it: RDKit's conformer of `analog`, the
 * same atoms in the same order with a phosphorus where the overfull atom is (a valence RDKit embeds), and RDKit's hydrogens.
 */
async function overfullModel(analog: string, smiles: string, a: number, b: number): Promise<Model> {
  const coords = await spin3dShape(drawSmiles(rdkit, analog));
  const drawn = drawSmiles(rdkit, smiles);
  const bonds = [...drawn.bonds, { id: "bond_extra", fromAtomId: drawn.atoms[a]!.id, toAtomId: drawn.atoms[b]!.id, order: "single" as const }];
  const molecule = refreshNativeSingleBondGraph(drawn, drawn.atoms, bonds);
  const placed = await tools.placeHydrogens!(atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, [])).molfile, coords, new AbortController().signal);
  if (placed.status !== "placed") throw new Error("no hydrogens");
  return { molecule, shape: { drawn: coords, hydrogens: placed.placement.coords, hydrogenParents: placed.placement.parents } };
}

/** The drawing's chemistry, atom by atom and bond by bond: what an edit may change only as it says. */
const atomsOf = (molecule: MoleculeObject) => molecule.atoms.map(atom => `${atom.id} ${atom.element} ${atom.formalCharge} ${atom.isotope ?? ""}`);
const bondsOf = (molecule: MoleculeObject) => molecule.bonds.map(bond => `${bond.id} ${bond.fromAtomId} ${bond.toAtomId} ${bond.order}`);

/** The shape after an edit is the drawing's: its strict stereo check passes and each atom has the drawing's hydrogens. */
function agrees(molecule: MoleculeObject, shape: EditShape) {
  expect(drawingStereo(rdkit, molecule).check(shape.drawn)).toBeUndefined();
  expect(molecule.atoms.map((_, i) => shape.hydrogenParents.filter(parent => parent === i).length)).toEqual(drawnHydrogenCounts(molecule));
}

const MODELS = [
  { name: "2,2-dimethylpentane with a bond from C2 to C6", analog: "CP1(C)(C)CCC1", smiles: "CC(C)(C)CCC", a: 1, b: 6, settles: false,
    /** Atoms away from the overfull one (atom 1): a methyl on it, a ring atom across from it; a ring bond away from it. */
    methyl: 0, across: 5, bond: [4, 5] as const, pull: [0.4, -0.3, 0.5] as Vec3 },
  { name: "pentan-2-one with a bond from C2 to C5", analog: "CP1(=O)CCC1", smiles: "CC(=O)CCC", a: 1, b: 5, settles: true,
    // A pull of this small ring's methyl lands only in some directions, as it does with a P in the overfull atom's place.
    methyl: 0, across: 4, bond: [3, 4] as const, pull: [-2, 0, 0] as Vec3 }
];

describe.each(MODELS)("a model of $name", ({ analog, smiles, a, b, settles, methyl, across, bond, pull }) => {
  let model: Model;
  beforeAll(async () => { model = await overfullModel(analog, smiles, a, b); }, 60_000);
  const idOf = (index: number) => model.molecule.atoms[index]!.id;
  const bondBetween = (p: number, q: number) => model.molecule.bonds.find(each =>
    [each.fromAtomId, each.toAtomId].sort().join() === [idOf(p), idOf(q)].sort().join())!;

  it("opens for the engine, and settles or is refused as a five-neighbor center, which the caller can tell", LIMIT, async () => {
    const { molecule, shape } = model;
    expect([...overfullAtoms(molecule).keys()]).toEqual([idOf(1)]);
    agrees(molecule, shape);
    expect(() => openingEngine(molecule, shape, true)).not.toThrow();
    const time = budget(SLOW);
    try {
      const settling = engineShape(tools, engineMolecule(molecule, shape.hydrogenParents), whole(shape), time, true);
      if (settles) {
        const settled = await settling;
        expect(settled.resting).toBe(true);
      } else {
        const error = await settling.then(() => undefined, (thrown: unknown) => thrown);
        expect(cannotSettle(error)).toBe(true);
        expect((error as Error).message).toBe("UFF did not settle (refused: Rejected UFF step because it would change which ligands lie opposite each other.)");
      }
    } finally {
      time.end();
    }
  });

  it("grows a carbon on a methyl of the overfull atom", LIMIT, async () => {
    const result = await growCarbon({ ...model, atomId: idOf(methyl), tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "grown") throw new Error(result.reason);
    const { molecule } = result;
    expect(atomsOf(molecule).slice(0, -1)).toEqual(atomsOf(model.molecule));
    expect(molecule.atoms.at(-1)).toMatchObject({ id: result.newAtomId, element: "C", formalCharge: 0 });
    expect(bondsOf(molecule).slice(0, -1)).toEqual(bondsOf(model.molecule));
    expect(molecule.bonds.at(-1)).toMatchObject({ order: "single" });
    expect([molecule.bonds.at(-1)!.fromAtomId, molecule.bonds.at(-1)!.toAtomId].sort()).toEqual([idOf(methyl), result.newAtomId].sort());
    expect([...overfullAtoms(molecule).keys()]).toEqual([idOf(1)]);
    // Where the engine can't settle, the new carbon is kept where it was placed, and the note says the engine didn't settle it.
    expect([result.resting, result.note]).toEqual(settles ? [true, undefined] : [false, "engine"]);
    agrees(molecule, result.settled ?? result.shape);
  });

  it("turns a ring carbon across from the overfull atom into nitrogen", LIMIT, async () => {
    const result = await changeElement({ ...model, atomId: idOf(across), element: "N", tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "changed") throw new Error(result.reason);
    const { molecule } = result;
    expect(atomsOf(molecule)).toEqual(atomsOf(model.molecule).map((line, i) => i === across ? line.replace(" C ", " N ") : line));
    expect(bondsOf(molecule)).toEqual(bondsOf(model.molecule));
    expect([...overfullAtoms(molecule).keys()]).toEqual([idOf(1)]);
    agrees(molecule, result.settled ?? result.shape);
  });

  it("makes a ring bond away from the overfull atom double", LIMIT, async () => {
    const target = bondBetween(bond[0], bond[1]);
    const result = await setBondOrder({ ...model, bondId: target.id, order: "double", tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "set") throw new Error(result.reason);
    const { molecule } = result;
    expect(atomsOf(molecule)).toEqual(atomsOf(model.molecule));
    expect(bondsOf(molecule)).toEqual(bondsOf(model.molecule).map(line => line.startsWith(`${target.id} `) ? line.replace(/single$/, "double") : line));
    expect([...overfullAtoms(molecule).keys()]).toEqual([idOf(1)]);
    agrees(molecule, result.settled ?? result.shape);
  });

  it("erases the extra bond again: the overfull atom is whole", LIMIT, async () => {
    const result = await erase({ ...model, target: { bondId: "bond_extra" }, tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "erased") throw new Error(result.reason);
    const { molecule } = result;
    expect(atomsOf(molecule)).toEqual(atomsOf(model.molecule));
    expect(bondsOf(molecule)).toEqual(bondsOf(model.molecule).filter(line => !line.startsWith("bond_extra ")));
    expect(overfullAtoms(molecule).size).toBe(0);
    agrees(molecule, result.settled ?? result.shape);
  });

  it("pulls a methyl of the overfull atom", LIMIT, async () => {
    const result = await moveAtom({ ...model, atomId: idOf(methyl), release: add(at(model.shape.drawn, methyl), pull), tools, timeLimitMs: SLOW });
    if (result.status !== "moved") throw new Error(result.reason);
    expect(result.shape.drawn).not.toEqual(model.shape.drawn);
    agrees(model.molecule, result.shape);
  });
});
