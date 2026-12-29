// A trial of bond orders in the model on the real engine module: random clicks on random bonds, each from the shape the
// last one left, with the default time limit. Printed as a Markdown table: what was refused and why, the notes, every
// side in the model that changed, and the time of a whole click. Opt-in, about a minute: EDIT3D_BENCHMARK=1.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { branchedAlkane, realTools, workshopModel } from "./editTestKit";
import { rowsEnded, sides } from "./ledger";
import { setBondOrder } from "./setBondOrder";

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

/** 72 carbons in a row and a methyl on every fourth: 90 heavy atoms, 272 in all. */
const LARGE = branchedAlkane(72, 4);
const CASES: { smiles: string; name?: string; seeds: number; clicks: number; coords?: () => Float64Array }[] = [
  ...["CCc1cccc(c1)C(=O)CN(C(C)(C)C)CC(C)C", "CCCCCC", "CC(C)Cc1ccc(cc1)C(C)C(=O)O", "C1CCCCC1", "c1ccc2ccccc2c1", "Cc1ccccc1",
    "CC(C)N(C(C)C)C(=O)C(C)(C)C", "CC(C)N(C(C)C)C(=O)c1c(C)cccc1C"].map(smiles => ({ smiles, seeds: 4, clicks: 14 })),
  { ...LARGE, name: "branched alkane, 272 atoms", seeds: 1, clicks: 20 }
];

/** What chemistry says; any other refusal is one the rule forbids. */
const CHEMISTRY = /already has all its bonds|only one free place|the ring is too small|chain of double bonds|in a ring the drawing can't be turned|the ring is bent/;

/** Repeatable numbers from 0 to 1 (mulberry32). */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every row of the ledger that the change does not end and that reads otherwise after it; `unread`: it had no side before. */
function sidesChanged(before: MoleculeObject, shape: EditShape, after: MoleculeObject, settled: EditShape, gone: readonly number[], bondId: string) {
  const n = before.atoms.length;
  const graph = engineMolecule(before, shape.hydrogenParents).graph, next = engineMolecule(after, settled.hydrogenParents).graph;
  const kept = shape.hydrogenParents.flatMap((_, h) => gone.includes(h) ? [] : [h]);
  const now = sides(next, whole(settled), i => i < n ? i : n + (kept[i - n] ?? shape.hydrogenParents.length + i - n - kept.length));
  const bond = before.bonds.find(each => each.id === bondId)!;
  const [a, b] = [bond.fromAtomId, bond.toAtomId].map(id => before.atoms.findIndex(atom => atom.id === id)) as [number, number];
  const ended = rowsEnded(graph, next, a, b, gone.map(h => n + h));
  const changed = [...sides(graph, whole(shape))].filter(([row, side]) => !ended.has(row) && now.get(row) !== side);
  return { read: changed.filter(([, side]) => side !== "unreadable"), unread: changed.filter(([, side]) => side === "unreadable") };
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;
const counted = (texts: string[]) => [...new Set(texts)].map(text => `${texts.filter(each => each === text).length} ${text}`).join("; ") || "–";
const table = (head: string[], rows: (string | number)[][]) =>
  [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(row => `| ${row.join(" | ")} |`)].join("\n");

describe.runIf(RUN)("bond orders, a trial", () => {
  it("random clicks on random bonds", LIMIT, async () => {
    const rows: (string | number)[][] = [];
    const wrong: string[] = [];
    for (const { smiles, name = smiles, seeds, clicks, coords } of CASES) {
      const opening = await workshopModel(tools, rdkit, smiles, coords);
      const taken: string[] = [], chemistry: string[] = [], others: string[] = [], notes: string[] = [], changed: string[] = [], unread: string[] = [];
      const times: number[] = [];
      for (let seed = 1; seed <= seeds; seed++) {
        const next = random(seed);
        let { molecule, shape } = opening;
        for (let click = 1; click <= clicks; click++) {
          const bondId = molecule.bonds[Math.floor(next() * molecule.bonds.length)]!.id;
          const at = `${name}, seed ${seed}, click ${click}, ${bondId}`;
          const started = performance.now();
          const result = await setBondOrder({ molecule, shape, bondId, tools, settle: true });
          times.push(performance.now() - started);
          if (result.status === "refused") {
            const reason = result.reason.replace(/\b[A-Z][a-z]?\d+\b/g, "an atom");
            (CHEMISTRY.test(reason) ? chemistry : others).push(reason);
            if (!CHEMISTRY.test(reason)) wrong.push(`${at}: ${result.reason}`);
            continue;
          }
          taken.push(result.side ? `${result.order} (${result.side}${result.mirrored ? ", mirrored" : ""})` : result.order);
          if (result.note) notes.push(result.note);
          const kept = result.settled!;
          const { read, unread: opened } = sidesChanged(molecule, shape, result.molecule, kept, result.gone, bondId);
          for (const [row, side] of read) { changed.push(row); wrong.push(`${at}: ${row} was ${side}`); }
          unread.push(...opened.map(([row]) => row.split(" ")[0]!));
          ({ molecule } = result);
          shape = kept;
        }
      }
      rows.push([name, seeds * clicks, counted(taken), counted(chemistry), counted(others), counted(notes), changed.length, counted(unread),
        median(times).toFixed(0), Math.max(...times).toFixed(0)]);
    }
    console.log(`\nBond orders, random clicks\n${table(["molecule", "clicks", "taken", "refused as chemistry", "refused for anything else", "notes",
      "sides that changed", "sides unreadable before, readable after", "median ms", "slowest ms"], rows)}${wrong.length ? `\n${wrong.join("\n")}` : ""}`);
    expect(wrong).toEqual([]);
  });
});
