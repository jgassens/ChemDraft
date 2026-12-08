/**
 * Branch reflection for 2D clean-up layouts, and the defect counts that judge a layout.
 *
 * A tree layout picks each chain's zigzag one atom at a time, so two chains can meet on one
 * lattice point, cross, or bring their atom labels into each other. Reflecting a whole branch
 * across the bond that carries it keeps every bond length and angle, so a search over such
 * reflections can untangle the layout without bending anything. Pure geometry: indices refer to
 * the supplied atom order; which bonds and atoms may take part is the caller's (chemical) call.
 */
import {
  atomNearBond, atomPairOverlaps, bondPairOverlap, evaluateLayoutGeometry, LayoutSpatialGrid, prepareLayoutLabelEvaluator,
  type LayoutBond, type LayoutLabelBox, type LayoutPoint
} from "./layoutQuality";

/** Mirror image of `point` in the line through `a` and `b`: its projection onto the line, doubled
 *  back. `point` itself when `a` and `b` coincide (there is no line). */
export function reflectPointAcrossLine(point: LayoutPoint, a: LayoutPoint, b: LayoutPoint): LayoutPoint {
  const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
  if (!(length2 > 0)) return { x: point.x, y: point.y };
  const along = ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2;
  return { x: 2 * (a.x + along * dx) - point.x, y: 2 * (a.y + along * dy) - point.y };
}

/** A branch that can be reflected across the bond that carries it. */
export interface LayoutBranch {
  /** The atom the branch hangs from. It stays put. */
  pivot: number;
  /** The branch atom bonded to the pivot. It lies on the mirror line, so it stays put too. */
  hinge: number;
  /** Every atom of the branch, the hinge included. */
  atoms: readonly number[];
}

/** `points` with the branch mirrored across its pivot–hinge bond. A new array; `points` is untouched. */
export function reflectLayoutBranch(points: readonly LayoutPoint[], branch: LayoutBranch): LayoutPoint[] {
  const a = points[branch.pivot]!, b = points[branch.hinge]!;
  const next = [...points];
  for (const atom of branch.atoms) next[atom] = reflectPointAcrossLine(points[atom]!, a, b);
  return next;
}

/**
 * Every branch of a connected layout that can be reflected: for each bond outside any ring, the
 * side that is a tree (a ring stays put) and, between two chains, the smaller one. A bond with a
 * ring on both sides (two rings joined by one bridge bond) offers no branch: a branch is always a
 * tree. A bond for which `fixedBond` is true is never a mirror line, and a side holding an atom
 * for which `fixedAtom` is true never moves. Sides of one atom are left out: reflecting them
 * changes nothing.
 */
export function layoutReflectableBranches(
  atomCount: number,
  bonds: readonly LayoutBond[],
  options: { fixedBond?: (bond: number) => boolean; fixedAtom?: (atom: number) => boolean } = {}
): LayoutBranch[] {
  const neighbors = Array.from({ length: atomCount }, () => [] as { atom: number; bond: number }[]);
  bonds.forEach(({ from, to }, bond) => {
    neighbors[from]!.push({ atom: to, bond });
    neighbors[to]!.push({ atom: from, bond });
  });
  const bondsWithin = (side: ReadonlySet<number>) => bonds.filter(bond => side.has(bond.from) && side.has(bond.to)).length;
  const branches: LayoutBranch[] = [];
  bonds.forEach(({ from, to }, bond) => {
    if (options.fixedBond?.(bond)) return;
    const reach = new Set([to]);
    const queue = [to];
    for (let i = 0; i < queue.length; i++) {
      for (const edge of neighbors[queue[i]!]!) {
        if (edge.bond === bond || reach.has(edge.atom)) continue;
        reach.add(edge.atom);
        queue.push(edge.atom);
      }
    }
    if (reach.has(from)) return; // a ring bond
    const other = new Set(Array.from({ length: atomCount }, (_, i) => i).filter(i => !reach.has(i)));
    const isTree = (side: ReadonlySet<number>) => bondsWithin(side) === side.size - 1;
    const reachIsTree = isTree(reach), otherIsTree = isTree(other);
    if (!reachIsTree && !otherIsTree) return; // a ring on each side: nothing here is a branch
    const toSide = reachIsTree && (!otherIsTree || reach.size <= other.size);
    const side = toSide ? reach : other;
    if (side.size < 2 || [...side].some(atom => options.fixedAtom?.(atom))) return;
    branches.push({ pivot: toSide ? from : to, hinge: toSide ? to : from, atoms: [...side] });
  });
  return branches;
}

/** What Clean Up counts against a layout. */
export interface LayoutDefects {
  /** Two atoms closer than half a bond length, an atom on a bond, or two bonds overlapping in line. */
  contacts: number;
  /** Two bonds crossing. */
  crossings: number;
  /** A label box touching another atom's label or a bond it does not belong to. */
  labels: number;
}

/**
 * Contacts, crossings and label collisions of a layout, measured against `reference` (a bond
 * length). With `counts`, only defects that touch an atom it accepts are counted (a bond touches
 * its two atoms). Label collisions are counted only when `labelBoxes` is given. A reference that
 * is not a positive length counts as infinitely many contacts: such a layout is never acceptable.
 */
export function countLayoutDefects(
  points: readonly LayoutPoint[],
  bonds: readonly LayoutBond[],
  reference: number,
  options: { counts?: (atom: number) => boolean; labelBoxes?: readonly LayoutLabelBox[] } = {}
): LayoutDefects {
  if (!(reference > 0) || !Number.isFinite(reference)) return { contacts: Number.POSITIVE_INFINITY, crossings: 0, labels: 0 };
  const counts = options.counts ?? (() => true);
  const bondCounts = (bond: number) => counts(bonds[bond]!.from) || counts(bonds[bond]!.to);
  const { geometry, labels } = layoutDefectPairs(points, bonds, reference, options.labelBoxes);
  return {
    contacts: geometry.overlappingAtoms.filter(([i, j]) => counts(i) || counts(j)).length +
      geometry.atomBondOverlaps.filter(([atom, bond]) => counts(atom) || bondCounts(bond)).length +
      geometry.collinearBondOverlaps.filter(([a, b]) => bondCounts(a) || bondCounts(b)).length,
    crossings: geometry.crossings.filter(([a, b]) => bondCounts(a) || bondCounts(b)).length,
    labels: labels.labelLabelOverlaps.filter(([a, b]) => counts(a) || counts(b)).length +
      labels.labelBondOverlaps.filter(([atom, bond]) => counts(atom) || bondCounts(bond)).length
  };
}

function layoutDefectPairs(
  points: readonly LayoutPoint[], bonds: readonly LayoutBond[], reference: number, labelBoxes?: readonly LayoutLabelBox[],
  work: () => void = () => {}
) {
  return {
    geometry: evaluateLayoutGeometry(points, bonds, reference),
    labels: labelBoxes?.length
      ? prepareLayoutLabelEvaluator(points, bonds, labelBoxes, reference, new Set(), work)()
      : { labelLabelOverlaps: [] as [number, number][], labelBondOverlaps: [] as [number, number][] }
  };
}

/** A layout's defect counts, and every atom a defect touches (a bond touches its two atoms). */
function measureLayout(
  points: readonly LayoutPoint[], bonds: readonly LayoutBond[], reference: number, labelBoxes: readonly LayoutLabelBox[] | undefined,
  work: () => void
): { defects: LayoutDefects; touched: ReadonlySet<number> } {
  const { geometry, labels } = layoutDefectPairs(points, bonds, reference, labelBoxes, work);
  const touched = new Set<number>();
  const bond = (b: number) => { touched.add(bonds[b]!.from); touched.add(bonds[b]!.to); };
  for (const [i, j] of [...geometry.overlappingAtoms, ...labels.labelLabelOverlaps]) { touched.add(i); touched.add(j); }
  for (const [atom, b] of [...geometry.atomBondOverlaps, ...labels.labelBondOverlaps]) { touched.add(atom); bond(b); }
  for (const [a, b] of [...geometry.collinearBondOverlaps, ...geometry.crossings]) { bond(a); bond(b); }
  return {
    defects: {
      contacts: geometry.overlappingAtoms.length + geometry.atomBondOverlaps.length + geometry.collinearBondOverlaps.length,
      crossings: geometry.crossings.length,
      labels: labels.labelLabelOverlaps.length + labels.labelBondOverlaps.length
    },
    touched
  };
}

/** One contact or label collision outweighs any number of crossings a layout could have. */
export const LAYOUT_UNTANGLE_CONTACT_WEIGHT = 1000;
export const LAYOUT_UNTANGLE_MAX_PASSES = 24;
/** Candidate reflections scored in one search, across all its passes. */
export const LAYOUT_UNTANGLE_MAX_EVALUATIONS = 8192;
/** Atom and bond pairs one search may test, across all its passes (the first scan, re-counts and
 *  label planning included, at their pair-test cost): a few hundred milliseconds at most, reached
 *  only by large layouts or ones with almost every atom piled on a few points. Each piece of work
 *  is charged before it runs, and work the budget cannot cover is not started, so a search never
 *  tests more pairs than this; with a budget of 0 it does no pair work at all. */
export const LAYOUT_UNTANGLE_MAX_PAIR_TESTS = 2_000_000;
/** Planning one atom label costs about this many pair tests. */
const LABEL_PLAN_PAIR_TESTS = 256;

export interface LayoutUntangleOptions {
  /** The label boxes of `atoms` with the layout at `points`. Omitted, labels are not scored. */
  labelBoxes?: (points: readonly LayoutPoint[], atoms: readonly number[]) => readonly LayoutLabelBox[];
  /** Receives the label boxes of the layout the search returns, planned for every atom, whenever
   *  the search planned them (so a caller can measure that layout without planning them again). */
  onLabelBoxes?: (boxes: readonly LayoutLabelBox[]) => void;
  maxPasses?: number;
  maxEvaluations?: number;
  maxPairTests?: number;
}

const score = (defects: LayoutDefects) => (defects.contacts + defects.labels) * LAYOUT_UNTANGLE_CONTACT_WEIGHT + defects.crossings;

/** Thrown by a budget charge the remaining budget cannot cover, before the work it pays for. */
class PairBudgetExhausted extends Error {}

/** A pair-test budget. `spend` takes the cost of work about to run, or throws when it cannot. */
interface PairBudget {
  spend: (cost: number) => void;
}

function pairBudget(total: number): PairBudget {
  let remaining = Math.max(0, total);
  return {
    spend(cost: number) {
      if (cost > remaining) throw new PairBudgetExhausted("Layout untangling pair budget exhausted.");
      remaining -= cost;
    }
  };
}

/**
 * Reflect branches until no reflection removes a defect: each pass scores every branch and keeps
 * the one that leaves the fewest contacts and label collisions, then crossings. When no
 * reflection helps (a layout with no defects included) `points` itself comes back; otherwise a
 * new array. `points` is never modified.
 *
 * A reflection moves one branch, so a trial re-scores only the pairs that involve it (atoms and
 * bonds near the moved ones, found through a spatial grid), and re-plans only the labels whose
 * bonds it turns. The search stops after `maxPasses` passes, `maxEvaluations` trials or
 * `maxPairTests` atom and bond pairs tested, keeping the best layout found so far. The pair budget
 * is charged before each piece of work (the first label plan and scan, each pair a trial tests,
 * each re-plan and each re-count), so it is never overrun: work it cannot pay for is not started.
 */
export function untangleLayoutBranches(
  points: readonly LayoutPoint[],
  bonds: readonly LayoutBond[],
  reference: number,
  branches: readonly LayoutBranch[],
  options: LayoutUntangleOptions = {}
): readonly LayoutPoint[] {
  if (!(reference > 0) || branches.length === 0) return points;
  const budget = pairBudget(options.maxPairTests ?? LAYOUT_UNTANGLE_MAX_PAIR_TESTS);
  // The label evaluator reports each step of its scans.
  const tick = () => budget.spend(1);
  const n = points.length, b = bonds.length;
  let boxes: readonly LayoutLabelBox[] = [];
  let planned = false, scoresLabels = false;
  let current: readonly LayoutPoint[] = points;
  const full = (at: readonly LayoutPoint[], labels: readonly LayoutLabelBox[]) => {
    budget.spend((n * (n - 1) + b * (b - 1)) / 2 + n * b); // every atom and bond pair
    return measureLayout(at, bonds, reference, scoresLabels ? labels : undefined, tick);
  };
  const finish = () => {
    if (planned) options.onLabelBoxes?.(boxes);
    return current;
  };
  let defects: LayoutDefects, touched: ReadonlySet<number>;
  try {
    if (options.labelBoxes) {
      budget.spend(n * LABEL_PLAN_PAIR_TESTS);
      boxes = options.labelBoxes(points, points.map((_, i) => i));
      planned = true;
      scoresLabels = boxes.length > 0;
    }
    ({ defects, touched } = full(current, boxes));
  } catch (error) {
    if (!(error instanceof PairBudgetExhausted)) throw error;
    // Too large to plan or measure within the budget: leave the layout as it is.
    return finish();
  }
  if (score(defects) === 0) return finish();

  const neighbors = points.map(() => [] as number[]);
  bonds.forEach(({ from, to }) => { neighbors[from]!.push(to); neighbors[to]!.push(from); });
  const trials = branches.map(branch => {
    const moved = new Set(branch.atoms);
    const movingBonds = bonds.flatMap((bond, i) => moved.has(bond.from) || moved.has(bond.to) ? [i] : []);
    // A label depends on the directions of its own bonds: the moved atoms' labels and their
    // neighbors' can change.
    const relabeled = new Set(branch.atoms.flatMap(atom => [atom, ...neighbors[atom]!]));
    return { branch, moved, movingBonds, movingBondSet: new Set(movingBonds), relabeled: [...relabeled] };
  });
  const maxPasses = options.maxPasses ?? LAYOUT_UNTANGLE_MAX_PASSES;
  let evaluations = options.maxEvaluations ?? LAYOUT_UNTANGLE_MAX_EVALUATIONS;

  for (let pass = 0; pass < maxPasses && score(defects) > 0 && evaluations > 0; pass++) {
    const atomGrid = new LayoutSpatialGrid(reference), bondGrid = new LayoutSpatialGrid(reference);
    current.forEach((point, i) => atomGrid.add(i, point));
    bonds.forEach(({ from, to }, i) => bondGrid.add(i, current[from]!, current[to]!));
    let best: { points: LayoutPoint[]; boxes: readonly LayoutLabelBox[]; defects: LayoutDefects } | undefined;
    let exhausted = false;
    try {
      for (const trial of trials) {
        // A reflection can only remove a defect that touches what it moves or relabels.
        if (!trial.relabeled.some(atom => touched.has(atom))) continue;
        if (evaluations-- <= 0) break;
        const candidate = reflectLayoutBranch(current, trial.branch);
        const before = defectsTouching(current, bonds, reference, trial, atomGrid, bondGrid, budget);
        const after = defectsTouching(candidate, bonds, reference, trial, atomGrid, bondGrid, budget);
        const geometric = {
          contacts: defects.contacts - before.contacts + after.contacts,
          crossings: defects.crossings - before.crossings + after.crossings,
          labels: 0
        };
        const bar = score(best?.defects ?? defects);
        // Labels only ever add to the score, so a trial already no better without them is done.
        if (score(geometric) >= bar) continue;
        let candidateBoxes = boxes;
        if (scoresLabels) {
          const relabeled = new Set(trial.relabeled);
          budget.spend(trial.relabeled.length * LABEL_PLAN_PAIR_TESTS);
          candidateBoxes = [...boxes.filter(box => !relabeled.has(box.atom)), ...options.labelBoxes!(candidate, trial.relabeled)];
          const labels = prepareLayoutLabelEvaluator(candidate, bonds, candidateBoxes, reference, new Set(), tick)();
          geometric.labels = labels.labelLabelOverlaps.length + labels.labelBondOverlaps.length;
        }
        if (score(geometric) < bar) best = { points: candidate, boxes: candidateBoxes, defects: geometric };
      }
    } catch (error) {
      if (!(error instanceof PairBudgetExhausted)) throw error;
      exhausted = true;
    }
    // A trial's score is exact (the pairs it leaves out are the same before and after it), so
    // the best one found is kept even when the budget ran out partway through the pass.
    if (best) {
      current = best.points;
      boxes = best.boxes;
    }
    if (!best || exhausted) break;
    // Re-count from scratch once per pass, so the incremental tallies can never drift.
    try {
      ({ defects, touched } = full(current, boxes));
    } catch (error) {
      if (!(error instanceof PairBudgetExhausted)) throw error;
      break;
    }
  }
  return finish();
}

/**
 * Contacts and crossings that involve a trial's moved atoms or the bonds they move, with the
 * layout at `points`. Pairs of unmoved atoms and bonds are the same before and after the trial,
 * so the difference of two such counts is the difference of the full counts. `atomGrid` and
 * `bondGrid` index the layout before the trial; only their unmoved entries are read. Every pair
 * looked at is charged to `budget` before it is tested.
 */
function defectsTouching(
  points: readonly LayoutPoint[],
  bonds: readonly LayoutBond[],
  reference: number,
  trial: { moved: ReadonlySet<number>; movingBonds: readonly number[]; movingBondSet: ReadonlySet<number> },
  atomGrid: LayoutSpatialGrid,
  bondGrid: LayoutSpatialGrid,
  budget: PairBudget
): { contacts: number; crossings: number } {
  const { moved, movingBonds, movingBondSet } = trial;
  const movedGrid = new LayoutSpatialGrid(reference), movingGrid = new LayoutSpatialGrid(reference);
  for (const atom of moved) movedGrid.add(atom, points[atom]!);
  for (const bond of movingBonds) movingGrid.add(bond, points[bonds[bond]!.from]!, points[bonds[bond]!.to]!);
  const atomRadius = 0.5 * reference, bondRadius = 0.25 * reference, touch = 1e-9 * reference;
  const atomsMeet = (i: number, j: number) => {
    budget.spend(1);
    return atomPairOverlaps(Math.hypot(points[i]!.x - points[j]!.x, points[i]!.y - points[j]!.y) / reference, 1);
  };
  const atomOnBond = (atom: number, bond: number) => {
    budget.spend(1);
    const { from, to } = bonds[bond]!;
    return atom !== from && atom !== to && atomNearBond(points[atom]!, points[from]!, points[to]!, reference);
  };
  let contacts = 0, crossings = 0;
  const bondsMeet = (a: number, b: number) => {
    budget.spend(1);
    const overlap = bondPairOverlap(points[bonds[a]!.from]!, points[bonds[a]!.to]!, points[bonds[b]!.from]!, points[bonds[b]!.to]!, reference);
    if (overlap === "collinear") contacts++;
    else if (overlap === "crossing") crossings++;
  };
  for (const atom of moved) {
    const p = points[atom]!;
    for (const other of atomGrid.query(p, p, atomRadius)) if (!moved.has(other) && atomsMeet(atom, other)) contacts++;
    for (const other of movedGrid.query(p, p, atomRadius)) if (other > atom && atomsMeet(atom, other)) contacts++;
    for (const bond of bondGrid.query(p, p, bondRadius)) if (!movingBondSet.has(bond) && atomOnBond(atom, bond)) contacts++;
    for (const bond of movingGrid.query(p, p, bondRadius)) if (atomOnBond(atom, bond)) contacts++;
  }
  for (const bond of movingBonds) {
    const s = points[bonds[bond]!.from]!, t = points[bonds[bond]!.to]!;
    for (const atom of atomGrid.query(s, t, bondRadius)) if (!moved.has(atom) && atomOnBond(atom, bond)) contacts++;
    for (const other of bondGrid.query(s, t, touch)) if (!movingBondSet.has(other)) bondsMeet(bond, other);
    for (const other of movingGrid.query(s, t, touch)) if (other > bond) bondsMeet(bond, other);
  }
  return { contacts, crossings };
}
