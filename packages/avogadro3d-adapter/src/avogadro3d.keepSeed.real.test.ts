// The real module opened on a seed it keeps, and optimized one chunk at a time (protocol 3).
import { Engine3DOptimizeStepMaxIterations } from "@chemdraft/engine3d-api";
import { afterEach, describe, expect, it } from "vitest";
import {
  dihedral, disposeSessions, distance, frameOf, kinds, largestMove, moleculeInput, start, thickness, type Coords, type Input
} from "./keepSeedTesting";

const { hydrogenSeedFixture } = await import(new URL("../../../scripts/engine3d-smoke-lib.mjs", import.meta.url).href);

const timeout = 120_000;
afterEach(disposeSessions);

/** A ring with no hydrogens and every atom at z = 0, seeded by its molfile alone. */
const flatRing: Input = moleculeInput(
  [0, 1, 2, 3, 4, 5].map(index => ["C", 1.5 * Math.cos(index * Math.PI / 3), 1.5 * Math.sin(index * Math.PI / 3), 0] as const),
  [[1, 2, 1], [2, 3, 1], [3, 4, 1], [4, 5, 1], [5, 6, 1], [6, 1, 1]]
);

describe("a session that keeps its seed", () => {
  it("opens on the seed exactly, with its energy, and moves nothing until it is asked to", { timeout }, async () => {
    const alanine = hydrogenSeedFixture("L-alanine");
    const s = await start();
    const created = s.send("createSession", { input: alanine.sessionInput() });
    expect(kinds(created)).toEqual(["response", "ready", "embed", "energyChanged"]);
    expect(created[1].coords3dByAtomId).toEqual(alanine.coords3dByAtomId);
    expect(created[2].coords3dByAtomId).toEqual(alanine.coords3dByAtomId);
    expect(created[3].forceField).toMatchObject({ name: "UFF", status: "not-run", avogadroBacked: true, energyUnits: "kJ/mol" });
    expect(created[3].energy).toBeGreaterThan(0);
    expect(s.committed()).toEqual(alanine.coords3dByAtomId);

    s.send("beginDrag", { atomId: "atom_1" });
    expect(frameOf(s.send("endDrag", { atomId: "atom_1" }))).toEqual(alanine.coords3dByAtomId);
    expect(s.committed()).toEqual(alanine.coords3dByAtomId);
  });

  it("relaxes the seed as it opens when it is not asked to keep it", { timeout }, async () => {
    const input = hydrogenSeedFixture("L-alanine", {}).sessionInput();
    const absent = (await start()).send("createSession", { input });
    expect(kinds(absent)).toEqual(["response", "ready", "embed", "initial-relax", "energyChanged"]);
    expect((await start()).send("createSession", { input: { ...input, keepSeed: false } })).toEqual(absent);
  });

  it("refuses a seed that lacks an atom, and keeps the session it had", { timeout }, async () => {
    const alanine = hydrogenSeedFixture("L-alanine");
    const { atom_13: _, ...short } = alanine.coords3dByAtomId;
    const s = await start();
    s.send("createSession", { input: alanine.sessionInput() });
    const refused = s.send("createSession", { input: { ...alanine.sessionInput(), coords3dByAtomId: short } });
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ ok: false, error: expect.stringContaining("cannot keep the seed shape") });
    expect(s.committed()).toEqual(alanine.coords3dByAtomId);
  });

  it("opens a flat seed flat, and lets it leave the plane when it is optimized or pulled", { timeout }, async () => {
    const optimized = await start();
    expect(thickness(frameOf(optimized.send("createSession", { input: flatRing }))!)).toBe(0);
    expect(optimized.settle().at(-1)).toMatchObject({ settled: true, stopReason: "converged" });
    expect(thickness(optimized.committed())).toBeGreaterThan(0.2);

    const pulled = await start();
    pulled.send("createSession", { input: flatRing });
    pulled.send("beginDrag", { atomId: "a1" });
    const first = frameOf(pulled.send("updateDrag", { atomId: "a1", target: { x: 1, y: 0, z: 0 } }))!;
    expect(thickness(first)).toBeGreaterThan(0);
    for (let step = 1; step <= 6; step += 1) pulled.send("updateDrag", { atomId: "a1", target: { x: 1 - step * 0.1, y: 0, z: 0 } });
    pulled.send("endDrag", { atomId: "a1" });
    expect(thickness(pulled.committed())).toBeGreaterThan(0.2);
  });

  it.each([
    ["L-alanine", "atom_2"], ["(Z)-2-butene", "atom_1"]
  ])("never inverts or flips %s however %s is pulled, and says when it holds the atom back", { timeout }, async (name, atomId) => {
    const fixture = hydrogenSeedFixture(name);
    let heldBack = 0;
    for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [1, 1, 1], [-1, -1, -1]]) {
      const s = await start();
      s.send("createSession", { input: fixture.sessionInput() });
      s.send("beginDrag", { atomId });
      const from = fixture.coords3dByAtomId[atomId];
      const pulls = [1, 2, 3, 4, 5, 6].map(step => s.send("updateDrag", {
        atomId, target: { x: from.x + x * step * 0.7, y: from.y + y * step * 0.7, z: from.z + z * step * 0.7 }
      }));
      for (const messages of [...pulls, s.send("endDrag", { atomId })]) {
        expect(fixture.stereoProblem(frameOf(messages)), `${name} pulled along ${x},${y},${z}`).toBeUndefined();
        const { status, warning } = messages.at(-1)!.forceField;
        if (messages[0].result?.heldBy === "stereo") heldBack += 1;
        if (status === "guarded") expect(warning).toMatch(/^Rejected UFF step because /);
      }
    }
    expect(heldBack).toBeGreaterThan(0);
  });
});

describe("optimizeStep", () => {
  it("runs one bounded chunk, says what it did, and settles", { timeout }, async () => {
    const alanine = hydrogenSeedFixture("L-alanine");
    const s = await start();
    s.send("createSession", { input: alanine.sessionInput() });
    const first = s.optimize(5);
    expect(kinds(first.messages)).toEqual(["response", "optimize", "energyChanged"]);
    expect(first.result).toMatchObject({ iterationsRun: 5, settled: false });
    expect(first.result.maxAtomMove).toBeCloseTo(largestMove(alanine.coords3dByAtomId, first.coords!), 3);
    expect(first.messages[2]).toMatchObject({ energy: first.result.energy, forceField: { status: "running" } });
    expect(s.optimize(1_000).result.iterationsRun).toBeLessThanOrEqual(Engine3DOptimizeStepMaxIterations);

    const results = s.settle();
    expect(results.at(-1)).toMatchObject({ settled: true, stopReason: "converged" });
    expect(results.at(-1)!.maxForce).toBeLessThanOrEqual(0.1);
    expect(results.at(-1)!.energy).toBeLessThan(first.result.energy!);
    expect(alanine.stereoProblem(s.committed())).toBeUndefined();

    // Asked again at rest: a new run that has nothing to do.
    const rest = s.committed();
    expect(s.optimize().result).toMatchObject({ iterationsRun: 0, maxAtomMove: 0, settled: true, stopReason: "converged" });
    expect(s.committed()).toEqual(rest);
  });

  it("gives the same lines for the same requests, and a commit in between changes none", { timeout }, async () => {
    const run = async (commits: boolean) => {
      const s = await start();
      s.send("createSession", { input: hydrogenSeedFixture("glucose").sessionInput() });
      const results: string[] = [];
      for (let step = 0; step < 12; step += 1) {
        const { result, coords } = s.optimize(10);
        results.push(JSON.stringify([result, coords]));
        if (commits) expect(s.committed()).toEqual(coords);
      }
      return results;
    };
    const plain = await run(false);
    expect(await run(false)).toEqual(plain);
    expect(await run(true)).toEqual(plain);
  });

  it("gives way to a drag from the shape it left, waits while the atom is held, and goes on after", { timeout }, async () => {
    const alanine = hydrogenSeedFixture("L-alanine");
    const s = await start();
    s.send("createSession", { input: alanine.sessionInput() });
    s.optimize();
    const from = s.optimize().coords!;
    expect(s.send("beginDrag", { atomId: "atom_6" })[0].ok).toBe(true);
    const held = s.optimize();
    expect(held.messages).toHaveLength(1);
    expect(held.result).toEqual({ iterationsRun: 0, maxAtomMove: 0, settled: true, stopReason: "atom-held" });
    expect(s.committed()).toEqual(from);

    const target = { x: from.atom_6.x + 0.2, y: from.atom_6.y, z: from.atom_6.z };
    const pulled = frameOf(s.send("updateDrag", { atomId: "atom_6", target }))!;
    expect(distance(pulled.atom_6, target)).toBeLessThan(0.001);
    expect(largestMove(from, pulled)).toBeLessThan(0.5);
    expect(kinds(s.send("endDrag", { atomId: "atom_6" }))).toEqual(["response", "settle", "energyChanged"]);
    expect(s.settle().at(-1)).toMatchObject({ stopReason: "converged" });
    s.optimize();
    expect(kinds(s.send("dispose"))).toEqual(["response", "closed"]);
  });

  it("ends at once, unavailable, for an element the force field does not know", { timeout }, async () => {
    const s = await start();
    s.send("createSession", { input: moleculeInput([["C", 0, 0, 0], ["Xx", 1.5, 0, 0]], [[1, 2, 1]]) });
    const { messages, result } = s.optimize();
    expect(kinds(messages)).toEqual(["response", "energyChanged"]);
    expect(result).toMatchObject({ settled: true, stopReason: "unavailable", warning: expect.stringContaining("Xx") });
  });

  // Penta-2,3-diene with every atom moved off its place; the first single iteration is refused. The engine
  // used to put back the shape from before the run's holds were made, with no hold at all, and then wrote
  // past their end (a crash under guard malloc, silent corruption elsewhere).
  it("keeps what a run holds when its first step is refused in a session that relaxed its seed", { timeout }, async () => {
    const allene: Input = {
      ...moleculeInput(
        [
          ["C", -1.8, -0.17, -0.13], ["C", -1.66, -0.55, 0.08], ["C", 0.04, -0.69, -0.55], ["C", 1.23, -0.02, -0.73],
          ["C", 2.16, -0.16, 0.05], ["H", -2.97, 0, 0.7], ["H", -2.72, 0.79, -0.99], ["H", -1.92, 0.97, 1.27],
          ["H", -1.45, -2.25, -0.71], ["H", 1.89, 1.14, -1.25], ["H", 2.66, 0.16, 0.07], ["H", 1.61, -0.83, 0.73],
          ["H", 2.36, 0.7, 1.08]
        ],
        [[1, 2, 1], [2, 3, 2], [3, 4, 2], [4, 5, 1], [1, 6, 1], [1, 7, 1], [1, 8, 1], [2, 9, 1], [4, 10, 1], [5, 11, 1],
          [5, 12, 1], [5, 13, 1]]
      ),
      keepSeed: false
    };
    const axis = ["a9", "a2", "a4", "a10"];
    for (let repeat = 0; repeat < 2; repeat += 1) {
      const s = await start();
      expect(kinds(s.send("createSession", { input: allene }))).toEqual(["response", "ready", "embed", "initial-relax", "energyChanged"]);
      const opened = s.committed();
      const refused = s.optimize(1);
      expect(kinds(refused.messages)).toEqual(["response", "energyChanged"]);
      expect(refused.result).toMatchObject({ iterationsRun: 1, maxAtomMove: 0, settled: true, stopReason: "refused" });
      expect(s.committed()).toEqual(opened);
      // The next runs start from that shape, move it, and keep the axis's turn.
      for (let step = 0; step < 4; step += 1) {
        const { result, coords } = s.optimize(10);
        expect(result.iterationsRun).toBeGreaterThan(0);
        expect(Number.isFinite(result.energy)).toBe(true);
        expect(Object.values(coords ?? opened).every(p => [p.x, p.y, p.z].every(Number.isFinite))).toBe(true);
      }
      const committed = s.committed();
      expect(largestMove(opened, committed)).toBeGreaterThan(0);
      expect(Math.sign(dihedral(committed, axis))).toBe(Math.sign(dihedral(opened, axis)));
      expect(kinds(s.send("dispose"))).toEqual(["response", "closed"]);
    }
  });

  it("works in a session that relaxed its seed as it opened", { timeout }, async () => {
    const s = await start();
    s.send("createSession", { input: hydrogenSeedFixture("(Z)-2-butene", {}).sessionInput() });
    expect(s.settle().at(-1)).toMatchObject({ settled: true, stopReason: "converged" });
  });
});
