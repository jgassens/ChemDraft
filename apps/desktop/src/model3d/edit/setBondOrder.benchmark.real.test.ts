// A trial of bond orders in the model on the real engine module: random clicks on random bonds, each from the shape the
// last one left, with the default time limit. Printed as a Markdown table: what was refused and why, the notes, every
// side in the model that changed, a wedge or hashed bond lost, a new double bond in a ring and how far it is turned, the closest two atoms, whether what
// the preview announced is what the click did, and the time of a whole click. Opt-in, about a minute: EDIT3D_BENCHMARK=1.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { branchedAlkane, realTools, workshopModel } from "./editTestKit";
import { dihedral, dist, ringThrough } from "./geometry";
import { rowsEnded, sides } from "./ledger";
import { nextBondOrder, setBondOrder, type SetBondOrderResult } from "./setBondOrder";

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
    "CC(C)N(C(C)C)C(=O)C(C)(C)C", "CC(C)N(C(C)C)C(=O)c1c(C)cccc1C", "C1CCNCCC1", "C1CCCCCC1", "C=C[C@H](F)CC", "C[C@H]1CC[C@@H](C)CC1"].map(smiles => ({ smiles, seeds: 4, clicks: 14 })),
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

/** The wedges and hashed bonds of `before` that `after` no longer has: at the clicked bond's own ends (itself too), and elsewhere. */
function marksLost(before: MoleculeObject, after: MoleculeObject, bondId: string): { atEnds: number; elsewhere: number } {
  const marked = ({ display }: MoleculeObject["bonds"][number]) => ["wedge", "hashed"].includes(display?.bondStyle ?? "");
  const clicked = before.bonds.find(each => each.id === bondId)!;
  const lost = before.bonds.filter(bond => marked(bond) && !marked(after.bonds.find(each => each.id === bond.id)!));
  const atEnds = lost.filter(bond => [clicked.fromAtomId, clicked.toAtomId].includes(bond.fromAtomId)).length;
  return { atEnds, elsewhere: lost.length - atEnds };
}

/** The size of the ring a clicked bond is in (three to twelve) and the torsion in degrees across it of its ring neighbors, measured here. */
function ringTwist(molecule: MoleculeObject, shape: EditShape, bondId: string): { size: number; degrees: number } | undefined {
  const bond = molecule.bonds.find(each => each.id === bondId)!;
  const [a, b] = [bond.fromAtomId, bond.toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
  const ring = ringThrough(engineMolecule(molecule, shape.hydrogenParents).graph, a, b);
  if (ring.length < 3 || ring.length > 12) return undefined;
  return { size: ring.length, degrees: ring.length < 4 ? 0 : Math.abs(dihedral(whole(shape), ring.at(-2)!, a, b, ring[1]!)) * 180 / Math.PI };
}

/** The distance of the two closest atoms of a shape: a start or kept shape with two on one point has none. */
function closestPair(shape: EditShape): number {
  const all = whole(shape);
  let least = Infinity;
  for (let i = 0; i < all.length / 3; i++) for (let j = i + 1; j < all.length / 3; j++) least = Math.min(least, dist(all, i, j));
  return least;
}

/** What the preview announced against what the click did, in order, side and refusal; undefined when they agree. */
function disagreement(asked: ReturnType<typeof nextBondOrder>, result: SetBondOrderResult): string | undefined {
  if (asked.status === "refused") {
    return result.status === "refused" && result.reason === asked.reason ? undefined
      : `the preview refused (${asked.reason}), the click ${result.status === "set" ? `set ${result.order}` : `refused (${result.reason})`}`;
  }
  if (result.status === "refused") return `the preview said ${asked.order}, the click refused (${result.reason})`;
  return asked.order === result.order && asked.side === result.side ? undefined
    : `the preview said ${asked.order} ${asked.side ?? "(no side)"}, the click set ${result.order} ${result.side ?? "(no side)"}`;
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;
const counted = (texts: string[]) => [...new Set(texts)].map(text => `${texts.filter(each => each === text).length} ${text}`).join("; ") || "–";
const table = (head: string[], rows: (string | number)[][]) =>
  [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(row => `| ${row.join(" | ")} |`)].join("\n");

describe.runIf(RUN)("bond orders, a trial", () => {
  it("random clicks on random bonds", LIMIT, async () => {
    const rows: (string | number)[][] = [];
    // A mark elsewhere goes only with a note, when the model shows the other side: listed, not a failure.
    const wrong: string[] = [], removed: string[] = [];
    for (const { smiles, name = smiles, seeds, clicks, coords } of CASES) {
      const opening = await workshopModel(tools, rdkit, smiles, coords);
      const taken: string[] = [], chemistry: string[] = [], others: string[] = [], notes: string[] = [], changed: string[] = [], unread: string[] = [];
      const times: number[] = [], ringTwists: number[] = [], turned: string[] = [], disagreements: string[] = [];
      let closest = Infinity, atEnds = 0, elsewhere = 0;
      for (let seed = 1; seed <= seeds; seed++) {
        const next = random(seed);
        let { molecule, shape } = opening;
        for (let click = 1; click <= clicks; click++) {
          const bondId = molecule.bonds[Math.floor(next() * molecule.bonds.length)]!.id;
          const at = `${name}, seed ${seed}, click ${click}, ${bondId}`;
          const asked = nextBondOrder(molecule, shape, bondId);
          const started = performance.now();
          const result = await setBondOrder({ molecule, shape, bondId, tools, settle: true });
          times.push(performance.now() - started);
          const different = disagreement(asked, result);
          if (different) { disagreements.push(different); wrong.push(`${at}: ${different}`); }
          if (result.status === "refused") {
            const reason = result.reason.replace(/\b[A-Z][a-z]?\d+\b/g, "an atom");
            (CHEMISTRY.test(reason) ? chemistry : others).push(reason);
            if (!CHEMISTRY.test(reason)) wrong.push(`${at}: ${result.reason}`);
            continue;
          }
          taken.push(result.side ? `${result.order} (${result.side}${result.mirrored ? ", mirrored" : ""})` : result.order);
          if (result.note) notes.push(result.note);
          const kept = result.settled!;
          // Two atoms on one point, in the start or in the kept shape, and a new ring double bond left between cis and trans.
          const apart = Math.min(closestPair(result.shape), closestPair(kept));
          closest = Math.min(closest, apart);
          if (apart < 0.1) wrong.push(`${at}: two atoms on one point (${apart.toFixed(3)} Å)`);
          const ring = result.order === "double" && molecule.bonds.find(each => each.id === bondId)!.order !== "double" ? ringTwist(result.molecule, kept, bondId) : undefined;
          if (ring) {
            ringTwists.push(ring.degrees);
            if (ring.degrees > 30 && ring.degrees < 150) {
              turned.push(`${ring.size}-ring ${ring.degrees.toFixed(0)}°${result.note ? ` (${result.note})` : ""}`);
              if (!result.note) wrong.push(`${at}: a new double bond in a ring of ${ring.size} kept at ${ring.degrees.toFixed(0)} degrees with no note`);
            }
          }
          const { read, unread: opened } = sidesChanged(molecule, shape, result.molecule, kept, result.gone, bondId);
          for (const [row, side] of read) { changed.push(row); wrong.push(`${at}: ${row} was ${side}`); }
          unread.push(...opened.map(([row]) => row.split(" ")[0]!));
          const lost = marksLost(molecule, result.molecule, bondId);
          atEnds += lost.atEnds;
          elsewhere += lost.elsewhere;
          if (lost.elsewhere) (result.markDropped ? removed : wrong).push(`${at}: ${lost.elsewhere} marks lost elsewhere${result.markDropped ? ", the model showing otherwise" : " without a note"}`);
          ({ molecule } = result);
          shape = kept;
        }
      }
      rows.push([name, seeds * clicks, counted(taken), counted(chemistry), counted(others), counted(notes), changed.length, atEnds, elsewhere, counted(unread),
        `${ringTwists.length}: ${counted(turned)}${ringTwists.length ? `, most ${Math.max(...ringTwists).toFixed(0)}°` : ""}`, disagreements.length,
        closest.toFixed(2), median(times).toFixed(0), Math.max(...times).toFixed(0)]);
    }
    console.log(`\nBond orders, random clicks\n${table(["molecule", "clicks", "taken", "refused as chemistry", "refused for anything else", "notes",
      "sides that changed", "marks lost at the bond's ends", "marks lost elsewhere", "sides unreadable before, readable after", "new ring double bonds: between 30° and 150°", "preview and click differ",
      "closest atoms Å", "median ms", "slowest ms"], rows)}${removed.length ? `\n${removed.join("\n")}` : ""}${wrong.length ? `\n${wrong.join("\n")}` : ""}`);
    expect(wrong).toEqual([]);
  });
});
