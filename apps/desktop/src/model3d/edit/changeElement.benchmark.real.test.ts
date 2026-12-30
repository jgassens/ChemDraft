// A trial of element keys in the model on the real engine module: random keys on random atoms and on their hydrogens, each
// from the shape the last one left, with the default time limit. Printed as a Markdown table: what each key did, every
// refusal with its count (all must be chemistry), the notes, every side elsewhere that changed (none may), whether the plan
// is what happened, bonds off their length, the closest two atoms that are not bonded, and the time to the first picture
// and to the end. Opt-in, some two minutes: EDIT3D_BENCHMARK=1.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeElement, elementPlan } from "./changeElement";
import { drawingStereo } from "./drawingStereo";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { branchedAlkane, realTools, workshopModel } from "./editTestKit";
import { bondLength, dist } from "./geometry";
import { defaultGrowPlace, growCarbon } from "./growCarbon";
import { rowsEndedAt, sides } from "./ledger";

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

const KEYS = ["C", "N", "O", "F", "Cl", "Br", "S", "P", "I"];
/** 72 carbons in a row and a methyl on every fourth: 90 heavy atoms, 272 in all. */
const LARGE = branchedAlkane(72, 4);
/** The molecules of the bond orders' trial, and three more. */
const CASES: { smiles: string; name?: string; seeds: number; keys: number; coords?: () => Float64Array }[] = [
  ...["CCc1cccc(c1)C(=O)CN(C(C)(C)C)CC(C)C", "CCCCCC", "CC(C)Cc1ccc(cc1)C(C)C(=O)O", "C1CCCCC1", "c1ccc2ccccc2c1", "Cc1ccccc1",
    "CC(C)N(C(C)C)C(=O)C(C)(C)C", "CC(C)N(C(C)C)C(=O)c1c(C)cccc1C", "C1CCNCCC1", "C1CCCCCC1", "C=C[C@H](F)CC", "C[C@H]1CC[C@@H](C)CC1"].map(smiles => ({ smiles, seeds: 4, keys: 14 })),
  // Double bonds in a chain, with a side and without.
  ...["C/C=C/CCO", "CC(C)=CC", "C/C=C\\C=O"].map(smiles => ({ smiles, seeds: 4, keys: 14 })),
  { ...LARGE, name: "branched alkane, 272 atoms", seeds: 1, keys: 20 }
];

/** What chemistry says, by name; any other refusal is one the rule forbids. */
const CHEMISTRY = [
  /^[A-Z][a-z]? can't hold (one|two|three|four|five|six|seven) bonds?( with a charge of [+−]\d)? \(an atom\)$/, /^[A-Z][a-z]? can't hold a (double|triple) bond \(an atom\)$/,
  /^an atom already has all its bonds$/, /^an atom carries a wedge or hashed bond$/, /^the edit would (end|create) a protected axis$/, /chain of double bonds/, /no Kekulé structure$/,
  /^the bonds of an atom would not fit any more$/
];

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
const graphOf = ({ molecule, shape }: Model) => engineMolecule(molecule, shape.hydrogenParents).graph;

/** The hydrogens of `before` that stay, by their index. */
const kept = ({ shape }: Model, gone: readonly number[]) => shape.hydrogenParents.flatMap((_, h) => gone.includes(h) ? [] : [h]);

/** How the ledger reads after a key: a new atom counts as the hydrogen whose place it took, `place`. */
function readAfter(before: Model, after: Model, gone: readonly number[], place?: number) {
  const n = before.molecule.atoms.length, stay = kept(before, gone);
  if (place !== undefined) {
    const { drawn, hydrogens } = after.shape, old = before.shape.hydrogenParents;
    const spots = old.flatMap((_, h) => h === place ? [...drawn.slice(3 * n)] : [...hydrogens.slice(3 * stay.indexOf(h), 3 * stay.indexOf(h) + 3)]);
    return sides(graphOf(before), Float64Array.from([...drawn.slice(0, 3 * n), ...spots]));
  }
  return sides(graphOf(after), whole(after.shape), i => i < n ? i : n + (stay[i - n] ?? before.shape.hydrogenParents.length + i - n - stay.length), graphOf(before).elements);
}

/** The rows of the ledger before the key that read otherwise after it. */
function sidesChanged(before: Model, now: ReturnType<typeof sides>, ended: ReadonlySet<string>): string[] {
  return [...sides(graphOf(before), whole(before.shape))].filter(([row, side]) => !ended.has(row) && side !== "unreadable" && now.get(row) !== side)
    .map(([row, side]) => `${row} was ${side}, is ${now.get(row)}`);
}

/** Bonds more than a quarter of an Angstrom off their normal length, and the closest two atoms no bond joins. */
function measured(now: Model): { off: string[]; closest: number } {
  const graph = graphOf(now), full = whole(now.shape);
  const off = graph.bonds.flatMap(({ a, b, order }) => {
    const [normal, length] = [bondLength(graph.elements[a]!, graph.elements[b]!, order), dist(full, a, b)];
    return normal !== undefined && Math.abs(length - normal) <= 0.25 ? [] : [`${graph.elements[a]}${a + 1}-${graph.elements[b]}${b + 1} ${order} ${length.toFixed(2)}`];
  });
  let closest = Infinity;
  for (let i = 0; i < graph.elements.length; i++) for (let j = i + 1; j < graph.elements.length; j++) if (!graph.neighbors[i]!.includes(j)) closest = Math.min(closest, dist(full, i, j));
  return { off, closest };
}

const at = (values: number[], share: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))] ?? NaN;
const counted = (texts: string[]) => [...new Set(texts)].map(text => `${texts.filter(each => each === text).length} ${text}`).join("; ") || "–";
const table = (head: string[], rows: (string | number)[][]) =>
  [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(row => `| ${row.join(" | ")} |`)].join("\n");

describe.runIf(RUN)("element keys, a trial", () => {
  it("random keys on random atoms", LIMIT, async () => {
    const rows: (string | number)[][] = [], wrong: string[] = [], refusals: string[] = [], offs: string[] = [], marksOut: string[] = [];
    const [allFirst, allEnd]: [number[], number[]] = [[], []];
    for (const { smiles, name = smiles, seeds, keys, coords } of CASES) {
      const opening = await workshopModel(tools, rdkit, smiles, coords);
      const did: string[] = [], refused: string[] = [], ends: string[] = [], first: number[] = [], end: number[] = [];
      let closest = Infinity, off = 0, sidesTurned = 0, different = 0;
      for (let seed = 1; seed <= seeds; seed++) {
        const next = random(seed);
        let now: Model = opening;
        for (let press = 1; press <= keys; press++) {
          const { molecule, shape } = now;
          const element = KEYS[Math.floor(next() * KEYS.length)]!;
          // One key in four is pressed on a hydrogen.
          const onHydrogen = next() < 0.25 && shape.hydrogenParents.length > 0;
          const h = Math.floor(next() * shape.hydrogenParents.length);
          const index = onHydrogen ? shape.hydrogenParents[h]! : Math.floor(next() * molecule.atoms.length);
          const atomId = molecule.atoms[index]!.id;
          const where = `${name}, seed ${seed}, key ${press}, ${element} on ${molecule.atoms[index]!.element}${index + 1}${onHydrogen ? "'s hydrogen" : ""}`;
          const plan = elementPlan(molecule, shape, atomId, element, onHydrogen);
          const started = performance.now();
          let shown = NaN;
          const input = { molecule, shape, atomId, element, tools, settle: true, onStart: () => { shown = performance.now() - started; } };
          const place = onHydrogen ? h : defaultGrowPlace(molecule, shape, atomId);
          // What the plan refuses the edit must refuse too.
          const result = onHydrogen || plan.status === "adds" ? await growCarbon({ ...input, place }) : await changeElement(input);
          const took = performance.now() - started;
          if (result.status === "refused") {
            const reason = (plan.status === "refused" ? plan.reason : result.reason).replace(/\b[A-Z][a-z]?\d+\b/g, "an atom");
            // On a hydrogen the edit may have found another of the atom's reasons first.
            const agrees = plan.status === "same" || (plan.status === "refused" && (onHydrogen || plan.reason === result.reason));
            if (!agrees) { different++; wrong.push(`${where}: the plan ${JSON.stringify(plan)}, the result ${result.reason}`); }
            if (plan.status === "same") did.push("same");
            else {
              did.push("refused");
              refused.push(reason);
              if (!CHEMISTRY.some(each => each.test(reason))) wrong.push(`${where}: ${result.reason}`);
            }
            continue;
          }
          did.push(result.status === "grown" ? "added" : "changed");
          if (plan.status !== (result.status === "grown" ? "adds" : "changes")) { different++; wrong.push(`${where}: the plan ${JSON.stringify(plan)}, the result ${result.status}`); }
          first.push(shown);
          end.push(took);
          ends.push(`${result.note === "engine" ? "start or last right shape kept" : result.resting ? "at rest" : "clock"}${result.note ? ` (${result.note})` : ""}`);
          const after: Model = { molecule: result.molecule, shape: result.settled! };
          const n = molecule.atoms.length;
          const gone = result.status === "grown" ? [place!] : result.gone;
          const ended = result.status === "grown" ? new Set<string>() : rowsEndedAt(graphOf(now), graphOf(after), index, n);
          for (const row of sidesChanged(now, readAfter(now, after, gone, result.status === "grown" ? place : undefined), ended)) { sidesTurned++; wrong.push(`${where}: ${row}`); }
          const problem = drawingStereo(rdkit, after.molecule).check(after.shape.drawn);
          if (problem) wrong.push(`${where}: ${problem}`);
          if (result.status === "changed" && result.declared.changedElement!.marksGone.length) marksOut.push(where);
          const { off: far, closest: near } = measured(after);
          off += far.length;
          offs.push(...far.map(bond => `${where}: ${bond}`));
          closest = Math.min(closest, near);
          if (near < 0.8) wrong.push(`${where}: two atoms ${near.toFixed(2)} Å apart`);
          now = after;
        }
      }
      refusals.push(...refused);
      allFirst.push(...first);
      allEnd.push(...end);
      rows.push([name, seeds * keys, ...["changed", "added", "same", "refused"].map(what => did.filter(each => each === what).length), sidesTurned, different, counted(ends),
        off, closest.toFixed(2), at(first, 0.5).toFixed(0), at(first, 1).toFixed(0), at(end, 0.5).toFixed(0), at(end, 1).toFixed(0)]);
    }
    console.log(`\nElement keys, random\n${table(["molecule", "keys", "changed", "added", "same", "refused", "sides changed elsewhere", "plan and result differ", "ended", "bonds > 0.25 Å off",
      "closest not bonded Å", "first picture, median ms", "slowest", "end, median ms", "slowest"], rows)}\nrefused: ${counted(refusals)}\nmarks taken out: ${marksOut.length}\nall: first picture median ${
      at(allFirst, 0.5).toFixed(0)}, 95% ${at(allFirst, 0.95).toFixed(0)}; end median ${at(allEnd, 0.5).toFixed(0)}, 95% ${at(allEnd, 0.95).toFixed(0)}${
      offs.length ? `\noff:\n${offs.join("\n")}` : ""}${wrong.length ? `\nwrong:\n${wrong.join("\n")}` : ""}`);
    expect(wrong).toEqual([]);
  });
});
