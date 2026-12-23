/**
 * Clean Up Selection must never be worse than before in ordinary use.
 *
 * The test draws a seeded sample of ordinary partial clean-ups: 40 molecules, each laid out by the engine
 * and by the paste path (RDKit), turned and mirrored at random, with one atom pulled 0 to 15 px, and a box
 * selection of the kind a user makes (one ring, a ring and its neighbor, two rings, one side, any part).
 * Each result is judged by the picture a person sees: atoms and bonds are matched by label and place,
 * never by atom number, so a ring turned over in place is the same picture.
 *
 *   right = everything within 6 px of its place before the pull
 *   wrong = something 11 px or more off
 *
 * What the code before this change did on the same sample is stored in
 * `cleanupSelectionNeverWorse.baseline.json`. The test fails when
 *   1. a selection that was right on main is wrong now,
 *   2. a selection that main accepted is refused now,
 *   3. a result is farther from the screen than main's,
 *   4. an unselected atom moves, or a separate molecule changes identity,
 *   5. there are more wrong results than the number measured when this change landed (WRONG_RESULTS_TODAY).
 *
 * The test must give the same answer on Linux, macOS and Windows, so the last digits of sin and cos must not
 * matter. Generated coordinates are rounded to 0.01 px, and a selection whose selected atoms or verdict change
 * when the drawing is nudged by a thousandth of a pixel is stored as undecided. A failure is only counted when
 * it survives the same nudge.
 *
 * The record was made from commit b1e4f64b, the code before this change, never from the code under test. It
 * has to be made again only when the sample changes (the seed, the molecules, SLOTS_PER_GROUP, or how a slot is
 * drawn). Put the old code in place, record, and restore:
 *   git show b1e4f64b:packages/document-workflow-core/src/cleanupSelection.ts > packages/document-workflow-core/src/cleanupSelection.ts
 *   CLEANUP_NEVER_WORSE_RECORD=b1e4f64b pnpm vitest run apps/desktop/src/cleanupSelectionNeverWorse.test.ts
 *   git checkout packages/document-workflow-core/src/cleanupSelection.ts
 * To see the counts of the code in place (and so to set WRONG_RESULTS_TODAY): CLEANUP_NEVER_WORSE_REPORT=1.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { createEmptyDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { cleanUpMoleculeSelection2d, cleanupSelectionAtomIds, createSmilesMolecule, pastedStructureDepictionFromMolfile,
  stereoPerceptionMolfile, type CleanupMoleculeSelection } from "@chemdraft/document-workflow-core";
import { reconcileRingDoubleBondSides } from "@chemdraft/layout-engine";
import { assertConstrainedLayoutIdentity, depictSmiles2D, relayoutMolfile2D } from "@chemdraft/ocl-adapter";
import { ensureRdkit, generateSmiles2DMolfile } from "@chemdraft/rdkit-adapter";
import { nativeMoleculeFragmentSelections } from "./documentWindow/selection/nativeSelectionParts";
import { selectionInSelectionRect } from "./documentWindow/selection/regionSelection";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";

const SEED = 4242;
const SLOTS_PER_GROUP = 90;
const BOND = 22;
/** Within this far of its place before the pull, a result is right. */
const RIGHT_PX = 6;
/** This far or farther from its place before the pull, a result is wrong. */
const WRONG_PX = 11;
const NUDGE_PX = 0.001;
const PULLS_PX = [0, 0, 5.5, 11, 15];
const BOX_KINDS = ["ring", "rings", "side", "free", "ring+"] as const;
/** The wrong results of this sample with the code that landed with the test. More than this is a regression. */
const WRONG_RESULTS_TODAY = 178;

const BASELINE_FILE = fileURLToPath(new URL("./cleanupSelectionNeverWorse.baseline.json", import.meta.url));
const RECORD_COMMIT = process.env.CLEANUP_NEVER_WORSE_RECORD;

const MOLECULES = [
  "c1ccc2ccccc2c1", "c1ccc2ncccc2c1", "C1CCc2ccccc2CC1", "CCC1CCc2ccccc2CC1", "COC1CCc2ccccc2CC1", "NCCc1c[nH]c2ccccc12",
  "Cn1c(=O)c2c(ncn2C)n(C)c1=O", "C1CCC2CCCCC2C1", "C1CC2(CC1)NCCC2", "C1CCC2(CC1)OCCCC2", "c1ccccc1-c2ccccc2",
  "Cc1ccccc1-c2ccccc2", "c1ccc(-c2cccnc2)cc1", "O=C(c1ccccc1)c1cccnc1", "CCCCc1cccnc1", "CC(Cl)CCc1cccnc1",
  "c1ccncc1CCCCc1ccccn1", "CCCCC1CCCCC1", "COc1ccc(CC)cc1", "CCOc1ccc(NC(C)=O)cc1", "CC(=O)Nc1ccc(O)cc1",
  "CNCCc1ccc(OC)cc1", "CCC1CCN(CC)CC1", "CC1(C)OB(OC1(C)C)c1ccc(OC)cc1", "CCCCCCCCCC", "CC(C)CC(C)CC",
  "CCOC(=O)CC(=O)OCC", "CC(=O)Oc1ccccc1C(=O)O", "CC(C)Cc1ccc(cc1)C(C)C(=O)O", "CCN(CC)CC(=O)Nc1c(C)cccc1C",
  "CN1C(=O)CN=C(c2ccccc2)c2cc(Cl)ccc12", "CC(C)NCC(O)COc1cccc2ccccc12", "C[C@@H](N)C(=O)O", "C[C@H]1CC[C@@H](C(C)C)[C@H](O)C1",
  "CC1(C)S[C@@H]2[C@H](NC(=O)Cc3ccccc3)C(=O)N2[C@H]1C(=O)O", "O=C(O)/C=C/c1ccc(O)c(OC)c1", "CC/C=C\\CCCCO",
  "C1CC2CCC1C2", "CCO.c1ccncc1C", "c1ccc(cc1)C(c1ccccc1)c1ccccc1"
];
type Source = "engine" | "paste";
const SOURCES: readonly Source[] = ["engine", "paste"];

interface Point { x: number; y: number }
interface Box { from: Point; to: Point }
/** One seeded clean-up: the drawing the user sees, the same drawing before the pull, and the box around part of it. */
interface Slot {
  smiles: string;
  source: Source;
  pull: number;
  drawing: MoleculeObject;
  reference: MoleculeObject;
  box: Box;
  selection: CleanupMoleculeSelection;
  /** Indices of the selected atoms. */
  picked: number[];
}
/** What a clean-up did, as a person sees it. */
interface Outcome {
  refused: boolean;
  /** How far the farthest atom or bond is from its like in the picture before the pull. */
  skeleton: number;
  /** How far the selected atoms are from the screen, in squared bond lengths. */
  strayed: number;
  movedUnselected: boolean;
  changedMolecule: boolean;
}

beforeAll(async () => { installDomRdkitLoader(); await ensureRdkit(); }, 60_000);

// ---- the sample -------------------------------------------------------------------------------------------

/** A small seeded generator (mulberry32): integer arithmetic only, so every platform draws the same numbers. */
function seeded(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = state + 0x6D2B79F5 | 0;
    let t = Math.imul(state ^ state >>> 15, 1 | state);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const round = (value: number) => Math.round(value * 100) / 100;
const roundPoint = ({ x, y }: Point): Point => ({ x: round(x), y: round(y) });

const bondPairs = (molecule: MoleculeObject) => molecule.bonds.map(bond => [
  molecule.atoms.findIndex(atom => atom.id === bond.fromAtomId), molecule.atoms.findIndex(atom => atom.id === bond.toAtomId)] as const);

/** The molecule as pasted at (300, 250) with 22 px bonds, laid out by the engine or by RDKit as the paste path does. */
async function laidOut(smiles: string, source: Source): Promise<MoleculeObject> {
  const depiction = source === "paste" ? pastedStructureDepictionFromMolfile(await generateSmiles2DMolfile(smiles)) : depictSmiles2D(smiles);
  return createSmilesMolecule(createEmptyDocument(), { x: 300, y: 250 }, depiction, smiles, undefined, { bondLengthPx: BOND });
}

/** The drawing turned about its centre, perhaps mirrored (its double strokes follow the ring), with coordinates rounded. */
function turned(molecule: MoleculeObject, degrees: number, mirrored: boolean): MoleculeObject {
  const cx = molecule.atoms.reduce((sum, atom) => sum + atom.x, 0) / molecule.atoms.length;
  const cy = molecule.atoms.reduce((sum, atom) => sum + atom.y, 0) / molecule.atoms.length;
  const angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  const atoms = molecule.atoms.map(atom => {
    const x = atom.x - cx, y = (mirrored ? -1 : 1) * (atom.y - cy);
    return { ...atom, ...roundPoint({ x: cx + cos * x - sin * y, y: cy + sin * x + cos * y }) };
  });
  const result = { ...molecule, atoms };
  return mirrored ? { ...result, bonds: reconcileRingDoubleBondSides(molecule, result) } : result;
}
function pulled(molecule: MoleculeObject, index: number, dx: number, dy: number): MoleculeObject {
  return { ...molecule, atoms: molecule.atoms.map((atom, i) => i === index ? { ...atom, ...roundPoint({ x: atom.x + dx, y: atom.y + dy }) } : atom) };
}
/** Every atom moved by a thousandth of a pixel, in alternating directions so that angles and lengths change a little. */
function nudged(molecule: MoleculeObject): MoleculeObject {
  return { ...molecule, atoms: molecule.atoms.map((atom, i) => ({ ...atom, x: atom.x + (i % 2 ? -NUDGE_PX : NUDGE_PX), y: atom.y + (i % 3 ? NUDGE_PX : -NUDGE_PX) })) };
}

/** The smallest rings: every simple cycle of up to 12 atoms, without any that contains a smaller one. */
function smallestRings(pairs: readonly (readonly [number, number])[], atomCount: number): number[][] {
  const neighbours = Array.from({ length: atomCount }, () => [] as number[]);
  for (const [a, b] of pairs) { neighbours[a]!.push(b); neighbours[b]!.push(a); }
  const found: number[][] = [];
  for (let start = 0; start < atomCount; start++) {
    const extend = (path: number[]) => {
      for (const next of neighbours[path[path.length - 1]!]!) {
        if (next === start && path.length >= 3 && path[1]! < path[path.length - 1]!) found.push(path);
        else if (next > start && !path.includes(next) && path.length < 12) extend([...path, next]);
      }
    };
    extend([start]);
  }
  return found.sort((a, b) => a.length - b.length).filter((ring, i) => !found.slice(0, i).some(smaller => smaller.every(atom => ring.includes(atom))));
}

/** The selection the app makes for a box: the atoms inside it and both ends of every bond it crosses. */
function selectBox(molecule: MoleculeObject, { from, to }: Box): CleanupMoleculeSelection | undefined {
  const part = selectionInSelectionRect([molecule], from, to).nativeSelection;
  return part && nativeMoleculeFragmentSelections([part])[0];
}
const pickedAtoms = (molecule: MoleculeObject, selection: CleanupMoleculeSelection) => {
  const ids = cleanupSelectionAtomIds(molecule, selection);
  return molecule.atoms.flatMap((atom, i) => ids.has(atom.id) ? [i] : []);
};
const boxAround = (molecule: MoleculeObject, indices: readonly number[], pad: number): Box => {
  const xs = indices.map(i => molecule.atoms[i]!.x), ys = indices.map(i => molecule.atoms[i]!.y);
  return { from: roundPoint({ x: Math.min(...xs) - pad, y: Math.min(...ys) - pad }), to: roundPoint({ x: Math.max(...xs) + pad, y: Math.max(...ys) + pad }) };
};

/** One random box of the kinds a user draws, or nothing when the molecule has no such part. */
function randomBox(molecule: MoleculeObject, rings: number[][], pairs: readonly (readonly [number, number])[], random: () => number): Box | undefined {
  const kind = BOX_KINDS[Math.floor(random() * BOX_KINDS.length)]!;
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  if ((kind === "ring" || kind === "ring+") && rings.length) {
    const ring = pick(rings);
    if (kind === "ring") return boxAround(molecule, ring, 2);
    const outside = pairs.flatMap(([a, b]) => ring.includes(a) && !ring.includes(b) ? [b] : ring.includes(b) && !ring.includes(a) ? [a] : []);
    return outside.length ? boxAround(molecule, [...ring, pick(outside)], 2) : undefined;
  }
  if (kind === "rings" && rings.length > 1) return boxAround(molecule, [...pick(rings), ...pick(rings)], 2);
  const whole = boxAround(molecule, molecule.atoms.map((_, i) => i), 4), width = whole.to.x - whole.from.x, height = whole.to.y - whole.from.y;
  if (kind === "side") {
    // Everything on one side of a vertical or horizontal cut.
    const cut = 0.25 + 0.5 * random(), side = Math.floor(random() * 4);
    const from = { ...whole.from }, to = { ...whole.to };
    if (side === 0) from.x += cut * width; else if (side === 1) to.x = whole.from.x + cut * width;
    else if (side === 2) from.y += cut * height; else to.y = whole.from.y + cut * height;
    return { from: roundPoint(from), to: roundPoint(to) };
  }
  const [x0, x1] = [random(), random()].sort((a, b) => a - b) as [number, number], [y0, y1] = [random(), random()].sort((a, b) => a - b) as [number, number];
  return { from: roundPoint({ x: whole.from.x + x0 * width, y: whole.from.y + y0 * height }), to: roundPoint({ x: whole.from.x + x1 * width, y: whole.from.y + y1 * height }) };
}

/** The same sequence of slots on every run. A slot with no usable selection is `undefined` and still takes its place. */
async function makeSample(): Promise<(Slot | undefined)[]> {
  const random = seeded(SEED), slots: (Slot | undefined)[] = [];
  for (const smiles of MOLECULES) for (const source of SOURCES) {
    const pasted = await laidOut(smiles, source), pairs = bondPairs(pasted), rings = smallestRings(pairs, pasted.atoms.length);
    for (let n = 0; n < SLOTS_PER_GROUP; n++) {
      const reference = turned(pasted, random() * 360, random() < 0.5);
      const pull = PULLS_PX[Math.floor(random() * PULLS_PX.length)]!, index = Math.floor(random() * reference.atoms.length), direction = random() * 2 * Math.PI;
      const drawing = pull ? pulled(reference, index, pull * Math.cos(direction), pull * Math.sin(direction)) : reference;
      const box = randomBox(drawing, rings, pairs, random), selection = box && selectBox(drawing, box);
      const picked = selection ? pickedAtoms(drawing, selection) : [];
      const usable = selection && picked.length < drawing.atoms.length && pairs.some(([a, b]) => picked.includes(a) && picked.includes(b)) &&
        (!pull || picked.includes(index));
      slots.push(usable ? { smiles, source, pull, drawing, reference, box, selection, picked } : undefined);
    }
  }
  return slots;
}

// ---- judging by the picture ---------------------------------------------------------------------------------

interface PictureAtom { label: string; x: number; y: number }
interface PictureBond { label: string; x: number; y: number }
/** Atoms by label and place, bonds by wedge style and midpoint: no atom numbers. */
function picture(molecule: MoleculeObject, pairs: readonly (readonly [number, number])[]) {
  const valence = molecule.atoms.map(() => 0);
  molecule.bonds.forEach((bond, k) => {
    for (const i of pairs[k]!) valence[i]! += bond.order === "double" ? 2 : bond.order === "triple" ? 3 : 1;
  });
  const atoms: PictureAtom[] = molecule.atoms.map((atom, i) => ({
    label: atom.element + (atom.formalCharge || "") + (atom.element === "C" ? "" : `/${valence[i]}`), x: atom.x, y: atom.y }));
  const bonds: PictureBond[] = molecule.bonds.map((bond, k) => {
    const a = molecule.atoms[pairs[k]![0]]!, b = molecule.atoms[pairs[k]![1]]!, style = bond.display?.bondStyle;
    return { label: style === "wedge" || style === "hashed" ? style : "", x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  });
  return { atoms, bonds };
}
/** The farthest that anything in `from` is from the nearest thing of the same label in `to`. */
function farthest(from: readonly PictureAtom[], to: readonly PictureAtom[]): number {
  let worst = 0;
  for (const item of from) {
    let nearest = Infinity;
    for (const other of to) if (other.label === item.label) nearest = Math.min(nearest, Math.hypot(item.x - other.x, item.y - other.y));
    worst = Math.max(worst, nearest);
  }
  return Math.min(worst, 1e4);
}
function pictureDistance(a: ReturnType<typeof picture>, b: ReturnType<typeof picture>): number {
  return Math.max(farthest(a.atoms, b.atoms), farthest(b.atoms, a.atoms), farthest(a.bonds, b.bonds), farthest(b.bonds, a.bonds));
}
/** How far the selected atoms are from the screen: each to the nearest selected atom of its element, in squared bond lengths. */
function strayedFromScreen(result: MoleculeObject, drawing: MoleculeObject, picked: readonly number[]): number {
  return picked.reduce((sum, i) => sum + Math.min(...picked.filter(j => drawing.atoms[j]!.element === result.atoms[i]!.element)
    .map(j => (result.atoms[i]!.x - drawing.atoms[j]!.x) ** 2 + (result.atoms[i]!.y - drawing.atoms[j]!.y) ** 2)), 0) / BOND ** 2;
}

/** The separate molecules of one object, as lists of atom indices. */
function separateMolecules(atomCount: number, pairs: readonly (readonly [number, number])[]): number[][] {
  const remaining = new Set(Array.from({ length: atomCount }, (_, i) => i)), molecules: number[][] = [];
  for (const start of remaining) {
    const members = [start];
    remaining.delete(start);
    for (const atom of members) for (const [a, b] of pairs) {
      const next = a === atom ? b : b === atom ? a : -1;
      if (next >= 0 && remaining.delete(next)) members.push(next);
    }
    molecules.push(members);
  }
  return molecules;
}
function moleculeKeptItsIdentity(drawing: MoleculeObject, result: MoleculeObject): boolean {
  const pairs = bondPairs(drawing), molecules = separateMolecules(drawing.atoms.length, pairs);
  const molfile = (object: MoleculeObject, atoms: readonly number[]) => stereoPerceptionMolfile({ ...object,
    atoms: atoms.map(i => object.atoms[i]!), bonds: object.bonds.filter((_, k) => atoms.includes(pairs[k]![0])) });
  try {
    for (const atoms of molecules) assertConstrainedLayoutIdentity(molfile(drawing, atoms), molfile(result, atoms));
    return true;
  } catch { return false; }
}

const engines = { relayout: relayoutMolfile2D, assertIdentity: assertConstrainedLayoutIdentity };
function outcomeOf(slot: Slot): Outcome {
  const pairs = bondPairs(slot.drawing);
  let result: MoleculeObject;
  try { result = cleanUpMoleculeSelection2d(slot.drawing, slot.selection, engines); } catch {
    return { refused: true, skeleton: 0, strayed: 0, movedUnselected: false, changedMolecule: false };
  }
  return {
    refused: false,
    skeleton: pictureDistance(picture(result, pairs), picture(slot.reference, pairs)),
    strayed: strayedFromScreen(result, slot.drawing, slot.picked),
    movedUnselected: result.atoms.some((atom, i) => !slot.picked.includes(i) && (atom.x !== slot.drawing.atoms[i]!.x || atom.y !== slot.drawing.atoms[i]!.y)),
    changedMolecule: !moleculeKeptItsIdentity(slot.drawing, result)
  };
}
/** The same clean-up on the drawing nudged by a thousandth of a pixel, or `undefined` if the box then selects other atoms. */
function nudgedSlot(slot: Slot): Slot | undefined {
  const drawing = nudged(slot.drawing), selection = selectBox(drawing, slot.box), picked = selection && pickedAtoms(drawing, selection);
  return selection && picked!.join() === slot.picked.join() ? { ...slot, drawing, reference: nudged(slot.reference), selection, picked: picked! } : undefined;
}

// ---- the record of the code before the change ----------------------------------------------------------------

/** One character per slot: `r` right, `m` accepted but not right, `x` refused, `-` no usable selection, `?` undecided. */
type Verdict = "r" | "m" | "x" | "-" | "?";
interface Baseline { madeWith: string; seed: number; slotsPerGroup: number; molecules: number; verdicts: string; strayed: number[] }

const verdictOf = (outcome: Outcome): Verdict => outcome.refused ? "x" : outcome.skeleton < RIGHT_PX ? "r" : "m";

/** The record of the code in place. A slot is undecided where the nudge changes the selection or the verdict. */
function record(sample: readonly (Slot | undefined)[]): Baseline {
  const strayed: number[] = [];
  const verdicts = sample.map(slot => {
    if (!slot) return "-";
    const outcome = outcomeOf(slot), nudgedOne = nudgedSlot(slot);
    if (!nudgedOne || verdictOf(outcomeOf(nudgedOne)) !== verdictOf(outcome)) return "?";
    if (!outcome.refused) strayed.push(Math.round(outcome.strayed * 100));
    return verdictOf(outcome);
  }).join("");
  return { madeWith: RECORD_COMMIT!, seed: SEED, slotsPerGroup: SLOTS_PER_GROUP, molecules: MOLECULES.length, verdicts, strayed };
}

// ---- the rules ---------------------------------------------------------------------------------------------

const isWrong = (outcome: Outcome) => !outcome.refused && outcome.skeleton >= WRONG_PX;
/** Each rule says whether an outcome breaks it, given main's verdict and main's distance from the screen (squared bonds). */
const RULES = {
  /** 1. What was right on main is wrong now. */
  lost: (verdict: Verdict, _before: number | undefined, outcome: Outcome) => verdict === "r" && isWrong(outcome),
  /** 2. What main accepted is refused now. */
  refused: (verdict: Verdict, _before: number | undefined, outcome: Outcome) => verdict !== "x" && outcome.refused,
  /** 3. The selected atoms are farther from the screen than main put them (by more than a squared bond length). */
  farther: (_verdict: Verdict, before: number | undefined, outcome: Outcome) => before !== undefined && !outcome.refused && outcome.strayed > before + 1,
  /** 4. An unselected atom moved, or a separate molecule changed its identity. */
  damaged: (_verdict: Verdict, _before: number | undefined, outcome: Outcome) => outcome.movedUnselected || outcome.changedMolecule,
  /** 5. A wrong result, which is counted against WRONG_RESULTS_TODAY. */
  wrong: (_verdict: Verdict, _before: number | undefined, outcome: Outcome) => isWrong(outcome)
};
type Rule = keyof typeof RULES;
interface Finding { slot: Slot; outcome: Outcome; before: number | undefined }

/** Compare the code in place with the record. A rule counts a selection only if it is still broken after the nudge,
 * so that a close call never depends on the last digits of sin and cos. */
function judge(sample: readonly (Slot | undefined)[], baseline: Baseline) {
  expect(baseline.verdicts.length, "The sample changed: record the baseline again (see the top of this file).").toBe(sample.length);
  const findings: Record<Rule, Finding[]> = { lost: [], refused: [], farther: [], damaged: [], wrong: [] };
  const counts = { decided: 0, rightBefore: 0, acceptedBefore: 0 };
  let nextDistance = 0;
  sample.forEach((slot, k) => {
    const verdict = baseline.verdicts[k] as Verdict;
    expect(slot === undefined, `Slot ${k} changed: record the baseline again.`).toBe(verdict === "-");
    if (!slot || verdict === "?") return;
    const before = verdict === "x" ? undefined : baseline.strayed[nextDistance++]! / 100, outcome = outcomeOf(slot);
    counts.decided++;
    if (verdict === "r") counts.rightBefore++;
    if (verdict !== "x") counts.acceptedBefore++;
    let again: Outcome | undefined;
    for (const rule of Object.keys(RULES) as Rule[]) {
      if (!RULES[rule](verdict, before, outcome)) continue;
      const nudgedOne = nudgedSlot(slot);
      again ??= nudgedOne && outcomeOf(nudgedOne);
      if (again && RULES[rule](verdict, before, again)) findings[rule].push({ slot, outcome, before });
    }
  });
  return { findings, counts };
}

const describeFinding = ({ slot: { smiles, source, pull, box }, outcome, before }: Finding) => `${smiles} (${source}, pulled ${pull} px, ` +
  `box ${box.from.x},${box.from.y} to ${box.to.x},${box.to.y}): ` + (outcome.refused ? "refused" : `${outcome.skeleton.toFixed(1)} px off, ` +
  `${outcome.strayed.toFixed(2)} squared bonds from the screen (${before ?? "refused"} on main)`) +
  (outcome.movedUnselected ? ", an unselected atom moved" : "") + (outcome.changedMolecule ? ", a separate molecule changed" : "");

// ---- the test ----------------------------------------------------------------------------------------------

describe("Clean Up Selection is never worse than before in ordinary use", () => {
  let findings: Record<Rule, Finding[]>;
  beforeAll(async () => {
    const sample = await makeSample();
    if (RECORD_COMMIT) {
      writeFileSync(BASELINE_FILE, JSON.stringify(record(sample)) + "\n");
      return;
    }
    const judged = judge(sample, JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Baseline);
    findings = judged.findings;
    if (process.env.CLEANUP_NEVER_WORSE_REPORT) {
      const { counts } = judged, found = (rule: Rule) => findings[rule].length;
      console.info(`never worse: ${counts.decided} selections, ${counts.rightBefore} right before, ${counts.acceptedBefore} accepted before; now: ` +
        `${found("wrong")} wrong, ${found("lost")} right before and wrong now, ${found("refused")} newly refused, ` +
        `${found("farther")} farther from the screen, ${found("damaged")} damaged`);
    }
  }, 180_000);

  const expectNone = (rule: Rule) => expect(findings[rule].slice(0, 5).map(describeFinding), `${findings[rule].length} found`).toEqual([]);

  it.skipIf(RECORD_COMMIT)("keeps what was right on main right", () => expectNone("lost"));
  it.skipIf(RECORD_COMMIT)("refuses nothing that main accepted", () => expectNone("refused"));
  it.skipIf(RECORD_COMMIT)("puts no result farther from the screen than main did", () => expectNone("farther"));
  it.skipIf(RECORD_COMMIT)("moves no unselected atom and changes no separate molecule", () => expectNone("damaged"));
  it.skipIf(RECORD_COMMIT)("leaves no more wrong results than were measured when this change landed", () => {
    expect(findings.wrong.length, findings.wrong.slice(0, 5).map(describeFinding).join("\n")).toBeLessThanOrEqual(WRONG_RESULTS_TODAY);
  });
  it.runIf(RECORD_COMMIT)("records the baseline", () => expect(readFileSync(BASELINE_FILE, "utf8")).toContain(RECORD_COMMIT!));
});
