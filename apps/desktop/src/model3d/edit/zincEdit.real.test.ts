// The 3D edits on made-up zinc complexes, on the real engine module and RDKit: carbons, bond orders all the way round,
// drags and a ring, away from the zinc and at it. After each the zinc is read back here (`readZinc`), not by the code
// under test, and RDKit reads the drawing and the shape. Lengths hold for an engine with and without zinc's measured ones.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { twoZincCore, zincChlorideWithPyridines } from "../zincTestKit";
import { closeRing, nearestHydrogens } from "./closeRing";
import { drawingStereo } from "./drawingStereo";
import * as engine from "./editEngine";
import { engineMolecule, whole, type EditShape, type EditTools, type EngineMolecule } from "./editEngine";
import { realTools } from "./editTestKit";
import { add, at, bondThroughRing, dist, soundShape, sub, unit, type Vec3 } from "./geometry";
import { growCarbon } from "./growCarbon";
import { moveAtom } from "./moveAtom";
import { nextBondOrder, setBondOrder } from "./setBondOrder";
import * as zincEdit from "./zincEdit";
import { ZINC_CHANGED } from "./zincEdit";
import { readZinc, zincDiamine, zincImine, zincModel, zincWithWedge } from "./zincEditKit";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 120_000 };
const SLOW = 30_000;
type Model = { molecule: MoleculeObject; shape: EditShape };
let tools: EditTools;
let rdkit: RdkitMinimalModule;
const models = {} as Record<"two" | "imine" | "chloride" | "wedge" | "diamine", Model>;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
  for (const [name, drawing] of [["two", twoZincCore], ["imine", zincImine], ["chloride", zincChlorideWithPyridines], ["wedge", zincWithWedge], ["diamine", zincDiamine]] as const) {
    models[name] = await zincModel(tools, drawing());
  }
}, 120_000);
afterAll(() => resetRdkitForTesting());

/** The zinc, its partners and their hands are what they were, and RDKit reads the drawing's stereo in the shape. */
function keptZinc(before: Model, after: Model) {
  const [was, is] = [readZinc(before.molecule, before.shape), readZinc(after.molecule, after.shape)];
  expect(is.map(({ zinc, near, hands }) => ({ zinc, near, hands }))).toEqual(was.map(({ zinc, partners, hands }) => ({ zinc, near: partners, hands })));
  expect(drawingStereo(rdkit, after.molecule).check(after.shape.drawn)).toBeUndefined();
}
/** The zinc is what it was, the shape is sound, and RDKit reads the drawing's stereo in it. */
function kept(before: Model, after: Model) {
  keptZinc(before, after);
  expect(soundShape(engineMolecule(after.molecule, after.shape.hydrogenParents).graph, whole(after.shape))).toBeUndefined();
}
async function grown(now: Model, atom: number): Promise<Model> {
  const result = await growCarbon({ ...now, atomId: now.molecule.atoms[atom]!.id, tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "grown") throw new Error(`atom ${atom + 1}: ${result.reason}`);
  expect(result.note, `atom ${atom + 1}`).toBeUndefined();
  expect(result.resting).toBe(true);
  const after = { molecule: result.molecule, shape: result.settled! };
  kept(now, after);
  return after;
}
async function ordered({ molecule, shape }: Model, bondId: string): Promise<Model & { order: string; side?: string }> {
  const now = { molecule, shape };
  const asked = nextBondOrder(molecule, shape, bondId);
  const result = await setBondOrder({ molecule, shape, bondId, tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "set") throw new Error(`${bondId}: ${result.reason}`);
  expect(result.note, bondId).toBeUndefined();
  expect(asked).toMatchObject({ status: "next", order: result.order });
  expect(asked.status === "next" && asked.side).toBe(result.side);
  const after = { molecule: result.molecule, shape: result.settled!, order: result.order, ...(result.side ? { side: result.side } : {}) };
  kept(now, after);
  return after;
}

describe("a zinc complex as it opens", () => {
  it("is sound with its partners bound, on this engine", () => {
    for (const model of Object.values(models)) {
      kept(model, model);
      for (const { partners, near } of readZinc(model.molecule, model.shape)) expect(near).toEqual(partners);
    }
    // Four different groups on the wedge complex's nitrogen, a side at each zinc of four.
    expect(readZinc(models.wedge.molecule, models.wedge.shape)[0]!.hands.map(Math.abs)).toEqual([1, 1]);
  });
});

describe("RDKit's reading of a zinc complex", () => {
  it("knows its wedge, an E/Z that could be stated, and another drawing that states otherwise", LIMIT, () => {
    const { molecule } = models.wedge;
    const reading = drawingStereo(rdkit, molecule);
    expect([...reading.centers]).toEqual([molecule.atoms[7]!.id]);
    expect(reading.differs!(molecule)).toBeUndefined();
    const turned = { ...molecule, bonds: molecule.bonds.map(bond => bond.display?.bondStyle === "wedge" ? { ...bond, display: { bondStyle: "hashed" as const } } : bond) };
    expect(reading.differs!(turned)).toMatch(/the stereocenter at C8 would invert/);
    const imine = models.imine.molecule;
    const double = imine.bonds.find(bond => bond.order === "double" && bond.toAtomId === imine.atoms[8]!.id)!;
    expect([...drawingStereo(rdkit, imine).doubles]).toEqual([double.id]);
    const open = drawingStereo(rdkit, { ...imine, bonds: imine.bonds.map(bond => bond === double ? { ...bond, stereo: "either" as const } : bond) });
    expect([[...open.doubles], [...open.possibleDoubles!()]]).toEqual([[], [double.id]]);
  });

  it("is asked, for a carbon, which double bonds can be E or Z where only the zinc closes their ring", LIMIT, async () => {
    let asked = 0;
    const counting: EditTools = { ...tools, checkStereo: async (molecule, signal) => {
      const reading = await tools.checkStereo(molecule, signal);
      return { ...reading, possibleDoubles: () => { asked += 1; return reading.possibleDoubles!(); } };
    } };
    const { molecule, shape } = models.imine;
    await growCarbon({ molecule, shape, atomId: molecule.atoms[11]!.id, tools: counting, timeLimitMs: SLOW });
    expect(asked).toBeGreaterThan(0);
  });
});

describe("carbons on a zinc complex", () => {
  it.each([
    // The imine's CH, a CH of the ring, the chain beside the nitrogen, its middle and its end.
    ["imine", [7, 2, 9, 10, 11]], ["two", [3, 12]], ["chloride", [4, 6]], ["wedge", [6, 8, 9]], ["diamine", [2]]
  ] as const)("adds them to the %s complex, one after another, with no note", LIMIT, async (name, atoms) => {
    let now = models[name];
    for (const atom of atoms) now = await grown(now, atom);
    expect(now.molecule.atoms).toHaveLength(models[name].molecule.atoms.length + atoms.length);
  });
});

describe("bond orders on a zinc complex", () => {
  const bond = ({ molecule }: Model, a: number, b: number) => molecule.bonds.find(({ fromAtomId, toAtomId }) =>
    [fromAtomId, toAtomId].sort().join() === [molecule.atoms[a]!.id, molecule.atoms[b]!.id].sort().join())!.id;

  it("goes round on the imine's chain, saying beforehand what it does", LIMIT, async () => {
    let now = models.imine as Model & { order?: string; side?: string };
    const seen: (string | undefined)[] = [];
    for (let click = 0; click < 3; click++) seen.push((now = await ordered(now, bond(now, 10, 11))).order);
    expect(seen).toEqual(["double", "triple", "single"]);
    now = await ordered(models.imine, bond(models.imine, 9, 10));
    expect(now.side).toMatch(/cis|trans/);
  });

  it("goes round beside a wedge and in a pyridine on the zinc", LIMIT, async () => {
    let now: Model = models.wedge;
    for (let click = 0; click < 3; click++) now = await ordered(now, bond(now, 8, 9));
    expect(now.molecule.bonds.filter(each => each.display?.bondStyle === "wedge")).toHaveLength(1);
    const ring = models.chloride.molecule.bonds.find(each => each.order === "double" && ![0, 3, 9].some(i =>
      [each.fromAtomId, each.toAtomId].includes(models.chloride.molecule.atoms[i]!.id)))!;
    now = await ordered(models.chloride, ring.id);
    expect((await ordered(now, ring.id)).order).toBe("double");
  });

  it("makes the chelate ring's own bond double, cis, and refuses a triple bond there", LIMIT, async () => {
    const id = bond(models.diamine, 2, 3);
    const double = await ordered(models.diamine, id);
    expect(double).toMatchObject({ order: "double", side: "cis" });
    expect(drawingStereo(rdkit, double.molecule).doubles).toEqual(new Set([id]));
    expect(nextBondOrder(double.molecule, double.shape, id)).toMatchObject({ order: "single", skipped: { reason: "the ring is too small for a triple bond" } });
    expect((await ordered(double, id)).order).toBe("single");
  });
});

describe("drags on a zinc complex", () => {
  it.each([["imine", 11, 2.5], ["two", 3, 1.5], ["chloride", 6, 1.5], ["wedge", 9, 2.5]] as const)("moves an atom of the %s complex", LIMIT, async (name, atom, reach) => {
    const now = models[name];
    let moved = 0;
    for (const direction of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) {
      const result = await moveAtom({ ...now, atomId: now.molecule.atoms[atom]!.id, release: add(at(now.shape.drawn, atom), direction, reach), tools, timeLimitMs: SLOW });
      if (result.status !== "moved") continue;
      moved += 1;
      kept(now, { molecule: now.molecule, shape: result.shape });
    }
    expect(moved).toBeGreaterThan(0);
  });

  it("keeps the zinc through a drag of the zinc or of a partner, pulled off or pushed through the others", LIMIT, async () => {
    const now = models.imine;
    const [{ zinc, partners }] = readZinc(now.molecule, now.shape) as [ReturnType<typeof readZinc>[number]];
    const out = (atom: number, from: number) => unit(sub(at(now.shape.drawn, atom), at(now.shape.drawn, from)));
    for (const [atom, direction, reach] of [[zinc, [0, 0, 1], 3], [partners[0]!, out(partners[0]!, zinc), 3], [partners.at(-1)!, out(zinc, partners.at(-1)!), 4]] as [number, Vec3, number][]) {
      const result = await moveAtom({ ...now, atomId: now.molecule.atoms[atom]!.id, release: add(at(now.shape.drawn, atom), direction, reach), tools, timeLimitMs: SLOW });
      if (result.status === "moved") kept(now, { molecule: now.molecule, shape: result.shape });
      else expect(result.reason).toMatch(/^it found no resting place nearer/);
    }
  });
});

describe("a ring on a zinc complex", () => {
  it("closes on a chain that hangs from a partner", LIMIT, async () => {
    // The wedge complex's chain, two carbons longer, closed onto the carbon that has the wedge's neighbor.
    let now = models.wedge;
    for (const atom of [9, 11]) now = await grown(now, atom);
    const [from, to] = [12, 6];
    const result = await closeRing({ ...now, fromAtomId: now.molecule.atoms[from]!.id, toAtomId: now.molecule.atoms[to]!.id, hydrogens: nearestHydrogens(now.shape, from, to)!, tools, timeLimitMs: SLOW });
    if (result.status !== "closed") throw new Error(result.reason);
    expect(result.ringSize).toBe(6);
    kept(now, { molecule: result.molecule, shape: result.shape });
  });
});

describe("a shape that breaks the zinc", () => {
  const settle = engine.engineShape;
  afterEach(() => vi.restoreAllMocks());

  /** The real engine, whose settled frames have two waters, each with its hydrogens, in each other's places: sound, but another zinc. */
  function swapping(i: number, j: number) {
    const swapped = ({ graph }: EngineMolecule, shape: Float64Array) => {
      const out = shape.slice();
      const [own, other] = [i, j].map(k => [k, ...graph.neighbors[k]!.filter(near => graph.elements[near] === "H")]);
      own!.forEach((k, each) => { out.set(at(shape, other![each]!), 3 * k); out.set(at(shape, k), 3 * other![each]!); });
      return out;
    };
    vi.spyOn(engine, "engineShape").mockImplementation(async (given, molecule, shape, time, settles, accepted, frame) => {
      const settled = await settle(given, molecule, shape, time, settles, accepted, (each, energy) => frame?.(swapped(molecule, each), energy));
      return { ...settled, shape: swapped(molecule, settled.shape) };
    });
  }

  it("is not kept once settled, sound as it is: the start is, with the usual note, for a carbon and for an order", LIMIT, async () => {
    const now = models.imine;
    swapping(13, 14);
    const carbon = await growCarbon({ ...now, atomId: now.molecule.atoms[11]!.id, tools, settle: true, timeLimitMs: SLOW });
    if (carbon.status !== "grown") throw new Error(carbon.reason);
    expect(carbon.note).toBe("engine");
    kept(now, { molecule: carbon.molecule, shape: carbon.settled! });
    const bondId = now.molecule.bonds.find(bond => bond.toAtomId === now.molecule.atoms[11]!.id)!.id;
    const order = await setBondOrder({ ...now, bondId, tools, settle: true, timeLimitMs: SLOW });
    if (order.status !== "set") throw new Error(order.reason);
    expect(order.note).toBe("engine");
    kept(now, { molecule: order.molecule, shape: order.settled! });
  });

  it("is never what a drag or a ring comes to", LIMIT, async () => {
    const now = models.imine;
    swapping(13, 14);
    const drag = await moveAtom({ ...now, atomId: now.molecule.atoms[11]!.id, release: add(at(now.shape.drawn, 11), [0, 0, 1], 2.5), tools, timeLimitMs: SLOW });
    expect(drag.candidates.find(({ name }) => name === "turned")!.refusal).toBe(ZINC_CHANGED);
    vi.restoreAllMocks();
    let chain = models.wedge;
    for (const atom of [9, 11]) chain = await grown(chain, atom);
    const ring = () => closeRing({ ...chain, fromAtomId: chain.molecule.atoms[12]!.id, toAtomId: chain.molecule.atoms[6]!.id, hydrogens: nearestHydrogens(chain.shape, 12, 6)!, tools, timeLimitMs: SLOW });
    const undisturbed = await ring();
    if (undisturbed.status !== "closed") throw new Error(undisturbed.status === "refused" ? undisturbed.reason : "joined");
    kept(chain, { molecule: undisturbed.molecule, shape: undisturbed.shape });
    swapping(1, 2);
    // Every settled shape is another zinc: none is kept. The bond stays, with the nearest start, which holds the zinc as it was.
    const unsettled = await ring();
    if (unsettled.status !== "closed") throw new Error(unsettled.status === "refused" ? unsettled.reason : "joined");
    expect(unsettled.note?.shape).toBe("unsettled");
    expect(unsettled.sound).toBe(0);
    // The zinc, its partners and their hands, and the drawing's stereo, are kept exactly as `kept` reads them.
    keptZinc(chain, { molecule: unsettled.molecule, shape: unsettled.shape });
    // By the rule that a drop always makes its bond, a shape that no settled shape backs may have the new bond at the wrong length
    // (1.92 Å against 1.50 Å here, until the next edit settles it) and nothing else wrong: the new bond is the only fault.
    const graph = engineMolecule(unsettled.molecule, unsettled.shape.hydrogenParents).graph;
    const [from, to] = [12, 6];
    const isNew = ({ a, b }: { a: number; b: number }) => (a === from && b === to) || (a === to && b === from);
    expect(graph.bonds.filter(isNew)).toHaveLength(1);
    const fault = soundShape(graph, whole(unsettled.shape));
    const newBond = graph.bonds.find(isNew)!;
    expect(fault).toMatch(new RegExp(`^the bond (${graph.elements[newBond.a]}${newBond.a + 1}-${graph.elements[newBond.b]}${newBond.b + 1}) would be [\\d.]+ Å long instead of about [\\d.]+ Å$`));
    // Nothing else is wrong with the shape's bonds, angles and rings. The one thing measured beyond the length: two hydrogens a
    // little closer than a settled shape lets them be (H18 and H32 at 1.23 Å against 1.32 Å), which the bond's length hid from
    // `soundShape` (it reports the first fault only). That is the start of a result no shape backs, settled by the next edit.
    expect(soundShape({ ...graph, bonds: graph.bonds.filter(bond => !isNew(bond)) }, whole(unsettled.shape)) ?? "")
      .toMatch(/^(H\d+ and H\d+ would lie on top of each other)?$/);
    // The check above lets any pair of hydrogens be at any distance, and the new bond go anywhere: no two are nearer than 1.0 Å, and
    // the new bond runs through no ring.
    const full = whole(unsettled.shape);
    const hydrogens = graph.elements.flatMap((element, i) => element === "H" ? [i] : []);
    const nearest = Math.min(...hydrogens.flatMap((h, k) => hydrogens.slice(k + 1).map(other => dist(full, h, other))));
    expect(nearest).toBeGreaterThanOrEqual(1.0);
    expect(bondThroughRing(graph, full)).toBeUndefined();
  });

  it("is never stored by an order whose start has it too", LIMIT, async () => {
    const now = models.imine;
    vi.spyOn(zincEdit, "zincChange").mockReturnValue(ZINC_CHANGED);
    expect(await setBondOrder({ ...now, bondId: now.molecule.bonds.find(bond => bond.toAtomId === now.molecule.atoms[11]!.id)!.id, tools, settle: true, timeLimitMs: SLOW }))
      .toEqual({ status: "refused", reason: ZINC_CHANGED });
  });

  /** The model with the first hydrogen of `atom` leaning over to the zinc: a carbon there, or its hydrogens, would stand as near as a partner. */
  function leaning({ molecule, shape }: Model, atom: number, lean = 2): Model & { atomId: string } {
    const [{ zinc }] = readZinc(molecule, shape) as [ReturnType<typeof readZinc>[number]];
    const place = shape.hydrogenParents.indexOf(atom);
    const hydrogens = shape.hydrogens.slice();
    const from = at(shape.drawn, atom);
    const old = unit(sub(at(hydrogens, place), from));
    hydrogens.set(add(from, unit(add(old, unit(sub(at(shape.drawn, zinc), from)), lean)), 1.09), 3 * place);
    return { molecule, shape: { ...shape, hydrogens }, atomId: molecule.atoms[atom]!.id };
  }

  it("is never stored as the start either, when the engine fails: it is turned clear, or the edit goes back", LIMIT, async () => {
    const asked = vi.spyOn(engine, "engineShape").mockRejectedValue(new Error("the 3D engine stopped"));
    // A methyl on the nitrogen can turn: the engine is not even given the start that leans on the zinc.
    const free = leaning(models.wedge, 5, 1.4);
    const turnedClear = await growCarbon({ ...free, tools, settle: true, timeLimitMs: SLOW });
    if (turnedClear.status !== "grown") throw new Error(turnedClear.reason);
    expect(turnedClear.note).toBe("engine");
    expect(readZinc(turnedClear.molecule, turnedClear.settled!)[0]!.near).toEqual(readZinc(free.molecule, free.shape)[0]!.partners);
    const [, given, start] = asked.mock.calls[0]!;
    expect(zincEdit.zincChange(given.graph, start, whole(free.shape), free.molecule.atoms.length, engineMolecule(free.molecule, free.shape.hydrogenParents).graph)).toBeUndefined();
    // A carbon of the chelate ring can't.
    expect(await growCarbon({ ...leaning(models.diamine, 2), tools, settle: true, timeLimitMs: SLOW })).toEqual({ status: "refused", reason: ZINC_CHANGED });
  });
});
