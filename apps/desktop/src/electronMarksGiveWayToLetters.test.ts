// Owner decision 2026-12-23 (amends the ruling of 2026-11-21 that marks move rigidly with their atom): a charge,
// lone pair or radical dot may slide around its atom to a free spot when a letter would land on it. It keeps
// its atom and its distance, and moves only then.
//
// The fault: a mark is a separate object that turns rigidly with its molecule, while an atom label stays upright
// and may write its H where the mark now is. Pasting pyrrole, putting a circled + on the N and turning the
// molecule put the sign on the letters in 342 of 660 cases (5 molecules, 12 starts, 11 turns); a lone pair in 46.
//
// The sweep below runs the app's own mark step, in the order the app runs it: the preview of a gesture
// (`resolveElectronMarksInSelectionTransform`, `resolveElectronMarksAfterMoleculePartMove`) and the commit
// funnel after it (`carryElectronMarksWithMovedAtoms`, `clearElectronMarksOfNewBondsForCommit`, then
// `normalizeCommittedDocument`, as MainWindow's `prepareDocumentCommit` runs them).
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ChemDraftDocument, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { electronMarkMeetsLabelInk, planMoleculeAtomLabels, transformPointForObject } from "@chemdraft/layout-engine";
import { depictSmiles2D, ensureOclResources } from "@chemdraft/ocl-adapter";
import * as workflow from "./documentWorkflow";
import { PRESERVE_CHEMISTRY, flipChemistry, selectionTransformChemistry, type CommitChemistryPolicy } from "./commitChemistryGuard";
import { resolveElectronMarksAfterMoleculePartMove, resolveElectronMarksInSelectionTransform } from "./electronMarkDrop";
import { markCenteredAt } from "./testSupport/markGivesWay";
import { inkGapToLetters, renderedDiscs, type Disc } from "./testSupport/markInk";

type Point = { x: number; y: number };
type Kind = "charge" | "lone-pair" | "radical-dot";

const MOLECULES: ReadonlyArray<readonly [string, string]> = [
  ["pyrrole", "c1cc[nH]c1"], ["indole", "c1ccc2[nH]ccc2c1"], ["imidazole", "c1cnc[nH]1"], ["piperidine", "C1CCNCC1"], ["diethylamine", "CCNCC"]
];
const KINDS: readonly Kind[] = ["charge", "lone-pair", "radical-dot"];
const STARTS = Array.from({ length: 12 }, (_, index) => index * 30);
const TURNS = Array.from({ length: 11 }, (_, index) => (index + 1) * 30);
const CENTER: Point = { x: 300, y: 300 };

beforeAll(async () => { await ensureOclResources(); });

// A file whose tests are all synchronous never returns to Node's event loop, so its worker cannot take the main
// process's answer, and after 60 s without a pause vitest gives up ("Timeout calling onTaskUpdate"), as on slow CI.
afterEach(async () => {
  await new Promise<void>(resolve => setImmediate(resolve));
});

const molecules = (document: ChemDraftDocument) =>
  document.pages[0].objects.filter((object): object is MoleculeObject => object.type === "molecule");
const marksOf = (document: ChemDraftDocument) =>
  document.pages[0].objects.filter((object): object is ElectronMarkObject => object.type === "electron-mark");
const centerOf = (mark: ElectronMarkObject) => workflow.nativeChargeMarkCenter(mark);
const select = (document: ChemDraftDocument, ids: readonly string[]): ChemDraftDocument =>
  ({ ...document, selection: { ...document.selection, objectIds: [...ids] } });

/** The NH (or NR) nitrogen of the molecule, the atom every mark below sits on. */
function nitrogenOf(molecule: MoleculeObject) {
  const writesH = new Set(planMoleculeAtomLabels(molecule).filter(plan => /H/.test(plan.label)).map(plan => plan.atom.id));
  return molecule.atoms.find(atom => atom.element === "N" && writesH.has(atom.id))!;
}

/** One molecule drawn at (300,300), turned `start` degrees, with `kind` of mark put on its N by the charge tool. */
function drawing(smiles: string, kind: Kind, start = 0): ChemDraftDocument {
  let document = workflow.normalizeCommittedDocument(workflow.insertSmilesMolecule(
    workflow.createPhase4Document("Marks give way"), CENTER, depictSmiles2D(smiles), smiles));
  const id = molecules(document)[0].id;
  if (start) document = workflow.normalizeCommittedDocument(workflow.rotateDocumentObjectsAroundPoint(document, [id], CENTER, start));
  const molecule = molecules(document)[0];
  return workflow.normalizeCommittedDocument(workflow.applyChargeToolAtNativeAtom(document, kind === "charge" ? 1 : { kind },
    { objectId: id, kind: "atom", atomId: nitrogenOf(molecule).id, distanceToPointer: 0 }));
}

/**
 * What the app records for an edit: the commit funnel's mark steps on the gesture's own result, then
 * normalization (MainWindow `prepareDocumentCommit` over `committedMarksOfEdit`).
 */
function committed(before: ChemDraftDocument, next: ChemDraftDocument, policy: CommitChemistryPolicy = PRESERVE_CHEMISTRY): ChemDraftDocument {
  return workflow.normalizeCommittedDocument(
    workflow.clearElectronMarksOfNewBondsForCommit(before, workflow.carryElectronMarksWithMovedAtoms(before, next, policy), policy));
}

/** The gesture a turn is: the preview the canvas shows, and what its release commits from the same start. */
function turnedBy(start: ChemDraftDocument, degrees: number) {
  const id = molecules(start)[0].id;
  const selected = select(start, [id]);
  const preview = resolveElectronMarksInSelectionTransform(selected, workflow.rotateDocumentObjectsAroundPoint(selected, [id], CENTER, degrees), { motion: "turn" });
  const policy = selectionTransformChemistry("rotate", preview.independentlyMovedMarkIds);
  return { preview: preview.document, commit: committed(selected, preview.document, policy) };
}

// The ink a mark draws is read off the page render plan (`renderedDiscs`: a radical's dot at 2.1 px, a lone pair's two
// dots turned, the blank between them clear), and the letters off the glyph boxes `atomLabelRunClipShapes` gives, so
// the measures below are independent of the search that moves the marks and of its ink measure.
const discsOf = (document: ChemDraftDocument, mark: ElectronMarkObject): Disc[] => renderedDiscs(document.pages[0], mark);

/** How far a mark's ink is from a letter: the gap to the glyph ink boxes, less the radius of each disc (below zero: it touches the letter). */
function letterGap(document: ChemDraftDocument, mark: ElectronMarkObject): number {
  return inkGapToLetters(molecules(document)[0], discsOf(document, mark));
}

/** How far a mark's ink is from the nearest bond line (the drawn line's centre, so no stroke is counted). */
function bondGap(document: ChemDraftDocument, mark: ElectronMarkObject): number {
  const molecule = molecules(document)[0], atoms = new Map(molecule.atoms.map(atom => [atom.id, transformPointForObject(molecule, atom)]));
  let least = Infinity;
  for (const c of discsOf(document, mark)) for (const bond of molecule.bonds) {
    const a = atoms.get(bond.fromAtomId)!, b = atoms.get(bond.toAtomId)!;
    const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy) / length));
    least = Math.min(least, Math.hypot(c.x - a.x - t * dx, c.y - a.y - t * dy) - c.r);
  }
  return least;
}

/** How far this mark's ink is from the nearest other mark's ink. */
function markGap(document: ChemDraftDocument, mark: ElectronMarkObject, others: readonly ElectronMarkObject[]): number {
  let least = Infinity;
  for (const c of discsOf(document, mark)) for (const other of others.filter(candidate => candidate.id !== mark.id)) {
    for (const d of discsOf(document, other)) least = Math.min(least, Math.hypot(d.x - c.x, d.y - c.y) - c.r - d.r);
  }
  return least;
}

/** Whether a mark's ink meets a letter, a bond line or another mark of the drawing. */
function meetsAnything(document: ChemDraftDocument, mark: ElectronMarkObject): boolean {
  const molecule = molecules(document)[0];
  return electronMarkMeetsLabelInk(molecule, mark) || letterGap(document, mark) < 0 || bondGap(document, mark) < 0 || markGap(document, mark, marksOf(document)) < 0;
}

/** Whether the mark's ink, drawn as it stands, comes within the engine's clearance (1 px) of a letter, read from the render. */
const inkOnLetter = (document: ChemDraftDocument, mark: ElectronMarkObject) => letterGap(document, mark) < 1;

const owner = (document: ChemDraftDocument, mark: ElectronMarkObject) =>
  workflow.committedElectronMarkAssignments(document.pages[0]).anchorByMarkId.get(mark.id);
const chemistryOf = (document: ChemDraftDocument) => molecules(document).map(molecule => ({
  formula: molecule.chemistry?.formula, totalCharge: molecule.chemistry?.totalCharge,
  atoms: molecule.atoms.map(atom => [atom.id, atom.element, atom.formalCharge, atom.markCharge ?? 0, atom.markRadicals ?? 0])
}));
const spot = (mark: ElectronMarkObject) => [mark.x, mark.y, mark.rotation, mark.width, mark.height];

/**
 * Whether some place on the circle about the mark's atom, at its distance, is clear of letters, bond lines and
 * other marks (a 1-degree sampling, each judged by the engine's own test and the independent ones above), and nearer
 * its own atom than any other (the mark tools' lead, `electronMarkOwnLeadMarginPx`, or at least a plain lead), by a
 * margin the search's 2.5-degree steps cannot miss: the sweep asks a mark to be clear only where one exists.
 */
function freeSpotExists(document: ChemDraftDocument, mark: ElectronMarkObject): boolean {
  const molecule = molecules(document)[0], found = owner(document, mark)!;
  const points = molecule.atoms.map(candidate => ({ id: candidate.id, ...transformPointForObject(molecule, candidate) }));
  const atom = points.find(candidate => candidate.id === found.atomId)!;
  const c = centerOf(mark), radius = Math.hypot(c.x - atom.x, c.y - atom.y), start = Math.atan2(c.y - atom.y, c.x - atom.x);
  for (let degree = 0; degree < 360; degree++) {
    const angle = start + degree * Math.PI / 180;
    const at = { x: atom.x + Math.cos(angle) * radius, y: atom.y + Math.sin(angle) * radius };
    const candidate = { ...markCenteredAt(mark, at), rotation: mark.markKind === "lone-pair" ? mark.rotation + degree : mark.rotation };
    const lead = Math.min(...points.filter(other => other.id !== atom.id).map(other => Math.hypot(at.x - other.x, at.y - other.y))) - radius;
    if (lead > 0.5 && !electronMarkMeetsLabelInk(molecule, candidate) && letterGap(document, candidate) > 2 && bondGap(document, candidate) > 4 &&
      markGap(document, candidate, marksOf(document)) > 2) return true;
  }
  return false;
}

describe("a mark gives way to a letter, and only to a letter", () => {
  /** The numbers the report quotes: how far marks end from their rigid place, and how often none is free. */
  const sweep = { cases: 0, moved: 0, notFree: 0, farthest: 0, total: 0, onLetter: { before: 0, after: 0 } };

  it.each(MOLECULES.flatMap(([name, smiles]) => KINDS.map(kind => ({ name, smiles, kind }))))(
    "$name, $kind: after every turn of every start, no mark that was clear meets a letter, a bond or another mark; preview equals commit",
    ({ smiles, kind }) => {
      for (const start of STARTS) {
        const before = drawing(smiles, kind, start);
        const mark = marksOf(before)[0], was = chemistryOf(before);
        // Placed by the charge tool, the mark is clear of everything (the sweep asks only that of a mark that was).
        expect(meetsAnything(before, mark), `${smiles} from ${start}: the tool's mark starts clear`).toBe(false);
        for (const degrees of TURNS) {
          const { preview, commit } = turnedBy(before, degrees);
          const label = `${smiles} ${kind} from ${start} turned ${degrees}`;
          // The release commits what the preview showed, mark for mark.
          expect(marksOf(commit).map(spot), `${label}: preview equals commit`).toEqual(marksOf(preview).map(spot));
          const after = marksOf(commit)[0];
          // Owner, charge, radical count and the formula never change.
          expect(owner(commit, after), `${label}: owner`).toEqual(owner(before, mark));
          expect(after.anchor, `${label}: anchor`).toEqual(mark.anchor);
          expect({ kind: after.markKind, charge: after.charge, radical: after.radical }, `${label}: mark`)
            .toEqual({ kind: mark.markKind, charge: mark.charge, radical: mark.radical });
          expect(chemistryOf(commit), `${label}: chemistry`).toEqual(was);
          // Where the rigid place meets a letter the mark has given way, and ends clear where a free spot exists.
          const rigid = marksOf(workflow.normalizeCommittedDocument(workflow.rotateDocumentObjectsAroundPoint(before, [molecules(before)[0].id], CENTER, degrees)))[0];
          sweep.cases += 1;
          // A mark whose drawn ink is a clear pixel off every letter box (read from the render) cannot meet a letter by the
          // engine's glyph ink, which is never nearer than the box: it must not move. One that meets a letter
          // by the engine's glyph ink, or overlaps a letter box, must move where a clear spot exists.
          const rigidMeetsLetter = letterGap(commit, rigid) < 0 || electronMarkMeetsLabelInk(molecules(commit)[0], rigid);
          if (rigidMeetsLetter) sweep.onLetter.before += 1;
          if (!inkOnLetter(commit, rigid)) {
            expect(spot(after), `${label}: its drawn ink is clear of every letter, so the offset stays exactly rigid`).toEqual(spot(rigid));
            continue;
          }
          if (!rigidMeetsLetter) continue;
          const away = Math.hypot(centerOf(after).x - centerOf(rigid).x, centerOf(after).y - centerOf(rigid).y);
          if (spot(after).join() === spot(rigid).join()) {
            // It stays on the letter only where no clear spot exists (the sampling below finds none either).
            sweep.notFree += 1;
            expect(freeSpotExists(commit, rigid), `${label}: it stayed on a letter though a clear spot exists`).toBe(false);
            continue;
          }
          sweep.moved += 1;
          sweep.farthest = Math.max(sweep.farthest, away);
          sweep.total += away;
          const atom = transformPointForObject(molecules(commit)[0], molecules(commit)[0].atoms.find(candidate => candidate.id === owner(commit, after)!.atomId)!);
          expect(Math.hypot(centerOf(after).x - atom.x, centerOf(after).y - atom.y), `${label}: same distance from its atom`)
            .toBeCloseTo(Math.hypot(centerOf(rigid).x - atom.x, centerOf(rigid).y - atom.y), 6);
          // It is clear of letters, bonds and marks now.
          if (meetsAnything(commit, after)) sweep.onLetter.after += 1;
          expect(meetsAnything(commit, after), `${label}: clear of letters, bonds and marks`).toBe(false);
        }
      }
    });

  it("reports the sweep", () => {
    const mean = sweep.moved ? sweep.total / sweep.moved : 0;
    console.info(`marks give way: ${sweep.cases} turns, the rigid place met a letter in ${sweep.onLetter.before}; ` +
      `${sweep.moved} marks moved, on average ${mean.toFixed(2)} px (farthest ${sweep.farthest.toFixed(2)} px) from the rigid place; ` +
      `no free spot in ${sweep.notFree}; still on a letter after ${sweep.onLetter.after}`);
    expect(sweep.cases).toBe(MOLECULES.length * KINDS.length * STARTS.length * TURNS.length);
    expect(sweep.onLetter.after).toBe(0);
  });
});

describe("what turns a mark off a letter", () => {
  const pyrrole = (kind: Kind, start = 0) => drawing("c1cc[nH]c1", kind, start);
  /** Every edit of the owner's list, as the app runs it, returning the document before and its commit. */
  const edits: ReadonlyArray<readonly [string, (before: ChemDraftDocument) => ChemDraftDocument]> = [
    ["a turn of 30 degrees", before => turnedBy(before, 30).commit],
    ["Rotate 90", before => turnedBy(before, 90).commit],
    ["Rotate 180", before => turnedBy(before, 180).commit],
    ["Flip Horizontal", before => {
      const selected = select(before, [molecules(before)[0].id]);
      const flipped = workflow.flipDocumentObjectsAroundPoint(selected, [molecules(before)[0].id], CENTER, "horizontal");
      return committed(selected, resolveElectronMarksInSelectionTransform(selected, flipped, { motion: "mirror" }).document, flipChemistry("flip"));
    }],
    ["Flip Vertical", before => {
      const selected = select(before, [molecules(before)[0].id]);
      const flipped = workflow.flipDocumentObjectsAroundPoint(selected, [molecules(before)[0].id], CENTER, "vertical");
      return committed(selected, resolveElectronMarksInSelectionTransform(selected, flipped, { motion: "mirror" }).document, flipChemistry("flip"));
    }]
  ];

  it.each(KINDS.flatMap(kind => edits.map(([name, edit]) => ({ kind, name, edit }))))(
    "$kind after $name: clear of letters, bonds and marks, with the owner, charge and formula as they were",
    ({ kind, edit }) => {
      for (const start of STARTS) {
        const before = pyrrole(kind, start), mark = marksOf(before)[0], after = edit(before);
        const next = marksOf(after)[0];
        expect(owner(after, next)).toEqual(owner(before, mark));
        expect(chemistryOf(after)).toEqual(chemistryOf(before));
        if (freeSpotExists(after, { ...next })) expect(meetsAnything(after, next), `from ${start}`).toBe(false);
      }
    });

  it.each(KINDS)("an arrow key on the neighbor atom turns the stationary %s off the letters that its H now writes", kind => {
    let moved = 0;
    for (const start of STARTS) {
      const before = pyrrole(kind, start), molecule = molecules(before)[0], mark = marksOf(before)[0];
      const n = molecule.atoms.find(atom => atom.id === owner(before, mark)!.atomId)!;
      for (const neighbor of molecule.bonds.filter(bond => bond.fromAtomId === n.id || bond.toAtomId === n.id)
        .map(bond => bond.fromAtomId === n.id ? bond.toAtomId : bond.fromAtomId)) {
        for (const [dx, dy] of [[10, 0], [-10, 0], [0, 10], [0, -10], [0, 40]]) {
          const target = { objectId: molecule.id, kind: "atom" as const, atomId: neighbor };
          const nudged = workflow.moveNativeMoleculeParts(before, target, { x: dx, y: dy });
          const preview = resolveElectronMarksAfterMoleculePartMove(before, nudged).document;
          const after = committed(before, preview);
          const next = marksOf(after)[0];
          expect(marksOf(after).map(spot), "preview equals commit").toEqual(marksOf(preview).map(spot));
          expect(owner(after, next)).toEqual(owner(before, mark));
          expect(chemistryOf(after)).toEqual(chemistryOf(before));
          // The N did not move: the mark moves only if a letter would land on it.
          const rigid = marksOf(nudged)[0];
          if (spot(next).join() !== spot(rigid).join()) {
            moved += 1;
            expect(electronMarkMeetsLabelInk(molecules(nudged)[0], rigid) || inkOnLetter(nudged, rigid), "it moved only for a letter").toBe(true);
            expect(meetsAnything(after, next)).toBe(false);
          } else if (!meetsAnything(nudged, rigid) || !freeSpotExists(nudged, rigid)) {
            expect(spot(next)).toEqual(spot(mark));
          }
        }
      }
    }
    // A charge's sign is the big one: some nudges of the neighbor put a letter on it. Never a rigid-place surprise.
    if (kind === "charge") expect(moved, "some nudges do put a letter on the sign").toBeGreaterThan(0);
  });

  it("a second charge on the atom (2+) turns off the letters the bigger sign would meet, and the first mark's owner stays", () => {
    for (const start of STARTS) {
      const before = pyrrole("charge", start), molecule = molecules(before)[0], n = nitrogenOf(molecule), mark = marksOf(before)[0];
      const second = workflow.applyChargeToolAtNativeAtom(before, 1, { objectId: molecule.id, kind: "atom", atomId: n.id, distanceToPointer: 0 });
      const after = committed(before, second, { kind: "preserve", operation: "charge", editedMoleculeIds: [molecule.id] });
      const next = marksOf(after)[0];
      expect(marksOf(after)).toHaveLength(1);
      expect(owner(after, next)).toEqual(owner(before, mark));
      expect(next.charge).toBe(2);
      // The bigger sign was clear of every letter before, and is clear of the ones the atom writes now.
      if (freeSpotExists(after, next)) expect(meetsAnything(after, next), `from ${start}`).toBe(false);
    }
  });
});

describe("a mark beside a typed NH gives way to the H the label writes, as beside the ring's own N", () => {
  // The label typed with the text tool ("NH", "HN") is laid out as the element label with the same letters, so on a turn its H may stand
  // where the mark, which turns rigidly, now is. The review of that change turned benzene with an NH typed at its bottom vertex and the
  // charge tool's + on it (select all, Rotate Molecule 30 degrees, or a flip) and found the H across the sign.
  type Ring = "benzene" | "cyclopentane";
  /** A ring at the page's centre with its lowest vertex labelled as the label editor stores `typed` (literal), or keyed as an N when none is
   * given, turned `start` degrees, with `kind` of mark put on that atom by the charge tool. */
  function ringWithMark(ring: Ring, typed: string | undefined, kind: Kind, start = 0): ChemDraftDocument {
    let document = workflow.normalizeCommittedDocument(workflow.insertNativeTemplateMolecule(workflow.createPhase4Document("Typed NH marks"), CENTER, ring));
    const molecule = molecules(document)[0];
    const lowest = molecule.atoms.reduce((low, atom) => transformPointForObject(molecule, atom).y > transformPointForObject(molecule, low).y ? atom : low);
    const target = { objectId: molecule.id, kind: "atom" as const, atomId: lowest.id, distanceToPointer: 0 };
    document = workflow.normalizeCommittedDocument(workflow.applyNativeAtomElementTarget(document, target, typed ?? "N", typed ? { literal: true } : {}));
    if (start) document = workflow.normalizeCommittedDocument(workflow.rotateDocumentObjectsAroundPoint(document, [molecule.id], CENTER, start));
    return workflow.normalizeCommittedDocument(workflow.applyChargeToolAtNativeAtom(document, kind === "charge" ? 1 : { kind }, target));
  }
  /** Select all, as the user does before Rotate Molecule or a flip. */
  const everything = (document: ChemDraftDocument) => select(document, document.pages[0].objects.map(object => object.id));
  const typedAtom = (document: ChemDraftDocument) => molecules(document)[0].atoms.find(atom => atom.labelLiteral === true || atom.element === "N")!;
  const labelOf = (document: ChemDraftDocument) => planMoleculeAtomLabels(molecules(document)[0]).find(plan => plan.atom.id === typedAtom(document).id)!;
  /** Rotate Molecule by `degrees` with everything selected, as the app runs it: the preview, and what its release commits. */
  function turnedAll(start: ChemDraftDocument, degrees: number) {
    const selected = everything(start), ids = selected.selection.objectIds;
    const preview = resolveElectronMarksInSelectionTransform(selected, workflow.rotateDocumentObjectsAroundPoint(selected, ids, CENTER, degrees), { motion: "turn" });
    return { selected, preview: preview.document, commit: committed(selected, preview.document, selectionTransformChemistry("rotate", preview.independentlyMovedMarkIds)) };
  }
  /** A flip of everything selected. */
  function flippedAll(start: ChemDraftDocument, axis: "horizontal" | "vertical") {
    const selected = everything(start);
    const flipped = workflow.flipDocumentObjectsAroundPoint(selected, selected.selection.objectIds, CENTER, axis);
    const preview = resolveElectronMarksInSelectionTransform(selected, flipped, { motion: "mirror" }).document;
    return { selected, preview, commit: committed(selected, preview, flipChemistry("flip")) };
  }

  it.each(KINDS.flatMap(kind => ["NH", "HN"].map(typed => ({ kind, typed }))))(
    "$kind beside a typed $typed in benzene: after every turn of every start, and every flip, it meets no letter, bond or mark where a free spot exists",
    ({ kind, typed }) => {
      const seen = { cases: 0, moved: 0, rigidOnLetter: 0, afterOnLetter: 0, hOnMark: 0 };
      for (const start of STARTS) {
        const before = ringWithMark("benzene", typed, kind, start), mark = marksOf(before)[0], was = chemistryOf(before);
        expect(typedAtom(before).element, "the label is stored as typed").toBe(typed);
        expect(meetsAnything(before, mark), `from ${start}: the tool's mark starts clear`).toBe(false);
        const gestures = [...TURNS.map(degrees => ({ name: `turned ${degrees}`, ...turnedAll(before, degrees), rigid: marksOf(workflow.normalizeCommittedDocument(
          workflow.rotateDocumentObjectsAroundPoint(before, [molecules(before)[0].id], CENTER, degrees)))[0] })),
        ...(["horizontal", "vertical"] as const).map(axis => ({ name: `flipped ${axis}`, ...flippedAll(before, axis), rigid: marksOf(workflow.normalizeCommittedDocument(
          workflow.flipDocumentObjectsAroundPoint(before, [molecules(before)[0].id], CENTER, axis)))[0] }))];
        for (const { name, preview, commit, rigid } of gestures) {
          const label = `${typed} ${kind} from ${start} ${name}`, after = marksOf(commit)[0];
          seen.cases += 1;
          expect(marksOf(commit).map(spot), `${label}: preview equals commit`).toEqual(marksOf(preview).map(spot));
          expect(owner(commit, after), `${label}: owner`).toEqual(owner(before, mark));
          expect(chemistryOf(commit), `${label}: chemistry`).toEqual(was);
          expect(typedAtom(commit).element, `${label}: the label stays as typed`).toBe(typed);
          const plan = labelOf(commit), moved = plan.labelAnchor?.hydrogens !== undefined;
          const rigidOnLetter = letterGap(commit, rigid) < 0 || electronMarkMeetsLabelInk(molecules(commit)[0], rigid);
          if (rigidOnLetter) seen.rigidOnLetter += 1;
          if (rigidOnLetter && moved) seen.hOnMark += 1;
          if (moved) seen.moved += 1;
          if (!rigidOnLetter) continue;
          if (spot(after).join() === spot(rigid).join()) {
            expect(freeSpotExists(commit, rigid), `${label}: it stayed on a letter though a clear spot exists`).toBe(false);
            continue;
          }
          if (meetsAnything(commit, after)) seen.afterOnLetter += 1;
          expect(meetsAnything(commit, after), `${label}: clear of letters, bonds and marks`).toBe(false);
        }
      }
      console.info(`${typed} ${kind} in benzene: ${seen.cases} gestures, the H moved off the centered label in ${seen.moved}; the rigid mark met a letter in ${seen.rigidOnLetter} ` +
        `(${seen.hOnMark} with the H moved); met a letter after the step in ${seen.afterOnLetter}`);
      // The H writes itself beside the mark at some turns (without the typed label laid out as the element's it never moves), and the mark gives way.
      expect(seen.moved).toBeGreaterThan(0);
      if (kind === "charge") expect(seen.hOnMark, "some turns put the H on the rigid sign").toBeGreaterThan(0);
      expect(seen.afterOnLetter).toBe(0);
    });

  it.each([["charge", "NH2"], ["lone-pair", "NH"]] as const)("%s ends where it ends beside the ring's own N after every turn and flip, a typed %s in a five-ring against the N it is drawn as", (kind, text) => {
    // The same drawing but for the label: the keyed N draws the letters typed here (a + on an N gives it a second H), so every mark must end alike.
    for (const start of STARTS) {
      const keyed = ringWithMark("cyclopentane", undefined, kind, start), typed = ringWithMark("cyclopentane", text, kind, start);
      expect(labelOf(typed).label, `from ${start}`).toBe(labelOf(keyed).label);
      expect(labelOf(typed).layout, `from ${start}`).toEqual(labelOf(keyed).layout);
      expect(marksOf(typed).map(spot), `from ${start}: the tool puts the mark where it puts it on the N`).toEqual(marksOf(keyed).map(spot));
      for (const degrees of TURNS) {
        const [one, other] = [turnedAll(typed, degrees).commit, turnedAll(keyed, degrees).commit];
        expect(marksOf(one).map(spot), `from ${start} turned ${degrees}`).toEqual(marksOf(other).map(spot));
        expect([labelOf(one).label, labelOf(one).labelAnchor, labelOf(one).layout], `from ${start} turned ${degrees}: the label`)
          .toEqual([labelOf(other).label, labelOf(other).labelAnchor, labelOf(other).layout]);
      }
      for (const axis of ["horizontal", "vertical"] as const) {
        expect(marksOf(flippedAll(typed, axis).commit).map(spot), `from ${start} flipped ${axis}`).toEqual(marksOf(flippedAll(keyed, axis).commit).map(spot));
      }
    }
  });

  it("a full circle in one drag ends exactly where it began, however the frames before it ran, beside a typed NH too", () => {
    for (const kind of KINDS) for (const typed of ["NH", "HN"]) {
      const start = ringWithMark("benzene", typed, kind), mark = marksOf(start)[0];
      // One drag is every frame computed from the document at its start (`drag.startDocument`); the last is the full circle.
      let last = start;
      for (const degrees of [37, 91, 150, 233, 301, 360]) last = turnedAll(start, degrees).commit;
      const home = marksOf(last)[0];
      expect(centerOf(home).x, `${kind} ${typed}`).toBeCloseTo(centerOf(mark).x, 9);
      expect(centerOf(home).y, `${kind} ${typed}`).toBeCloseTo(centerOf(mark).y, 9);
      expect(home.rotation, `${kind} ${typed}`).toBeCloseTo(mark.rotation, 9);
    }
  });
});

describe("what stays where it is", () => {
  it("a mark put on a letter by hand stays exactly rigid when its molecule turns", () => {
    for (const kind of KINDS) {
      let before = drawing("c1cc[nH]c1", kind), molecule = molecules(before)[0];
      const mark = marksOf(before)[0], n = molecule.atoms.find(atom => atom.id === owner(before, mark)!.atomId)!;
      // Drag the mark onto the N's own letter (the user's choice), an independent move of the mark.
      const plan = planMoleculeAtomLabels(molecule).find(candidate => candidate.atom.id === n.id)!;
      const onLetter = { x: plan.anchor.x + 3, y: plan.anchor.y + 3 };
      before = workflow.normalizeCommittedDocument({ ...before, pages: before.pages.map(page => ({ ...page, objects: page.objects.map(object =>
        object.id === mark.id ? { ...markCenteredAt(mark, onLetter), anchor: { kind: "atom" as const, objectId: molecule.id, atomId: n.id }, atomAssociation: "explicit" as const } : object) })) } as ChemDraftDocument);
      molecule = molecules(before)[0];
      const placed = marksOf(before)[0];
      expect(electronMarkMeetsLabelInk(molecule, placed) || inkOnLetter(before, placed), `${kind}: the mark is on a letter by hand`).toBe(true);
      const atom = transformPointForObject(molecule, molecule.atoms.find(candidate => candidate.id === n.id)!);
      for (const degrees of [30, 90, 137, 180, 270]) {
        const { preview, commit } = turnedBy(before, degrees);
        const next = marksOf(commit)[0], radians = degrees * Math.PI / 180;
        // It met a letter before the edit, so it is left alone: turned exactly with its atom, and nothing else.
        const offset = { x: centerOf(placed).x - atom.x, y: centerOf(placed).y - atom.y };
        const turnedAtom = transformPointForObject(molecules(commit)[0], molecules(commit)[0].atoms.find(candidate => candidate.id === n.id)!);
        expect(centerOf(next).x, `${kind} ${degrees}: x`).toBeCloseTo(turnedAtom.x + offset.x * Math.cos(radians) - offset.y * Math.sin(radians), 6);
        expect(centerOf(next).y, `${kind} ${degrees}: y`).toBeCloseTo(turnedAtom.y + offset.x * Math.sin(radians) + offset.y * Math.cos(radians), 6);
        expect(marksOf(commit).map(spot)).toEqual(marksOf(preview).map(spot));
      }
    }
  });

  it("a mark the operation moved by itself (independentlyMovedMarkIds) is not corrected", () => {
    const before = drawing("c1cc[nH]c1", "charge", 0), mark = marksOf(before)[0], molecule = molecules(before)[0];
    // Every turn at which the rigid mark meets a letter: declare it independent, and the step leaves it where the move put it.
    let checked = 0;
    for (let degrees = 10; degrees < 360; degrees += 10) {
      const selected = select(before, [molecule.id]);
      const turned = workflow.rotateDocumentObjectsAroundPoint(selected, [molecule.id], CENTER, degrees);
      const rigid = marksOf(turned)[0];
      if (!electronMarkMeetsLabelInk(molecules(turned)[0], rigid)) continue;
      const followed = workflow.followElectronMarksWithMovedAtoms(selected, turned, { independentlyMovedMarkIds: new Set([mark.id]) }).document;
      expect(spot(marksOf(followed)[0]), `${degrees}`).toEqual(spot(rigid));
      checked += 1;
    }
    expect(checked, "some turns put a letter on the rigid mark").toBeGreaterThan(0);
  });

  it("opening, saving and exporting never move a mark off a letter: the step is the commit funnel's alone", () => {
    const before = drawing("c1cc[nH]c1", "charge", 0), molecule = molecules(before)[0];
    const turned = workflow.rotateDocumentObjectsAroundPoint(select(before, [molecule.id]), [molecule.id], CENTER, 90);
    // A file as saved (rigid, on a letter) comes back as it was: normalization reads no mark off a letter.
    const rigid = marksOf(turned)[0];
    expect(electronMarkMeetsLabelInk(molecules(turned)[0], rigid) || inkOnLetter(turned, rigid)).toBe(true);
    expect(spot(marksOf(workflow.normalizeCommittedDocument(turned))[0])).toEqual(spot(rigid));
  });
});

describe("turning there and back", () => {
  it("a full circle in one drag ends exactly where it began, however the frames before it ran", () => {
    for (const [, smiles] of MOLECULES) for (const kind of KINDS) {
      const start = drawing(smiles, kind, 0), mark = marksOf(start)[0];
      // One drag is every frame computed from the document at its start (`drag.startDocument`).
      let last = start;
      for (const degrees of [37, 91, 150, 233, 301, 360]) last = turnedBy(start, degrees).commit;
      const home = marksOf(last)[0];
      expect(centerOf(home).x).toBeCloseTo(centerOf(mark).x, 9);
      expect(centerOf(home).y).toBeCloseTo(centerOf(mark).y, 9);
      expect(home.rotation).toBeCloseTo(mark.rotation, 9);
    }
  });

  // Own 60 s limit: it turns every molecule, mark, start and angle there and back, which takes about 10 s on the
  // Windows CI computer and once took 20.8 s there, over the 20 s limit vitest.config.ts sets for CI.
  it("two steps there and back: reports how far the mark ends from where it began", () => {
    // Two commits: +angle, then -angle from the first's result. The first may turn the mark off a letter, and the
    // second turns that spot back rigidly, so it ends the same angle off its start; that angle is the number.
    let cases = 0, same = 0, worst = 0;
    for (const [, smiles] of MOLECULES) for (const kind of KINDS) for (const start of STARTS) for (const degrees of TURNS) {
      const first = drawing(smiles, kind, start), mark = marksOf(first)[0];
      const there = turnedBy(first, degrees).commit;
      const back = turnedBy(there, -degrees).commit;
      const home = marksOf(back)[0];
      const off = Math.hypot(centerOf(home).x - centerOf(mark).x, centerOf(home).y - centerOf(mark).y);
      cases += 1;
      if (off < 1e-6) same += 1;
      worst = Math.max(worst, off);
      expect(owner(back, home)).toEqual(owner(first, mark));
      expect(chemistryOf(back)).toEqual(chemistryOf(first));
    }
    console.info(`there and back in two steps: ${same} of ${cases} end exactly where they began; the farthest ends ${worst.toFixed(2)} px away`);
    expect(same).toBeGreaterThan(0);
  }, 60_000);
});
