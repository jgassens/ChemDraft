// Donors dropped on a zinc by the Dative Bond tool, on the real engine module and RDKit, at the edit's own time limit: a
// fifth and a sixth partner in either order and with the zinc dragged onto the donor, a pyridine ligand with water up to
// five partners, and a ring of ten. After each drop the model is read back here, not by the code under test: the zinc's partners
// and their lengths, nothing else as near, the donor's hydrogens and every other bond as they were, the drawing's stereo
// in the shape, and a note that says nothing of the charge.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { zincShapeNote } from "../zinc";
import { changeElement } from "./changeElement";
import { closeRing, givingHydrogens } from "./closeRing";
import { drawingStereo } from "./drawingStereo";
import * as engine from "./editEngine";
import { engineMolecule, NotSettled, whole, type EditShape, type EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { dist, soundShape } from "./geometry";
import { growCarbon } from "./growCarbon";
import { setBondOrder } from "./setBondOrder";
import { zincBondRange } from "./zincEdit";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = 120_000;
type Model = { molecule: MoleculeObject; shape: EditShape };
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 120_000);
afterAll(() => resetRdkitForTesting());
afterEach(() => vi.restoreAllMocks());

const index = (molecule: MoleculeObject, id: string) => molecule.atoms.findIndex(atom => atom.id === id);
const partnersOf = (molecule: MoleculeObject, i: number) => molecule.bonds.flatMap(({ fromAtomId, toAtomId }) => {
  const [a, b] = [index(molecule, fromAtomId), index(molecule, toAtomId)];
  return a === i ? [b] : b === i ? [a] : [];
}).sort((p, q) => p - q);
const zincOf = (molecule: MoleculeObject) => molecule.atoms.findIndex(atom => atom.element === "Zn");
const nitrogens = (molecule: MoleculeObject) => molecule.atoms.flatMap((atom, i) => atom.element === "N" ? [i] : []);
const hydrogensOn = ({ shape }: Model, i: number) => shape.hydrogenParents.filter(parent => parent === i).length;
const bondsOf = (molecule: MoleculeObject) => molecule.bonds.map(({ id, fromAtomId, toAtomId, order }) => `${id} ${fromAtomId} ${toAtomId} ${order}`);

/** The model is sound, as the drawing says, and the zinc holds its partners at their lengths: read here. */
function sound({ molecule, shape }: Model, step: string) {
  expect(soundShape(engineMolecule(molecule, shape.hydrogenParents).graph, whole(shape)), step).toBeUndefined();
  expect(drawingStereo(rdkit, molecule).check(shape.drawn), step).toBeUndefined();
  expect(molecule.atoms.map((_, i) => shape.hydrogenParents.filter(parent => parent === i).length), step)
    .toEqual(drawnHydrogenCounts(molecule).map(count => count ?? 0));
  const full = [...shape.drawn, ...shape.hydrogens];
  const n = molecule.atoms.length;
  const zinc = zincOf(molecule);
  const partners = partnersOf(molecule, zinc);
  for (const partner of partners) {
    const [least, most] = zincBondRange("Zn", molecule.atoms[partner]!.element)!;
    const length = dist(full, zinc, partner);
    expect(length, `${step}: Zn–${molecule.atoms[partner]!.element}${partner + 1}`).toBeGreaterThanOrEqual(least);
    expect(length, `${step}: Zn–${molecule.atoms[partner]!.element}${partner + 1}`).toBeLessThanOrEqual(most);
  }
  // As near as zincEdit lets an atom come that the zinc does not hold: 2 Å for a hydrogen or an atom bonded to a partner.
  const beside = (i: number) => i >= n || partners.some(p => partnersOf(molecule, p).includes(i));
  const near = Array.from({ length: full.length / 3 }, (_, i) => i)
    .filter(i => i !== zinc && !partners.includes(i) && dist(full, zinc, i) < (beside(i) ? 2 : 2.42));
  expect(near, `${step}: atoms as near the zinc as a partner`).toEqual([]);
  expect(zincShapeNote(molecule) ?? "", step).not.toMatch(/charge/i);
}

async function zincOn(smiles: string, nitrogen: number): Promise<Model> {
  const drawn = await workshopModel(tools, rdkit, smiles);
  const result = await growCarbon({ ...drawn, atomId: drawn.molecule.atoms[nitrogens(drawn.molecule)[nitrogen]!]!.id, element: "Zn", dative: true, tools, settle: true });
  if (result.status !== "grown") throw new Error(`zinc on N: ${result.reason}`);
  const now = { molecule: result.molecule, shape: result.settled! };
  sound(now, "zinc grown");
  return now;
}

/** `donor` dropped on the zinc by the Dative Bond tool, or the zinc on it: at the default time limit unless `timeLimitMs` says another. */
async function dropped(now: Model, donor: number, { zincDragged = false, timeLimitMs }: { zincDragged?: boolean; timeLimitMs?: number } = {}):
  Promise<Model & { ringSize: number; resting: boolean; settleOn?: boolean }> {
  const zinc = zincOf(now.molecule);
  const [from, to] = zincDragged ? [zinc, donor] : [donor, zinc];
  const step = `${zincDragged ? "zinc on" : "drop"} N${donor + 1}`;
  const result = await closeRing({
    ...now, fromAtomId: now.molecule.atoms[from]!.id, toAtomId: now.molecule.atoms[to]!.id,
    hydrogens: givingHydrogens(now.molecule, now.shape, from, to, true)!, dative: true, tools, ...(timeLimitMs ? { timeLimitMs } : {})
  });
  if (result.status !== "closed") throw new Error(`${step}: ${result.status === "refused" ? result.reason : "joined"}`);
  const after = { molecule: result.molecule, shape: result.shape };
  expect(partnersOf(after.molecule, zinc), step).toEqual([...partnersOf(now.molecule, zinc), donor].sort((p, q) => p - q));
  expect(hydrogensOn(after, donor), step).toBe(hydrogensOn(now, donor));
  // One bond more, the dative one from the donor; every other as it was.
  const added = after.molecule.bonds.filter(bond => !now.molecule.bonds.some(old => old.id === bond.id));
  expect(added, step).toHaveLength(1);
  expect(added[0], step).toMatchObject({ fromAtomId: now.molecule.atoms[donor]!.id, toAtomId: now.molecule.atoms[zinc]!.id, display: { dativeArrow: true } });
  expect(bondsOf(after.molecule).filter(bond => !bond.startsWith(`${added[0]!.id} `)), step).toEqual(bondsOf(now.molecule));
  sound(after, step);
  return { ...after, ringSize: result.ringSize, resting: result.resting, settleOn: result.settleOn };
}

/** Each chain's zinc on its middle nitrogen with the drops before the last two shared, once, by the tests after it. */
function shared(smiles: string, before: readonly number[]): () => Promise<Model> {
  let made: Promise<Model> | undefined;
  return () => made ??= (async () => {
    let now = await zincOn(smiles, 2);
    for (const k of before) now = await dropped(now, nitrogens(now.molecule)[k]!);
    return now;
  })();
}
const pentamine = shared("NCCNCCNCCNCCN", [1, 3]);
const hexamine = shared("NCCNCCNCCNCCNCCN", [1, 3, 0]);

describe("donors dropped on a zinc up to six partners", () => {
  async function last(start: () => Promise<Model>, order: readonly number[], zincDragged = false) {
    let now = await start();
    for (const k of order) now = await dropped(now, nitrogens(now.molecule)[k]!, { zincDragged });
    return partnersOf(now.molecule, zincOf(now.molecule)).length;
  }

  it("tetraethylenepentamine: the fourth and the fifth, either order", async () => {
    expect(await last(pentamine, [0, 4])).toBe(5);
    expect(await last(pentamine, [4, 0])).toBe(5);
  }, LIMIT);

  it("tetraethylenepentamine: the zinc dragged onto the fourth and the fifth", async () => {
    expect(await last(pentamine, [0, 4], true)).toBe(5);
  }, LIMIT);

  it("pentaethylenehexamine: the fifth and the sixth, either order", async () => {
    expect(await last(hexamine, [4, 5])).toBe(6);
    expect(await last(hexamine, [5, 4])).toBe(6);
  }, LIMIT);

  // The sixth partner, given a time limit no clock reaches: each start runs until the engine stops it ("Rejected UFF step because it
  // would change which ligands lie opposite each other"), which a fast computer meets at the normal limit too. The shape a start last
  // showed is then kept, and the page settles on from it unless the partner comes to rest. Whether it does depends on the computer (its
  // speed and rounding), so this asks only that the two agree: `settleOn` is `!resting`. The fifth partner goes in at the normal limit,
  // as in the tests around it.
  it("pentaethylenehexamine: the last nitrogen, then the fifth, the sixth given a time limit no clock reaches", async () => {
    const start = await hexamine();
    const zinc = zincOf(start.molecule);
    const fifth = await dropped(start, nitrogens(start.molecule)[5]!);
    const sixth = await dropped(fifth, nitrogens(fifth.molecule)[4]!, { timeLimitMs: 20_000 });
    expect(partnersOf(sixth.molecule, zinc)).toHaveLength(6);
    expect(sixth.settleOn).toBe(!sixth.resting);
  }, LIMIT);

  it("pentaethylenehexamine: the zinc dragged onto the fifth and the sixth", async () => {
    expect(await last(hexamine, [4, 5], true)).toBe(6);
  }, LIMIT);

  it("a pyridine ligand with water, its other donors dropped up to the fifth partner", async () => {
    // Water first, made as a user makes it: on a zinc with four partners a carbon is refused by the zinc rules, and the
    // O key on the zinc would change the zinc itself.
    let now = await zincOn("CN(Cc1ccccn1)CCN(C)Cc1ccccn1", 0);
    const zinc = zincOf(now.molecule);
    const carbon = await growCarbon({ ...now, atomId: now.molecule.atoms[zinc]!.id, tools, settle: true });
    if (carbon.status !== "grown") throw new Error(`carbon on the zinc: ${carbon.reason}`);
    const oxygen = carbon.molecule.atoms.length - 1;
    const keyed = await changeElement({ molecule: carbon.molecule, shape: carbon.settled!, atomId: carbon.molecule.atoms[oxygen]!.id, element: "O", tools, settle: true });
    if (keyed.status !== "changed") throw new Error(`O key: ${keyed.reason}`);
    const bond = keyed.molecule.bonds.find(each => [each.fromAtomId, each.toAtomId].includes(keyed.molecule.atoms[oxygen]!.id))!;
    const water = await setBondOrder({ molecule: keyed.molecule, shape: keyed.settled!, bondId: bond.id, order: "dative", tools, settle: true });
    if (water.status !== "set") throw new Error(`dative to O: ${water.reason}`);
    now = { molecule: water.molecule, shape: water.settled! };
    expect(hydrogensOn(now, oxygen)).toBe(2);
    sound(now, "water");
    for (const k of [1, 2, 3]) now = await dropped(now, nitrogens(now.molecule)[k]!);
    expect(partnersOf(now.molecule, zinc)).toHaveLength(5);
    expect(hydrogensOn(now, oxygen)).toBe(2);
  }, LIMIT);

  // TODO(edit3d-zinc): water as the fifth partner after four drops. A carbon on a zinc with four partners is refused
  // ("zinc bound to C isn't supported yet": only a zinc with fewer may hold one), and the O key on the zinc would change
  // the zinc ("Zn21 would hold a dative bond without a metal at its end"), so no tool grows the water there yet.
  it.skip("a pyridine ligand by four drops, then water grown on the zinc as its fifth partner", async () => {
    let now = await zincOn("CN(Cc1ccccn1)CCN(C)Cc1ccccn1", 0);
    const zinc = zincOf(now.molecule);
    for (const k of [1, 2, 3]) now = await dropped(now, nitrogens(now.molecule)[k]!);
    const carbon = await growCarbon({ ...now, atomId: now.molecule.atoms[zinc]!.id, tools, settle: true });
    expect(carbon.status).toBe("grown");
  }, LIMIT);

  it("a long chain closes a ring of ten", async () => {
    const now = await zincOn("NCCCCCCCN", 0);
    const closed = await dropped(now, nitrogens(now.molecule)[1]!);
    expect(closed.ringSize).toBe(10);
  }, LIMIT);
});

describe("a drop the engine always stops, as the test decides", () => {
  const settle = engine.engineShape;
  const SOON = 10 * LIMIT;

  /** The last donor of a small amine dropped on its zinc; each start runs as it does, hands on its frames, then ends with the engine's refusal. */
  async function stopping(spoil?: (frame: Float64Array) => Float64Array) {
    const now = await zincOn("NCCNCCN", 0);
    const donor = nitrogens(now.molecule)[1]!;
    const zinc = zincOf(now.molecule);
    const ends: { energy: number; shape: Float64Array; graph: engine.EngineMolecule["graph"] }[] = [];
    vi.spyOn(engine, "engineShape").mockImplementation(async (given, molecule, shape, time, settles, accepted, frame, piece) => {
      let last: { energy: number; shape: Float64Array } | undefined;
      try {
        await settle(given, molecule, shape, time, settles, accepted, (each, energy) => {
          const handed = spoil ? spoil(each) : each.slice();
          last = { energy, shape: handed };
          frame?.(handed, energy);
        }, piece);
      } catch { /* the refusal below is the answer either way */ }
      if (last) ends.push({ ...last, graph: molecule.graph });
      throw new NotSettled("refused");
    });
    const result = await closeRing({
      ...now, fromAtomId: now.molecule.atoms[donor]!.id, toAtomId: now.molecule.atoms[zinc]!.id,
      hydrogens: givingHydrogens(now.molecule, now.shape, donor, zinc, true)!, dative: true, tools, timeLimitMs: SOON
    });
    return { now, result, ends };
  }

  it("the lowest of the last right shapes is kept, not at rest, and the page settles on from it", async () => {
    const { now, result, ends } = await stopping();
    if (result.status !== "closed") throw new Error(result.status === "refused" ? result.reason : "joined");
    const right = ends.filter(({ shape, graph }) => soundShape(graph, shape) === undefined && Number.isFinite(shape[0]!));
    expect(right.length).toBeGreaterThan(0);
    expect(result.resting).toBe(false);
    expect(result.settleOn).toBe(true);
    expect(result.energy).toBeCloseTo(Math.min(...right.map(({ energy }) => energy)), 6);
    sound({ molecule: result.molecule, shape: result.shape }, "stopped");
    expect(partnersOf(result.molecule, zincOf(result.molecule))).toHaveLength(partnersOf(now.molecule, zincOf(now.molecule)).length + 1);
  }, LIMIT);

  it("no frame was ever right: the drop is refused", async () => {
    // Two atoms on one another in every frame handed on.
    const { result, ends } = await stopping(frame => {
      const out = frame.slice();
      out.set(frame.slice(3, 6), 0);
      return out;
    });
    expect(ends.length).toBeGreaterThan(0);
    expect(result.status).toBe("refused");
    if (result.status === "refused") expect(result.reason).toContain("no sound shape came out for the zinc with this partner");
  }, LIMIT);
});
