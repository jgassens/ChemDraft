// Review of the step that turns a mark off a letter (owner decision 2026-12-23: a mark slides about its own atom to a
// free spot when a letter would land on it, keeps its atom and its distance, and moves only then). One group of tests per
// finding, each failing on the step as it first shipped:
//   1. a mark moves only for the ink it draws (a radical's 2.1 px dot, a lone pair's two dots), not for a 6.3 px footprint;
//   2. a gesture is resolved once: the release commits what the last preview showed, at 64 corrected marks and beyond;
//   3. a corrected spot keeps the mark tools' lead over the other atoms (`electronMarkOwnLeadMarginPx`);
//   4. a spot the page edge would push aside is not a free spot;
//   5. a mark whose id another object of the document bears is left alone (a patch names its object by id alone);
//   7. a charge added or removed changes the label: every mark that stands before and after is judged against both.
// (6, the chain tool's preview, is in electronMarksGiveWayToLetters.dom.test.tsx; 8 in rotateMoleculeWithMarks.dom.test.ts.)
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ChemDraftDocument, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { electronMarkMeetsLabelInk, electronMarkOwnLeadMarginPx, planMoleculeAtomLabels, transformPointForObject } from "@chemdraft/layout-engine";
import { depictSmiles2D, ensureOclResources } from "@chemdraft/ocl-adapter";
import * as workflow from "./documentWorkflow";
import { CHEMISTRY_EDIT, PRESERVE_CHEMISTRY, flipChemistry, selectionTransformChemistry, type CommitChemistryPolicy } from "./commitChemistryGuard";
import { resolveElectronMarksAfterMoleculePartMove, resolveElectronMarksInSelectionTransform } from "./electronMarkDrop";
import { inkGapToLetters, renderedDiscs } from "./testSupport/markInk";

type Point = { x: number; y: number };
type Kind = "charge" | "lone-pair" | "radical-dot";
const KINDS: readonly Kind[] = ["charge", "lone-pair", "radical-dot"];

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
const spot = (mark: ElectronMarkObject) => [mark.x, mark.y, mark.rotation, mark.width, mark.height];
const ownerOf = (document: ChemDraftDocument, mark: ElectronMarkObject) =>
  workflow.committedElectronMarkAssignments(document.pages[0]).anchorByMarkId.get(mark.id);
const atomPoint = (molecule: MoleculeObject, atomId: string): Point =>
  transformPointForObject(molecule, molecule.atoms.find(atom => atom.id === atomId)!);

/** The atom the charge tool puts its mark on: the nitrogen that writes an H, else the first nitrogen. */
function nitrogenOf(molecule: MoleculeObject) {
  const writesH = new Set(planMoleculeAtomLabels(molecule).filter(plan => /H/.test(plan.label)).map(plan => plan.atom.id));
  return molecule.atoms.find(atom => atom.element === "N" && writesH.has(atom.id)) ?? molecule.atoms.find(atom => atom.element === "N")!;
}

/** `smiles` drawn at `at`, turned `start` degrees about it, with `kind` of mark put on its nitrogen by the charge tool, added to `document`. */
function addMolecule(document: ChemDraftDocument, smiles: string, kind: Kind, at: Point, start = 0): ChemDraftDocument {
  let next = workflow.normalizeCommittedDocument(workflow.insertSmilesMolecule(document, at, depictSmiles2D(smiles), smiles));
  const id = molecules(next).at(-1)!.id;
  if (start) next = workflow.normalizeCommittedDocument(workflow.rotateDocumentObjectsAroundPoint(next, [id], at, start));
  const molecule = molecules(next).find(candidate => candidate.id === id)!;
  return workflow.normalizeCommittedDocument(workflow.applyChargeToolAtNativeAtom(next, kind === "charge" ? 1 : { kind },
    { objectId: id, kind: "atom", atomId: nitrogenOf(molecule).id, distanceToPointer: 0 }));
}
const drawing = (smiles: string, kind: Kind, start = 0, at: Point = { x: 300, y: 300 }) =>
  addMolecule(workflow.createPhase4Document("Marks give way, review"), smiles, kind, at, start);

/** What the app records for an edit: the commit funnel's mark steps on the edit's own result, then normalization. */
function committed(before: ChemDraftDocument, next: ChemDraftDocument, policy: CommitChemistryPolicy = PRESERVE_CHEMISTRY): ChemDraftDocument {
  return workflow.normalizeCommittedDocument(
    workflow.clearElectronMarksOfNewBondsForCommit(before, workflow.carryElectronMarksWithMovedAtoms(before, next, policy), policy));
}

/**
 * A turn of every molecule of `start` by `degrees` about `pivot`: the preview the canvas shows (what a group drag resolves
 * from the drag's start), the release's own resolution of the same turn, and the document the release records from that
 * (`resolveElectronMarksInSelectionTransform`, then the funnel, as MainWindow's group-transform release runs them).
 */
function turnedBy(start: ChemDraftDocument, degrees: number, pivot: Point = { x: 300, y: 300 }) {
  const ids = molecules(start).map(molecule => molecule.id);
  const selected = select(start, ids);
  const raw = workflow.rotateDocumentObjectsAroundPoint(selected, ids, pivot, degrees);
  const preview = resolveElectronMarksInSelectionTransform(selected, raw, { motion: "turn" });
  const release = resolveElectronMarksInSelectionTransform(selected, raw, { motion: "turn" });
  const policy = selectionTransformChemistry("rotate", release.independentlyMovedMarkIds);
  return { selected, raw, preview: preview.document, commit: committed(selected, release.document, policy) };
}

/** The mark's ink as the page draws it, nearest letter by the render's own circles and the glyph boxes (below zero: it touches). */
const moleculeOfMark = (document: ChemDraftDocument, mark: ElectronMarkObject) =>
  molecules(document).find(molecule => mark.anchor.kind === "atom" && mark.anchor.objectId === molecule.id) ?? molecules(document)[0];
/** Whether the step's own measure says a letter lands on the mark (the marks it is asked to turn off: `electronMarkMeetsLabelInk`). */
const meets = (document: ChemDraftDocument, mark: ElectronMarkObject) => electronMarkMeetsLabelInk(moleculeOfMark(document, mark), mark);
const letterGap = (document: ChemDraftDocument, mark: ElectronMarkObject) =>
  inkGapToLetters(moleculeOfMark(document, mark), renderedDiscs(document.pages[0], mark));

/** The own-atom lead of a mark: its distance to the nearest atom that is not its own, less its distance to its own atom. */
function leadOf(document: ChemDraftDocument, mark: ElectronMarkObject): number {
  const found = ownerOf(document, mark)!;
  const points = molecules(document).flatMap(molecule => molecule.atoms.map(atom => ({ key: `${molecule.id}/${atom.id}`, ...transformPointForObject(molecule, atom) })));
  const own = points.find(point => point.key === `${found.objectId}/${found.atomId}`)!, c = centerOf(mark);
  return Math.min(...points.filter(point => point !== own).map(point => Math.hypot(c.x - point.x, c.y - point.y))) - Math.hypot(c.x - own.x, c.y - own.y);
}

describe("1. a mark moves only for the ink it draws", () => {
  // The step read every mark as a 6.3 px disc (`carriedElectronMarkInkRadius`), but a radical dot is drawn 2.1 px wide, and a
  // lone pair is two such dots with blank between them.
  it("CN pasted, turned 180, a radical on N, turned -90: the dot is clear of the letters, so it stays exactly where the turn put it", () => {
    const before = drawing("CN", "radical-dot", 180);
    const { raw, commit, preview } = turnedBy(before, -90);
    const rigid = marksOf(raw)[0], after = marksOf(commit)[0];
    const gap = letterGap(commit, rigid);
    console.info(`CN radical: the rigid dot's ink is ${gap.toFixed(2)} px off the letters; it ends ${Math.hypot(centerOf(after).x - centerOf(rigid).x, centerOf(after).y - centerOf(rigid).y).toFixed(2)} px from there`);
    expect(gap, "the dot's own ink is a clear pixel off every letter").toBeGreaterThanOrEqual(1);
    expect(spot(after)).toEqual(spot(rigid));
    expect(marksOf(preview).map(spot)).toEqual(marksOf(commit).map(spot));
  });

  it("no mark moves whose drawn ink was clear of the letters, over small amines, three kinds of mark, every start and turn", () => {
    const sweep = { cases: 0, needed: 0, moved: 0, movedClear: 0, byKind: { "charge": 0, "lone-pair": 0, "radical-dot": 0 } as Record<Kind, number> };
    for (const smiles of ["CN", "CCN", "CNC", "CC(C)N", "NC=O", "c1cc[nH]c1"]) for (const kind of KINDS) {
      for (let start = 0; start < 360; start += 45) {
        const before = drawing(smiles, kind, start), mark = marksOf(before)[0];
        for (let degrees = 15; degrees < 360; degrees += 30) {
          const { raw, commit } = turnedBy(before, degrees);
          const rigid = marksOf(raw)[0], after = marksOf(commit)[0];
          const moved = spot(after).join() !== spot(rigid).join();
          const clear = letterGap(commit, rigid) >= 1;
          sweep.cases += 1;
          if (!clear) sweep.needed += 1;
          if (moved) sweep.moved += 1;
          if (moved && clear) { sweep.movedClear += 1; sweep.byKind[kind] += 1; }
          expect(ownerOf(commit, after), `${smiles} ${kind} ${start}/${degrees}: owner`).toEqual(ownerOf(before, mark));
        }
      }
    }
    console.info(`moves by ink, ${sweep.cases} turns: ${sweep.needed} put a letter on the drawn ink, ${sweep.moved} marks moved, ${sweep.movedClear} of them with their drawn ink clear (${JSON.stringify(sweep.byKind)})`);
    expect(sweep.needed, "the sweep does put letters on marks").toBeGreaterThan(0);
    expect(sweep.movedClear, "no mark moved whose drawn ink was clear of the letters").toBe(0);
  });
});

describe("2. a gesture is resolved once: the release commits what the last preview showed", () => {
  /** Pyrroles in rows from (80, 120), `columns` to a row, 90 px apart, each with a + on its N. */
  function pyrroles(count: number, columns: number, spacing = 90, kind: Kind = "charge"): ChemDraftDocument {
    let document = workflow.createPhase4Document("Many marks");
    for (let index = 0; index < count; index += 1) {
      document = addMolecule(document, "c1cc[nH]c1", kind, { x: 80 + (index % columns) * spacing, y: 120 + Math.floor(index / columns) * spacing });
    }
    return document;
  }
  /** The turn at which the most marks of `document` meet a letter, by degrees (a 1-degree scan of the rigid turn). */
  function worstTurn(document: ChemDraftDocument): number {
    const ids = molecules(document).map(molecule => molecule.id);
    let best = 0, bestCount = -1;
    for (let degrees = 5; degrees < 360; degrees += 5) {
      const turned = workflow.rotateDocumentObjectsAroundPoint(select(document, ids), ids, { x: 300, y: 300 }, degrees);
      const count = marksOf(turned).filter(mark => meets(turned, mark)).length;
      if (count > bestCount) { best = degrees; bestCount = count; }
    }
    return best;
  }
  const turnOf = (document: ChemDraftDocument) => {
    const degrees = worstTurn(document);
    return { degrees, ...turnedBy(document, degrees) };
  };

  it("seven charged pyrroles turned together: all seven are turned off their letters in the preview, and the release changes none", () => {
    const before = pyrroles(7, 7, 100);
    const { degrees, raw, preview, commit } = turnOf(before);
    const onLetters = marksOf(raw).filter(mark => meets(raw, mark)).length;
    const stillOn = marksOf(preview).filter(mark => meets(preview, mark) || letterGap(preview, mark) < 0).length;
    console.info(`seven pyrroles turned ${degrees}: ${onLetters} signs on a letter at the rigid place, ${stillOn} still on one in the preview`);
    expect(onLetters).toBe(7);
    expect(stillOn, "every sign that needed it is turned off its letters in the one frame").toBe(0);
    expect(marksOf(commit).map(spot), "the release commits the last preview, mark for mark").toEqual(marksOf(preview).map(spot));
  });

  it("two rings close together, + on each N, both turned -45: the preview shows both signs where the release puts them", () => {
    let before = workflow.createPhase4Document("Two rings");
    before = addMolecule(before, "C1CCNCC1", "charge", { x: 300, y: 300 }, 240);
    before = addMolecule(before, "C1CCNCC1", "charge", { x: 360, y: 285 }, 180);
    const { raw, preview, commit } = turnedBy(before, -45, { x: 330, y: 292 });
    const farthest = Math.max(...marksOf(preview).map((mark, index) => Math.hypot(centerOf(mark).x - centerOf(marksOf(commit)[index]).x, centerOf(mark).y - centerOf(marksOf(commit)[index]).y)));
    console.info(`two rings: the release moves a sign ${farthest.toFixed(2)} px from the preview; at the rigid place ${marksOf(raw).filter(mark => meets(raw, mark)).length} signs are on a letter`);
    expect(marksOf(commit).map(spot), "preview equals commit").toEqual(marksOf(preview).map(spot));
    for (const mark of marksOf(preview)) expect(meets(preview, mark) || letterGap(preview, mark) < 0, "no sign is left on a letter where a spot exists").toBe(false);
  });

  it("a hundred charged pyrroles turned together: 64 signs are corrected, and the release changes none of the hundred", () => {
    const before = pyrroles(100, 10, 75);
    const { degrees, raw, preview, commit } = turnOf(before);
    const moved = marksOf(preview).filter((mark, index) => spot(mark).join() !== spot(marksOf(raw)[index]).join()).length;
    const needing = marksOf(raw).filter(mark => meets(raw, mark)).length;
    console.info(`a hundred pyrroles turned ${degrees}: ${needing} signs on a letter at the rigid place, ${moved} turned off by the one frame`);
    expect(needing, "more signs need turning off than one frame corrects").toBeGreaterThan(workflow.ELECTRON_MARK_LETTER_MAX_CORRECTED);
    // At most 64 are corrected (a sign with no free spot, or one the others' frames leave no room for, stays), and nearly 64 are.
    expect(moved).toBeLessThanOrEqual(workflow.ELECTRON_MARK_LETTER_MAX_CORRECTED);
    expect(moved).toBeGreaterThanOrEqual(workflow.ELECTRON_MARK_LETTER_MAX_CORRECTED - 8);
    expect(marksOf(commit).map(spot), "the release records the preview, the signs it did not reach too").toEqual(marksOf(preview).map(spot));
  });

  it("per frame: 200 marked rings turned together, and 64 marks corrected at once", () => {
    // Each frame of a drag is a new document (new molecule objects, whose letters and bonds are read afresh): a sample is one
    // frame at an angle of its own, resolved from the drag's start, as the preview does.
    const perFrame = (document: ChemDraftDocument, degrees: number, independent?: ReadonlySet<string>) => {
      const ids = molecules(document).map(molecule => molecule.id), selected = select(document, ids);
      const frames = Array.from({ length: 9 }, (_, index) => workflow.rotateDocumentObjectsAroundPoint(selected, ids, { x: 300, y: 300 }, degrees + index * 0.37));
      const samples = frames.map(raw => {
        const at = performance.now();
        if (independent) workflow.followElectronMarksWithMovedAtoms(selected, raw, { motion: "turn", independentlyMovedMarkIds: independent });
        else resolveElectronMarksInSelectionTransform(selected, raw, { motion: "turn" });
        return performance.now() - at;
      });
      return { median: samples.sort((a, b) => a - b)[4], frames, selected };
    };
    const rings = pyrroles(200, 15, 50), degrees = worstTurn(rings);
    const many = perFrame(rings, degrees), floor = perFrame(rings, degrees, new Set(marksOf(rings).map(mark => mark.id)));
    const sixtyFour = pyrroles(64, 8, 90), turn = worstTurn(sixtyFour);
    const sixty = perFrame(sixtyFour, turn);
    const corrected = marksOf(resolveElectronMarksInSelectionTransform(sixty.selected, sixty.frames[0], { motion: "turn" }).document)
      .filter((mark, index) => spot(mark).join() !== spot(marksOf(sixty.frames[0])[index]).join()).length;
    console.info(`per frame (median of 9 cold frames): 200 marked rings turned ${degrees} together ${many.median.toFixed(1)} ms (${floor.median.toFixed(1)} ms without the step); ` +
      `64 marked rings, ${corrected} corrected at once, turned ${turn}: ${sixty.median.toFixed(1)} ms`);
    expect(corrected, "a sweep that corrects most of 64 marks in one frame").toBeGreaterThanOrEqual(48);
    expect(many.median, "200 rings in a frame").toBeLessThan(250);
    expect(sixty.median, "64 marks in a frame").toBeLessThan(250);
  }, 60_000);
});

describe("3. a corrected sign keeps the mark tools' lead over the other atoms", () => {
  it("CCNCC, + on N, turned 45: the sign is nearer its own N than the carbons by the tools' margin", () => {
    const before = drawing("CCNCC", "charge", 0);
    const { commit } = turnedBy(before, 45);
    const molecule = molecules(commit)[0], mark = marksOf(commit)[0], found = ownerOf(commit, mark)!;
    const lead = leadOf(commit, mark);
    console.info(`CCNCC turned 45: the sign ends ${lead.toFixed(2)} px nearer its N than any other atom (the tools keep ${electronMarkOwnLeadMarginPx(molecule, found.atomId).toFixed(2)})`);
    expect(lead).toBeGreaterThanOrEqual(electronMarkOwnLeadMarginPx(molecule, found.atomId) - 1e-6);
  });

  it("over every turn of diethylamine and piperidine, any kind: a moved mark leads its own atom, by the margin where a spot that does exists", () => {
    const sweep = { moved: 0, short: 0 };
    for (const smiles of ["CCNCC", "C1CCNCC1"]) for (const kind of KINDS) for (let start = 0; start < 360; start += 60) {
      const before = drawing(smiles, kind, start);
      for (let degrees = 5; degrees < 360; degrees += 5) {
        const { raw, commit } = turnedBy(before, degrees);
        const rigid = marksOf(raw)[0], after = marksOf(commit)[0];
        if (spot(rigid).join() === spot(after).join()) continue;
        sweep.moved += 1;
        const lead = leadOf(commit, after), margin = electronMarkOwnLeadMarginPx(molecules(commit)[0], ownerOf(commit, after)!.atomId);
        expect(lead, `${smiles} ${kind} ${start}/${degrees}: nearer its own atom than any other`).toBeGreaterThan(0);
        if (lead < margin - 1e-6) sweep.short += 1;
      }
    }
    console.info(`${sweep.moved} marks moved; ${sweep.short} ended with a lead under the margin (no spot with the margin was free)`);
    expect(sweep.moved).toBeGreaterThan(0);
  });
});

describe("4. a spot the page would push aside is not a free spot", () => {
  /** `smiles` with a `kind` of mark on its N, drawn with the N at `at`, or undefined where the page keeps the molecule from standing so. */
  function nitrogenAt(smiles: string, kind: Kind, start: number, at: Point): ChemDraftDocument | undefined {
    const probe = drawing(smiles, kind, start), molecule = molecules(probe)[0], n = atomPoint(molecule, nitrogenOf(molecule).id);
    const placed = drawing(smiles, kind, start, { x: 300 + at.x - n.x, y: 300 + at.y - n.y });
    const standing = molecules(placed)[0], now = atomPoint(standing, nitrogenOf(standing).id);
    return Math.hypot(now.x - at.x, now.y - at.y) < 1e-6 ? placed : undefined;
  }

  it("NC=O with a circled + on N near the bottom of a 1056 px page, turned about its centre: a sign turned off a letter keeps its distance from N", () => {
    const sweep = { cases: 0, moved: 0, pushed: 0, nearest: Infinity, named: "" };
    for (const y of [1020, 1030, 1040, 1046]) for (let start = 0; start < 360; start += 15) {
      const document = nitrogenAt("NC=O", "charge", start, { x: 400, y });
      if (!document) continue;
      const molecule = molecules(document)[0];
      for (let degrees = 15; degrees < 360; degrees += 15) {
        const { raw, commit } = turnedBy(document, degrees, { x: molecule.x + molecule.width / 2, y: molecule.y + molecule.height / 2 });
        const rigid = marksOf(raw)[0], after = marksOf(commit)[0];
        const n = atomPoint(molecules(commit)[0], nitrogenOf(molecule).id);
        const distance = (mark: ElectronMarkObject) => Math.hypot(centerOf(mark).x - n.x, centerOf(mark).y - n.y);
        sweep.cases += 1;
        if (spot(after).join() === spot(rigid).join()) continue;
        sweep.moved += 1;
        if (Math.abs(distance(after) - distance(rigid)) > 1e-6) {
          sweep.pushed += 1;
          sweep.nearest = Math.min(sweep.nearest, distance(after));
          sweep.named ||= `N at y = ${y}, drawn turned ${start}, then turned ${degrees}: ${distance(rigid).toFixed(2)} px from N at the rigid place, ${distance(after).toFixed(2)} after`;
        }
        expect(distance(after), `N at y = ${y}, from ${start}, turned ${degrees}: a moved sign keeps its distance from N`).toBeCloseTo(distance(rigid), 6);
        expect(after.y + after.height, "and stands on the page").toBeLessThanOrEqual(1056 + 1e-6);
      }
    }
    console.info(`page edge: ${sweep.cases} turns, ${sweep.moved} signs turned off a letter, ${sweep.pushed} ended off their distance${sweep.named ? ` (first: ${sweep.named})` : ""}`);
    expect(sweep.moved, "signs are turned off a letter at the page edge").toBeGreaterThan(0);
  });
});

describe("5. a mark whose id is not unique in the document is left alone", () => {
  /** Two pages whose molecules and marks bear the same ids (object ids are unique only within a page, and a file may repeat them). */
  function twoPages(start: number) {
    const first = drawing("c1cc[nH]c1", "charge", 0), second = drawing("c1cc[nH]c1", "charge", start);
    return { first, second, both: { ...first, pages: [first.pages[0], { ...first.pages[0], id: "page_2", objects: second.pages[0].objects }] } as ChemDraftDocument };
  }

  it("a letter step on page 2 does not write the place it found there to the mark of page 1", () => {
    // Find a turn of page 2's molecule that puts a letter on its sign: the molecule turns, its sign follows and meets a letter.
    for (let start = 15; start < 360; start += 15) {
      const { first, second, both } = twoPages(0);
      const id = molecules(second)[0].id;
      const turned = workflow.rotateDocumentObjectsAroundPoint(select(second, [id]), [id], { x: 300, y: 300 }, start);
      if (letterGap(turned, marksOf(turned)[0]) >= 0) continue;
      const after = { ...both, pages: [both.pages[0], { ...both.pages[1]!, objects: turned.pages[0].objects }] } as ChemDraftDocument;
      const followed = workflow.followElectronMarksWithMovedAtoms(both, after, { motion: "turn" }).document;
      expect(followed.pages[0], `turn ${start}: page 1 is untouched`).toBe(both.pages[0]);
      expect(spot(marksOf(workflow.normalizeCommittedDocument({ ...followed, pages: [followed.pages[0]] }))[0]), "its sign is where it was").toEqual(spot(marksOf(first)[0]));
      return;
    }
    throw new Error("no turn put a letter on the sign");
  });

  it("a mark with a unique id on the same document is still turned off its letters", () => {
    const lone = drawing("c1cc[nH]c1", "charge", 0);
    for (let degrees = 15; degrees < 360; degrees += 15) {
      const { raw, commit } = turnedBy(lone, degrees);
      if (letterGap(raw, marksOf(raw)[0]) >= 0) continue;
      expect(spot(marksOf(commit)[0]), `turn ${degrees}`).not.toEqual(spot(marksOf(raw)[0]));
      return;
    }
    throw new Error("no turn put a letter on the sign");
  });
});

describe("7. a charge added or removed changes the label: every mark that stays is judged against the letters before and after", () => {
  /** Piperidine turned `start`, a radical on its N, then a circled + added to the same N, as the charge tool commits it. */
  function plusAdded(start: number) {
    const before = drawing("C1CCNCC1", "radical-dot", start);
    const molecule = molecules(before)[0], n = nitrogenOf(molecule);
    const next = workflow.applyChargeToolAtNativeAtom(before, 1, { objectId: molecule.id, kind: "atom", atomId: n.id, distanceToPointer: 0 });
    return { before, after: committed(before, next, CHEMISTRY_EDIT), molecule, n };
  }

  it("a radical on N, then a circled + added: the new letters do not cover the radical where a spot is free", () => {
    const sweep = { cases: 0, covered: 0 };
    for (let start = 0; start < 360; start += 15) {
      const { before, after } = plusAdded(start);
      const radical = marksOf(before)[0], kept = marksOf(after).find(mark => mark.id === radical.id)!;
      sweep.cases += 1;
      expect(kept.markKind).toBe("radical-dot");
      expect(ownerOf(after, kept)).toEqual(ownerOf(before, radical));
      // The sign the tool placed is clear by the tool's own rule; the radical must be too, by its drawn ink.
      if (electronMarkMeetsLabelInk(molecules(after)[0], kept) || letterGap(after, kept) < 0) sweep.covered += 1;
    }
    console.info(`+ added to a radical's N, ${sweep.cases} starts: the radical stands on a letter in ${sweep.covered}`);
    expect(sweep.covered).toBe(0);
  });

  it("the named case: piperidine turned 240, a radical on N, then a circled + added", () => {
    const { before, after } = plusAdded(240);
    const radical = marksOf(before)[0], kept = marksOf(after).find(mark => mark.id === radical.id)!;
    expect(electronMarkMeetsLabelInk(molecules(after)[0], kept), "the radical's ink is off the letters the + brings").toBe(false);
    expect(letterGap(after, kept)).toBeGreaterThanOrEqual(0);
  });

  it("a charge removed from an atom: the marks that stay are judged against the letters it wrote before and writes now", () => {
    const sweep = { cases: 0, covered: 0 };
    for (const kind of ["radical-dot", "lone-pair"] as const) for (let start = 0; start < 360; start += 15) {
      let before = drawing("C1CCNCC1", kind, start);
      const molecule = molecules(before)[0], n = nitrogenOf(molecule);
      before = committed(before, workflow.applyChargeToolAtNativeAtom(before, 1, { objectId: molecule.id, kind: "atom", atomId: n.id, distanceToPointer: 0 }), CHEMISTRY_EDIT);
      const plus = marksOf(before).find(mark => mark.markKind === "charge")!;
      const after = committed(before, workflow.deleteSelectedDocumentObjects(before, [plus.id]), CHEMISTRY_EDIT);
      for (const kept of marksOf(after)) {
        sweep.cases += 1;
        expect(ownerOf(after, kept)).toEqual(ownerOf(before, marksOf(before).find(mark => mark.id === kept.id)!));
        if (electronMarkMeetsLabelInk(molecules(after)[0], kept) || letterGap(after, kept) < 0) sweep.covered += 1;
      }
    }
    console.info(`+ removed, ${sweep.cases} marks that stay: ${sweep.covered} on a letter`);
    expect(sweep.covered).toBe(0);
  });
});

describe("the step against the rigid behavior it amends, over many drawings and gestures", () => {
  // The behavior before the step is the rigid rule: the same gesture with the step left out (`rigidOnly`). The step may
  // change a mark's place and (a lone pair) its angle, only where the mark's drawn ink was within a pixel of a letter there,
  // and nothing else of the document; the release commits the preview.
  const DRAWINGS = ["CN", "CCN", "CNC", "NC=O", "CCNCC", "C1CCNCC1", "c1cc[nH]c1", "c1ccc2[nH]ccc2c1", "c1cnc[nH]1"];
  const PIVOT = { x: 300, y: 300 };
  type Gesture = { name: string; run: (before: ChemDraftDocument) => { raw: ChemDraftDocument; preview: ChemDraftDocument; commit: ChemDraftDocument };
    /** The gesture as it ran before the step: the marks followed their atoms by the rigid rule alone (`rigidOnly`). */
    rigid: (before: ChemDraftDocument, raw: ChemDraftDocument) => ChemDraftDocument };
  const gestures: Gesture[] = [
    ...[30, 90, 150, 210, 270].map((degrees): Gesture => ({ name: `turn ${degrees}`, run: before => turnedBy(before, degrees),
      rigid: (before, raw) => workflow.followElectronMarksWithMovedAtoms(select(before, molecules(before).map(molecule => molecule.id)), raw, { motion: "turn", rigidOnly: true }).document })),
    ...(["horizontal", "vertical"] as const).map((axis): Gesture => ({ name: `flip ${axis}`,
      rigid: (before, raw) => workflow.followElectronMarksWithMovedAtoms(select(before, molecules(before).map(molecule => molecule.id)), raw, { motion: "mirror", rigidOnly: true }).document,
      run: before => {
      const ids = molecules(before).map(molecule => molecule.id), selected = select(before, ids);
      const raw = workflow.flipDocumentObjectsAroundPoint(selected, ids, PIVOT, axis);
      const preview = resolveElectronMarksInSelectionTransform(selected, raw, { motion: "mirror" }).document;
      return { raw, preview, commit: committed(selected, resolveElectronMarksInSelectionTransform(selected, raw, { motion: "mirror" }).document, flipChemistry("flip")) };
    } })),
    ...[[10, 0], [-10, 0], [0, 10], [0, -10], [0, 40]].map(([dx, dy]): Gesture => ({ name: `nudge the neighbor of N by (${dx}, ${dy})`,
      rigid: (before, raw) => workflow.followElectronMarksWithMovedAtoms(before, raw, { rigidOnly: true }).document,
      run: before => {
      const molecule = molecules(before)[0], n = marksOf(before)[0].anchor.kind === "atom" ? marksOf(before)[0].anchor.atomId : undefined;
      const neighbor = molecule.bonds.map(bond => bond.fromAtomId === n ? bond.toAtomId : bond.toAtomId === n ? bond.fromAtomId : undefined).find(Boolean)!;
      const raw = workflow.moveNativeMoleculeParts(before, { objectId: molecule.id, kind: "atom", atomId: neighbor }, { x: dx!, y: dy! });
      const preview = resolveElectronMarksAfterMoleculePartMove(before, raw).document;
      return { raw, preview, commit: committed(before, resolveElectronMarksAfterMoleculePartMove(before, raw).document) };
    } }))
  ];
  const nonMarks = (document: ChemDraftDocument) => JSON.stringify(document.pages[0].objects.filter(object => object.type !== "electron-mark"));

  it("no mark moves whose drawn ink was clear; owner, anchor, charge, radicals, formula and the rest of the page never change; preview equals commit", () => {
    const tally = { cases: 0, moved: 0, movedClear: 0, rotated: 0 };
    for (const smiles of DRAWINGS) for (const kind of KINDS) for (let start = 0; start < 360; start += 30) {
      const before = drawing(smiles, kind, start), was = marksOf(before)[0];
      for (const gesture of gestures) {
        const { raw, preview, commit } = gesture.run(before);
        const label = `${smiles} ${kind} from ${start}, ${gesture.name}`;
        const rigid = normalizeRigid(gesture.rigid(before, raw)), after = marksOf(commit)[0], parent = marksOf(rigid)[0];
        tally.cases += 1;
        expect(marksOf(commit).map(spot), `${label}: preview equals commit`).toEqual(marksOf(preview).map(spot));
        expect(after.anchor, `${label}: anchor`).toEqual(was.anchor);
        expect({ kind: after.markKind, charge: after.charge, radical: after.radical, style: after.chargeStyle, size: [after.width, after.height] }, `${label}: the mark`)
          .toEqual({ kind: was.markKind, charge: was.charge, radical: was.radical, style: was.chargeStyle, size: [was.width, was.height] });
        expect(ownerOf(commit, after), `${label}: owner`).toEqual(ownerOf(before, was));
        expect(molecules(commit).map(molecule => [molecule.chemistry?.formula, molecule.chemistry?.totalCharge]), `${label}: formula`)
          .toEqual(molecules(rigid).map(molecule => [molecule.chemistry?.formula, molecule.chemistry?.totalCharge]));
        expect(nonMarks(commit), `${label}: every other object of the page, atom labels and text included`).toBe(nonMarks(rigid));
        if (spot(after).join() === spot(parent).join()) continue;
        tally.moved += 1;
        if (after.rotation !== parent.rotation) tally.rotated += 1;
        if (after.markKind !== "lone-pair") expect(after.rotation, `${label}: only a lone pair turns`).toBe(parent.rotation);
        if (letterGap(rigid, parent) >= 1) { tally.movedClear += 1; expect.soft(letterGap(rigid, parent), `${label}: moved with its ink clear`).toBeLessThan(1); }
      }
    }
    console.info(`against the rigid behavior: ${tally.cases} gestures, ${tally.moved} marks moved (${tally.rotated} lone pairs turned), ${tally.movedClear} of them with their drawn ink clear of the letters`);
    expect(tally.moved).toBeGreaterThan(0);
    expect(tally.movedClear).toBe(0);
  });

  /** The rigid result as a commit records it: normalized, as a file would hold it. */
  function normalizeRigid(rigid: ChemDraftDocument) { return workflow.normalizeCommittedDocument(rigid); }
});
