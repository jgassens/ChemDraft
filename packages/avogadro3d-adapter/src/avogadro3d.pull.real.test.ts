// The real module in a session that keeps its seed: how a pulled atom follows the pointer, what no pull or
// optimization may change, and what the engine refuses to read (protocol 3).
import { Engine3DProtocolVersion, Engine3DPullStartAngstroms, parseEngine3DCreateSessionResult } from "@chemdraft/engine3d-api";
import { afterEach, describe, expect, it } from "vitest";
import {
  along, angle, closestHydrogen, cube, dihedral, disposeSessions, distance, faces, frameOf, largestMove, moleculeInput, opened, start,
  thickness, turn, turnedAbout, type Coords, type Input, type Point, type Triple
} from "./keepSeedTesting";
import { createNodeAvogadro3dSession } from "./node";

const { hydrogenSeedFixture } = await import(new URL("../../../scripts/engine3d-smoke-lib.mjs", import.meta.url).href);
const seedInput = (name: string): Input => hydrogenSeedFixture(name).sessionInput();

const timeout = 120_000;
afterEach(disposeSessions);

const unheld = (created: Record<string, any>[]) => parseEngine3DCreateSessionResult(created[0].result)!.unheldStereo;
const flattened = (input: Input): Input => ({
  ...input, coords3dByAtomId: Object.fromEntries(Object.entries(input.coords3dByAtomId!).map(([id, { x, y }]) => [id, { x, y, z: 0 }]))
});

/** (Z)-2-butene with one end of its double bond turned by 81 degrees, too far to show which side is which. */
function turnedButene(): Input {
  const input = seedInput("(Z)-2-butene");
  const seed = input.coords3dByAtomId!;
  const axis: Triple = [seed.atom_3.x - seed.atom_2.x, seed.atom_3.y - seed.atom_2.y, seed.atom_3.z - seed.atom_2.z];
  const turned = Object.fromEntries(Object.entries(seed).map(([id, point]) =>
    [id, ["atom_4", "atom_9", "atom_10", "atom_11", "atom_12"].includes(id) ? turnedAbout(point, seed.atom_3, axis, 81) : point]));
  return { ...input, coords3dByAtomId: turned };
}

/** A six-membered carbon ring in a plane, with two hydrogens drawn into it on each carbon. */
const flatCyclohexane = moleculeInput(
  [0, 1, 2, 3, 4, 5].flatMap(index => {
    const place = (element: string, radius: number, degrees: number) =>
      [element, radius * Math.cos(degrees * Math.PI / 180), radius * Math.sin(degrees * Math.PI / 180), 0] as const;
    return [place("C", 1.5, 60 * index), place("H", 2.45, 60 * index - 14), place("H", 2.45, 60 * index + 14)];
  }),
  [0, 1, 2, 3, 4, 5].flatMap(index => [
    [3 * index + 1, 3 * ((index + 1) % 6) + 1, 1], [3 * index + 1, 3 * index + 2, 1], [3 * index + 1, 3 * index + 3, 1]
  ] as const)
);
const flatEthane = moleculeInput(
  [["C", 0, 0, 0], ["C", 1.5, 0, 0], ["H", -1.09, 0, 0], ["H", 0, 1.09, 0], ["H", 0, -1.09, 0], ["H", 2.59, 0, 0], ["H", 1.5, 1.09, 0], ["H", 1.5, -1.09, 0]],
  [[1, 2, 1], [1, 3, 1], [1, 4, 1], [1, 5, 1], [2, 6, 1], [2, 7, 1], [2, 8, 1]]
);
// CHF=C=CHF, one end in the plane of the page and the other across it.
const allene = moleculeInput(
  [["C", -1.3, 0, 0], ["C", 0, 0, 0], ["C", 1.3, 0, 0], ["F", -1.97, 1.17, 0], ["H", -1.85, -0.94, 0], ["F", 1.97, 0, 1.17], ["H", 1.85, 0, -0.94]],
  [[1, 2, 2], [2, 3, 2], [1, 4, 1], [1, 5, 1], [3, 6, 1], [3, 7, 1]]
);
// trans-CHF=C=C=CHF.
const butatriene = moleculeInput(
  [["C", -1.95, 0, 0], ["C", -0.65, 0, 0], ["C", 0.65, 0, 0], ["C", 1.95, 0, 0], ["F", -2.62, 1.17, 0], ["H", -2.5, -0.94, 0], ["F", 2.62, -1.17, 0], ["H", 2.5, 0.94, 0]],
  [[1, 2, 2], [2, 3, 2], [3, 4, 2], [1, 5, 1], [1, 6, 1], [4, 7, 1], [4, 8, 1]]
);
// Cisplatin: chlorines a2 and a3 opposite the nitrogens a4 and a5.
const cisplatin = moleculeInput(
  [["Pt", 0, 0, 0], ["Cl", 2.32, 0, 0], ["Cl", 0, 2.32, 0], ["N", -2.04, 0, 0], ["N", 0, -2.04, 0], ["H", -2.38, 0.96, 0], ["H", -2.38, -0.48, 0.83],
    ["H", -2.38, -0.48, -0.83], ["H", 0.96, -2.38, 0], ["H", -0.48, -2.38, 0.83], ["H", -0.48, -2.38, -0.83]],
  [[1, 2, 1], [1, 3, 1], [1, 4, 1], [1, 5, 1], [4, 6, 1], [4, 7, 1], [4, 8, 1], [5, 9, 1], [5, 10, 1], [5, 11, 1]]
);
const octahedral = moleculeInput(
  [["Co", 0, 0, 0], ["Cl", 2.2, 0, 0], ["Cl", -2.2, 0, 0], ["Br", 0, 2.35, 0], ["F", 0, -1.9, 0], ["F", 0, 0, 1.9], ["Br", 0, 0, -2.35]],
  [[1, 2, 1], [1, 3, 1], [1, 4, 1], [1, 5, 1], [1, 6, 1], [1, 7, 1]]
);
/** The chair of a 1,4-dimethylcyclohexane: ring a1-a6, methyls a7 on a1 and a8 on a4, and every hydrogen. */
function dimethylcyclohexane(isomer: "cis" | "trans"): Input {
  const atoms: (readonly [string, number, number, number])[] = [];
  const bonds: (readonly [number, number, number])[] = [];
  const outward = [0, 1, 2, 3, 4, 5].map(index => [Math.cos(index * Math.PI / 3), Math.sin(index * Math.PI / 3)]);
  const up = (index: number) => index % 2 === 0 ? 1 : -1;
  outward.forEach(([x, y], index) => {
    atoms.push(["C", 1.46 * x, 1.46 * y, 0.25 * up(index)]);
    bonds.push([index + 1, (index + 1) % 6 + 1, 1]);
  });
  // The place of a substituent at `length`, along the ring's axis or away from it.
  const place = (index: number, axial: boolean, length: number) => {
    const [x, y] = outward[index];
    const [out, z] = axial ? [0, 1] : [0.943, -0.333];
    return [(1.46 + out * length) * x, (1.46 + out * length) * y, up(index) * (0.25 + z * length)] as const;
  };
  const axialMethyl = (index: number) => index === 0 && isomer === "cis";
  for (const index of [0, 3]) {
    atoms.push(["C", ...place(index, axialMethyl(index), 1.53)]);
    bonds.push([index + 1, atoms.length, 1]);
  }
  const hydrogen = (carbon: number, [x, y, z]: readonly [number, number, number]) => {
    atoms.push(["H", x, y, z]);
    bonds.push([carbon, atoms.length, 1]);
  };
  outward.forEach(([x, y], index) => {
    for (const axial of [true, false]) {
      if (index % 3 !== 0 || axial !== axialMethyl(index)) hydrogen(index + 1, place(index, axial, 1.1));
    }
    if (index % 3 !== 0) return;
    const carbon = index === 0 ? 7 : 8;
    const [, cx, cy, cz] = atoms[carbon - 1];
    const along: Triple = axialMethyl(index) ? [0, 0, up(index)] : [0.943 * x, 0.943 * y, -0.333 * up(index)];
    // Two directions across the bond to the methyl.
    const across: Triple = [-y, x, 0];
    const other: Triple = [along[1] * across[2] - along[2] * across[1], along[2] * across[0] - along[0] * across[2], along[0] * across[1] - along[1] * across[0]];
    for (const turned of [60, 180, 300]) {
      const [cos, sin] = [Math.cos(turned * Math.PI / 180) * 1.03, Math.sin(turned * Math.PI / 180) * 1.03];
      const at = (axis: 0 | 1 | 2) => along[axis] * 0.37 + across[axis] * sin + other[axis] * cos;
      hydrogen(carbon, [cx + at(0), cy + at(1), cz + at(2)]);
    }
  });
  return moleculeInput(atoms, bonds);
}
/** Two benzene rings a1-a6 and a7-a12 joined a1-a7, turned `degrees` apart, with `ortho` on a2, a6, a8 and a12. */
function biaryl(degrees: number, ortho: readonly string[]): Input {
  const ring = (at: number, direction: number, tilt: number, substituents: readonly string[]) => {
    const place = (element: string, radius: number, index: number, center: number) => {
      const [x, y] = [center - direction * radius * Math.cos(index * Math.PI / 3), radius * Math.sin(index * Math.PI / 3)];
      return [element, x, y * Math.cos(tilt), y * Math.sin(tilt)] as const;
    };
    const center = at + direction * 1.39;
    return [
      [0, 1, 2, 3, 4, 5].map(index => place("C", 1.39, index, center)),
      [1, 2, 3, 4, 5].map(index => {
        const element = index === 1 ? substituents[0] : index === 5 ? substituents[1] : "H";
        return place(element, element === "H" ? 2.48 : 3.1, index, center);
      })
    ] as const;
  };
  const tilt = degrees * Math.PI / 180;
  const [[near, nearOuter], [far, farOuter]] = [ring(-0.75, -1, 0, ortho.slice(0, 2)), ring(0.75, 1, tilt, ortho.slice(2))];
  return moleculeInput([...near, ...far, ...nearOuter, ...farOuter], [
    ...[0, 6].flatMap(first => [0, 1, 2, 3, 4, 5].map(index => [first + index + 1, first + (index + 1) % 6 + 1, index % 2 === 0 ? 2 : 1] as const)),
    [1, 7, 1],
    ...[1, 2, 3, 4, 5].flatMap(index => [[index + 1, index + 12, 1], [index + 7, index + 17, 1]] as const)
  ]);
}

describe("a pulled atom", () => {
  it.each([
    ["glucose", "atom_4", [0, 0, 1]], ["(Z)-2-butene", "atom_12", [0, 0, 1]], ["(Z)-2-butene", "atom_12", [1, 1, 0]], ["L-alanine", "atom_2", [1, 1, 1]],
    ["(Z)-2-butene", "atom_7", [0, 0, 1]], ["L-alanine", "atom_1", [0, 0, 1]], ["glucose", "atom_10", [0, 1, 1]],
    // Held back 0.02 A short of home, closer than a shape of the trail must be to be gone back to.
    ["glucose", "atom_3", [1, 1, -1]]
  ] as [string, string, Triple][])("comes back with the pointer after it was held back: %s %s along %j", { timeout }, async (name, atomId, direction) => {
    const s = await opened(seedInput(name));
    const home = s.seed[atomId];
    s.send("beginDrag", { atomId });
    let pointer = home;
    let at = s.seed;
    let back = false;
    const move = (target: Point) => {
      const { coords, result } = s.pull(atomId, target);
      // The atom never leaps ahead of the pointer: at most half an angstrom more than the pointer moved. On the
      // way back no other atom does either.
      expect(back ? largestMove(at, coords) : distance(coords[atomId], at[atomId])).toBeLessThanOrEqual(distance(target, pointer) + 0.51);
      [pointer, at] = [target, coords];
      return result.atomToTarget;
    };
    for (let step = 1; step <= 12; step += 1) move(along(home, direction, step / 3));
    back = true;
    for (let step = 11; step >= 0; step -= 1) move(along(home, direction, step / 3));
    let updates = 0;
    while (move(home) > 0.01 && updates < 100) updates += 1;
    expect(updates).toBeLessThan(40);
    const ended = s.send("endDrag", { atomId });
    expect(hydrogenSeedFixture(name).stereoProblem(frameOf(ended))).toBeUndefined();
  });

  it("follows a pointer that wanders for a while and comes home", { timeout }, async () => {
    let state = 7;
    const random = () => (state = (state * 48271) % 2147483647) / 2147483647 - 0.5;
    for (const [name, atomId] of [["L-alanine", "atom_3"], ["(Z)-2-butene", "atom_1"], ["glucose", "atom_10"]]) {
      const s = await opened(seedInput(name));
      const home = s.seed[atomId];
      s.send("beginDrag", { atomId });
      let pointer = home;
      for (let step = 0; step < 60; step += 1) {
        const next = along(pointer, [random(), random(), random()], 0.4);
        pointer = distance(next, home) > 4 ? along(pointer, [home.x - pointer.x, home.y - pointer.y, home.z - pointer.z], 0.4) : next;
        s.pull(atomId, pointer);
      }
      let left = Infinity;
      for (let step = 0; step < 100 && left > 0.01; step += 1) left = s.pull(atomId, home).result.atomToTarget;
      expect(left, `${name} ${atomId}`).toBeLessThanOrEqual(0.01);
    }
  });

  it.each(["isopropanol", "L-alanine", "glucose"])("does not move, nor does anything else, when it is only clicked: %s", { timeout }, async name => {
    const s = await opened(seedInput(name));
    for (const atomId of Object.keys(s.seed)) {
      const from = s.seed[atomId];
      s.send("beginDrag", { atomId });
      expect(s.pull(atomId, from).coords).toEqual(s.seed);
      expect(s.pull(atomId, along(from, [1, 1, 1], 0.9 * Engine3DPullStartAngstroms)).coords).toEqual(s.seed);
      expect(frameOf(s.send("endDrag", { atomId }))).toEqual(s.seed);
    }
    expect(s.committed()).toEqual(s.seed);
    // A little farther, and it follows.
    s.send("beginDrag", { atomId: "atom_1" });
    expect(s.pull("atom_1", along(s.seed.atom_1, [1, 0, 0], 2 * Engine3DPullStartAngstroms)).result).toEqual({ atomToTarget: 0 });
  });

  it("says how far behind the pointer it is, and moves nothing in a guarded frame", { timeout }, async () => {
    let [guarded, held] = [0, 0];
    for (const name of ["L-alanine", "(Z)-2-butene"]) {
      for (const atomId of ["atom_1", "atom_2", "atom_4"]) {
        for (const direction of cube) {
          const s = await opened(seedInput(name));
          s.send("beginDrag", { atomId });
          let before = s.seed;
          for (let step = 1; step <= 6; step += 1) {
            const target = along(s.seed[atomId], direction, step * 0.7);
            const { coords, result, status } = s.pull(atomId, target);
            expect(result.atomToTarget).toBeCloseTo(distance(coords[atomId], target), 3);
            expect(result.heldBy !== undefined).toBe(result.atomToTarget > 0.001);
            if (status === "guarded") {
              guarded += 1;
              expect(largestMove(before, coords)).toBeLessThan(2e-4);
              expect(result.heldBy).toMatch(/^(stereo|geometry)$/);
            }
            held += result.heldBy === "stereo" ? 1 : 0;
            before = coords;
          }
          disposeSessions();
        }
      }
    }
    expect(guarded).toBeGreaterThan(0);
    expect(held).toBeGreaterThan(guarded);
  });
});

describe("the stereo a session holds", () => {
  it.each<[string, () => { input: Input; atomIds: string[] }, string, (coords: Coords) => unknown]>([
    ["a (Z)-2-butene turned by 81 degrees about its double bond", () => {
      const input = turnedButene();
      expect(Math.abs(dihedral(input.coords3dByAtomId!, ["atom_1", "atom_2", "atom_3", "atom_4"]))).toBeCloseTo(81, 0);
      return { input, atomIds: ["atom_1", "atom_4", "atom_9"] };
    }, '[{"kind":"double-bond","atomIds":["atom_2","atom_3"]}]',
    coords => Math.abs(dihedral(coords, ["atom_1", "atom_2", "atom_3", "atom_4"])) > 90],
    ...[0.02, -0.02].map((offset): [string, () => { input: Input; atomIds: string[] }, string, (coords: Coords) => unknown] => [
      `an L-alanine with its center ${offset} A off the plane of three ligands`, () => {
        const input = seedInput("L-alanine");
        const seed = input.coords3dByAtomId!;
        const [a, b, c] = ["atom_1", "atom_3", "atom_4"].map(id => seed[id]);
        const normal: Triple = [
          (b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y), (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z),
          (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
        ];
        const size = Math.hypot(...normal);
        const height = ((seed.atom_2.x - a.x) * normal[0] + (seed.atom_2.y - a.y) * normal[1] + (seed.atom_2.z - a.z) * normal[2]) / size;
        const flatter = { ...seed, atom_2: along(seed.atom_2, normal, -height + Math.sign(height) * offset) };
        return { input: { ...input, coords3dByAtomId: flatter }, atomIds: ["atom_1", "atom_2", "atom_3"] };
      }, '[{"kind":"stereocenter","atomIds":["atom_2"]}]', coords => turn(coords, "atom_2", ["atom_1", "atom_3", "atom_4"])]),
    ["an allene whose ends lie 10 degrees from one plane", () => {
      const [cos, sin] = [Math.cos(Math.PI / 18), Math.sin(Math.PI / 18)];
      const input = moleculeInput(
        [["C", -1.3, 0, 0], ["C", 0, 0, 0], ["C", 1.3, 0, 0], ["F", -1.97, 1.17, 0], ["H", -1.85, -0.94, 0], ["F", 1.97, 1.17 * cos, 1.17 * sin],
          ["H", 1.85, -0.94 * cos, -0.94 * sin]],
        [[1, 2, 2], [2, 3, 2], [1, 4, 1], [1, 5, 1], [3, 6, 1], [3, 7, 1]]
      );
      return { input, atomIds: ["a4", "a5", "a6"] };
    }, '[{"kind":"axis","atomIds":["a1","a3"]}]', coords => Math.sign(dihedral(coords, ["a4", "a1", "a3", "a6"]))]
  ])("does not hold %s until it has settled, and names it", { timeout }, async (_, distorted, named, stereo) => {
    const { input, atomIds } = distorted();
    const s = await opened(input);
    expect(JSON.stringify(unheld(s.created))).toBe(named);
    expect(s.settle().at(-1)!.stopReason).toBe("converged");
    const held = stereo(s.committed());
    for (const atomId of atomIds) {
      let moved = 0;
      for (const direction of cube.filter((__, index) => index % 3 === 0)) {
        const from = s.committed()[atomId];
        const { pulls, coords } = s.drag(atomId, from, direction, 3);
        moved = Math.max(moved, ...pulls.map(pull => distance(from, pull.coords[atomId])));
        for (const shape of [...pulls.map(pull => pull.coords), coords]) expect(stereo(shape), `${atomId} pulled along ${direction}`).toEqual(held);
      }
      expect(moved, atomId).toBeGreaterThanOrEqual(1);
    }
  });

  it("holds from the end of a pull what that shape is the first to show clearly", { timeout }, async () => {
    const s = await opened(turnedButene());
    const cis = (coords: Coords) => Math.abs(dihedral(coords, ["atom_1", "atom_2", "atom_3", "atom_4"])) < 90;
    s.drag("atom_1", s.seed.atom_1, [1, 0, 0], 0.2);
    const released = s.committed();
    const { pulls, coords } = s.drag("atom_1", released.atom_1, [-1, 1, -1], 4);
    for (const shape of [...pulls.map(pull => pull.coords), coords]) expect(cis(shape)).toBe(cis(released));
  });

  it.each(["cis", "trans"] as const)("keeps %s-1,4-dimethylcyclohexane what it is", { timeout }, async isomer => {
    // Each ring carbon with a methyl has two equal paths around the ring, and still a side the methyl is on.
    const input = dimethylcyclohexane(isomer);
    const sides = (coords: Coords) => [turn(coords, "a1", ["a6", "a2", "a7"]), turn(coords, "a4", ["a3", "a5", "a8"])];
    const flat = await opened(flattened({ ...input, coords3dByAtomId: (await opened(input)).seed }));
    expect(unheld(flat.created)).toEqual([{ kind: "stereocenter", atomIds: ["a1"] }, { kind: "stereocenter", atomIds: ["a4"] }]);
    disposeSessions();
    for (const atomId of ["a1", "a2", "a7", "a8", "a9"]) {
      for (const direction of cube) {
        const s = await opened(input);
        expect(unheld(s.created)).toEqual([]);
        const expected = sides(s.seed);
        expect(expected[0] === expected[1]).toBe(isomer === "cis");
        const { pulls, coords } = s.drag(atomId, s.seed[atomId], direction, 4);
        for (const shape of [...pulls.map(pull => pull.coords), coords]) {
          expect(sides(shape), `${atomId} pulled along ${direction}`).toEqual(expected);
        }
        disposeSessions();
      }
    }
  });

  it("says which stereo a flat seed does not show, and holds what the first settled shape has", { timeout }, async () => {
    const input = flattened(seedInput("L-alanine"));
    const s = await opened(input);
    expect(unheld(s.created)).toEqual([{ kind: "stereocenter", atomIds: ["atom_2"] }]);
    expect(unheld((await opened(seedInput("L-alanine"))).created)).toEqual([]);
    expect(s.settle().at(-1)!.stopReason).toBe("converged");
    const settled = s.committed();
    const ligands = ["atom_1", "atom_3", "atom_4"];
    const hand = turn(settled, "atom_2", ligands);
    for (const direction of cube) {
      s.drag("atom_2", s.committed().atom_2, direction, 3);
      expect(turn(s.committed(), "atom_2", ligands), `pulled along ${direction}`).toBe(hand);
    }
  });

  it.each<[string, Input, (coords: Coords) => unknown]>([
    ["an allene's axis", allene, coords => Math.sign(dihedral(coords, ["a4", "a1", "a3", "a6"]))],
    ["a butatriene's ends", butatriene, coords => Math.abs(dihedral(coords, ["a5", "a1", "a4", "a7"])) > 90],
    ["a crowded biaryl's axis, drawn nearly flat,", biaryl(15, ["F", "Cl", "F", "H"]), coords => Math.sign(dihedral(coords, ["a2", "a1", "a7", "a8"]))],
    ["the ligands opposite each other in cisplatin", cisplatin, coords => [["a2", "a4"], ["a3", "a5"], ["a2", "a3"]].map(([a, b]) => angle(coords, a, "a1", b) > 125)],
    ["those of an octahedral center", octahedral, coords => [["a2", "a3"], ["a4", "a5"], ["a6", "a7"]].map(([a, b]) => angle(coords, a, "a1", b) > 125)]
  ])("holds %s through pulls and optimization", { timeout }, async (_, input, stereo) => {
    const optimized = await opened(input);
    const expected = stereo(optimized.seed);
    expect(unheld(optimized.created)).toEqual([]);
    optimized.settle();
    expect(stereo(optimized.committed()), "optimized").toEqual(expected);
    for (const atomId of input.atomIdByMolfileIndex.slice(0, 8)) {
      for (const direction of cube.filter((__, index) => index % 2 === 0)) {
        const s = await opened(input);
        s.drag(atomId, s.seed[atomId], direction, 4);
        expect(stereo(s.committed()), `${atomId} pulled along ${direction}`).toEqual(expected);
        disposeSessions();
      }
    }
  });

  /** Takes an ortho atom of the second ring half way around the axis between the rings; how far that turned it. */
  async function turnedBiaryl(ortho: readonly string[], degrees: number) {
    const input = biaryl(degrees, ortho);
    const s = await opened(input);
    const twist = (coords: Coords) => dihedral(coords, ["a2", "a1", "a7", "a8"]);
    s.settle();
    const from = s.committed();
    const [axis, pulled] = [from.a7, from.a18];
    const begin = Math.atan2(pulled.z - axis.z, pulled.y - axis.y);
    const radius = Math.hypot(pulled.z - axis.z, pulled.y - axis.y);
    s.send("beginDrag", { atomId: "a18" });
    let turned = 0;
    let last = twist(from);
    for (let step = 1; step <= 120; step += 1) {
      const at = begin + step * Math.PI / 60;
      const now = twist(s.pull("a18", { x: pulled.x, y: axis.y + radius * Math.cos(at), z: axis.z + radius * Math.sin(at) }).coords);
      turned += ((now - last + 540) % 360) - 180;
      last = now;
    }
    s.send("endDrag", { atomId: "a18" });
    return { unheld: unheld(s.created), turned: Math.abs(turned), before: twist(from), after: twist(s.committed()) };
  }

  it("lets an ordinary biaryl turn with the pointer", { timeout }, async () => {
    for (const ortho of [["H", "H", "H", "H"], ["F", "H", "F", "H"]]) {
      expect((await turnedBiaryl(ortho, 40)).turned, String(ortho)).toBeGreaterThan(150);
    }
  });

  it.each([[["F", "F", "F", "F"]], [["Cl", "F", "Cl", "F"]]])(
    "keeps the hand of a biaryl crowded by %j when it is pulled around", { timeout }, async ortho => {
      const { before, after } = await turnedBiaryl(ortho, 90);
      expect(Math.sign(after), `from ${before} to ${after}`).toBe(Math.sign(before));
    });

  it("tells isotopes apart by the atom line's mass difference, until an M  ISO line replaces them all", { timeout }, async () => {
    // CHDFCl drawn flat: a stereocenter only while its two hydrogens differ.
    const bonds = [[1, 2, 1], [1, 3, 1], [1, 4, 1], [1, 5, 1]] as const;
    const halide = (massDifference: number, properties: string[]) => moleculeInput(
      [["C", 0, 0, 0], ["H", 1.09, 0, 0, massDifference], ["H", -1.09, 0, 0], ["F", 0, 1.36, 0], ["Cl", 0, -1.76, 0]], bonds, properties);
    const center = [{ kind: "stereocenter", atomIds: ["a1"] }];
    expect(unheld((await opened(halide(1, []))).created)).toEqual(center);
    expect(unheld((await opened(halide(0, ["M  ISO  1   3   2"]))).created)).toEqual(center);
    expect(unheld((await opened(halide(0, []))).created)).toEqual([]);
    expect(unheld((await opened(halide(1, ["M  ISO  1   1  13"]))).created)).toEqual([]);
    // An atom number the molecule lacks names no atom.
    for (const atom of ["-2147483648", "-1", "0", "6", "2147483647"]) {
      expect(unheld((await opened(halide(0, [`M  ISO  1 ${atom}   2`, `M  CHG  1 ${atom}   1`]))).created), atom).toEqual([]);
    }
  });
});

describe("what a pull or an optimization leaves", () => {
  it("still leaves the plane of a flat seed after a refused settle", { timeout }, async () => {
    let refused = 0;
    for (const direction of cube) {
      const s = await opened(flatCyclohexane);
      const { status } = s.drag("a1", s.seed.a1, direction, 4);
      if (status === "guarded") {
        refused += 1;
        expect(s.committed()).toEqual(s.seed);
      }
      expect(s.settle().at(-1)!.stopReason).toBe("converged");
      expect(thickness(s.committed()), `pulled along ${direction}`).toBeGreaterThan(0.4);
      expect(closestHydrogen(flatCyclohexane, s.committed())).toBeGreaterThan(1.5);
      disposeSessions();
    }
    expect(refused).toBeGreaterThan(0);
  });

  it("leaves no hydrogen on another atom, from a flat seed or by a commit in the middle of a pull", { timeout }, async () => {
    for (const atomId of ["a1", "a4"]) {
      for (const direction of cube) {
        const s = await opened(flatEthane);
        expect(closestHydrogen(flatEthane, s.drag(atomId, s.seed[atomId], direction, 4).coords)).toBeGreaterThan(1.2);
        disposeSessions();
      }
    }
    const input = seedInput("isopropanol");
    for (const atomId of input.atomIdByMolfileIndex) {
      for (const direction of faces) {
        const [s, undisturbed] = [await opened(input), await opened(input)];
        for (const session of [s, undisturbed]) session.send("beginDrag", { atomId });
        for (let step = 1; step <= 6; step += 1) {
          const target = along(s.seed[atomId], direction, step * 0.7);
          // The commit answers a settled shape, and the pull goes on as if it had not been asked for.
          expect(s.pull(atomId, target).coords).toEqual(undisturbed.pull(atomId, target).coords);
          expect(closestHydrogen(input, s.committed()), `${atomId} along ${direction}`).toBeGreaterThan(1.4);
        }
        disposeSessions();
      }
    }
  });

  it("does not call atoms in one place converged, and moves them apart", { timeout }, async () => {
    const input = seedInput("isopropanol");
    const s = await opened({ ...input, coords3dByAtomId: Object.fromEntries(input.atomIdByMolfileIndex.map(id => [id, { x: 0, y: 0, z: 0 }])) });
    const first = s.optimize();
    expect(first.result).toMatchObject({ settled: false });
    expect(first.result.maxAtomMove).toBeGreaterThan(0.1);
    const last = s.settle().at(-1)!;
    const closest = closestHydrogen(input, s.committed());
    if (last.stopReason === "converged") expect(closest).toBeGreaterThan(1);
  });

  it("never runs more iterations than it was asked for, and counts those of a step it undid", { timeout }, async () => {
    // Bonds half as long again as water's: closing them at full speed is a collapse to the engine's guard.
    const water = moleculeInput([["O", 0, 0, 0], ["H", 1.5, 0, 0], ["H", -0.75, 1.3, 0]], [[1, 2, 1], [1, 3, 1]]);
    for (const iterations of [1, 7, 10, 50]) {
      const s = await opened(water);
      const undone = [];
      let last;
      do {
        last = s.optimize(iterations);
        expect(last.result.iterationsRun).toBeLessThanOrEqual(iterations);
        if (last.result.warning) undone.push(last);
      } while (!last.result.settled);
      expect(last.result.stopReason).toBe("converged");
      if (iterations >= 10) expect(undone.length).toBeGreaterThan(0);
      for (const step of undone) {
        expect(step.result).toMatchObject({ settled: false, maxAtomMove: 0, warning: expect.stringMatching(/^Rejected UFF step because /) });
        expect(step.result.iterationsRun).toBeGreaterThan(0);
        expect(step.coords).toBeUndefined();
      }
      disposeSessions();
    }
  });
});

describe("what the engine reads", () => {
  it("answers a request for another session, or after dispose, with an error, and leaves the live one alone", { timeout }, async () => {
    const s = await opened(seedInput("isopropanol"));
    const target = along(s.seed.atom_1, [1, 0, 0], 1);
    for (const sessionId of ["other", "S", "s "]) {
      for (const [type, extra] of [
        ["ping", {}], ["beginDrag", { atomId: "atom_1" }], ["updateDrag", { atomId: "atom_1", target }], ["endDrag", { atomId: "atom_1" }],
        ["optimizeStep", {}], ["commit", {}], ["dispose", {}]
      ] as const) {
        const messages = s.send(type, { ...extra, sessionId });
        expect(messages, type).toHaveLength(1);
        expect(messages[0], type).toMatchObject({ ok: false, sessionId, error: expect.stringContaining("no open session") });
      }
    }
    expect(s.committed()).toEqual(s.seed);
    s.send("dispose");
    for (const type of ["optimizeStep", "commit", "ping"]) expect(s.send(type), type).toEqual([expect.objectContaining({ ok: false })]);
    // A new session opens where the last was disposed of.
    expect(s.send("createSession", { input: seedInput("isopropanol") })[0]).toMatchObject({ ok: true });
  });

  it("reads each field at its place, whatever atoms and requests are called and however fields are ordered", { timeout }, async () => {
    const plain = seedInput("isopropanol");
    const names = ["x", "iterations", "target", "keepSeed", "sessionId", "type", "molfile", "\"q\"", "y\\", "z", "requestId", "\u00e9"];
    expect(names).toHaveLength(plain.atomIdByMolfileIndex.length);
    const renamed = Object.fromEntries(plain.atomIdByMolfileIndex.map((id, index) => [id, names[index]]));
    const input = {
      ...plain, atomIdByMolfileIndex: names,
      coords3dByAtomId: Object.fromEntries(Object.entries(plain.coords3dByAtomId!).reverse().map(([id, { x, y, z }]) => [renamed[id], { z, y, x }]))
    };
    const [a, b] = [await opened(plain), await opened(input)];
    const same = (left: Coords, right: Coords) =>
      expect(right).toEqual(Object.fromEntries(Object.entries(left).map(([id, point]) => [renamed[id], point])));
    same(a.seed, b.seed);
    const target = along(a.seed.atom_1, [1, 1, 0], 1);
    a.send("beginDrag", { atomId: "atom_1" });
    b.send("beginDrag", { atomId: "x" });
    same(a.pull("atom_1", target).coords, b.pull("x", { z: target.z, x: target.x, y: target.y }).coords);
    same(frameOf(a.send("endDrag", { atomId: "atom_1" }))!, frameOf(b.send("endDrag", { atomId: "x" }))!);
    // The words of one field inside another.
    const raw = await createNodeAvogadro3dSession();
    const line = (value: object) => raw.handle(JSON.stringify(value)).map(text => JSON.parse(text));
    const envelope = { protocolVersion: Engine3DProtocolVersion, sessionId: "\"keepSeed\":true" };
    line({ input: plain, requestId: "iterations", ...envelope, type: "createSession" });
    const [step] = line({ iterations: 3, requestId: "\"iterations\":50", type: "optimizeStep", ...envelope });
    expect(step).toMatchObject({ requestId: "\"iterations\":50", sessionId: envelope.sessionId, result: { iterationsRun: 3 } });
    raw.dispose();
  });

  it("refuses a seed it can't keep: ids missing, repeated or unknown, and coordinates that are not sizes of a molecule", { timeout }, async () => {
    const input = seedInput("isopropanol");
    const ids = input.atomIdByMolfileIndex;
    const seed = input.coords3dByAtomId!;
    const { atom_12: _, ...short } = seed;
    const at = (point: unknown) => ({ coords3dByAtomId: { ...seed, atom_3: point as Point } });
    const wrong: Record<string, Partial<Input>> = {
      "an atom without coordinates": { coords3dByAtomId: short },
      "an atom the molecule lacks": { coords3dByAtomId: { ...seed, atom_99: seed.atom_1 } },
      "an id twice": { atomIdByMolfileIndex: [...ids.slice(0, -1), "atom_1"] },
      "an id too few": { atomIdByMolfileIndex: ids.slice(0, -1) },
      "an id that is a number": { atomIdByMolfileIndex: [...ids.slice(0, -1), 12 as never] },
      "a coordinate missing": at({ x: 0, y: 0 }), "a coordinate that is text": at({ x: "0", y: 0, z: 0 }), "a coordinate that is null": at({ x: null, y: 0, z: 0 }),
      "an atom light years away": at({ x: 1e200, y: 0, z: 0 }),
      "a molfile coordinate that is no number": { coords3dByAtomId: undefined, molfile: input.molfile.replace(/^ {3,4}-?\d+\.\d{4}/m, "    nonsen") },
      "a molfile coordinate light years away": { coords3dByAtomId: undefined, molfile: input.molfile.replace(/^ {3,4}-?\d+\.\d{4}/m, "     1e200") },
      "no molfile": { molfile: "" }
    };
    for (const [label, extra] of Object.entries(wrong)) {
      const messages = (await start()).send("createSession", { input: { ...input, ...extra } });
      expect(messages, label).toHaveLength(1);
      expect(messages[0], label).toMatchObject({ ok: false, error: expect.stringContaining("cannot keep the seed shape") });
      disposeSessions();
    }
    const raw = await createNodeAvogadro3dSession();
    const answer = (value: object) => raw.handle(JSON.stringify({ protocolVersion: Engine3DProtocolVersion, requestId: "r", sessionId: "s", ...value })).map(text => JSON.parse(text));
    for (const keepSeed of ["true", 1, null]) {
      expect(answer({ type: "createSession", input: { ...input, keepSeed } }), String(keepSeed)).toEqual([expect.objectContaining({ ok: false })]);
    }
    expect(answer({ type: "createSession", input })[0].ok).toBe(true);
    for (const iterations of [0, -1, 2.5, "10", null]) {
      expect(answer({ type: "optimizeStep", iterations }), String(iterations)).toEqual([expect.objectContaining({ ok: false })]);
    }
    const endless = JSON.stringify({ protocolVersion: Engine3DProtocolVersion, requestId: "r", sessionId: "s", type: "optimizeStep", iterations: 1 })
      .replace("\"iterations\":1", "\"iterations\":1e999");
    expect(raw.handle(endless).map(text => JSON.parse(text))).toEqual([expect.objectContaining({ ok: false })]);
    raw.dispose();
  });
});
