// Joining two pieces of one drawing on the fake engine: the flat place judges the whole held piece, takes the bond on a
// short clock, and stays quick for two molecules of 60 atoms.
import { DefaultNativeDrawingStyle, nativeDrawingStyleFromObjectStyle, type MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { closeRing, givingHydrogens } from "./closeRing";
import { declaredChange } from "./declaredChange";
import { coneShape, drawn, fakeTools } from "./editTestKit";
import { flatJoin } from "./joinPieces";
import { piecesOf } from "./pieces";

type Point = { x: number; y: number };
const segment = (p: Point, a: Point, b: Point) => {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
};
const crossing = (a: Point, b: Point, c: Point, d: Point) => {
  const side = (p: Point, q: Point, r: Point) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
};

/** How the held atoms lie on the other piece's: nearest atom to atom and atom to bond, in bonds, and bonds crossed. */
function overlap(molecule: MoleculeObject, held: ReadonlySet<string>, joint: [string, string]) {
  const length = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx;
  const byId = new Map(molecule.atoms.map(atom => [atom.id, atom]));
  const [mine, theirs] = [molecule.atoms.filter(atom => held.has(atom.id)), molecule.atoms.filter(atom => !held.has(atom.id))];
  const bonds = (inside: boolean) => molecule.bonds.filter(bond => held.has(bond.fromAtomId) === inside && held.has(bond.toAtomId) === inside)
    .map(bond => [byId.get(bond.fromAtomId)!, byId.get(bond.toAtomId)!] as const);
  const [heldBonds, otherBonds] = [bonds(true), bonds(false)];
  const atoms = Math.min(...mine.flatMap(p => theirs.filter(q => !(p.id === joint[0] && q.id === joint[1])).map(q => Math.hypot(p.x - q.x, p.y - q.y))));
  const onBonds = Math.min(...mine.flatMap(p => otherBonds.map(([u, v]) => segment(p, u, v))), ...theirs.flatMap(p => heldBonds.map(([u, v]) => segment(p, u, v))));
  const crossed = heldBonds.filter(([p, q]) => otherBonds.some(([u, v]) => crossing(p, q, u, v))).length;
  return { atoms: atoms / length, onBonds: onBonds / length, crossed };
}

/** A zigzag chain of `count` carbons from (x, y), each second one with a methyl: a crowded piece. */
function comb(count: number, x: number, y: number, first: number): { atoms: [string, number, number][]; bonds: [number, number][] } {
  const atoms: [string, number, number][] = [], bonds: [number, number][] = [];
  let previous = 0;
  for (let i = 0; atoms.length < count; i++) {
    atoms.push(["C", x + 26 * i, y + (i % 2 ? 15 : 0)]);
    const at = first + atoms.length; // molfile numbers count from 1
    if (previous) bonds.push([previous, at]);
    previous = at;
    if (i % 2 === 1 && atoms.length < count) {
      atoms.push(["C", x + 26 * i, y + 45]);
      bonds.push([at, first + atoms.length]);
    }
  }
  return { atoms, bonds };
}

type Shape = { atoms: [string, number, number][]; bonds: [number, number, number?][] };
const LENGTH = DefaultNativeDrawingStyle.bondLengthPx;
/** Atoms one bond apart along `angles` (degrees, drawing's y down) with the given orders, from (x, y); a ring closes on its first. */
function path(x: number, y: number, angles: number[], orders: number[] = [], elements: string[] = [], ring = false): Shape {
  const atoms: Shape["atoms"] = [[elements[0] ?? "C", x, y]];
  const bonds: Shape["bonds"] = [];
  angles.forEach((angle, i) => {
    const [px, py] = [atoms[i]![1], atoms[i]![2]];
    const last = ring && i === angles.length - 1;
    if (!last) atoms.push([elements[i + 1] ?? "C", px + LENGTH * Math.cos(angle * Math.PI / 180), py + LENGTH * Math.sin(angle * Math.PI / 180)]);
    bonds.push([i + 1, last ? 1 : i + 2, orders[i] ?? 1]);
  });
  return { atoms, bonds };
}
const zigzag = (count: number, x: number, y: number, orders?: number[]) => path(x, y, Array.from({ length: count - 1 }, (_, i) => i % 2 ? -30 : 30), orders);
const hexagon = (x: number, y: number) => path(x, y, [0, 60, 120, 180, 240, 300], [], [], true);
/** The shape turned by `degrees` about its first atom. */
function turnedBy(shape: Shape, degrees: number): Shape {
  const [x, y, a] = [shape.atoms[0]![1], shape.atoms[0]![2], degrees * Math.PI / 180];
  return { ...shape, atoms: shape.atoms.map(([e, px, py]) => [e, x + (px - x) * Math.cos(a) - (py - y) * Math.sin(a), y + (px - x) * Math.sin(a) + (py - y) * Math.cos(a)]) };
}
/** Two shapes on one drawing, the first the fixed one: its atoms come first. */
function together(fixed: Shape, held: Shape) {
  const molecule = drawn([...fixed.atoms, ...held.atoms], [...fixed.bonds, ...held.bonds.map(([a, b, order]) => [a + fixed.atoms.length, b + fixed.atoms.length, order] as [number, number, number?])]);
  return { molecule, heldIds: new Set(molecule.atoms.slice(fixed.atoms.length).map(atom => atom.id)) };
}
/** The angles in degrees between each two bonds of an atom. */
function anglesAt(molecule: MoleculeObject, id: string): number[] {
  const byId = new Map(molecule.atoms.map(atom => [atom.id, atom]));
  const atom = byId.get(id)!;
  const rays = molecule.bonds.flatMap(bond => bond.fromAtomId === id || bond.toAtomId === id ? [byId.get(bond.fromAtomId === id ? bond.toAtomId : bond.fromAtomId)!] : [])
    .map(next => Math.atan2(next.y - atom.y, next.x - atom.x));
  return rays.flatMap((ray, i) => rays.slice(i + 1).map(other => {
    const turn = Math.abs(ray - other) * 180 / Math.PI % 360;
    return turn > 180 ? 360 - turn : turn;
  }));
}
/** No two bonds of the atoms are in line: the one thing a crowded place never gives up. */
function expectNotStraight(molecule: MoleculeObject, ids: readonly string[]) {
  for (const id of ids) for (const angle of anglesAt(molecule, id)) expect(angle, id).toBeLessThan(170);
}
/** After a join: an atom that had one bond makes 120 degrees with it; an atom with more has no two bonds in line. */
function expectBent(molecule: MoleculeObject, ids: readonly string[], linear: readonly string[] = []) {
  for (const id of ids) {
    const angles = anglesAt(molecule, id);
    if (angles.length === 1) expect(angles[0]!, id).toBeCloseTo(linear.includes(id) ? 180 : 120, 0);
    else for (const angle of angles) expect(angle, id).toBeLessThan(170);
  }
}
function joined(fixed: Shape, held: Shape, [a, b]: readonly [number, number], options: Parameters<typeof flatJoin>[4] = {}) {
  const { molecule, heldIds } = together(fixed, held);
  const made = flatJoin(molecule, a, b, heldIds, options);
  if ("status" in made) throw new Error(made.reason);
  return { made: made.molecule, ids: [molecule.atoms[a]!.id, molecule.atoms[b]!.id] as const, heldIds };
}

describe("the joined atoms of the flat place keep the drawing's own bond angles", () => {
  const SHAPES = {
    "a chain end on a ring carbon": [hexagon(100, 100), zigzag(3, 500, 300)],
    "a ring carbon on a chain end": [zigzag(3, 100, 100), hexagon(500, 300)],
    "a chain end on a chain end": [zigzag(3, 100, 100), zigzag(3, 500, 300)],
    "a chain end on the middle of a chain": [zigzag(3, 100, 100), zigzag(3, 500, 300)],
    "a ring carbon on a ring carbon": [hexagon(100, 100), hexagon(500, 300)]
  } as const;
  const pairs: Record<keyof typeof SHAPES, readonly [number, number]> = {
    "a chain end on a ring carbon": [0, 0], "a ring carbon on a chain end": [0, 0], "a chain end on a chain end": [0, 0],
    "a chain end on the middle of a chain": [1, 0], "a ring carbon on a ring carbon": [0, 0]
  };
  for (const name of Object.keys(SHAPES) as (keyof typeof SHAPES)[]) for (const [fixedTurn, heldTurn] of [[0, 0], [0, 7], [0, 37], [7, 0], [37, 0], [37, 7]]) {
    it(`${name}, the fixed one turned ${fixedTurn} and the held one ${heldTurn} degrees`, () => {
      const [fixed, held] = SHAPES[name];
      const [fixedAtom, heldAtom] = pairs[name];
      const { made, ids } = joined(turnedBy(fixed, fixedTurn), turnedBy(held, heldTurn), [fixed.atoms.length + heldAtom, fixedAtom]);
      expectBent(made, ids);
    });
  }

  it("puts propane's end carbon at 120 degrees on a ring carbon, where it was 180 and read as ethylbenzene", () => {
    const [ring, chain] = [turnedBy(hexagon(300, 300), 13), zigzag(3, 600, 300)];
    // Propane's end on benzene's carbon, and benzene's carbon held and dropped on propane's end.
    const onRing = joined(ring, chain, [6, 0]);
    expectBent(onRing.made, onRing.ids);
    const onChain = joined(turnedBy(chain, 13), ring, [3, 0]);
    expectBent(onChain.made, onChain.ids);
  });

  it("continues straight through an alkyne's end, either one dropped on or held, and keeps an allene's end carbon bent", () => {
    // A nitrile's N cannot take a bond: the edit check refuses it, so the triple bond's rule is shown on the alkyne's carbon.
    const held = joined(hexagon(300, 300), path(600, 300, [0, 0], [3, 1]), [6, 0]);
    expectBent(held.made, held.ids, [held.ids[0]]);
    const fixed = joined(path(300, 300, [0, 0], [3, 1]), zigzag(3, 600, 300), [3, 0]);
    expectBent(fixed.made, fixed.ids, [fixed.ids[1]]);
    const both = joined(path(300, 300, [0, 0], [3, 1]), path(600, 300, [0, 0], [3, 1]), [3, 0]);
    expectBent(both.made, both.ids, both.ids);
    // An allene's end carbon has one double bond, so the drawing grows its bond at 120; only its middle carbon is linear.
    const allene = joined(hexagon(300, 300), path(600, 300, [0, 0], [2, 2]), [6, 0]);
    expectBent(allene.made, allene.ids);
  });

  /** Two chains of three, an end of each joined; a lone atom on each end's two 120 degree places where `blocked` says so. */
  const crowded = (blocked: readonly ("fixed" | "held")[]) => {
    const wanted = (shape: Shape) => [120, -120].map(turn => {
      const [x, y] = [shape.atoms[0]![1], shape.atoms[0]![2]];
      const base = Math.atan2(shape.atoms[1]![2] - y, shape.atoms[1]![1] - x) + turn * Math.PI / 180;
      return ["C", x + LENGTH * Math.cos(base), y + LENGTH * Math.sin(base)] as [string, number, number];
    });
    const [fixed, held] = [zigzag(3, 300, 300), zigzag(3, 700, 300)];
    const [one, two] = [blocked.includes("fixed") ? { ...fixed, atoms: [...fixed.atoms, ...wanted(fixed)] } : fixed,
      blocked.includes("held") ? { ...held, atoms: [...held.atoms, ...wanted(held)] } : held];
    const { made, ids, heldIds } = joined(one, two, [one.atoms.length, 0]);
    expectNotStraight(made, ids);
    const lies = overlap(made, heldIds, [ids[0], ids[1]]);
    expect(lies.crossed).toBe(0);
    expect(lies.atoms).toBeGreaterThan(0.4);
    expect(lies.onBonds).toBeGreaterThan(0.3);
  };
  it("takes a place near neither an overlap nor a straight line where 120 degrees is taken on the dropped-on end", () => crowded(["fixed"]));
  it("takes a place near neither an overlap nor a straight line where 120 degrees is taken on the held end", () => crowded(["held"]));
  it("takes neither an overlap nor a straight line where 120 degrees is taken on both sides", () => crowded(["fixed", "held"]));

  it("takes no straight line near the page's edge either, where the straight place is the one on the page", () => {
    // The chain runs along the left edge: its end's straight place is down the edge, one of its 120 degree places is off the page.
    const fixed = path(LENGTH / 2 + 1, 300, [-90, -90]);
    const page = { width: 1000, height: 1000 };
    const { made, ids } = joined(fixed, zigzag(3, 600, 300), [3, 0], { page });
    expectBent(made, ids);
    expect(made.atoms.every(atom => atom.x >= LENGTH / 2 - 1e-6)).toBe(true);
  });
});

describe("the flat place of a join", () => {
  it("keeps the whole held piece off the other, not only the new bond's ends", async () => {
    // A hook whose tip stands two bonds in front of the atom dropped on, right where the held chain would go in line.
    const hook: [string, number, number][] = [["C", 0, 0], ["C", -30, 0], ["C", -45, 26], ["C", -30, 52], ["C", 0, 52], ["C", 30, 52], ["C", 60, 52], ["C", 75, 26], ["C", 60, 0]];
    const chain: [string, number, number][] = [["C", 300, 200], ["C", 330, 200], ["C", 360, 200], ["C", 390, 200]];
    const molecule = drawn([...hook, ...chain], [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [10, 11], [11, 12], [12, 13]]);
    // A little out of the plane, unevenly, so that every center's four neighbors read a side.
    const shape = await coneShape(molecule, molecule.atoms.flatMap((atom, i) => [atom.x / 20, -atom.y / 20, 0.3 * Math.sin(1.7 * i)]));
    const [fromAtomId, toAtomId] = [molecule.atoms[9]!.id, molecule.atoms[0]!.id];
    const hydrogens = givingHydrogens(molecule, shape, 9, 0)!;
    const result = await closeRing({ molecule, shape, fromAtomId, toAtomId, hydrogens, tools: fakeTools().tools, timeLimitMs: 2000 });
    if (result.status !== "joined") throw new Error(result.status === "refused" ? result.reason : "closed a ring instead");
    const held = new Set(molecule.atoms.slice(9).map(atom => atom.id));
    const lies = overlap(result.molecule, held, [fromAtomId, toAtomId]);
    expect(lies.atoms).toBeGreaterThan(0.5);
    expect(lies.onBonds).toBeGreaterThan(1 / 3);
    expect(lies.crossed).toBe(0);
    expect(piecesOf(result.molecule)).toHaveLength(1);
    expect(declaredChange(molecule, result.molecule, result.declared)).toBeUndefined();
  });

  it("takes the bond on a clock too short to settle: the clock never refuses", async () => {
    const molecule = drawn([["C", 0, 0], ["C", 30, 0], ["C", 200, 0], ["C", 230, 0]], [[1, 2], [3, 4]]);
    const shape = await coneShape(molecule, [0, 0, 0, 1.5, 0, 0, 8, 0, 0, 9.5, 0, 0]);
    const hydrogens = givingHydrogens(molecule, shape, 1, 2)!;
    const result = await closeRing({ molecule, shape, fromAtomId: molecule.atoms[1]!.id, toAtomId: molecule.atoms[2]!.id, hydrogens, tools: fakeTools().tools, timeLimitMs: 1 });
    expect(result.status === "refused" ? result.reason : result.status).toBe("joined");
  });

  it("finds its place for two molecules of 60 atoms within its own small limit", () => {
    const [one, two] = [comb(60, 0, 0, 0), comb(60, 0, 120, 60)];
    const molecule = drawn([...one.atoms, ...two.atoms], [...one.bonds, ...two.bonds]);
    expect(piecesOf(molecule)).toHaveLength(2);
    const held = new Set(molecule.atoms.slice(60).map(atom => atom.id));
    // The middle of each comb, so that every place has neighbors to judge.
    const times: number[] = [];
    for (let k = 0; k < 3; k++) {
      const start = performance.now();
      const made = flatJoin(molecule, 90, 30, held, {});
      times.push(performance.now() - start);
      if ("status" in made) throw new Error(made.reason);
    }
    console.info(`flat place, 60 + 60 atoms: ${times.map(ms => ms.toFixed(1)).join(", ")} ms`);
    expect(Math.min(...times)).toBeLessThan(80);
  });
});
