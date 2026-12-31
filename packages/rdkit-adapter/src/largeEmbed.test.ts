// How the quick embed of a large molecule goes from try to try, with a scripted engine. What RDKit makes
// of real molecules is in largeEmbed.real.test.ts.
import { describe, expect, it } from "vitest";
import type { RdkitJsMol, RdkitMinimalModule } from "./conformer";
import { RdkitEngineRetiredError } from "./engineGuard";
import { quickLargeEmbed } from "./largeEmbed";

// Chlorofluoromethanol: a drawn stereocenter with one hydrogen that is not drawn, and the hydroxyl's.
const MOLFILE = [
  "", "  drawn", "",
  "  4  3  0  0  1  0  0  0  0  0999 V2000",
  ...["C", "F", "Cl", "O"].map((element, x) =>
    `${x.toFixed(4).padStart(10)}    0.0000    0.0000 ${element.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`),
  "  1  2  1  1  0  0  0", "  1  3  1  0  0  0  0", "  1  4  1  0  0  0  0",
  "M  END"
].join("\n");
const HEAVY_ATOMS = 4;
const ENERGY_LIMIT = 10 * HEAVY_ATOMS;

/** What one seed gives. By default a good shape from an ordinary start. */
interface SeedScript {
  embeds?: "ordinary" | "random" | "never";
  flipped?: boolean;
  energy?: number;
  setupFailed?: boolean;
  /** Engine time of the embed, cut off at the timeout it is given. */
  seconds?: number;
}

function scriptedEngine(script: Record<number, SeedScript>) {
  let clock = 0;
  let open = 0;
  const embeds: { seed: number; timeoutSeconds: number; useRandomCoords: boolean }[] = [];
  const relaxations: unknown[] = [];
  const graph = (stereo: string, hydrogens: number) => JSON.stringify({
    defaults: { atom: { z: 6 } },
    molecules: [{
      atoms: [{ stereo }, { z: 9 }, { z: 17 }, { z: 8 }, ...Array(hydrogens).fill({ z: 1 })],
      bonds: [[0, 1], [0, 2], [0, 3], ...[[0, 4], [3, 5]].slice(0, hydrogens)].map((atoms) => ({ atoms }))
    }]
  });
  const engine: RdkitMinimalModule = {
    get_mol(text): RdkitJsMol {
      open += 1;
      // The seed travels as the first atom's x, from the embed through the placed molfile to the relaxed one.
      const relaxedSeed = /^relaxed (\d+)$/.exec(text)?.[1];
      const seed = Number(relaxedSeed ?? text.split("\n")[4]!.slice(0, 10));
      return {
        get_json: () => relaxedSeed ? graph(script[seed]?.flipped ? "ccw" : "cw", 2) : graph("cw", 0),
        generate_3d_embed(details) {
          const call = JSON.parse(details) as (typeof embeds)[number];
          embeds.push(call);
          const { embeds: start = "ordinary", seconds = 0 } = script[call.seed] ?? {};
          clock += Math.min(seconds, call.timeoutSeconds) * 1000;
          return JSON.stringify({
            embedOk: start === (call.useRandomCoords ? "random" : "ordinary"),
            coords3dByEngineAtom: [call.seed, ...Array(17).fill(0)]
          });
        },
        add_hs_in_place: () => undefined,
        optimize_3d_conformer(details) {
          relaxations.push(JSON.parse(details));
          return JSON.stringify({
            coords3dByEngineAtom: [seed, ...Array(17).fill(0)],
            forceField: { status: script[seed]?.setupFailed ? "setup-failed" : "not-converged", energy: script[seed]?.energy ?? 0 }
          });
        },
        get_molblock: () => `relaxed ${seed}`,
        delete: () => { open -= 1; }
      };
    }
  };
  const run = (molfile = MOLFILE) => quickLargeEmbed(engine, molfile, { seed: 42, timeoutSeconds: 10, now: () => clock });
  return { engine, run, embeds, relaxations, seeds: () => embeds.map(({ seed }) => seed), open: () => open, clock: () => clock };
}

describe("quick embed of a large molecule: tries", () => {
  it("goes on past a flipped stereocenter and past too high an energy to the first good shape", () => {
    const { run, seeds, relaxations, open } = scriptedEngine({
      42: { flipped: true }, 43: { energy: ENERGY_LIMIT + 0.1 }, 44: { energy: ENERGY_LIMIT }, 45: { energy: -5 }
    });
    expect(run()).toEqual({
      embedOk: true,
      coords3dByEngineAtom: [44, ...Array(17).fill(0)],
      engineToOriginalAtom: [0, 1, 2, 3, -1, -1],
      generatedHydrogenEngineAtoms: [4, 5],
      molblock: "relaxed 44"
    });
    expect(seeds()).toEqual([42, 43, 44]);
    expect(relaxations[0]).toEqual({ forceField: "uff", maxIters: 50, ignoreInterfragInteractions: true });
    expect(open()).toBe(0);
  });

  it("gives nothing when four shapes are over the energy limit, and tries no fifth seed", () => {
    const { run, seeds } = scriptedEngine({
      42: { energy: 900 }, 43: { energy: 500 }, 44: { energy: ENERGY_LIMIT + 0.1 }, 45: { energy: 700 }, 46: {}
    });
    expect(run()).toBeUndefined();
    expect(seeds()).toEqual([42, 43, 44, 45]);
  });

  it("tries random starting coordinates when an ordinary start fails, and only those from then on", () => {
    const { run, embeds } = scriptedEngine({ 42: { embeds: "random", flipped: true }, 43: { embeds: "random" } });
    expect(run()).toMatchObject({ molblock: "relaxed 43" });
    expect(embeds.map(({ seed, useRandomCoords }) => [seed, useRandomCoords])).toEqual([[42, false], [42, true], [43, true]]);
  });

  it("gives nothing when every shape is wrong, none is found, or UFF does not know an atom", () => {
    const wrong = scriptedEngine({ 42: { flipped: true }, 43: { flipped: true }, 44: { embeds: "never" }, 45: { embeds: "never" } });
    expect(wrong.run()).toBeUndefined();
    expect(wrong.seeds()).toEqual([42, 43, 44, 44, 45]);
    const unknown = scriptedEngine({ 42: { setupFailed: true } });
    expect(unknown.run()).toBeUndefined();
    expect(unknown.seeds()).toEqual([42]); // the next seed would fail the same way
    expect([wrong.open(), unknown.open()]).toEqual([0, 0]);
  });

  it("gives each embed the time that is left, and starts no try after it", () => {
    const slow = { energy: 900, seconds: 4 };
    const { run, embeds, clock } = scriptedEngine({ 42: slow, 43: slow, 44: slow, 45: slow });
    expect(run()).toBeUndefined();
    expect(embeds.map(({ timeoutSeconds }) => timeoutSeconds)).toEqual([10, 6, 2]);
    expect(clock()).toBe(10_000);
    // Less than a second is no time: the engine takes whole seconds, and 0 means no limit.
    const late = scriptedEngine({ 42: { embeds: "never", seconds: 9.5 } });
    expect(late.run()).toBeUndefined();
    expect(late.embeds.map(({ timeoutSeconds }) => timeoutSeconds)).toEqual([10]);
  });

  it("passes an engine failure on, with every molecule deleted", () => {
    const { engine, run, open } = scriptedEngine({});
    const getMol = engine.get_mol.bind(engine);
    engine.get_mol = (text) => ({ ...getMol(text)!, add_hs_in_place: () => { throw new RdkitEngineRetiredError(); } });
    expect(() => run()).toThrow(RdkitEngineRetiredError);
    expect(open()).toBe(0);
  });

  it.each([
    ["a V3000 molfile", MOLFILE.replace("V2000", "V3000")],
    ["an aromatic bond", MOLFILE.replace("  1  3  1", "  1  3  4")]
  ])("does not take %s", (_, molfile) => {
    const { run, embeds } = scriptedEngine({});
    expect(run(molfile)).toBe("not-taken");
    expect(embeds).toEqual([]);
  });
});
