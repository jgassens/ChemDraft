// The 3D edits without the real engine: the pure rules (soundness, the declared change, the snap, the flat place)
// and growCarbon, closeRing and moveAtom on the engine-api's fake engine, every session of which must be closed.
import { nativeDrawingStyleFromObjectStyle, type MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import { fakeEngineTransport } from "../../atomPull/atomPullTestKit";
import { createPhase4Document, nativeSingleBondHotkeyAtAtomTarget, previewNativeMoleculeBondGrowth, type NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import { nearestHydrogens, closeRing, ringPartnerRefusal } from "./closeRing";
import { declaredChange } from "./declaredChange";
import { budget, engineMolecule, engineShape, whole } from "./editEngine";
import { coneShape, drawn, fakeTools } from "./editTestKit";
import type { DrawingStereo } from "./drawingStereo";
import { openingEngine, transRing, transRings, TRANS_RING } from "./editInput";
import { editStatus } from "./editWords";
import { add, at, bondLength, cross, dihedral, dist, dot, editGraph, soundShape, turnSearch, sub, turnableBonds, unit, type Vec3 } from "./geometry";
import { defaultGrowPlace, flatChoices, growCarbon, NO_ROOM_ON_PAGE, pastPage } from "./growCarbon";
import { farHalf, moveAtom } from "./moveAtom";
import { snap, type SnapAtom } from "./snap";

const flatGrowth = (...args: Parameters<typeof flatChoices>) => flatChoices(...args).next().value;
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

  it("reaches the whole 14 px of each possible atom, the nearest first, never an atom that is not possible, and refuses nothing", () => {
    const two: SnapAtom[] = [...one, { index: 6, x: 20, y: 0, possible: true }];
    expect(snap({}, { x: 10.01, y: 0 }, two)).toEqual({ target: 6 });
    expect(snap({}, { x: 9.99, y: 0 }, two)).toEqual({ target: 5 });
    expect(snap({}, { x: -14, y: 0 }, two)).toEqual({ target: 5 });
    expect(snap({}, { x: -14.5, y: 0 }, two)).toEqual({});
    expect(snap({ target: 5 }, { x: -15, y: 0 }, two)).toEqual({ target: 5 });
    expect(snap({}, { x: 0, y: 0 }, [{ ...one[0]!, possible: false }])).toEqual({});
    // Two atoms 2 px apart: the nearer one is snapped to, from either side, and neither ever refuses.
    const close: SnapAtom[] = [...one, { index: 7, x: 2, y: 0, possible: true }];
    expect(snap({}, { x: -3, y: 0 }, close)).toEqual({ target: 5 });
    expect(snap({}, { x: 5, y: 0 }, close)).toEqual({ target: 7 });
    expect(snap({}, { x: 1, y: 0 }, [...one, { index: 7, x: 3, y: 0, possible: false }])).toEqual({ target: 5 });
  });
});

describe("growCarbon on a fake engine", () => {
  it("takes a double bond stated as unknown (`stereo: \"either\"`) for no reason against the edit of either end", async () => {
    // A crossed double bond states its side as unknown: that is nothing the edit could change, at either atom.
    const base = drawn([["C", 0, 0], ["C", 27, 0]], [[1, 2, 2]]);
    const molecule: MoleculeObject = { ...base, bonds: base.bonds.map(bond => ({ ...bond, stereo: "either" as const })) };
    const shape = await coneShape(molecule, [0, 0, 0, 1.34, 0, 0]);
    const { tools } = fakeTools();
    for (const atom of molecule.atoms) {
      const result = await growCarbon({ molecule, shape, atomId: atom.id, tools, settle: true });
      expect(result.status, result.status === "refused" ? result.reason : "").toBe("grown");
    }
  });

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

  it("keeps the start, not a settled inversion at the nitrogen of propyl-substituted penam, and says so", async () => {
    const molecule = drawn([
      ["N", 0, 0], ["C", -20, 0], ["C", -20, 20], ["C", 0, 20], ["S", 22, 28],
      ["C", 35, 10], ["C", 20, -7], ["O", -34, -14], ["C", 55, 20], ["C", 72, 10], ["C", 89, 20]
    ], [[1, 2], [2, 3], [3, 4], [4, 1], [4, 5], [5, 6], [6, 7], [7, 1], [2, 8, 2], [6, 9], [9, 10], [10, 11]]);
    const shape = await coneShape(molecule, [
      0, 0, -0.18, -1.4, 0, 0, -1.5, 1.5, 0, 0, 1.5, 0, 1.4, 2.25, -0.95,
      2.43, 0.85, -0.33, 1.4, -0.5, 0, -2.25, -0.88, 0, 3.65, 0.9, 0.58, 4.9, 0, 0.58, 6.15, 0.9, 0.58
    ]);
    // Place the bridgehead hydrogen outside both rings.
    shape.hydrogens.set([0.35, 2.05, 0.87], 3 * shape.hydrogenParents.indexOf(3));
    const { tools } = fakeTools();
    tools.transport = () => fakeEngineTransport({ change(request, messages) {
      if (request.type !== "optimizeStep") return;
      const frame = messages[1]!;
      if (frame.type === "event" && frame.coords3dByAtomId) {
        frame.coords3dByAtomId = { ...frame.coords3dByAtomId, [molecule.atoms[0]!.id]: { x: 0, y: 0, z: 0.18 } };
      }
    } }).transport;
    const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[10]!.id, tools, settle: true });
    // Every frame the engine gave turns the nitrogen over: none is kept, and the carbon is added all the same.
    if (result.status !== "grown") throw new Error(result.reason);
    expect(result).toMatchObject({ note: "engine", resting: false });
    expect(result.molecule.atoms).toHaveLength(12);
    expect(result.settled!.drawn[2]).toBe(-0.18);
    expect(Array.from(result.settled!.drawn.slice(0, 33))).toEqual(Array.from(shape.drawn));
  });

  it("refuses a full atom, a wedge, a charge, a metal, a hydrogen of another atom, an abort and no time before the gate", async () => {
    const { tools, fakes } = fakeTools();
    const grow = async (molecule: MoleculeObject, coords: number[], extra: Partial<Parameters<typeof growCarbon>[0]> = {}) => {
      const shape = extra.shape ?? await coneShape(molecule, coords);
      const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[0]!.id, tools, ...extra });
      return result.status === "refused" ? result.reason : "grown";
    };
    const neopentane = drawn([["C", 0, 0], ["C", 20, 0], ["C", -20, 0], ["C", 0, 20], ["C", 0, -20]], [[1, 2], [1, 3], [1, 4], [1, 5]]);
    expect(await grow(neopentane, [0, 0, 0, 1.54, 0, 0, -1.54, 0, 0, 0, 1.54, 0, 0, -1.54, 0])).toBe("C1 already has all its bonds");
    const wedged = ethane();
    expect(await grow({ ...wedged, bonds: [{ ...wedged.bonds[0]!, display: { bondStyle: "wedge" } }] }, [0, 0, 0, 1.54, 0, 0])).toMatch(/wedge/);
    const charged = ethane();
    const ion = { ...charged, atoms: charged.atoms.map((a, i) => i ? a : { ...a, formalCharge: 1 }) };
    const neutral = await coneShape(charged, [0, 0, 0, 1.54, 0, 0]);
    expect(await grow(ion, [], { shape: { ...neutral, hydrogens: neutral.hydrogens.slice(3),
      hydrogenParents: neutral.hydrogenParents.slice(1) } })).toMatch(/charge/);
    expect(await grow(drawn([["C", 0, 0], ["Na", 20, 0]], [[1, 2]]), [0, 0, 0, 2.5, 0, 0])).toMatch(/metal/);
    const molecule = ethane();
    const shape = await coneShape(molecule, [0, 0, 0, 1.54, 0, 0]);
    expect(await grow(molecule, [], { shape, place: shape.hydrogenParents.indexOf(1) })).toMatch(/not on C1/);
    const abort = new AbortController();
    abort.abort();
    expect(await grow(molecule, [], { shape, signal: abort.signal })).not.toBe("grown");
    expect(await grow(molecule, [], { shape, timeLimitMs: 0 })).toMatch(/in time/);
    expect(fakes.filter(fake => fake.requests.length > 0).every(fake => fake.stopped)).toBe(true);
  });
});

describe("closeRing and moveAtom on a fake engine", () => {
  it("turns the propyl end and points the ring hydrogen away in the first cyclohexane start", async () => {
    const molecule = drawn([
      ["C", 70, 18], ["C", 60, 0], ["C", 40, 0], ["C", 30, 18], ["C", 10, 18],
      ["C", 0, 36], ["C", 10, 54], ["C", 30, 54], ["C", 40, 36]
    ], [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [9, 4]]);
    const shape = await coneShape(molecule, [
      5.29, 0.89, 0, 4.03, 0, 0, 2.77, 0.89, 0, 1.51, 0, 0, 0.75, 1.3, 0,
      -0.75, 1.3, 0, -1.51, 0, 0, -0.75, -1.3, 0, 0.75, -1.3, 0
    ]);
    const { tools, fakes } = fakeTools();
    const hydrogens = nearestHydrogens(shape, 0, 4)!;
    await closeRing({ molecule, shape, hydrogens, fromAtomId: ids(molecule)[0]!, toAtomId: ids(molecule)[4]!, tools });
    const start = fakes[0]!.requests[0]!;
    if (start.type !== "createSession") throw new Error("missing start");
    const points = start.input.atomIdByMolfileIndex.flatMap(id => {
      const { x, y, z } = start.input.coords3dByAtomId![id]!;
      return [x, y, z];
    });
    const kept = shape.hydrogenParents.filter((_, h) => !hydrogens.includes(h));
    const ringH = molecule.atoms.length + kept.indexOf(4);
    const ringEnd = at(points, 4);
    expect(dot(sub(at(points, ringH), ringEnd), sub(at(points, 0), ringEnd))).toBeLessThan(0);
    expect(dist(points, 0, 4)).toBeLessThan(dist(shape.drawn, 0, 4));
    // The two remaining methyl hydrogens flank the direction of the new bond.
    for (const [i, parent] of kept.entries()) {
      if (parent === 0) expect(Math.abs(dihedral(points, molecule.atoms.length + i, 1, 0, 4))).toBeCloseTo(2 * Math.PI / 3);
    }
  });

  it("refuses what it can't bond, and calls a stretched bond the engine calls settled strained", async () => {
    const molecule = butane();
    const shape = await coneShape(molecule, zigzag(4));
    const [a, b, c, d] = ids(molecule);
    expect(ringPartnerRefusal(molecule, shape, a!, b!)).toMatch(/bonded already/);
    expect(ringPartnerRefusal(molecule, shape, a!, a!)).toMatch(/itself/);
    const neopentane = drawn([["C", 0, 0], ["C", 20, 0], ["C", -20, 0], ["C", 0, 20], ["C", 0, -20]], [[1, 2], [1, 3], [1, 4], [1, 5]]);
    const full = await coneShape(neopentane, [0, 0, 0, 1.54, 0, 0, -1.54, 0, 0, 0, 1.54, 0, 0, -1.54, 0]);
    expect(ringPartnerRefusal(neopentane, full, ids(neopentane)[0]!, ids(neopentane)[1]!)).toMatch(/bonded already|no free place/);
    const pieces = drawn([["C", 0, 0], ["C", 20, 0], ["C", 60, 0]], [[1, 2]]);
    expect(ringPartnerRefusal(pieces, await coneShape(pieces, [0, 0, 0, 1.54, 0, 0, 5, 0, 0]), ids(pieces)[0]!, ids(pieces)[2]!)).toBeUndefined();
    void c;
    // The fake engine settles without moving the ends together: every shape keeps a long bond, so none is sound. The bond
    // stays all the same, with the settled shape, which keeps the chemistry: strained.
    const { tools, fakes } = fakeTools();
    const result = await closeRing({ molecule, shape, hydrogens: nearestHydrogens(shape, 0, 3)!, fromAtomId: a!, toAtomId: d!, tools });
    expect(result).toMatchObject({ status: "closed", note: { shape: "strained" } });
    if (result.status !== "closed") throw new Error("not closed");
    expect(result.sound).toBe(0);
    expect(result.molecule.bonds).toHaveLength(molecule.bonds.length + 1);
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

it("includes every atom tied at the far boundary, in either order", () => {
  expect(farHalf([0, 1, 2, 2, 2, 3])).toEqual([2, 3, 4, 5]);
  expect(farHalf([2, 3, 0, 1, 2, 2])).toEqual([0, 1, 4, 5]);
});

it("checks angles, near and distant contacts, and unknown bond lengths", () => {
  const bonds = [{ a: 0, b: 1, order: "single" }, { a: 1, b: 2, order: "single" }];
  const chain = editGraph(["C", "C", "C"], bonds);
  expect(soundShape(chain, [1.5, 0, 0, 0, 0, 0, 0.5, 1.41, 0])).toMatch(/crushed/);
  const short = editGraph(["O", "O", "O"], bonds);
  expect(soundShape(short, [1.1, 0, 0, 0, 0, 0, 0, 1.1, 0])).toMatch(/on top/);
  expect(soundShape(editGraph(["I", "I"], []), [0, 0, 0, 2.5, 0, 0])).toMatch(/on top/);
  expect(soundShape(editGraph(["Xx", "C"], bonds.slice(0, 1)), [0, 0, 0, 1.5, 0, 0])).toMatch(/no known length/);
  expect(bondLength("C", "C", "unknown")).toBeUndefined();
  for (const pair of ["SO", "PO", "NO", "CS"]) expect(bondLength(pair[0]!, pair[1]!, "double")).toBeDefined();
  for (const e of ["F", "Cl", "Br", "I"]) expect(bondLength("S", e, "single")).toBeDefined();
});

it("finds a bond threaded through a nine-membered ring", () => {
  const radius = 1.5 / (2 * Math.sin(Math.PI / 9));
  const ring = Array.from({ length: 9 }, (_, i) => [radius * Math.cos(i * 2 * Math.PI / 9), radius * Math.sin(i * 2 * Math.PI / 9), 0]);
  const bonds = ring.map((_, a) => ({ a, b: (a + 1) % 9, order: "single" }));
  const g = editGraph(Array(11).fill("C"), [...bonds, { a: 9, b: 10, order: "single" }]);
  expect(soundShape(g, [...ring.flat(), 0, 0, -0.75, 0, 0, 0.75])).toMatch(/through a ring/);
});

it("keeps a new flat carbon away from the middle of an existing bond", () => {
  const molecule = propane();
  const source = molecule.atoms[2]!;
  const first = flatGrowth(molecule, source.id);
  if ("reason" in first) throw new Error(first.reason);
  const point = first.molecule.atoms.at(-1)!;
  const [x, y] = [point.x - source.x, point.y - source.y];
  const ends = [-1, 1].map(k => ({ ...point, id: String(k), x: point.x + x * 0.1 + k * y, y: point.y + y * 0.1 - k * x }));
  const next = flatGrowth({ ...molecule, atoms: [...molecule.atoms, ...ends], bonds: [...molecule.bonds,
    { id: "crowding", order: "single", fromAtomId: "-1", toAtomId: "1" }] }, source.id);
  if ("reason" in next) throw new Error(next.reason);
  const last = next.molecule.atoms.at(-1)!;
  expect(Math.hypot(point.x - last.x, point.y - last.y)).toBeGreaterThan(5);
});

it("refuses a missing hydrogen, duplicate ids and unresolved aromatic bonds at every door", async () => {
  const base = butane();
  const model = await coneShape(base, zigzag(4));
  const [a, , , d] = ids(base);
  const { tools, fakes } = fakeTools();
  for (const [molecule, shape, pattern] of [
    [base, { ...model, hydrogens: model.hydrogens.slice(3), hydrogenParents: model.hydrogenParents.slice(1) }, /hydrogen/],
    [{ ...base, atoms: [...base.atoms, base.atoms[0]!] }, model, /duplicate/],
    [{ ...base, bonds: base.bonds.map(b => ({ ...b, order: "aromatic" })) }, model, /Kekulé/]
  ] as [MoleculeObject, typeof model, RegExp][]) {
    const input = { molecule, shape, tools, atomId: a! };
    expect(ringPartnerRefusal(molecule, shape, a!, d!)).toMatch(pattern);
    for (const result of [await growCarbon(input), await moveAtom({ ...input, release: [0, 0, 0] }),
      await closeRing({ ...input, hydrogens: nearestHydrogens(shape, 0, 3)!, fromAtomId: a!, toAtomId: d! })]) {
      expect(result).toMatchObject({ reason: expect.stringMatching(pattern) });
    }
  }
  expect(fakes).toHaveLength(0);
});

it("keeps imports with atom maps and enhanced stereo for moves only", async () => {
  const base = butane();
  const shape = await coneShape(base, zigzag(4));
  const { tools } = fakeTools();
  for (const structure of ["[CH3:5]CCC", "CCCC |&1:2|", "CCCC |a:1|", "CCCC |o2:1|", "M  V30 MDLV30/STEREL1 ATOMS=(1 1)"]) {
    const molecule: MoleculeObject = { ...base, structure, structureFormat: structure.startsWith("M ") ? "molfile-v3000" : "smiles" };
    const input = { molecule, shape, tools, atomId: ids(base)[0]! };
    expect(await growCarbon(input)).toMatchObject({ status: "refused", reason: expect.stringMatching(/atom maps|stereo groups/) });
    expect(ringPartnerRefusal(molecule, shape, input.atomId, ids(base)[3]!)).toMatch(/atom maps|stereo groups/);
    expect((await moveAtom({ ...input, release: [0, 1, 1] })).candidates).toHaveLength(2);
  }
});

it("bounds the stereo wait, adds a methyl of its own past a stalled hydrogen wait, and distinguishes cancellation", async () => {
  const molecule = ethane();
  const shape = await coneShape(molecule, zigzag(2));
  const input = { molecule, shape, atomId: ids(molecule)[0]! };
  for (const key of ["checkStereo", "placeHydrogens"] as const) {
    const { tools } = fakeTools();
    const stall = vi.fn(() => new Promise<never>(() => {}));
    tools[key] = stall;
    const late = await growCarbon({ ...input, tools, timeLimitMs: 30, settle: true });
    if (key === "checkStereo") expect(late).toMatchObject({ reason: expect.stringMatching(/in time/) });
    else {
      // Past the gate the clock keeps what is right so far: the carbon where the hydrogen was, with three hydrogens.
      if (late.status !== "grown") throw new Error(late.reason);
      // The engine had no time to start, or (the wait's timer firing a moment before the limit) the fake's three steps,
      // which move every atom alike: the methyl's shape below is the same either way.
      expect([undefined, "engine"]).toContain(late.note);
      const full = whole(late.settled!);
      expect(late.settled!.hydrogenParents.filter(parent => parent === 2)).toHaveLength(3);
      for (let h = 0; h < late.settled!.hydrogenParents.length; h++) {
        if (late.settled!.hydrogenParents[h] !== 2) continue;
        expect(dist(full, 2, 3 + h)).toBeCloseTo(1.09, 6);
        expect(Math.acos(dot(unit(sub(at(full, 3 + h), at(full, 2))), unit(sub(at(full, 0), at(full, 2)))))).toBeCloseTo(1.911, 2);
      }
    }
    const abort = new AbortController();
    const entered = new Promise<void>(resolve => stall.mockImplementationOnce(() => {
      resolve();
      return new Promise<never>(() => {});
    }));
    const pending = growCarbon({ ...input, tools, signal: abort.signal });
    await entered;
    abort.abort();
    expect(await pending).toMatchObject({ reason: "the edit was canceled" });
  }
});

it("refuses movement without coordinates and distinguishes no progress from the iteration limit", async () => {
  const molecule = butane();
  const shape = await coneShape(molecule, zigzag(4));
  const engine = engineMolecule(molecule, shape.hydrogenParents);
  for (const stopReason of ["no-progress", "iteration-limit", "missing"]) {
    const { tools } = fakeTools();
    tools.transport = () => fakeEngineTransport({ change(request, messages) {
      if (request.type !== "optimizeStep") return;
      if (stopReason === "missing") messages.splice(1);
      else Object.assign(messages[0]!.result as object, { settled: true, stopReason });
    } }).transport;
    const time = budget();
    try {
      const pending = engineShape(tools, engine, whole(shape), time, true);
      if (stopReason === "missing") await expect(pending).rejects.toThrow(/without coordinates/);
      else expect(await pending).toMatchObject({ resting: stopReason === "no-progress", stopReason });
    } finally {
      time.end();
    }
  }
});

it("keeps a checked frame on timeout and leaves time for the pull", async () => {
  const molecule = butane();
  const shape = await coneShape(molecule, zigzag(4));
  const atomId = ids(molecule)[0]!;
  const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
  const cost = vi.fn(() => 1);
  turnSearch(graph, whole(shape), turnableBonds(graph), cost, undefined, 0);
  expect(cost).toHaveBeenCalledTimes(1);
  vi.useFakeTimers();
  try {
    const { tools, fakes } = fakeTools();
    const ordinary = tools.transport!;
    const slow = () => fakeEngineTransport({ answerDelayMs: 60 }).transport;
    tools.transport = slow;
    const growing = growCarbon({ molecule: ethane(), shape: await coneShape(ethane(), zigzag(2)), atomId, tools, settle: true, timeLimitMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    const grown = await growing;
    if (grown.status !== "grown") throw new Error(grown.reason);
    expect(grown.resting).toBe(false);
    expect(grown.settled!.drawn[2]).toBeCloseTo(0.01, 8);
    let sessions = 0;
    tools.transport = () => sessions++ ? ordinary() : slow();
    const moving = moveAtom({ molecule, shape, atomId, tools, release: [0, 1, 1], timeLimitMs: 200 });
    await vi.advanceTimersByTimeAsync(200);
    const result = await moving;
    expect(result.candidates[0]).toMatchObject({ name: "turned", resting: false, ms: 100 });
    expect(result.candidates[0]!.shape).toBeDefined();
    expect(fakes[0]?.requests.some(r => r.type === "beginDrag")).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("holds linear centers above 140 degrees and keeps 1,4 iodines apart", () => {
  for (const [elements, first, second] of [
    ["CCN", "single", "triple"], ["CCC", "double", "double"], ["CCO", "double", "double"], ["NNN", "double", "double"]
  ] as const) {
    const graph = editGraph([...elements], [{ a: 0, b: 1, order: first }, { a: 1, b: 2, order: second }]);
    const shape = (d: number) => [1.4, 0, 0, 0, 0, 0, 1.2 * Math.cos(d * Math.PI / 180), 1.2 * Math.sin(d * Math.PI / 180), 0];
    expect(soundShape(graph, shape(139))).toMatch(/crushed/);
    expect(soundShape(graph, shape(141))).toBeUndefined();
  }
  const graph = editGraph(["I", "C", "C", "I"], [0, 1, 2].map(a => ({ a, b: a + 1, order: "single" })));
  expect(soundShape(graph, [-0.2, 2, 0, 0, 0, 0, 1.5, 0, 0, 1.7, 2, 0])).toMatch(/I1 and I4/);
});

it("refuses an odd aromatic carbon ring with no Kekulé structure", async () => {
  const base = propane();
  const molecule: MoleculeObject = { ...base, bonds: [...base.bonds,
    { id: "last", fromAtomId: ids(base)[2]!, toAtomId: ids(base)[0]! }].map(b => ({ ...b, order: "aromatic" })) };
  expect(ringPartnerRefusal(molecule, await coneShape(base, zigzag(3)), ids(base)[0]!, ids(base)[1]!)).toMatch(/Kekulé/);
});

it("reports iteration-limited growth and turns as unfinished", async () => {
  const { tools } = fakeTools();
  tools.transport = () => fakeEngineTransport({ change(request, messages) {
    if (request.type === "optimizeStep") Object.assign(messages[0]!.result as object, { settled: true, stopReason: "iteration-limit" });
  } }).transport;
  const molecule = butane();
  const atomId = ids(molecule)[0]!;
  const result = await moveAtom({ molecule, shape: await coneShape(molecule, zigzag(4)), atomId, tools, release: [0, 1, 1] });
  expect(result.candidates[0]).toMatchObject({ name: "turned", resting: false });
  const small = ethane();
  expect(await growCarbon({ molecule: small, shape: await coneShape(small, zigzag(2)), atomId, tools, settle: true }))
    .toMatchObject({ status: "grown", resting: false });
});

it("picks the nearest hydrogen pair in the release picture", () => {
  const picture = (x: number) => ({ drawn: new Float64Array(), hydrogenParents: [0, 0, 1, 1],
    hydrogens: Float64Array.of(x - 1, 0, 0, x + 1, 0, 0, -1, 0, 0, 1, 0, 0) });
  expect(nearestHydrogens(picture(-4), 0, 1)).toEqual([1, 2]);
  expect(nearestHydrogens(picture(4), 0, 1)).toEqual([0, 3]);
  expect(nearestHydrogens(picture(4), 1, 2)).toBeUndefined();
});

it.each([8, 12, 13])("lets a trans bond in a ring of %i atoms through the door: a model that exists can be edited", async size => {
  const molecule = drawn(Array.from({ length: size }, (_, i) => ["C", i * 20, i % 2 * 10]),
    Array.from({ length: size }, (_, i) => [i + 1, (i + 1) % size + 1, i === 1 ? 2 : 1]));
  const shape = await coneShape(molecule, zigzag(size));
  // The zigzag holds the double bond trans (seen in a ring of up to 12), whatever the size of the ring: no size refuses it any more.
  expect(ringPartnerRefusal(molecule, shape, ids(molecule)[0]!, ids(molecule)[4]!)).toBeUndefined();
  const { graph } = openingEngine(molecule, shape, true);
  expect([...transRings(graph, whole(shape))]).toEqual(size <= 12 ? ["1-2"] : []);
});

it("names a trans double bond in a ring only as the fault of a new shape, and not where the shape before held it already", async () => {
  const size = 8;
  const molecule = drawn(Array.from({ length: size }, (_, i) => ["C", i * 20, i % 2 * 10]),
    Array.from({ length: size }, (_, i) => [i + 1, (i + 1) % size + 1, i === 1 ? 2 : 1]));
  const shape = await coneShape(molecule, zigzag(size));
  const graph = openingEngine(molecule, shape, true).graph;
  const held = whole(shape);
  const already = transRings(graph, held);
  expect(already.size).toBe(1);
  expect(transRing(graph, held)).toBe(TRANS_RING);
  expect(transRing(graph, held, already)).toBeUndefined();
  expect(transRing(graph, held, new Set(["3-4"]))).toBe(TRANS_RING);
});

it("accepts bent sulfur dioxide but rejects bent allene", () => {
  const bonds = [{ a: 0, b: 1, order: "double" }, { a: 0, b: 2, order: "double" }];
  const angle = 119 * Math.PI / 180;
  const shape = (r: number) => [0, 0, 0, r, 0, 0, r * Math.cos(angle), r * Math.sin(angle), 0];
  expect(soundShape(editGraph(["S", "O", "O"], bonds), shape(1.51))).toBeUndefined();
  expect(soundShape(editGraph(["C", "C", "C"], bonds), shape(1.34))).toMatch(/crushed/);
});

describe("growCarbon always adds the carbon past the chemistry gate", () => {
  const hexane = () => drawn(Array.from({ length: 6 }, (_, i) => ["C", 17 * i, i % 2 ? -10 : 0] as [string, number, number]),
    [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6]]);
  const volume = (full: ArrayLike<number>, center: number, a: number, b: number, c: number) => {
    const o = at(full, center);
    const [u, v, w] = [a, b, c].map(i => sub(at(full, i), o)) as [Vec3, Vec3, Vec3];
    return dot(cross(u, v), w);
  };

  it("puts the carbon where the clicked hydrogen of a CH2 points, crowded or not: the hydrogen decides the side (b)", async () => {
    const molecule = hexane();
    const open = await coneShape(molecule, zigzag(6));
    const [first, second] = open.hydrogenParents.flatMap((parent, h) => parent === 2 ? [h] : []) as [number, number];
    // The far end folded back onto the place the first hydrogen's carbon takes: 0.9 Å from it.
    const goal = add(at(open.drawn, 2), unit(sub(at(open.hydrogens, first), at(open.drawn, 2))), 1.5);
    const coords = [...open.drawn];
    coords.splice(15, 3, ...add(goal, [0, 0, 1], 0.9));
    const shape = await coneShape(molecule, coords);
    const { tools } = fakeTools();
    for (const [place, other] of [[first, second], [second, first]] as const) {
      const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[2]!.id, place, tools, settle: true });
      if (result.status !== "grown") throw new Error(result.reason);
      expect(result.molecule.atoms).toHaveLength(7);
      expect(result.molecule.bonds).toHaveLength(6);
      const before = whole(shape);
      // The new center's hand is the clicked hydrogen's, in the start and in what is kept.
      const clicked = Math.sign(volume(before, 2, 1, 3, 6 + place));
      expect(Math.sign(volume(before, 2, 1, 3, 6 + other))).toBe(-clicked);
      for (const kept of [result.shape, result.settled!]) expect(Math.sign(volume(whole(kept), 2, 1, 3, 6))).toBe(clicked);
    }
  });

  it("finds a place in a flat drawing with every direction taken, never on top of another atom (c)", () => {
    const molecule = propane();
    const end = molecule.atoms[2]!;
    const length = Math.hypot(end.x - molecule.atoms[1]!.x, end.y - molecule.atoms[1]!.y);
    const ring = Array.from({ length: 48 }, (_, k) => ({
      id: `ring_${k}`, element: "C", formalCharge: 0, x: end.x + length * Math.cos(k * Math.PI / 24), y: end.y + length * Math.sin(k * Math.PI / 24)
    }));
    const crowded: MoleculeObject = { ...molecule, atoms: [...molecule.atoms, ...ring] };
    const grown = flatGrowth(crowded, end.id);
    if ("reason" in grown) throw new Error(grown.reason);
    expect(grown.molecule.atoms).toHaveLength(crowded.atoms.length + 1);
    const added = grown.molecule.atoms.find(a => a.id === grown.newAtomId)!;
    expect(grown.molecule.bonds.at(-1)).toMatchObject({ fromAtomId: end.id, toAtomId: added.id, order: "single" });
    for (const atom of crowded.atoms) expect(Math.hypot(atom.x - added.x, atom.y - added.y)).toBeGreaterThan(length / 4);
  });

  it("keeps the carbon when the engine can't start or never answers, and says so (d)", async () => {
    const molecule = butane();
    const shape = await coneShape(molecule, zigzag(4));
    for (const engine of [{ startThrows: true }, { startNeverAnswers: true }]) {
      const { tools } = fakeTools();
      tools.transport = () => fakeEngineTransport(engine).transport;
      const result = await growCarbon({ molecule, shape, atomId: ids(molecule)[0]!, tools, settle: true, timeLimitMs: 300 });
      if (result.status !== "grown") throw new Error(result.reason);
      expect(result).toMatchObject({ note: "engine", resting: false });
      expect(result.molecule.atoms).toHaveLength(5);
      // The start, whose sides are the drawing's: every old atom where it was, the carbon where the hydrogen was.
      expect(Array.from(result.settled!.drawn.slice(0, 12))).toEqual(Array.from(shape.drawn));
      expect(Array.from(result.settled!.drawn)).toEqual(Array.from(result.shape.drawn));
    }
  });

  it("refuses an atom with all its bonds in plain words (e)", async () => {
    const molecule = drawn([["C", 0, 0], ["C", 20, 0], ["C", -20, 0], ["C", 0, 20], ["C", 0, -20]], [[1, 2], [1, 3], [1, 4], [1, 5]]);
    const { tools } = fakeTools();
    const result = await growCarbon({ molecule, shape: await coneShape(molecule, [0, 0, 0, 1.54, 0, 0, -1.54, 0, 0, 0, 1.54, 0, 0, -1.54, 0]),
      atomId: ids(molecule)[0]!, tools });
    expect(result).toEqual({ status: "refused", reason: "C1 already has all its bonds" });
    expect(editStatus("grow", "C1 already has all its bonds", { atom: "C1" })).toBe("Can't add a carbon: this atom already has all its bonds.");
  });

  it("draws an uncrowded carbon where the drawing's own first direction puts it (f)", () => {
    for (const [molecule, index] of [[propane(), 2], [propane(), 1], [butane(), 0]] as const) {
      const atom = molecule.atoms[index]!;
      const shifted = { ...molecule, atoms: molecule.atoms.map(a => ({ ...a, x: a.x + 10_000, y: a.y + 10_000 })) };
      const preview = previewNativeMoleculeBondGrowth(shifted, { x: atom.x + 10_000, y: atom.y + 10_000 }, 40_000, 40_000, atom.id)!;
      const length = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx;
      const grown = flatGrowth(molecule, atom.id);
      if ("reason" in grown) throw new Error(grown.reason);
      const added = grown.molecule.atoms.find(a => a.id === grown.newAtomId)!;
      expect(added.x).toBeCloseTo(atom.x + preview.candidateDirections[0]!.x * length, 9);
      expect(added.y).toBeCloseTo(atom.y + preview.candidateDirections[0]!.y * length, 9);
    }
  });
});

describe("growCarbon after review", () => {
  /** A molecule of carbons at given points in bonds of the drawing's length, bonded as `bonds` (0-based). */
  const sketch = (points: [number, number][], bonds: [number, number][]): MoleculeObject => {
    const base = ethane();
    const length = nativeDrawingStyleFromObjectStyle(base.style).bondLengthPx;
    const atoms = points.map(([x, y], i) => ({ id: `s${i}`, element: "C", formalCharge: 0, x: 400 + x * length, y: 400 + y * length }));
    const xs = atoms.map(a => a.x), ys = atoms.map(a => a.y);
    return {
      ...base, atoms, x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys),
      bonds: bonds.map(([a, b]) => ({ id: `b${a}_${b}`, fromAtomId: `s${a}`, toAtomId: `s${b}`, order: "single" as const }))
    };
  };
  const segment = (p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => {
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
  };
  const grownAt = async (extra: Partial<Parameters<typeof growCarbon>[0]> & { tools: Parameters<typeof growCarbon>[0]["tools"] }) => {
    const molecule = butane();
    const shape = await coneShape(molecule, zigzag(4));
    return growCarbon({ molecule, shape, atomId: ids(molecule)[0]!, settle: true, ...extra });
  };
  const grown = (result: Awaited<ReturnType<typeof growCarbon>>) => {
    if (result.status !== "grown") throw new Error(result.reason);
    return result;
  };
  /** The fake engine, its steps' answers changed by `edit`. */
  const changed = (edit: (request: { type: string }, messages: Record<string, unknown>[]) => void) =>
    () => fakeEngineTransport({ change: (request, messages) => edit(request, messages as Record<string, unknown>[]) }).transport;
  const unsettled = changed((request, messages) => {
    if (request.type !== "optimizeStep") return;
    const answer = messages[0] as { result?: Record<string, unknown> };
    if (!answer.result) return;
    const { stopReason: _stop, ...going } = answer.result;
    answer.result = { ...going, settled: false, maxForce: 1, maxAtomMove: 0.01, iterationsRun: 1 };
  });

  it("does not put the new atom on another bond while a clear place is left (4)", () => {
    const molecule = sketch([[0, 0], [-1, 0], [-1, 1], [0, 1], [1, 1], [1, -1], [0, -1], [-1, -1]], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7]]);
    const result = flatGrowth(molecule, "s0");
    if ("reason" in result) throw new Error(result.reason);
    const added = result.molecule.atoms.find(a => a.id === result.newAtomId)!;
    const length = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx;
    const at0 = molecule.atoms[0]!;
    const byId = new Map(molecule.atoms.map(a => [a.id, a]));
    for (const bond of molecule.bonds.filter(b => b.fromAtomId !== "s0")) {
      expect(segment(added, byId.get(bond.fromAtomId)!, byId.get(bond.toAtomId)!)).toBeGreaterThan(length / 4);
    }
    for (const atom of molecule.atoms.slice(1)) expect(segment(atom, at0, added)).toBeGreaterThan(length / 4);
  });

  it("finds a place past rings of atoms at one and one and a half bonds, trying the refused directions longer (5)", () => {
    const ring = (radius: number) => Array.from({ length: 24 }, (_, k) => [radius * Math.cos(k * Math.PI / 12), radius * Math.sin(k * Math.PI / 12)] as [number, number]);
    const points: [number, number][] = [[0, 0], ...ring(1), ...ring(1.5)];
    const molecule = sketch(points, points.slice(1).map((_, i) => [i, i + 1] as [number, number]));
    const result = flatGrowth(molecule, "s0");
    if ("reason" in result) throw new Error(result.reason);
    const added = result.molecule.atoms.find(a => a.id === result.newAtomId)!;
    const length = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx;
    expect(result.molecule.atoms).toHaveLength(50);
    for (const atom of molecule.atoms) expect(Math.hypot(atom.x - added.x, atom.y - added.y)).toBeGreaterThan(length / 4);
  });

  it("offers a place that fits the page once moved back before one on the page that lies on a bond or atom (E)", () => {
    // Fences of atoms half a bond apart left of, above and below the atom, which stands at the page's right edge: every
    // place on the page lies on a fence, and the free places to the right are past the edge.
    const points: [number, number][] = [[0, 0]];
    const bonds: [number, number][] = [];
    const fence = (fixed: number, from: number, to: number, vertical: boolean) => {
      const start = points.length;
      for (let v = from; v <= to + 1e-9; v += 0.5) points.push(vertical ? [fixed, v] : [v, fixed]);
      for (let i = start; i + 1 < points.length; i++) bonds.push([i, i + 1]);
      return start;
    };
    bonds.push([0, fence(-1, -3.5, 3.5, true) + 7]);
    for (const x of [-1.5, -2, -3]) fence(x, -3.5, 3.5, true);
    fence(0.75, -0.5, 0.5, false);
    fence(-0.75, -0.5, 0.5, false);
    const molecule = sketch(points, bonds);
    // The app keeps 8 page units round a drawing's atoms: a new atom right of this one reaches past the page.
    const page = { width: molecule.x + molecule.width + 9, height: 2000 };
    const result = flatGrowth(molecule, "s0", page);
    if ("reason" in result) throw new Error(result.reason);
    expect(pastPage(result.molecule, page)).toBe(true);
    const added = result.molecule.atoms.find(a => a.id === result.newAtomId)!;
    const length = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx;
    const byId = new Map(molecule.atoms.map(a => [a.id, a]));
    for (const bond of molecule.bonds.filter(b => b.fromAtomId !== "s0")) {
      expect(segment(added, byId.get(bond.fromAtomId)!, byId.get(bond.toAtomId)!)).toBeGreaterThan(length / 4);
    }
    for (const atom of molecule.atoms.slice(1)) expect(segment(atom, molecule.atoms[0]!, added)).toBeGreaterThan(length / 4);
  });

  it("counts only its own time before offering a moved-back place, not the caller's between two places (fix3 1)", () => {
    // A lone atom near the page's right edge: places to its left stay on the page, the others fit it once moved back.
    const lone = sketch([[0, 0]], []);
    const page = { width: 425, height: 2000 };
    let clock = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      const order: boolean[] = [];
      for (const growth of flatChoices(lone, "s0", page)) {
        order.push(pastPage(growth.molecule, page));
        // The caller checks each place for longer than the search may wait.
        clock += 60;
      }
      expect(order.filter(past => !past).length).toBeGreaterThan(1);
      expect(order.slice(order.indexOf(true))).not.toContain(false);
    } finally {
      now.mockRestore();
    }
  });

  it("still tries a lying place whose direction was too big for the page only at a longer bond (fix3 2)", () => {
    // An arc of atoms just past one bond round the atom, open to the right: every place at one bond on the page lies on
    // the arc, the free places at the opening reach past the page, and every direction is too big further out.
    const arc = Array.from({ length: 24 }, (_, k) => (k + 0.5) * 15).filter(a => a > 40 && a < 320)
      .map(a => [1.2 * Math.cos(a * Math.PI / 180), 1.2 * Math.sin(a * Math.PI / 180)] as [number, number]);
    const sketched = sketch([[0, 0], ...arc], arc.slice(1).map((_, i) => [i + 1, i + 2] as [number, number]));
    const molecule = sketched;
    // The page just holds the drawing grown straight up by one bond, onto the arc.
    const length = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx;
    const document = createPhase4Document();
    const atom = molecule.atoms[0]!;
    const up = nativeSingleBondHotkeyAtAtomTarget({ ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] },
      { kind: "atom", atomId: "s0", distanceToPointer: 0, objectId: molecule.id } as NativeMoleculeDeleteTarget,
      { newAtomPoint: { x: atom.x, y: atom.y - length }, direction: { x: 0, y: -1 } }).document.pages[0]!.objects[0] as MoleculeObject;
    expect(up.atoms).toHaveLength(molecule.atoms.length + 1);
    // Moved so that the app's bounds of that drawing start at the page's corner.
    const placed = { ...molecule, x: molecule.x - up.x, y: molecule.y - up.y, atoms: molecule.atoms.map(a => ({ ...a, x: a.x - up.x, y: a.y - up.y })) };
    const page = { width: up.width + 0.5, height: up.height + 0.5 };
    const result = flatGrowth(placed, "s0", page);
    expect("reason" in result ? result.reason : undefined).not.toBe(NO_ROOM_ON_PAGE);
    if ("reason" in result) throw new Error(result.reason);
    expect(pastPage(result.molecule, page)).toBe(false);
  });

  it("says the model's mismatch rather than a new double bond's unseen side when every place failed (fix3 4)", async () => {
    const molecule = drawn([["C", 0, 0], ["C", 17, -10], ["C", 34, 0], ["C", 51, -10]], [[1, 2], [2, 3, 2], [3, 4]]);
    const shape = await coneShape(molecule, zigzag(4));
    const double = new Set([molecule.bonds[1]!.id]);
    const none = new Set<string>();
    const { tools } = fakeTools();
    let call = 0;
    // The drawing; then a place the model does not match, its side shown; then places that do not show the side.
    tools.checkStereo = async () => {
      const at = call++;
      if (at === 0) return { check: () => undefined, centers: none, doubles: none, possibleDoubles: () => none };
      if (at === 1) return { check: () => "the double bond C2=C3 would change its Z geometry", centers: none, doubles: double, possibleDoubles: () => double };
      return { check: () => undefined, centers: none, doubles: none, possibleDoubles: () => double };
    };
    const result = await growCarbon({ molecule, shape, atomId: ids(molecule)[0]!, tools });
    expect(call).toBeGreaterThan(2);
    expect(result).toEqual({ status: "refused", reason: "the model doesn't match the new drawing: the double bond C2=C3 would change its Z geometry" });
  });

  it("gives the 3D shape its full time once a place is found, after a search that took most of the time (D)", async () => {
    const { tools } = fakeTools();
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const pass: DrawingStereo = { check: () => undefined, centers: new Set<string>(), doubles: new Set<string>() };
    // The new place's check takes most of the click's time, without running over; then the engine is slow to start.
    let calls = 0;
    tools.checkStereo = async () => {
      if (calls++ === 1) await wait(220);
      return pass;
    };
    const make = tools.transport!;
    tools.transport = () => {
      const inner = make();
      return { ...inner, start: async (...args: Parameters<typeof inner.start>) => (await wait(120), inner.start(...args)) };
    };
    const result = grown(await grownAt({ tools, timeLimitMs: 300 }));
    expect(result.note).not.toBe("engine");
    expect(result.resting).toBe(true);
  });

  it("ends cleanly only at rest or when the clock alone ended a settle; else keeps the best right shape, says so, and does not settle on (3, 9)", async () => {
    const run = async (transport?: () => ReturnType<typeof fakeEngineTransport>["transport"], timeLimitMs = 400) => {
      const { tools } = fakeTools();
      if (transport) tools.transport = transport;
      return grown(await grownAt({ tools, timeLimitMs }));
    };
    const rest = await run();
    expect(rest).toMatchObject({ resting: true, settleOn: false });
    expect(rest.note).not.toBe("engine");
    const clock = await run(unsettled, 250);
    expect(clock).toMatchObject({ resting: false, settleOn: true });
    expect(clock.note).not.toBe("engine");
    // Opened, and never answered a step.
    const silent = await run(changed((request, messages) => { if (request.type === "optimizeStep") messages.length = 0; }), 300);
    expect(silent).toMatchObject({ resting: false, settleOn: false, note: "engine" });
    expect(Array.from(silent.settled!.drawn)).toEqual(Array.from(silent.shape.drawn));
    // A crash after a right frame: that frame is kept.
    const crashing = () => {
      const inner = fakeEngineTransport().transport;
      let steps = 0;
      return { ...inner, send: async (handle: Parameters<typeof inner.send>[0], lines: Parameters<typeof inner.send>[1]) => {
        if (lines.some(line => JSON.parse(line).type === "optimizeStep") && ++steps === 2) throw new Error("the worker crashed");
        return inner.send(handle, lines);
      } };
    };
    const crashed = await run(crashing);
    expect(crashed).toMatchObject({ resting: false, settleOn: false, note: "engine" });
    expect(crashed.settled!.drawn[2]).toBeCloseTo(crashed.shape.drawn[2]! + 0.01, 9);
  });

  it("keeps no frame that can't be used: hydrogens on their carbon, or a coordinate past any size (7)", async () => {
    const { tools } = fakeTools();
    const first = grown(await grownAt({ tools }));
    const { atomIds } = engineMolecule(first.molecule, first.settled!.hydrogenParents);
    const [carbon, fresh] = [atomIds[4]!, atomIds.slice(-3)];
    type Coords = Record<string, { x: number; y: number; z: number }>;
    const frames = (edit: (coords: Coords) => void) => changed((request, messages) => {
      if (request.type !== "optimizeStep") return;
      for (const message of messages) {
        if (!message.coords3dByAtomId) continue;
        const coords = structuredClone(message.coords3dByAtomId) as Coords;
        edit(coords);
        message.coords3dByAtomId = coords;
      }
    });
    for (const edit of [(c: Coords) => { for (const h of fresh) c[h] = { ...c[carbon]! }; }, (c: Coords) => { c[fresh[0]!] = { x: 1e305, y: 0, z: 0 }; }]) {
      tools.transport = frames(edit);
      const result = grown(await grownAt({ tools }));
      expect(result).toMatchObject({ settleOn: false, note: "engine" });
      const full = whole(result.settled!);
      expect(full.every(value => Math.abs(value) < 100)).toBe(true);
      result.settled!.hydrogenParents.forEach((parent, h) => expect(dist(full, parent, 5 + h)).toBeGreaterThan(1));
    }
  });

  it("tries every place on its own time when the clock runs out after a refused one, and says when even that ran out (8)", async () => {
    const pass: DrawingStereo = { check: () => undefined, centers: new Set<string>(), doubles: new Set<string>() };
    const fail: DrawingStereo = { ...pass, check: () => "the double bond C2=C3 would change its E geometry" };
    const stereo = (answers: ((call: number) => Promise<DrawingStereo>)) => {
      let call = 0;
      return async () => answers(call++);
    };
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    // The first place takes most of the time and is refused for its meaning: the second is still tried.
    const { tools } = fakeTools();
    tools.checkStereo = stereo(async call => call === 1 ? (await wait(160), fail) : pass);
    const late = await grownAt({ tools, timeLimitMs: 200 });
    expect(late.status).toBe("grown");
    // An exception is itself, not the reason of the place before it.
    tools.checkStereo = stereo(async call => {
      if (call === 2) throw new TypeError("RDKit broke");
      return call === 1 ? fail : pass;
    });
    expect(await grownAt({ tools })).toEqual({ status: "refused", reason: "RDKit broke" });
    // Out of its own time too: it took too long, not chemistry.
    tools.checkStereo = stereo(call => call === 1 ? Promise.resolve(fail) : call === 0 ? Promise.resolve(pass) : new Promise(() => {}));
    expect(await grownAt({ tools, timeLimitMs: 60 })).toEqual({ status: "refused", reason: "finding a place for the new atom took too long" });
  });

  it("lets an exception thrown by onStart or by a check past the gate surface as a defect (10)", async () => {
    const { tools } = fakeTools();
    await expect(grownAt({ tools, onStart: () => { throw new TypeError("a defect in onStart"); } })).rejects.toThrow("a defect in onStart");
    let calls = 0;
    // The first two checks are the drawing's and the new place's, before the gate.
    tools.checkStereo = async () => ({ check: () => { if (++calls > 2) throw new TypeError("a defect in the check"); return undefined; }, centers: new Set(), doubles: new Set() });
    await expect(grownAt({ tools })).rejects.toThrow("a defect in the check");
  });

  it("looks back for a right frame only briefly after a settle of wrong frames (11)", async () => {
    const { tools } = fakeTools();
    tools.transport = unsettled;
    let calls = 0;
    // Past the drawing's and the place's checks, every 3D shape is on the wrong side, and each check takes 5 ms.
    tools.checkStereo = async () => ({ check: () => {
      const until = performance.now() + 5;
      while (performance.now() < until);
      return ++calls > 2 ? "the stereocenter at C2 would invert" : undefined;
    }, centers: new Set(), doubles: new Set() });
    const started = performance.now();
    const result = grown(await grownAt({ tools, timeLimitMs: 300 }));
    expect(result).toMatchObject({ note: "engine", settleOn: false });
    // The edit may use its whole 300 ms and the code after its last step costs a few ms more; a slow machine needs
    // room, so this only catches a look-back that runs away. The count of checks below tests the rest.
    expect(performance.now() - started).toBeLessThan(300 + 1000);
    expect(calls).toBeLessThan(2 + 16);
  });
});
