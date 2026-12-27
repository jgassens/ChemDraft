// The 3D edits without the real engine: the pure rules (soundness, the declared change, the snap, the flat place)
// and growCarbon, closeRing and moveAtom on the engine-api's fake engine, every session of which must be closed.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { previewNativeMoleculeBondGrowth } from "../../documentWorkflow";
import { closeRing, ringPartnerRefusal } from "./closeRing";
import { declaredChange } from "./declaredChange";
import { engineMolecule, whole } from "./editEngine";
import { coneShape, drawn, fakeTools } from "./editTestKit";
import { at, bondLength, dist, editGraph, soundShape, sub, turnableBonds, unit } from "./geometry";
import { defaultGrowPlace, flatGrowth, growCarbon } from "./growCarbon";
import { moveAtom } from "./moveAtom";
import { snap, type SnapAtom } from "./snap";

const ethane = () => drawn([["C", 0, 0], ["C", 20, 0]], [[1, 2]]);
const propane = () => drawn([["C", 0, 0], ["C", 17, -10], ["C", 34, 0]], [[1, 2], [2, 3]]);
const butane = () => drawn([["C", 0, 0], ["C", 17, -10], ["C", 34, 0], ["C", 51, -10]], [[1, 2], [2, 3], [3, 4]]);
const zigzag = (count: number) => Array.from({ length: count }, (_, i) => [1.26 * i, i % 2 ? 0.89 : 0, 0]).flat();
const ids = (molecule: MoleculeObject) => molecule.atoms.map(atom => atom.id);

describe("soundShape", () => {
  const chain = editGraph(["C", "C", "C"], [{ a: 0, b: 1, order: "single" }, { a: 1, b: 2, order: "single" }]);
  it("passes a normal chain and names a stretched bond, a crushed angle and atoms on top of each other", () => {
    expect(soundShape(chain, zigzag(3))).toBeUndefined();
    expect(soundShape(chain, [0, 0, 0, 1.26, 0.89, 0, 6.3, 0, 0])).toMatch(/C2-C3 would be 5\.\d\d Å long/);
    expect(soundShape(chain, [0, 0, 0, 1.5, 0, 0, 0.201, 0.75, 0])).toMatch(/angle at C2 would be crushed/);
    const apart = editGraph(["C", "C", "C"], [{ a: 0, b: 1, order: "single" }]);
    expect(soundShape(apart, [0, 0, 0, 1.5, 0, 0, 0.2, 0.9, 0])).toMatch(/C1 and C3 would lie on top of each other/);
  });

  it("finds a bond through a ring", () => {
    const radius = 1.5 / (2 * Math.sin(Math.PI / 8));
    const ring = Array.from({ length: 8 }, (_, k) => [radius * Math.cos((k * Math.PI) / 4), radius * Math.sin((k * Math.PI) / 4), 0]).flat();
    const bonds = Array.from({ length: 8 }, (_, k) => ({ a: k, b: (k + 1) % 8, order: "single" }));
    const graph = editGraph(Array(10).fill("C"), [...bonds, { a: 8, b: 9, order: "single" }]);
    expect(soundShape(graph, [...ring, 0, 0, -0.75, 0, 0, 0.75])).toMatch(/C9-C10 would go through a ring/);
    expect(soundShape(graph, [...ring, 0, 0, 3, 0, 0, 4.5])).toBeUndefined();
  });

  it("knows normal bond lengths", () => {
    expect(bondLength("C", "C", "single")).toBeCloseTo(1.5, 5);
    expect(bondLength("C", "O", "double")).toBeCloseTo(1.24, 5);
    expect(bondLength("C", "Xx", "single")).toBeUndefined();
  });

  it("does not turn bonds in a ten-membered ring", () => {
    const graph = editGraph(Array(10).fill("C"), Array.from({ length: 10 }, (_, a) => ({ a, b: (a + 1) % 10, order: "single" })));
    expect(turnableBonds(graph, [])).toHaveLength(0);
  });
});

describe("declaredChange", () => {
  const before = propane();
  const grown = flatGrowth(before, before.atoms[0]!.id) as { molecule: MoleculeObject; newAtomId: string };
  const declared = { addedCarbons: [grown.newAtomId], addedBonds: [[before.atoms[0]!.id, grown.newAtomId] as const] };
  const changed = (edit: (molecule: MoleculeObject) => MoleculeObject) => declaredChange(before, edit(grown.molecule), declared);

  it("passes exactly the declared change, made by the app's own function", () => {
    expect(changed(m => m)).toBeUndefined();
  });

  it("refuses duplicate ids and reordered old atoms", () => {
    expect(changed(m => ({ ...m, atoms: [...m.atoms, m.atoms[0]!] }))).toMatch(/duplicate atom ids/);
    expect(changed(m => ({ ...m, atoms: [m.atoms[1]!, m.atoms[0]!, ...m.atoms.slice(2)] }))).toMatch(/changed order/);
  });

  it("catches a charge, an order, an isotope and a wedge elsewhere, and anything undeclared", () => {
    const atom = (i: number, change: object) => (m: MoleculeObject) => ({ ...m, atoms: m.atoms.map((a, k) => k === i ? { ...a, ...change } : a) });
    const bond = (i: number, change: object) => (m: MoleculeObject) => ({ ...m, bonds: m.bonds.map((b, k) => k === i ? { ...b, ...change } : b) });
    expect(changed(atom(2, { formalCharge: 1 }))).toMatch(/atom_003 changed/);
    expect(changed(atom(1, { isotope: 13 }))).toMatch(/atom_002 changed/);
    expect(changed(bond(1, { order: "double" }))).toMatch(/bond bond_002 changed/);
    expect(changed(bond(1, { display: { bondStyle: "wedge" } }))).toMatch(/bond bond_002 changed/);
    expect(changed(atom(3, { element: "N" }))).toMatch(/not a plain carbon/);
    expect(changed(m => ({ ...m, bonds: [...m.bonds, { id: "bond_x", fromAtomId: "atom_002", toAtomId: grown.newAtomId, order: "single" }] })))
      .toMatch(/other bonds were added/);
    expect(changed(m => ({ ...m, rotation: 30 }))).toMatch(/rotation changed/);
  });
});

describe("the flat place", () => {
  it("never takes a plan that closes onto an atom where the best place is", () => {
    const molecule = propane();
    const end = molecule.atoms[2]!;
    const best = previewNativeMoleculeBondGrowth(molecule, end, 1000, 1000, end.id)!.newAtomPoint;
    const crowded: MoleculeObject = { ...molecule, atoms: [...molecule.atoms, { id: "atom_lone", element: "C", x: best.x, y: best.y, formalCharge: 0 }] };
    // Steered there, as a pointer would, the flat drawing's own planner bonds to the atom that stands there.
    const toward = { x: end.x + (best.x - end.x) / 4, y: end.y + (best.y - end.y) / 4 };
    expect(previewNativeMoleculeBondGrowth(crowded, toward, 1000, 1000, end.id)?.targetAtomId).toBe("atom_lone");
    const grown = flatGrowth(crowded, end.id) as { molecule: MoleculeObject; newAtomId: string };
    expect(grown.molecule.atoms).toHaveLength(5);
    expect(grown.molecule.bonds.some(b => [b.fromAtomId, b.toAtomId].includes("atom_lone"))).toBe(false);
    const added = grown.molecule.atoms.find(a => a.id === grown.newAtomId)!;
    expect(Math.hypot(added.x - best.x, added.y - best.y)).toBeGreaterThan(5);
  });

  it("plans past the page edge", () => {
    const molecule = propane();
    const atEdge = { ...molecule, x: molecule.x - 400, y: molecule.y - 400, atoms: molecule.atoms.map(a => ({ ...a, x: a.x - 400, y: a.y - 400 })) };
    expect(atEdge.atoms.some(a => a.x < 5)).toBe(true);
    expect("molecule" in flatGrowth(atEdge, atEdge.atoms[0]!.id)).toBe(true);
  });
});

describe("snap", () => {
  const one: SnapAtom[] = [{ index: 5, x: 0, y: 0, possible: true }];
  it("is on at 14 px, off past one and a half times that", () => {
    expect(snap({}, { x: 14, y: 0 }, one)).toEqual({ target: 5 });
    expect(snap({}, { x: 14.01, y: 0 }, one)).toEqual({});
    expect(snap({ target: 5 }, { x: 21, y: 0 }, one)).toEqual({ target: 5 });
    expect(snap({ target: 5 }, { x: 21.01, y: 0 }, one)).toEqual({});
  });

  it("reaches half the way to the next possible atom, never an atom that is not possible, and refuses two on top of each other", () => {
    const two: SnapAtom[] = [...one, { index: 6, x: 20, y: 0, possible: true }];
    expect(snap({}, { x: 10, y: 0 }, two)).toEqual({ target: 5 });
    expect(snap({}, { x: 10.01, y: 0 }, two)).toEqual({ target: 6 });
    expect(snap({}, { x: -10.5, y: 0 }, two)).toEqual({});
    expect(snap({ target: 5 }, { x: -15, y: 0 }, two)).toEqual({ target: 5 });
    expect(snap({}, { x: 0, y: 0 }, [{ ...one[0]!, possible: false }])).toEqual({});
    expect(snap({}, { x: 1, y: 0 }, [...one, { index: 7, x: 3, y: 0, possible: true }]).reason).toMatch(/on top of each other/);
    expect(snap({}, { x: 1, y: 0 }, [...one, { index: 7, x: 3, y: 0, possible: false }])).toEqual({ target: 5 });
  });
});

describe("growCarbon on a fake engine", () => {
  it("keeps every old coordinate, puts the carbon in the hydrogen's place, and closes its session", async () => {
    const molecule = ethane();
    const shape = await coneShape(molecule, [0, 0, 0, 1.54, 0, 0]);
    const { tools, fakes } = fakeTools();
    const place = defaultGrowPlace(molecule, shape, molecule.atoms[0]!.id)!;
    const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[0]!.id, place, tools, settle: true });
    if (result.status !== "grown") throw new Error(result.reason);
    expect(result.molecule.atoms).toHaveLength(3);
    expect(result.molecule.bonds.some(b => [b.fromAtomId, b.toAtomId].sort().join() === [molecule.atoms[0]!.id, result.newAtomId].sort().join())).toBe(true);
    expect(Array.from(result.shape.drawn.slice(0, 6))).toEqual(Array.from(shape.drawn));
    const kept = shape.hydrogenParents.flatMap((_, h) => h === place ? [] : [h]);
    expect(Array.from(result.shape.hydrogens.slice(0, kept.length * 3))).toEqual(kept.flatMap(h => Array.from(shape.hydrogens.slice(3 * h, 3 * h + 3))));
    expect(result.shape.hydrogenParents).toEqual([...kept.map(h => shape.hydrogenParents[h]), 2, 2, 2]);
    const full = whole(result.shape);
    expect(dist(full, 0, 2)).toBeCloseTo(bondLength("C", "C", "single")!, 9);
    // Along the replaced hydrogen's direction.
    const [h, c] = [unit(sub(at(whole(shape), 2 + place), at(full, 0))), unit(sub(at(full, 2), at(full, 0)))];
    expect(h.map((v, i) => v - c[i]!).every(v => Math.abs(v) < 1e-12)).toBe(true);
    expect(result.settled).toBeDefined();
    expect(fakes.length).toBeGreaterThan(0);
    expect(fakes.every(fake => fake.requests.length > 0 && fake.stopped)).toBe(true);
  });

  it("refuses a full atom, a wedge, a charge, a metal, a hydrogen of another atom, an abort and no time", async () => {
    const { tools, fakes } = fakeTools();
    const grow = async (molecule: MoleculeObject, coords: number[], extra: Partial<Parameters<typeof growCarbon>[0]> = {}) => {
      const shape = extra.shape ?? await coneShape(molecule, coords);
      const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[0]!.id, tools, ...extra });
      return result.status === "refused" ? result.reason : "grown";
    };
    const neopentane = drawn([["C", 0, 0], ["C", 20, 0], ["C", -20, 0], ["C", 0, 20], ["C", 0, -20]], [[1, 2], [1, 3], [1, 4], [1, 5]]);
    expect(await grow(neopentane, [0, 0, 0, 1.54, 0, 0, -1.54, 0, 0, 0, 1.54, 0, 0, -1.54, 0])).toMatch(/C1 has no free place/);
    const wedged = ethane();
    expect(await grow({ ...wedged, bonds: [{ ...wedged.bonds[0]!, display: { bondStyle: "wedge" } }] }, [0, 0, 0, 1.54, 0, 0])).toMatch(/wedge/);
    const charged = ethane();
    expect(await grow({ ...charged, atoms: charged.atoms.map((a, i) => i ? a : { ...a, formalCharge: 1 }) }, [0, 0, 0, 1.54, 0, 0])).toMatch(/charge/);
    expect(await grow(drawn([["C", 0, 0], ["Na", 20, 0]], [[1, 2]]), [0, 0, 0, 2.5, 0, 0])).toMatch(/metal/);
    const molecule = ethane();
    const shape = await coneShape(molecule, [0, 0, 0, 1.54, 0, 0]);
    expect(await grow(molecule, [], { shape, place: shape.hydrogenParents.indexOf(1) })).toMatch(/no free place/);
    const abort = new AbortController();
    abort.abort();
    expect(await grow(molecule, [], { shape, signal: abort.signal })).not.toBe("grown");
    expect(await grow(molecule, [], { shape, timeLimitMs: 0 })).toMatch(/in time/);
    expect(fakes.filter(fake => fake.requests.length > 0).every(fake => fake.stopped)).toBe(true);
  });
});

describe("closeRing and moveAtom on a fake engine", () => {
  it("refuses what it can't bond, and never a stretched bond the engine calls settled", async () => {
    const molecule = butane();
    const shape = await coneShape(molecule, zigzag(4));
    const [a, b, c, d] = ids(molecule);
    expect(ringPartnerRefusal(molecule, shape, a!, b!)).toMatch(/bonded already/);
    expect(ringPartnerRefusal(molecule, shape, a!, a!)).toMatch(/itself/);
    const neopentane = drawn([["C", 0, 0], ["C", 20, 0], ["C", -20, 0], ["C", 0, 20], ["C", 0, -20]], [[1, 2], [1, 3], [1, 4], [1, 5]]);
    const full = await coneShape(neopentane, [0, 0, 0, 1.54, 0, 0, -1.54, 0, 0, 0, 1.54, 0, 0, -1.54, 0]);
    expect(ringPartnerRefusal(neopentane, full, ids(neopentane)[0]!, ids(neopentane)[1]!)).toMatch(/bonded already|no free place/);
    const pieces = drawn([["C", 0, 0], ["C", 20, 0], ["C", 60, 0]], [[1, 2]]);
    expect(ringPartnerRefusal(pieces, await coneShape(pieces, [0, 0, 0, 1.54, 0, 0, 5, 0, 0]), ids(pieces)[0]!, ids(pieces)[2]!)).toMatch(/two pieces/);
    void c;
    // The fake engine settles without moving the ends together: every shape keeps a long bond, so none is taken.
    const { tools, fakes } = fakeTools();
    const result = await closeRing({ molecule, shape, fromAtomId: a!, toAtomId: d!, tools });
    expect(result.status).toBe("refused");
    expect(result.status === "refused" && result.reason).toMatch(/no sound ring came out.*Å long/);
    expect(fakes.length).toBeGreaterThan(1);
    expect(fakes.every(fake => fake.stopped)).toBe(true);
  });

  it("moves an atom without changing the structure, and closes every session, also on an abort", async () => {
    const molecule = butane();
    const shape = await coneShape(molecule, zigzag(4));
    const { tools, fakes } = fakeTools();
    const result = await moveAtom({ molecule, shape, atomId: ids(molecule)[0]!, release: [-1, 1.5, 1], tools });
    expect(["moved", "back"]).toContain(result.status);
    expect(result.candidates.map(c => c.name)).toEqual(["turned", "pulled"]);
    if (result.status === "moved") expect(result.shape.hydrogenParents).toEqual(shape.hydrogenParents);
    const abort = new AbortController();
    const late = moveAtom({ molecule, shape, atomId: ids(molecule)[0]!, release: [-1, 1.5, 1], tools, signal: abort.signal });
    abort.abort();
    expect((await late).status).toBe("back");
    await new Promise(resolve => setTimeout(resolve, 10));
    const started = fakes.filter(fake => fake.requests.length > 0);
    expect(started.length).toBeGreaterThan(1);
    expect(started.every(fake => fake.stopped)).toBe(true);
    expect(engineMolecule(molecule, shape.hydrogenParents).graph.bonds).toHaveLength(3 + shape.hydrogenParents.length);
  });
});
