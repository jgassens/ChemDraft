import { describe, expect, it } from "vitest";
import { add, at, bondsAway, dot, editBondLength, editGraph, norm, sub, turnableBonds, unit, type EditGraph, type Vec3 } from "./geometry";
import { aimedAtPlaces, turnedOverRefusal, zincDropStarts, type ZincDropInput } from "./zincDrop";
import { lonePairDirection, zincPlace, zincPlaces } from "./zincEdit";

const single = (a: number, b: number) => ({ a, b, order: "single" });

describe("zincPlaces", () => {
  // A zinc with partners along x and y has two free places, above and below their plane.
  const shape = (blockerZ: number) => Float64Array.from([0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, blockerZ]);

  it("gives every place, the freest first, and zincPlace takes the first", () => {
    for (const z of [2.5, -2.5]) {
      const full = shape(z);
      const places = zincPlaces(full, 0, [1, 2]);
      expect(places).toHaveLength(2);
      // The atom above or below crowds the place on its side, so the other one comes first.
      expect(Math.sign(places[0]![2])).toBe(-Math.sign(z));
      expect(places[0]).toEqual(zincPlace(full, 0, [1, 2]));
    }
  });
});

/**
 * Zn0 holds N1 and N5; N1 carries the chain C2-C3-N4, drawn straight away from the zinc. N4 is the donor: the drop closes
 * the ring Zn0-N1-C2-C3-N4.
 */
function chelate(donor: Vec3 = [5.2, 2.4, 0]): ZincDropInput {
  const elements = ["Zn", "N", "C", "C", "N", "N"];
  const bonds = [single(0, 1), single(1, 2), single(2, 3), single(3, 4), single(0, 5)];
  const before = editGraph(elements, bonds);
  const ringed = editGraph(elements, [...bonds, single(4, 0)]);
  const full = Float64Array.from([0, 0, 0, 2, 0, 0, 2.85, 1.2, 0, 4.35, 1.2, 0, ...donor, 0, 2, 0]);
  const [away, awayB] = [bondsAway(before, 0), bondsAway(before, 4)];
  const onPath = (i: number) => away[i]! + awayB[i]! === away[4];
  return {
    before, ringed, full, donor: 4, zinc: 0, reach: editBondLength("Zn", "N", "single")!,
    bonds: turnableBonds(before).filter(({ axis }) => axis.every(onPath)), ignore: new Set(), deadline: performance.now() + 200
  };
}
const target = (input: ZincDropInput, place: Vec3) => add(at(input.full, input.zinc), place, input.reach);

describe("aimedAtPlaces", () => {
  it("turns the chain so the donor stands nearer a free place, its lone pair more toward the zinc, the zinc's side unmoved", () => {
    const input = chelate();
    const aimed = aimedAtPlaces(input);
    expect(aimed.map(({ place }) => place)).toEqual(zincPlaces(input.full, 0, [1, 5]));
    const off = (shape: Float64Array, place: Vec3) => norm(sub(at(shape, 4), target(input, place)));
    const nearest = aimed.reduce((best, each) => off(each.shape, each.place) < off(best.shape, best.place) ? each : best);
    expect(off(nearest.shape, nearest.place)).toBeLessThan(off(input.full, nearest.place) / 2);
    // Drawn, N4's lone pair points away from the zinc; a ring of five lets it turn only part of the way.
    const facing = (shape: Float64Array) => dot(lonePairDirection(shape, 4, [3]), unit(sub(at(shape, 0), at(shape, 4))));
    expect(facing(input.full)).toBeLessThan(-0.5);
    expect(facing(nearest.shape)).toBeGreaterThan(facing(input.full) + 0.5);
    for (const { shape } of aimed) for (const i of [0, 1, 5]) expect(at(shape, i)).toEqual(at(input.full, i));
  });
});

describe("zincDropStarts", () => {
  it("pulls only a donor off its place, and keeps the turned shape when the pull fails", async () => {
    // Nothing to turn, so each aimed shape is the drawn one, with the donor standing on one of the two places.
    const on = target(chelate(), zincPlaces(chelate().full, 0, [1, 5])[1]!);
    const input = { ...chelate(on), bonds: [] };
    const places = zincPlaces(input.full, 0, [1, 5]);
    const free = places.filter(place => norm(sub(on, target(input, place))) > 1);
    expect(free).toHaveLength(1);
    const pulled = Float64Array.from(input.full.map(x => x + 1));
    const asked: Vec3[] = [];
    const starts = await zincDropStarts(input, async (_start, to) => { asked.push(to); return pulled; });
    expect(asked).toEqual([target(input, free[0]!)]);
    expect(starts).toEqual(places.map(place => place === free[0] ? pulled : input.full));
    const kept = await zincDropStarts(input, async () => { throw new Error("the engine refused"); });
    expect(kept).toEqual([input.full, input.full]);
  });
});

/**
 * Zn0-N1 on C2, C2=N3 with H4 on N3, H5 on C2, C6 on N1: a ring of four if N3 bonds to the zinc. `hydrogenUp`: H4 on
 * N1's side of the double bond, so N3's lone pair points the other way.
 */
function imine(hydrogenUp: boolean, between: number[] = []): { graph: EditGraph; full: Float64Array; toward: Vec3 } {
  const n1: Vec3 = [-0.7, 1.2, 0];
  const chain = between.length ? [n1, ...between.map((_, k) => add(n1, [0.4 * (k % 2 ? -1 : 1), 1.5 * (k + 1), 0]))] : [n1];
  const zinc = add(chain.at(-1)!, [0.8, 1.8, 0]);
  const atoms: Vec3[] = [zinc, n1, [0, 0, 0], [1.28, 0, 0], [1.9, hydrogenUp ? 0.9 : -0.9, 0], [-0.6, -1, 0], [-2, 1.3, 0], ...chain.slice(1)];
  const elements = ["Zn", "N", "C", "N", "H", "H", "C", ...between.map(() => "C")];
  const links = between.length ? [single(1, 7), ...between.slice(1).map((_, k) => single(7 + k, 8 + k)), single(6 + between.length, 0)] : [single(0, 1)];
  const graph = editGraph(elements, [...links, single(1, 2), { a: 2, b: 3, order: "double" }, single(3, 4), single(2, 5), single(1, 6)]);
  const full = Float64Array.from(atoms.flat());
  return { graph, full, toward: lonePairDirection(full, 3, [2, 4]) };
}

describe("turnedOverRefusal", () => {
  it("refuses a small ring the double bond holds the other way, by name, and only that", () => {
    const trans = imine(true);
    expect(turnedOverRefusal(trans.graph, trans.full, 0, 3, trans.toward)).toBe("the ring of 4 atoms would turn double bond C3-N4 over");
    const cis = imine(false);
    expect(turnedOverRefusal(cis.graph, cis.full, 0, 3, cis.toward)).toBeUndefined();
    // With nothing on N3 but the double bond, the drawing holds no side to keep.
    const bare = editGraph(trans.graph.elements, trans.graph.bonds.filter(({ a, b }) => a !== 4 && b !== 4));
    expect(turnedOverRefusal(bare, trans.full, 0, 3, trans.toward)).toBeUndefined();
  });

  it("leaves a ring of six to the engine, which may hold it", () => {
    const larger = imine(true, [0, 0]);
    expect(bondsAway(larger.graph, 0)[3]).toBe(5);
    expect(turnedOverRefusal(larger.graph, larger.full, 0, 3, larger.toward)).toBeUndefined();
  });
});
