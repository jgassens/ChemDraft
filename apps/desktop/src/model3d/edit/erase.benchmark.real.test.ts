// Opt-in random trial: erase, add, change, move and join, 60 steps on each bond-order benchmark molecule.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeElement, elementPlan } from "./changeElement";
import { closeRing, nearestHydrogens, ringPartnerRefusal } from "./closeRing";
import type { DeclaredChange } from "./declaredChange";
import { drawingStereo } from "./drawingStereo";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { branchedAlkane, realTools, workshopModel } from "./editTestKit";
import { erase, erasePlan, type EraseTarget } from "./erase";
import { add, at, dist } from "./geometry";
import { defaultGrowPlace, growCarbon, type GrowNote } from "./growCarbon";
import { sides } from "./ledger";
import { moveAtom } from "./moveAtom";
import { graphPieces, movePiece, pieceTouches, piecesOf } from "./pieces";
import { setBondOrder } from "./setBondOrder";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));
const RUN = process.env.EDIT3D_BENCHMARK === "1";
const LIMIT = { timeout: 1_200_000 };
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  if (!RUN) return;
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => { if (RUN) resetRdkitForTesting(); });

const LARGE = branchedAlkane(72, 4);
const CASES: { smiles: string; name?: string; coords?: () => Float64Array }[] = [
  ...["CCc1cccc(c1)C(=O)CN(C(C)(C)C)CC(C)C", "CCCCCC", "CC(C)Cc1ccc(cc1)C(C)C(=O)O", "C1CCCCC1", "c1ccc2ccccc2c1", "Cc1ccccc1",
    "CC(C)N(C(C)C)C(=O)C(C)(C)C", "CC(C)N(C(C)C)C(=O)c1c(C)cccc1C", "C1CCNCCC1", "C1CCCCCC1", "C=C[C@H](F)CC", "C[C@H]1CC[C@@H](C)CC1"].map(smiles => ({ smiles })),
  { ...LARGE, name: "branched alkane, 272 atoms" }
];
type Model = { molecule: MoleculeObject; shape: EditShape };
type Done = Model & { gone: readonly number[]; declared: DeclaredChange; resting: boolean; settleOn: boolean; note?: GrowNote; first: number };
const plain = { addedCarbons: [], addedBonds: [] } as DeclaredChange;

function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const choose = <T>(values: readonly T[], next: () => number) => values[Math.floor(next() * values.length)]!;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;
const counted = (texts: string[]) => [...new Set(texts)].map(text => `${texts.filter(each => each === text).length} ${text}`).join("; ") || "–";
const table = (head: string[], rows: (string | number)[][]) =>
  [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(row => `| ${row.join(" | ")} |`)].join("\n");

function closestNonbonded({ molecule, shape }: Model): number {
  const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
  const full = whole(shape);
  let least = Infinity;
  for (let i = 0; i < graph.elements.length; i++) for (let j = i + 1; j < graph.elements.length; j++) {
    if (!graph.neighbors[i]!.includes(j)) least = Math.min(least, dist(full, i, j));
  }
  return least;
}

function otherPiecesMoved(before: Model, after: Model, touched: ReadonlySet<string>, gone: readonly number[]): number {
  const pieces = piecesOf(before.molecule);
  const untouched = new Set(pieces.filter(piece => [...piece].every(id => !touched.has(id))).flatMap(piece => [...piece]));
  let moved = 0;
  for (const [i, atom] of before.molecule.atoms.entries()) if (untouched.has(atom.id)) {
    const now = after.molecule.atoms.findIndex(candidate => candidate.id === atom.id);
    if (now < 0 || after.shape.drawn.slice(3 * now, 3 * now + 3).some((value, k) => value !== before.shape.drawn[3 * i + k])) moved++;
  }
  for (let h = 0; h < before.shape.hydrogenParents.length; h++) {
    const id = before.molecule.atoms[before.shape.hydrogenParents[h]!]!.id;
    if (!untouched.has(id) || gone.includes(h)) continue;
    const now = h - gone.filter(old => old < h).length;
    if (after.shape.hydrogens.slice(3 * now, 3 * now + 3).some((value, k) => value !== before.shape.hydrogens[3 * h + k])) moved++;
  }
  return moved;
}

/** Ledger rows away from the atoms named by the edit that turned, compared in the opening numbering. */
function sidesChanged(before: Model, after: Model, touchedIds: ReadonlySet<string>, gone: readonly number[]): string[] {
  const old = engineMolecule(before.molecule, before.shape.hydrogenParents);
  const next = engineMolecule(after.molecule, after.shape.hydrogenParents);
  const oldDrawn = after.molecule.atoms.map(atom => before.molecule.atoms.findIndex(oldAtom => oldAtom.id === atom.id));
  const kept = before.shape.hydrogenParents.flatMap((_, h) => gone.includes(h) ? [] : [h]);
  const number = (i: number) => i < oldDrawn.length ? oldDrawn[i]! : before.molecule.atoms.length + (kept[i - oldDrawn.length] ?? before.shape.hydrogenParents.length + i - oldDrawn.length - kept.length);
  const was = sides(old.graph, whole(before.shape));
  const now = sides(next.graph, whole(after.shape), number, old.graph.elements);
  const names = new Set(before.molecule.atoms.flatMap((atom, i) => touchedIds.has(atom.id) ? [`${atom.element}${i + 1}`] : []));
  // A row the new graph has no more ended (a ring nitrogen whose ring opened elsewhere): only a side still there can turn.
  return [...was].flatMap(([row, side]) => !(row.match(/[A-Z][a-z]?\d+/g) ?? []).some(name => names.has(name)) && now.has(row) && now.get(row) !== side
    ? [`${row}: ${side} to ${now.get(row)}`] : []);
}

/** Marks gone from bonds the edit kept, and not declared: the mark of an erased bond went with it. */
function marksLostElsewhere(before: MoleculeObject, after: Done): number {
  const declared = after.declared.erased ?? after.declared.changedBond ?? after.declared.changedElement;
  const allowed = new Set([...(declared?.marksGone ?? []), ...(after.declared.erased?.marked ?? []), ...(after.declared.erased?.bonds ?? [])]);
  return before.bonds.filter(bond => ["wedge", "hashed"].includes(bond.display?.bondStyle ?? "") && !allowed.has(bond.id) &&
    !["wedge", "hashed"].includes(after.molecule.bonds.find(each => each.id === bond.id)?.display?.bondStyle ?? "")).length;
}

const CHEMISTRY = /already has all its bonds|free place|typed label|charge|isotope|unpaired|stated hydrogen|stereo|side|center|axis|ring|dative|zinc|metal|hydrogen|bond length|bonds would not fit|would not fit|Kekulé|atom maps|can't hold|can't model|no normal|not an sp3|no free place|two atoms are bonded|can't bond to itself|bond is .* already|atom is .* already|drawing refused|would change more than it should|not in this molecule/;

describe.runIf(RUN)("erase and pieces, a random trial", () => {
  it("60 random steps on each molecule", LIMIT, async () => {
    const rows: (string | number)[][] = [];
    const wrong: string[] = [];
    // Every refusal of an erase, each with its reason: only those the plan gives, or an opening that disagrees already.
    const erasures: string[] = [];
    let erases = 0;
    for (const [caseIndex, { smiles, name = smiles, coords }] of CASES.entries()) {
      const next = random(caseIndex * 1009 + 17);
      let now = await workshopModel(tools, rdkit, smiles, coords);
      const refusals: string[] = [], notes: string[] = [], outcomes: string[] = [], first: number[] = [], total: number[] = [];
      let sidesChangedCount = 0, marksLost = 0, planDifferences = 0, moved = 0, touching = 0, closest = Infinity;
      for (let step = 1; step <= 60 && now.molecule.atoms.length; step++) {
        const before = now;
        const kind = Math.floor(next() * 5);
        let touched = new Set<string>(), result: Done | undefined, refusal: string | undefined, plan: ReturnType<typeof erasePlan> | undefined;
        const started = performance.now();
        let firstFrame = 0;
        const onStart = () => { firstFrame = performance.now() - started; };
        if (kind === 0) {
          const target: EraseTarget = next() < 0.5 && before.molecule.bonds.length
            ? { bondId: choose(before.molecule.bonds, next).id, litAtomId: undefined }
            : { atomId: choose(before.molecule.atoms, next).id };
          plan = erasePlan(before.molecule, before.shape, target);
          erases++;
          touched = new Set(plan.status === "erases" ? [...plan.atoms, ...plan.bonds.flatMap(id => {
            const bond = before.molecule.bonds.find(each => each.id === id)!;
            return [bond.fromAtomId, bond.toAtomId];
          })] : "atomId" in target ? [target.atomId] : []);
          const made = await erase({ ...before, target, tools, settle: true, onStart });
          if (made.status === "refused") {
            refusal = made.reason;
            erasures.push(`${name}, step ${step}: ${made.reason}`);
          } else result = { molecule: made.molecule, shape: made.settled ?? made.shape, gone: made.gone, declared: made.declared, resting: made.resting, settleOn: made.settleOn, note: made.note, first: firstFrame };
          if (plan.status === "erases" && (made.status === "refused" || JSON.stringify(made.declared.erased?.atoms) !== JSON.stringify(plan.atoms) ||
            JSON.stringify(made.declared.erased?.bonds) !== JSON.stringify(plan.bonds))) planDifferences++;
          if (plan.status === "refused" && (made.status !== "refused" || made.reason !== plan.reason)) planDifferences++;
        } else if (kind === 1) {
          const atomId = choose(before.molecule.atoms, next).id;
          touched = new Set([atomId]);
          const place = defaultGrowPlace(before.molecule, before.shape, atomId);
          const made = await growCarbon({ ...before, atomId, place, tools, settle: true, onStart });
          if (made.status === "refused") refusal = made.reason;
          else result = { molecule: made.molecule, shape: made.settled ?? made.shape, gone: place === undefined ? [] : [place], declared: {
            addedCarbons: [made.newAtomId], addedBonds: [[atomId, made.newAtomId]]
          }, resting: made.resting, settleOn: made.settleOn, note: made.note, first: firstFrame };
        } else if (kind === 2 && next() < 0.5) {
          const atomId = choose(before.molecule.atoms, next).id, element = choose(["C", "N", "O", "F", "S", "Cl", "Br"], next);
          touched = new Set([atomId]);
          const plan = elementPlan(before.molecule, before.shape, atomId, element, false);
          if (plan.status === "refused" || plan.status === "same") refusal = plan.status === "refused" ? plan.reason : `the atom is ${element} already`;
          else if (plan.status === "adds") {
            const place = defaultGrowPlace(before.molecule, before.shape, atomId);
            const made = await growCarbon({ ...before, atomId, element, place, tools, settle: true, onStart });
            if (made.status === "refused") refusal = made.reason;
            else result = { molecule: made.molecule, shape: made.settled ?? made.shape, gone: place === undefined ? [] : [place], declared: {
              addedCarbons: [made.newAtomId], addedBonds: [[atomId, made.newAtomId]], addedElement: element
            }, resting: made.resting, settleOn: made.settleOn, note: made.note, first: firstFrame };
          } else {
            const made = await changeElement({ ...before, atomId, element, tools, settle: true, onStart });
            if (made.status === "refused") refusal = made.reason;
            else result = { molecule: made.molecule, shape: made.settled ?? made.shape, gone: made.gone, declared: made.declared, resting: made.resting, settleOn: made.settleOn, note: made.note, first: firstFrame };
          }
        } else if (kind === 2 && before.molecule.bonds.length) {
          const bondId = choose(before.molecule.bonds, next).id;
          const bond = before.molecule.bonds.find(each => each.id === bondId)!;
          touched = new Set([bond.fromAtomId, bond.toAtomId]);
          const made = await setBondOrder({ ...before, bondId, tools, settle: true, onStart });
          if (made.status === "refused") refusal = made.reason;
          else result = { molecule: made.molecule, shape: made.settled ?? made.shape, gone: made.gone, declared: made.declared, resting: made.resting, settleOn: made.settleOn, note: made.note, first: firstFrame };
        } else if (kind === 3) {
          const atomId = choose(before.molecule.atoms, next).id;
          touched = new Set([atomId]);
          const index = before.molecule.atoms.findIndex(atom => atom.id === atomId);
          const release = add(at(before.shape.drawn, index), [next() - 0.5, next() - 0.5, next() - 0.5], 4);
          if (piecesOf(before.molecule).length > 1) {
            const made = movePiece(before.molecule, before.shape, atomId, release);
            result = { molecule: before.molecule, shape: made.shape, gone: [], declared: plain, resting: true, settleOn: false, first: performance.now() - started };
          } else {
            const made = await moveAtom({ ...before, atomId, release, tools });
            if (made.status === "back") refusal = made.reason;
            else result = { molecule: before.molecule, shape: made.shape, gone: [], declared: plain, resting: made.resting, settleOn: !made.resting, first: performance.now() - started };
          }
        } else {
          const atoms = before.molecule.atoms;
          const from = choose(atoms, next), to = choose(atoms, next);
          touched = new Set([from.id, to.id]);
          const a = atoms.indexOf(from), b = atoms.indexOf(to);
          const reason = ringPartnerRefusal(before.molecule, before.shape, from.id, to.id);
          const hydrogens = nearestHydrogens(before.shape, a, b);
          if (reason || !hydrogens || piecesOf(before.molecule).length < 2) refusal = reason ?? "the model has one piece";
          else {
            const made = await closeRing({ ...before, fromAtomId: from.id, toAtomId: to.id, hydrogens, tools });
            if (made.status === "refused") refusal = made.reason;
            else result = { molecule: made.molecule, shape: made.shape, gone: hydrogens, declared: made.status === "joined" ? made.declared : plain,
              resting: made.resting, settleOn: !made.resting, first: performance.now() - started };
          }
        }
        const elapsed = performance.now() - started;
        total.push(elapsed);
        if (refusal) {
          const reason = refusal.replace(/\b[A-Z][a-z]?\d+\b/g, "an atom");
          refusals.push(reason);
          if (!CHEMISTRY.test(reason)) wrong.push(`${name}, step ${step}: refused for ${refusal}`);
          continue;
        }
        if (!result) continue;
        first.push(result.first || elapsed);
        if (result.note) notes.push(result.note);
        outcomes.push(result.resting ? "at rest" : result.settleOn ? "clock" : `kept start${result.note ? ` (${result.note})` : ""}`);
        const changedRows = sidesChanged(before, result, touched, result.gone), sideCount = changedRows.length;
        sidesChangedCount += sideCount;
        const edit = ["erase", "add", "change", "move", "join"][kind];
        if (sideCount) wrong.push(`${name}, step ${step} (${edit}): ${sideCount} sides changed elsewhere (${changedRows.join("; ")})`);
        const lost = marksLostElsewhere(before.molecule, result);
        marksLost += lost;
        const movedNow = otherPiecesMoved(before, result, touched, result.gone);
        if (movedNow) wrong.push(`${name}, step ${step} (${edit}): ${movedNow} atoms of other pieces moved`);
        moved += movedNow;
        if (result.molecule.atoms.length && drawingStereo(rdkit, result.molecule).check(result.shape.drawn)) wrong.push(`${name}, step ${step}: drawing and model disagree`);
        closest = Math.min(closest, closestNonbonded(result));
        now = result;
      }
      const graph = engineMolecule(now.molecule, now.shape.hydrogenParents).graph;
      for (const piece of graphPieces(graph)) if (pieceTouches(graph, whole(now.shape), piece)) touching++;
      if (touching) wrong.push(`${name}: ${touching} pieces touch at the end`);
      if (moved) wrong.push(`${name}: ${moved} atoms of other pieces moved`);
      if (planDifferences) wrong.push(`${name}: ${planDifferences} plan/result differences`);
      rows.push([name, 60, counted(refusals), sidesChangedCount, marksLost, planDifferences, moved, touching, counted(outcomes), counted(notes), closest.toFixed(2),
        median(first).toFixed(0), median(total).toFixed(0), Math.max(...total).toFixed(0)]);
    }
    console.log(`\nErase and pieces, 60 random steps each\n${table(["molecule", "steps", "refused (each reason)", "sides changed elsewhere", "marks lost elsewhere",
      "plan differences", "other pieces moved", "touching pieces", "at rest / clock / kept start", "notes", "closest non-bonded Å", "median ms first", "median ms end", "slowest ms"], rows)}\n${erases} erases; their refusals: ${erasures.length ? `\n${erasures.join("\n")}` : "none"}${wrong.length ? `\n${wrong.join("\n")}` : ""}`);
    expect(wrong).toEqual([]);
  });
});
