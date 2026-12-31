// Joining two pieces of one drawing on the fake engine: the flat place judges the whole held piece, takes the bond on a
// short clock, and stays quick for two molecules of 60 atoms.
import { nativeDrawingStyleFromObjectStyle, type MoleculeObject } from "@chemdraft/chem-core";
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
