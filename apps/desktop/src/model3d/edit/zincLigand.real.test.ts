// The ligand alone, on the real engine module and RDKit: a carbonyl on the zinc, an imine on it, a biaryl axis the zinc
// rings over, an open double bond made and cleared on a chelate, and the drawing turned over a bond that only the zinc
// rings. No distance to the zinc is fixed: the lengths of an engine with or without zinc's measured ones both pass.
import { isDativeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drawingStereo } from "./drawingStereo";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { realTools } from "./editTestKit";
import { dihedral, soundShape, turned } from "./geometry";
import { growCarbon } from "./growCarbon";
import { sides } from "./ledger";
import { nextBondOrder, setBondOrder } from "./setBondOrder";
import { readZinc, zincModel } from "./zincEditKit";
import { zincBiarylDiol, zincButanal, zincHexanediamine, zincKetimine } from "./zincLigandKit";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 120_000 };
const SLOW = 30_000;
type Model = { molecule: MoleculeObject; shape: EditShape };
let tools: EditTools;
let rdkit: RdkitMinimalModule;
const models = {} as Record<"butanal" | "ketimine" | "diol" | "diamine", Model>;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
  for (const [name, drawing] of [["butanal", zincButanal], ["ketimine", zincKetimine], ["diol", zincBiarylDiol], ["diamine", zincHexanediamine]] as const) {
    models[name] = await zincModel(tools, drawing()).catch(error => { throw new Error(`${name}: ${error instanceof Error ? error.message : error}`); });
  }
}, 120_000);
afterAll(() => resetRdkitForTesting());

const graphOf = ({ molecule, shape }: Model) => engineMolecule(molecule, shape.hydrogenParents).graph;
const bond = ({ molecule }: Model, a: number, b: number) => molecule.bonds.find(({ fromAtomId, toAtomId }) =>
  [fromAtomId, toAtomId].sort().join() === [molecule.atoms[a]!.id, molecule.atoms[b]!.id].sort().join())!;
/** The zinc is as it was and the shape is sound, whatever else the edit did. */
function zincHeld(before: Model, after: Model) {
  const [was, is] = [readZinc(before.molecule, before.shape), readZinc(after.molecule, after.shape)];
  expect(is.map(({ zinc, near, hands }) => ({ zinc, near, hands }))).toEqual(was.map(({ zinc, partners, hands }) => ({ zinc, near: partners, hands })));
  expect(soundShape(graphOf(after), whole(after.shape))).toBeUndefined();
}
const dative = (molecule: MoleculeObject) => molecule.bonds.filter(isDativeBond).map(({ id, fromAtomId, toAtomId, display }) => [id, fromAtomId, toAtomId, display]);

describe("a carbonyl on the zinc", () => {
  it("has no side: a carbon on the far end is added with the zinc across the C=O, as with the zinc beside it", LIMIT, async () => {
    const { molecule, shape } = models.butanal;
    const graph = graphOf(models.butanal);
    // The zinc and its waters, with their hydrogens, a quarter round the C=O bond: sound, and not in its plane.
    const holders = [0, 1, 2, 3];
    const hydrogens = graph.elements.flatMap((element, i) => element === "H" && graph.neighbors[i]!.some(near => holders.includes(near)) ? [i] : []);
    const full = turned(whole(shape), { axis: [5, 4], moving: [...holders, ...hydrogens] }, Math.PI / 2);
    const turnedModel = { molecule, shape: { ...shape, drawn: full.slice(0, 3 * molecule.atoms.length), hydrogens: full.slice(3 * molecule.atoms.length) } };
    expect(soundShape(graph, full)).toBeUndefined();
    // C7-C6=O5-Zn1: the zinc across the double bond.
    expect(Math.abs(dihedral(full, 6, 5, 4, 0))).toBeGreaterThan(1);
    const grown = await growCarbon({ ...turnedModel, atomId: molecule.atoms[8]!.id, tools, settle: true, timeLimitMs: SLOW });
    if (grown.status !== "grown") throw new Error(grown.reason);
    expect(grown.molecule.atoms).toHaveLength(molecule.atoms.length + 1);
    zincHeld(turnedModel, { molecule: grown.molecule, shape: grown.settled! });
  });
});

describe("an imine on the zinc", () => {
  it("is made a vinyl beside it, the zinc drawn in line with its bond: it has the side its own groups give it", LIMIT, async () => {
    const { molecule, shape } = models.ketimine;
    const id = bond(models.ketimine, 7, 8).id;
    expect(nextBondOrder(molecule, shape, id)).toMatchObject({ status: "next", order: "double" });
    const result = await setBondOrder({ molecule, shape, bondId: id, tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "set") throw new Error(result.reason);
    const after = { molecule: result.molecule, shape: result.settled! };
    zincHeld(models.ketimine, after);
    // The imine's side is stated, as the model shows it; the vinyl's is none.
    expect(drawingStereo(rdkit, result.molecule).check(after.shape.drawn)).toBeUndefined();
    expect([...drawingStereo(rdkit, result.molecule).doubles]).toEqual([bond(models.ketimine, 4, 6).id]);
  });
});

describe("a biaryl axis with the zinc across it", () => {
  const axis = (model: Model) => sides(graphOf(model), whole(model.shape)).get("axis C1-C7");

  it("is in the ledger of the model, twisted one way or the other, and a carbon at its far end keeps it", LIMIT, async () => {
    const { molecule, shape } = models.diol;
    const twist = axis(models.diol);
    expect(twist).toMatch(/^[+-]$/);
    const grown = await growCarbon({ molecule, shape, atomId: molecule.atoms[3]!.id, tools, settle: true, timeLimitMs: SLOW });
    if (grown.status !== "grown") throw new Error(grown.reason);
    // The ligand's twist is the same: it is the axis row of the ledger that held it, which only the ligand gives.
    expect(axis({ molecule: grown.molecule, shape: grown.settled! })).toBe(twist);
    zincHeld(models.diol, { molecule: grown.molecule, shape: grown.settled! });
  });

  it("has no click beside it that ends its protection", LIMIT, () => {
    const { molecule, shape } = models.diol;
    expect(nextBondOrder(molecule, shape, bond(models.diol, 0, 1).id)).toEqual({ status: "refused", reason: "the edit would end a protected axis" });
  });
});

describe("a double bond of a chelate ring of nine", () => {
  /** The bonds of the chain whose new double bond the model shows with its side left open, or cis, or trans. */
  const asked = (model: Model) => model.molecule.bonds.filter(({ order }) => order === "single").flatMap(each => {
    const next = nextBondOrder(model.molecule, model.shape, each.id);
    return next.status === "next" && next.order === "double" && next.side ? [{ id: each.id, side: next.side }] : [];
  });

  it("is made with its side left open and cleared again, the dative bonds as they were, and turns the drawing for the others", LIMIT, async () => {
    const model = models.diamine;
    const sidesAsked = asked(model);
    expect(sidesAsked.length).toBeGreaterThan(2);
    let open: { id: string } | undefined;
    let turnedOver = 0;
    for (const { id, side } of sidesAsked) {
      const result = await setBondOrder({ ...model, bondId: id, tools, settle: false, timeLimitMs: SLOW });
      // Not a word of the ring: a ring that only the zinc closes is none for the drawing.
      if (result.status !== "set") throw new Error(`${id}: ${result.reason}`);
      expect(dative(result.molecule)).toEqual(dative(model.molecule));
      const made = result.molecule.bonds.find(each => each.id === id)!;
      expect(made.stereo === "either").toBe(side === "either");
      if (side === "either") open = { id };
      if (result.mirrored) {
        turnedOver += 1;
        expect(dative(result.mirrored.molecule)).toEqual(dative(model.molecule));
        expect(result.side).toBe(side);
      }
    }
    expect(open, "the model shows a bond of the chain between cis and trans").toBeDefined();
    expect(turnedOver, "the model shows a bond of the chain across the drawing").toBeGreaterThan(0);
    // Made open: the bond is crossed. The click after it, to a triple bond (a ring of nine is big enough), clears that.
    const made = await setBondOrder({ ...model, bondId: open!.id, tools, settle: true, timeLimitMs: SLOW });
    if (made.status !== "set") throw new Error(made.reason);
    const crossed = { molecule: made.molecule, shape: made.settled! };
    expect(crossed.molecule.bonds.find(each => each.id === open!.id)).toMatchObject({ order: "double", stereo: "either" });
    expect(dative(crossed.molecule)).toEqual(dative(model.molecule));
    zincHeld(model, crossed);
    const cleared = await setBondOrder({ ...crossed, bondId: open!.id, tools, settle: true, timeLimitMs: SLOW });
    if (cleared.status !== "set") throw new Error(cleared.reason);
    expect(cleared.molecule.bonds.find(each => each.id === open!.id)).toMatchObject({ order: "triple" });
    expect(cleared.molecule.bonds.find(each => each.id === open!.id)!.stereo).toBeUndefined();
    expect(dative(cleared.molecule)).toEqual(dative(model.molecule));
    zincHeld(model, { molecule: cleared.molecule, shape: cleared.settled! });
  });
});
