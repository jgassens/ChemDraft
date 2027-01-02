// The try-out's measurements on the real engine module, printed as Markdown tables: (a) growCarbon's time to an
// accepted start shape and to settled, (b) moveAtom's time per candidate, (c) the 0.5 Å rule over 26 directions,
// (d) closeRing for rings of three to eight. Every call keeps the default time limit (1500 ms). Opt-in, about two
// minutes: EDIT3D_BENCHMARK=1.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { nearestHydrogens, closeRing } from "./closeRing";
import { engineMolecule, type EditShape, type EditTools } from "./editEngine";
import { branchedAlkane, realTools, ringConformation, stretched, workshopModel } from "./editTestKit";
import { add, at, unit, type Vec3 } from "./geometry";
import { editedAtomRefusal, growCarbon, type EditTimes } from "./growCarbon";
import { chooseMove, moveAtom, type MoveCandidate } from "./moveAtom";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const RUN = process.env.EDIT3D_BENCHMARK === "1";
const LIMIT = { timeout: 600_000 };

let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  if (!RUN) return;
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => { if (RUN) resetRdkitForTesting(); });

/** A linear peptide of `count` residues from a repeating Gly-Ala-Ser-Leu-Phe: amides, stereocenters and a ring each. */
const peptide = (count: number) => Array.from({ length: count }, (_, i) =>
  ["NCC(=O)", "N[C@@H](C)C(=O)", "N[C@@H](CO)C(=O)", "N[C@@H](CC(C)C)C(=O)", "N[C@@H](Cc1ccccc1)C(=O)"][i % 5]).join("") + "O";
// RDKit's embedding found no conformer for any 200-atom chain tried (20 to 38 s each): that one's shape is made by hand.
const BRANCHED = branchedAlkane(160, 4);
const SIZES: [string, string][] = [["isobutylbenzene", "CC(C)Cc1ccccc1"], ["peptide, 7 residues", peptide(7)], ["branched alkane", BRANCHED.smiles]];

const ms = (value?: number) => value === undefined ? "–" : value.toFixed(0);
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;
const table = (head: string[], rows: (string | number)[][]) =>
  [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(row => `| ${row.join(" | ")} |`)].join("\n");
/** The last methyl carbon: three added hydrogens, so a grown carbon and a pull have room. */
const lastMethyl = (molecule: MoleculeObject, shape: EditShape) =>
  molecule.atoms.map((_, i) => i).filter(i => molecule.atoms[i]!.element === "C" && shape.hydrogenParents.filter(p => p === i).length === 3).at(-1)!;

const models = new Map<string, { molecule: MoleculeObject; shape: EditShape }>();
async function model(smiles: string) {
  if (!models.has(smiles)) models.set(smiles, await workshopModel(tools, rdkit, smiles, smiles === BRANCHED.smiles ? BRANCHED.coords : undefined));
  return models.get(smiles)!;
}

describe.runIf(RUN)("3D editing try-out measurements", () => {
  it("(a) growCarbon and (b) moveAtom by size", LIMIT, async () => {
    const grow: (string | number)[][] = [];
    const move: (string | number)[][] = [];
    for (const [name, smiles] of SIZES) {
      const { molecule, shape } = await model(smiles);
      const atomId = molecule.atoms[lastMethyl(molecule, shape)]!.id;
      const engine = engineMolecule(molecule, shape.hydrogenParents);
      const growAt = molecule.atoms.filter((atom, i) => atom.element === "C" &&
        shape.hydrogenParents.filter(p => p === i).length === 3 && !editedAtomRefusal(molecule, engine, i)).at(-1)!;
      const heavy = `${name} (${molecule.atoms.length})`;
      const runs: { times: EditTimes; start: number; total: number; status: string }[] = [];
      for (let k = 0; k < 4; k++) {
        const started = performance.now();
        const result = await growCarbon({ molecule, shape, atomId: growAt.id, tools, settle: true });
        const total = performance.now() - started;
        const times = result.status === "grown" ? result.times : {};
        const start = (times.flat ?? 0) + (times.shape ?? 0) + (times.checks ?? 0) + (times.engineOpen ?? 0);
        runs.push({ times, start, total, status: result.status === "grown" ? (result.resting ? "grown" : "still settling") : result.reason });
      }
      runs.forEach((run, k) => {
        if (k > 1) return;
        const t = run.times;
        grow.push([heavy, k ? "later (median of 3)" : "first", ...(k ? [
          ms(median(runs.slice(1).map(r => r.times.flat ?? NaN))), ms(median(runs.slice(1).map(r => r.times.shape ?? NaN))),
          ms(median(runs.slice(1).map(r => r.times.checks ?? NaN))), ms(median(runs.slice(1).map(r => r.times.engineOpen ?? NaN))),
          ms(median(runs.slice(1).map(r => r.start))), ms(median(runs.slice(1).map(r => r.times.settle ?? NaN))),
          ms(median(runs.slice(1).map(r => r.times.settledChecks ?? NaN))), ms(median(runs.slice(1).map(r => r.total)))
        ] : [ms(t.flat), ms(t.shape), ms(t.checks), ms(t.engineOpen), ms(run.start), ms(t.settle), ms(t.settledChecks), ms(run.total)]),
        runs.slice(k ? 1 : 0, k ? 4 : 1).map(r => r.status).join(", ")]);
      });
      const atom = lastMethyl(molecule, shape);
      for (const direction of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) {
        const started = performance.now();
        const result = await moveAtom({ molecule, shape, atomId, release: add(at(shape.drawn, atom), direction, 2), tools });
        const total = performance.now() - started;
        const of = (n: string) => result.candidates.find(c => c.name === n);
        move.push([heavy, direction.join(","), ms(of("turned")?.ms), of("turned")?.refusal ?? "sound", ms(of("pulled")?.ms),
          of("pulled")?.refusal ?? "sound", ms(total), result.status === "moved" ? result.winner : "back"]);
      }
    }
    console.log(`\n(a) growCarbon, ms\n${table(["molecule (heavy atoms)", "call", "flat place", "3D place", "checks", "engine accepts",
      "to accepted start", "settle", "settled checks", "whole call", "result"], grow)}`);
    console.log(`\n(b) moveAtom, 2 Å from the last methyl, ms\n${table(["molecule (heavy atoms)", "direction", "turned", "turned result",
      "pulled", "pulled result", "whole", "winner"], move)}`);
  });

  it("(c) the 0.5 Å rule over 26 directions", LIMIT, async () => {
    const cases: [string, string, number[]][] = [
      ["octane", "CCCCCCCC", [0, 2, 3]], ["2,2,4-trimethylpentane", "CC(C)CC(C)(C)C", [0, 4]],
      ["methylcyclohexane", "CC1CCCCC1", [0, 3]], ["ibuprofen", "CC(C)Cc1ccc(cc1)C(C)C(=O)O", [0, 11]]
    ];
    const directions: Vec3[] = [];
    for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) if (x || y || z) directions.push(unit([x, y, z]));
    const limits = [0.3, 0.5, 0.8, 1.2];
    const rows: (string | number)[][] = [];
    const started = performance.now();
    for (const [name, smiles, atoms] of cases) {
      const { molecule, shape } = await model(smiles);
      for (const atom of atoms) {
        for (const reach of [1.5, 3]) {
          const pulls: { candidates: MoveCandidate[]; start: number }[] = [];
          for (const direction of directions) {
            const result = await moveAtom({ molecule, shape, atomId: molecule.atoms[atom]!.id, release: add(at(shape.drawn, atom), direction, reach), tools });
            pulls.push({ candidates: result.candidates, start: result.startDistance });
          }
          const pulled = pulls.map(p => p.candidates.find(c => c.name === "pulled")!);
          const today = `${(pulled.reduce((s, c) => s + (c.distance ?? reach), 0) / pulls.length).toFixed(2)} / ${pulled.filter(c => (c.distance ?? reach) >= reach - 0.05).length}`;
          const byLimit = limits.map(limit => {
            const winners = pulls.map(p => chooseMove(p.candidates, p.start, limit));
            const away = winners.reduce((s, w) => s + (w?.distance ?? reach), 0) / pulls.length;
            const count = (n: string) => winners.filter(w => w?.name === n).length;
            return `${away.toFixed(2)} / ${winners.filter(w => !w).length} / ${count("turned")} / ${count("pulled")}`;
          });
          rows.push([name, `${molecule.atoms[atom]!.element}${atom + 1}`, reach, today, ...byLimit]);
        }
      }
    }
    console.log(`\n(c) 26 directions per row (${((performance.now() - started) / 1000).toFixed(0)} s). Today's pull: away / back. ` +
      `Each limit: average distance from the release point (Å) / went back / turned won / pulled won\n${table(
        ["molecule", "atom", "reach Å", "today's pull", ...limits.map(l => `limit ${l} Å`)], rows)}`);
  });

  it("(d) closeRing for rings of three to eight", LIMIT, async () => {
    const rows: (string | number)[][] = [];
    for (let size = 3; size <= 8; size++) {
      const { molecule, shape } = await model("C".repeat(size));
      for (const start of size === 6 ? ["as settled", "all-anti"] : ["as settled"]) {
        const from = start === "all-anti" ? stretched(molecule, shape, [0, 1, 2, 3, 4, 5]) : shape;
        const started = performance.now();
        const result = await closeRing({ molecule, shape: from, hydrogens: nearestHydrogens(from, 0, size - 1)!, fromAtomId: molecule.atoms[0]!.id, toAtomId: molecule.atoms[size - 1]!.id, tools });
        const time = performance.now() - started;
        rows.push([size, start, ms(time), result.status === "closed" ? result.tried : "–", result.status === "closed" ? result.sound : "–",
          result.status === "closed" ? result.energy.toFixed(1) : result.reason ?? "joined",
          size === 6 && result.status === "closed" ? ringConformation(result.shape.drawn, [0, 1, 2, 3, 4, 5]) : ""]);
      }
    }
    console.log(`\n(d) closeRing, end to end\n${table(["ring", "start", "ms", "shapes tried", "sound", "UFF energy kJ/mol or reason", "hexane"], rows)}`);
    expect(rows).toHaveLength(7);
  });
});
