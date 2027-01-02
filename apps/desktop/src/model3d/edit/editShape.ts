/**
 * The shape's part of an edit that changes a bond's order or an atom's element (`setBondOrder.ts`, `changeElement.ts`): its
 * clocks, the checks its start and every kept shape must pass, and the settling. Only chemistry refuses, and only before
 * the engine starts; after that the change is taken, and the best shape with the right sides is kept (`settleAndKeep`).
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import { assertDrawnHydrogenCounts, atomPullStandIns } from "../../atomPull/engineInput";
import { bounded } from "../../atomPull/engineLink";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import type { DrawingStereo } from "./drawingStereo";
import {
  budget, checkTime, drawingCheck, engineMolecule, failure, refused, split, whole, workerHydrogens, type Budget, type EditShape, type EditTools, type EngineMolecule, type Refusal
} from "./editEngine";
import { axisProblem, transRing, transRings } from "./editInput";
import { at, bondThroughRing, onOnePoint, type EditGraph, type Vec3 } from "./geometry";
import { editTimer, settleAndKeep, usableShape, type EditTimes, type GrowNote } from "./growCarbon";
import { doubleBondRuns, ledgerChange, noCenterRows, runRow, sides } from "./ledger";
import { graphPieces, piecesOf } from "./pieces";
import { handedRuns } from "./setBondOrderGroups";
import { hydrogensApart, squaredRuns, type OrderStart } from "./setBondOrderShape";
import { zincChange } from "./zincEdit";

/**
 * Milliseconds a reading of the drawing may take: a limit of its own, so long that only a reading that never comes meets
 * it. The edit's time limit is for the settle; no clock decides whether the change is taken.
 */
export const READING_LIMIT_MS = 30_000;

interface TimedInput { tools: EditTools; signal?: AbortSignal; timeLimitMs?: number }

export interface TimedEdit {
  timer: ReturnType<typeof editTimer>;
  /** The settle's time, begun again with `shapeTime`. */
  time: Budget;
  read: (drawing: MoleculeObject, opening?: EditShape) => Promise<DrawingStereo>;
  /** The shape has its full time, whatever the drawing took, and the clock only shortens the settle. */
  shapeTime: () => void;
  /** Past the gate the change is taken: what throws from here on is a defect, not a reason. */
  taken: boolean;
}

/** Runs `edit` with its clocks, each reading of the drawing with one of its own; what throws before the change is taken is its refusal. */
export async function timedEdit<T>(input: TimedInput, edit: (run: TimedEdit) => Promise<T | Refusal>): Promise<T | Refusal> {
  // RDKit's first load (begun when the editor was made) is not the click's time.
  await input.tools.loaded?.(input.signal);
  let readTime = budget(READING_LIMIT_MS, input.signal);
  const run: TimedEdit = {
    timer: editTimer(), time: budget(input.timeLimitMs, input.signal), taken: false,
    read: (drawing, opening) => {
      readTime.end();
      readTime = budget(READING_LIMIT_MS, input.signal);
      return drawingCheck(input.tools, drawing, readTime, opening);
    },
    shapeTime: () => {
      run.time.end();
      run.time = budget(input.timeLimitMs, input.signal);
    }
  };
  try {
    checkTime(readTime);
    return await edit(run);
  } catch (error) {
    if (run.taken && !run.time.canceled) throw error;
    return refused(failure(readTime, error));
  } finally {
    run.time.end();
    readTime.end();
  }
}

/**
 * RDKit's places for all hydrogens on the atoms `ends` of the drawing `changed`, whose drawn atoms stand as in `full`; none
 * without its answer, or where they are not sound: for a straight chain it can answer with every hydrogen on one point.
 */
export async function givenHydrogens(run: TimedEdit, tools: EditTools, changed: MoleculeObject, graph: EditGraph, full: Float64Array, drawnCount: number,
  ends: readonly number[]): Promise<{ parent: number; place: Vec3 }[]> {
  const { molfile } = atomPullStandIns(changed, serializeEngine3dMolfile(changed, []));
  const outcome = await bounded((tools.placeHydrogens ?? workerHydrogens)(molfile, full.slice(0, 3 * drawnCount), run.time.signal), run.time.signal, run.time.left())
    .catch((error: unknown) => {
      if (run.time.canceled) throw error;
    });
  if (outcome?.status !== "placed") return [];
  const { parents, coords } = outcome.placement;
  const put = parents.flatMap((parent, h) => ends.includes(parent) ? [{ parent, place: at(coords, h) }] : []);
  return hydrogensApart(graph, drawnCount, full, ends, put) ? put : [];
}

export interface ShapeEdit {
  tools: EditTools;
  settle: boolean;
  /** The molecule and shape the edit opened on, and its engine molecule. */
  molecule: MoleculeObject;
  shape: EditShape;
  before: EngineMolecule;
  changed: MoleculeObject;
  reading: DrawingStereo;
  start: OrderStart;
  /** The rows of the ledger that the change itself ends (`after`: the model's graph after it). */
  ended: (after: EditGraph) => ReadonlySet<string>;
  /** No small ring may turn a double bond trans, but for those the opening holds already (`transRings`). */
  cisRings: boolean;
  /** What a kept shape must be besides right, and what is noted as tight though it stands. */
  fits?: (full: Float64Array, after: EditGraph) => boolean;
  strained?: (full: Float64Array, after: EditGraph) => boolean;
  /** A better start than `start`, where that one can't be settled (`threaded`: it runs a bond through a ring). */
  relief?: (threaded: boolean) => Float64Array | undefined;
  onStart?: (start: { molecule: MoleculeObject; shape: EditShape }) => void;
  /** The drawn atom whose piece alone settles when the model holds several. */
  piece: number;
}

export interface EditedShape {
  shape: EditShape; settled?: EditShape; resting: boolean; settleOn: boolean; note?: GrowNote; times: EditTimes; gone: readonly number[];
}

/** Checks the start, takes the change, and settles and keeps. */
export async function editedShape(run: TimedEdit, input: ShapeEdit): Promise<EditedShape | Refusal> {
  const { tools, molecule, shape, before, changed, reading, start, cisRings } = input;
  const { timer } = run;
  const { gone, parents } = start;
  const n = molecule.atoms.length;
  const opening = whole(shape);
  const plain = Float64Array.from([...start.drawn, ...start.hydrogens.flat()]);
  const after = engineMolecule(changed, parents);
  assertDrawnHydrogenCounts(changed, { coords: Float64Array.from(start.hydrogens.flat()), parents }, after.standIns);
  timer.lap("shape");

  // Again: a mark that goes can have been what protected one.
  const axis = axisProblem(before.graph, after.graph);
  if (axis) return refused(axis);
  // The rows of the ledger go by the opening's numbers and elements: the hydrogens that stay have theirs, the new ones come after.
  const kept = shape.hydrogenParents.flatMap((_, h) => gone.includes(h) ? [] : [h]);
  const number = (i: number) => i < n ? i : n + (kept[i - n] ?? shape.hydrogenParents.length + i - n - kept.length);
  const read = (full: Float64Array) => sides(after.graph, full, number, before.graph.elements);
  const row = (atoms: readonly number[]) => runRow(before.graph, atoms);
  const was = sides(before.graph, opening);
  // A ring the opening holds trans (an earlier edit made it) is no fault of a new shape.
  const transBefore = transRings(before.graph, opening);
  // A row of an atom that surely is no center in the drawing after is not compared either.
  const ended = new Set([...input.ended(after.graph), ...noCenterRows(changed, after.graph, reading.centers, before.graph.elements)]);
  // A double bond left between its sides, by an engine that failed, has none to keep; what the drawing states of it
  // the strict check holds, and a longer run has one only where its ends give it one.
  const unread = doubleBondRuns(before.graph).filter(atoms => was.get(row(atoms)) === "unreadable");
  const handed = unread.some(atoms => atoms.length > 2) ? handedRuns(molecule).map(String) : [];
  for (const atoms of unread) if (!handed.includes(String(atoms))) ended.add(row(atoms));
  // And no settled shape may leave one so that the start has on a side.
  const starting = read(plain);
  const clear = doubleBondRuns(after.graph).filter(atoms => (starting.get(row(atoms)) ?? "unreadable") !== "unreadable");
  // Only the edited atom's piece settles: a run in another piece keeps its shape exactly as it is.
  const own = new Set(graphPieces(after.graph).find(piece => piece.includes(input.piece)) ?? []);
  const long = clear.filter(atoms => atoms.length > 2 && atoms.every(i => own.has(i)));
  const wrong = (full: Float64Array) => {
    const problem = reading.check(full.slice(0, 3 * n));
    const now = read(full);
    return (problem && `the model doesn't match the new drawing: ${problem}`) ?? ledgerChange(was, now, ended) ??
      (clear.some(atoms => now.get(row(atoms)) === "unreadable") ? "a double bond is turned out of its plane" : undefined) ??
      // Where no later edit could take it.
      (cisRings ? transRing(after.graph, full, transBefore) : undefined);
  };
  const startProblem = wrong(plain);
  if (startProblem) return refused(startProblem);
  timer.lap("checks");

  run.taken = true;
  const already = bondThroughRing(before.graph, opening) !== undefined;
  const zinc = (full: Float64Array) => zincChange(after.graph, full, opening, n, before.graph);
  const threaded = (full: Float64Array) => (zinc(full) ?? (already ? undefined : bondThroughRing(after.graph, full))) !== undefined;
  const shown = await settleAndKeep({
    tools, after, plain, time: run.time, settle: input.settle, timer,
    right: full => usableShape(after.graph, full) && !onOnePoint(full) && !(wrong(full) ?? zinc(full) ?? bondThroughRing(after.graph, full)) &&
      input.fits?.(full, after.graph) !== false,
    ...(long.length ? { mend: full => squaredRuns(after.graph, long, plain, full) } : {}),
    onStart: begin => input.onStart?.({ molecule: changed, shape: split(begin, n, parents) }),
    // A side moved can run through a ring.
    threaded, relief: () => input.relief?.(threaded(plain)) ?? plain,
    strained: full => input.strained?.(full, after.graph) === true,
    piece: input.piece
  });
  if (!shown) return refused("the edit was canceled");
  // As with a new carbon: never stored with an atom as near the zinc as a partner.
  const zincProblem = zinc(shown.keep);
  if (zincProblem) return refused(zincProblem);
  return {
    shape: split(shown.shown ?? plain, n, parents), ...(input.settle ? { settled: split(shown.keep, n, parents) } : {}),
    resting: shown.resting, settleOn: shown.clean && !shown.resting && piecesOf(changed).length === 1,
    ...(shown.note ? { note: shown.note } : {}), times: timer.times, gone
  };
}
