// A trial of the 3D edits on zinc complexes, on the real engine module: random clicks on atoms and bonds and random
// drags of atoms, each from the shape the last one left, with the default time limit. Printed as a Markdown table: what
// was refused and why, the notes, every zinc and every side in the model that changed (both must be none), and the
// time. Opt-in, about a minute: EDIT3D_BENCHMARK=1.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { twoZincCore, zincChlorideWithPyridines } from "../zincTestKit";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { realTools } from "./editTestKit";
import { add, at, unit, type Vec3 } from "./geometry";
import { growCarbon } from "./growCarbon";
import { rowsEnded, sides } from "./ledger";
import { moveAtom } from "./moveAtom";
import { nextBondOrder, setBondOrder } from "./setBondOrder";
import { zincAtomRefusal } from "./zincEdit";
import { readZinc, zincImine, zincModel, zincWithWedge } from "./zincEditKit";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const RUN = process.env.EDIT3D_BENCHMARK === "1";
const LIMIT = { timeout: 600_000 };
const SEEDS = 4, EDITS = 25;

let tools: EditTools;
beforeAll(async () => {
  if (!RUN) return;
  installNodeRdkitModuleLoader();
  ({ tools } = await realTools());
}, 60_000);
afterAll(() => { if (RUN) resetRdkitForTesting(); });

const CASES: [string, () => MoleculeObject][] = [
  ["two zincs sharing a phenolate", twoZincCore], ["phenolate imine chelate with a propyl chain", zincImine],
  ["zinc chloride with two pyridines", zincChlorideWithPyridines], ["amine arm with a wedge", zincWithWedge]
];
/** What chemistry says, the rules of the zinc among it; any other refusal is one the rule forbids. */
const CHEMISTRY = /already has all its bonds|only one free place|the ring is too small|chain of double bonds|has a charge|is the zinc|holds the zinc|bond to the zinc|a dative bond|typed label|carries a wedge/;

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

type Model = { molecule: MoleculeObject; shape: EditShape };
/** Every row of the ledger that had a side, that the edit does not end, and that reads otherwise after it. */
function sidesChanged(before: Model, after: Model, gone: readonly number[], replaced?: number, bondId?: string): string[] {
  const n = before.molecule.atoms.length, m = after.molecule.atoms.length;
  const graph = engineMolecule(before.molecule, before.shape.hydrogenParents).graph, next = engineMolecule(after.molecule, after.shape.hydrogenParents).graph;
  const kept = before.shape.hydrogenParents.flatMap((_, h) => gone.includes(h) ? [] : [h]);
  let shape = whole(after.shape), read = next, number = (i: number) => i < n ? i : n + (kept[i - n] ?? before.shape.hydrogenParents.length + i - n - kept.length);
  if (replaced !== undefined) {
    // A new carbon stands in the place of the hydrogen it took, in the old graph.
    const full = shape;
    shape = Float64Array.from([...full.slice(0, 3 * n), ...before.shape.hydrogenParents.flatMap((_, h) => h === replaced ? at(full, n) : at(full, m + kept.indexOf(h)))]);
    read = graph;
    number = i => i;
  }
  const now = sides(read, shape, number);
  const bond = before.molecule.bonds.find(each => each.id === bondId);
  const ends = bond ? [bond.fromAtomId, bond.toAtomId].map(id => before.molecule.atoms.findIndex(atom => atom.id === id)) as [number, number] : undefined;
  const ended = ends ? rowsEnded(graph, next, ...ends, gone.map(h => n + h)) : new Set<string>();
  return [...sides(graph, whole(before.shape))].filter(([row, side]) => side !== "unreadable" && !ended.has(row) && now.get(row) !== side).map(([row]) => row);
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;
const counted = (texts: string[]) => [...new Set(texts)].map(text => `${texts.filter(each => each === text).length} ${text}`).join("; ") || "–";
const table = (head: string[], rows: (string | number)[][]) =>
  [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(row => `| ${row.join(" | ")} |`)].join("\n");

describe.runIf(RUN)("edits on zinc complexes, a trial", () => {
  it("random clicks and drags", LIMIT, async () => {
    const rows: (string | number)[][] = [];
    const wrong: string[] = [], details: string[] = [];
    for (const [name, drawing] of CASES) {
      const opening = await zincModel(tools, drawing());
      const taken: string[] = [], chemistry: string[] = [], others: string[] = [], notes: string[] = [], back: string[] = [];
      const zincs: string[] = [], changed: string[] = [], unsaid: string[] = [], times: number[] = [];
      let closest = Infinity;
      for (let seed = 1; seed <= SEEDS; seed++) {
        const next = random(seed);
        const pick = (count: number) => Math.floor(next() * count);
        let now: Model = opening;
        for (let edit = 1; edit <= EDITS; edit++) {
          const { molecule, shape } = now;
          const kind = ["grow", "order", "move"][pick(3)]!;
          const [atom, bond] = [molecule.atoms[pick(molecule.atoms.length)]!, molecule.bonds[pick(molecule.bonds.length)]!];
          const where = `${name}, seed ${seed}, edit ${edit}, ${kind} ${kind === "order" ? bond.id : `${atom.element}${molecule.atoms.indexOf(atom) + 1}`}`;
          const started = performance.now();
          let after: Model | undefined, gone: readonly number[] = [], replaced: number | undefined;
          let refusal: string | undefined, said: string | undefined;
          if (kind === "grow") {
            const places = shape.hydrogenParents.flatMap((parent, h) => molecule.atoms[parent] === atom ? [h] : []);
            const place = places.length ? places[pick(places.length)] : undefined;
            const result = await growCarbon({ molecule, shape, atomId: atom.id, ...(place === undefined ? {} : { place }), tools, settle: true });
            said = zincAtomRefusal(molecule, atom.id);
            if (result.status === "refused") refusal = result.reason;
            else {
              after = { molecule: result.molecule, shape: result.settled! };
              gone = [place!];
              replaced = place;
              if (result.note) { notes.push(`grow ${result.note}`); details.push(`${where}: ${result.note}`); }
            }
          } else if (kind === "order") {
            const asked = nextBondOrder(molecule, shape, bond.id);
            const result = await setBondOrder({ molecule, shape, bondId: bond.id, tools, settle: true });
            said = asked.status === "refused" ? asked.reason : undefined;
            if (result.status === "refused") refusal = result.reason;
            else {
              after = { molecule: result.molecule, shape: result.settled! };
              gone = result.gone;
              if (asked.status !== "next" || asked.order !== result.order || asked.side !== result.side) unsaid.push(`${asked.status === "next" ? `${asked.order} ${asked.side}` : asked.reason}, not ${result.order} ${result.side}`);
              if (result.note) { notes.push(`order ${result.note}`); details.push(`${where}: ${result.note}`); }
            }
          } else {
            const direction = unit([next() - 0.5, next() - 0.5, next() - 0.5] as Vec3);
            const result = await moveAtom({ molecule, shape, atomId: atom.id, release: add(at(shape.drawn, molecule.atoms.indexOf(atom)), direction, 1 + 2 * next()), tools });
            if (result.status === "moved") after = { molecule, shape: result.shape };
            else {
              back.push(atom.labelLiteral ? "a typed label" : zincAtomRefusal(molecule, atom.id) ? "the zinc or a partner" : "another atom");
              if (!atom.labelLiteral) details.push(`${where}: ${result.reason}`);
            }
          }
          times.push(performance.now() - started);
          if (refusal !== undefined) {
            const reason = refusal.replace(/\b[A-Z][a-z]?\d+\b/g, "an atom");
            (CHEMISTRY.test(reason) ? chemistry : others).push(reason);
            if (!CHEMISTRY.test(reason)) wrong.push(`${where}: ${refusal}`);
            if (/zinc/.test(refusal) && said !== refusal) unsaid.push(refusal);
          }
          if (!after) continue;
          taken.push(kind);
          const [was, is] = [readZinc(molecule, shape), readZinc(after.molecule, after.shape)];
          for (const [k, reading] of is.entries()) {
            closest = Math.min(closest, reading.closest);
            if (String(reading.near) !== String(was[k]!.partners) || String(reading.hands) !== String(was[k]!.hands)) {
              zincs.push(where);
              wrong.push(`${where}: the zinc was ${JSON.stringify(was[k])}, is ${JSON.stringify(reading)}`);
            }
          }
          for (const row of sidesChanged(now, after, gone, replaced, kind === "order" ? bond.id : undefined)) { changed.push(row); wrong.push(`${where}: ${row}`); }
          now = after;
        }
      }
      wrong.push(...unsaid.map(each => `${name}: said otherwise beforehand: ${each}`));
      rows.push([name, SEEDS * EDITS, counted(taken), counted(chemistry), counted(others), counted(notes), counted(back), zincs.length, changed.length,
        unsaid.length, closest.toFixed(2), median(times).toFixed(0), Math.max(...times).toFixed(0)]);
    }
    console.log(`\nEdits on zinc complexes, random clicks and drags\n${table(["molecule", "edits", "taken", "refused as chemistry", "refused for anything else",
      "notes", "drags that went back", "zincs changed", "sides changed", "said otherwise beforehand", "closest unbound atom Å", "median ms", "slowest ms"], rows)}\n${[...wrong, "", ...details].join("\n")}`);
    expect(wrong).toEqual([]);
  });
});
