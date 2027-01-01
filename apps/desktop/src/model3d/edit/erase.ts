/**
 * The Eraser and Delete on a model. The flat drawing's own delete decides what goes, and only a result without a 3D form
 * refuses (a typed label, a zinc complex, a hydrogen count the drawing can't give, an aromatic ring the erase breaks, whose
 * bonds `declaredChange` has no word to write as Kekulé ones): room, strain, the engine and the clock never do. No atom that stays moves (a piece a cut makes only slides
 * away), so the first shape keeps every remaining side by construction. Each end that lost a bond gets its hydrogens on
 * its own, and what the drawing can no longer state is opened or named in `declared.erased`.
 */
import { chemicalBonds, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { refreshNativeSingleBondGraph } from "@chemdraft/document-workflow-core";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import { assertDrawnHydrogenCounts, atomPullStandIns, drawnHydrogenCounts } from "../../atomPull/engineInput";
import { applyNativeMoleculeDeleteTarget, createPhase4Document, type NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { zincComplexIssue } from "../zinc";
import { withoutMark, type DeclaredChange } from "./declaredChange";
import type { DrawingStereo } from "./drawingStereo";
import { flatShape, neighborsOf } from "./editDrawing";
import { engineMolecule, messageOf, refused, split, type EditShape, type EditTools, type Refusal } from "./editEngine";
import { openingEngine, transRing } from "./editInput";
import { givenHydrogens, timedEdit, type TimedEdit } from "./editShape";
import { add, at, bondThroughRing, hydrogenLength, norm, orderOf, sub, unit, type Vec3 } from "./geometry";
import { editTimer, settleAndKeep, usableShape, type EditTimes, type GrowNote } from "./growCarbon";
import { ledgerChange, sides } from "./ledger";
import { CUT_CLEARANCE, graphPieces, pieceApart, piecesOf, translatedPiece } from "./pieces";
import { filledShape, openPlaces, planeBeyond, shownSide } from "./setBondOrderShape";
import { classedGraph } from "./setBondOrderGroups";
import { turnedFromZinc, zincChange } from "./zincEdit";

/** `litAtomId`: of a bond, the end nearer the pointer, which goes when both ends are end atoms (methanol). */
export type EraseTarget = { atomId: string } | { bondId: string; litAtomId?: string };
/** What goes: asked while pointing (it lights up) and at the press. Synchronous, without RDKit or the engine. */
export type ErasePlan =
  | { status: "erases"; atoms: readonly string[]; bonds: readonly string[]; cuts: boolean }
  | { status: "empties" }
  | { status: "refused"; reason: string };

export interface EraseInput {
  molecule: MoleculeObject;
  shape: EditShape;
  target: EraseTarget;
  tools: EditTools;
  signal?: AbortSignal;
  timeLimitMs?: number;
  settle?: boolean;
  onStart?: (start: { molecule: MoleculeObject; shape: EditShape }) => void;
}

export type EraseResult =
  | {
    status: "erased"; molecule: MoleculeObject; shape: EditShape; settled?: EditShape; resting: boolean; settleOn: boolean;
    note?: GrowNote; times: EditTimes; gone: readonly number[]; declared: DeclaredChange;
  }
  | Refusal;

/** The molecule as the flat drawing's own delete leaves it; none when it empties the object. */
function deleted(molecule: MoleculeObject, target: EraseTarget): MoleculeObject | undefined {
  const page = createPhase4Document();
  const done = applyNativeMoleculeDeleteTarget({ ...page, pages: [{ ...page.pages[0]!, objects: [molecule] }] }, ("atomId" in target
    ? { kind: "atom", atomId: target.atomId, distanceToPointer: 0, objectId: molecule.id }
    : { kind: "bond", bondId: target.bondId, terminalAtomId: target.litAtomId, distanceToPointer: 0, objectId: molecule.id }) as unknown as NativeMoleculeDeleteTarget);
  return done.pages[0]!.objects.find((object): object is MoleculeObject => object.id === molecule.id && object.type === "molecule");
}

const AROMATIC_RING = "the ring is stored with aromatic bonds, which can't be erased in 3D yet";

function typedBallProblem(molecule: MoleculeObject, target: EraseTarget): string | undefined {
  const standIns = new Set(atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, [])).atoms);
  const typed = (id: string) => {
    const index = molecule.atoms.findIndex(atom => atom.id === id);
    return index >= 0 && (standIns.has(index) || molecule.atoms[index]!.labelLiteral || molecule.atoms[index]!.labelAsGroup);
  };
  if ("bondId" in target) {
    const bond = molecule.bonds.find(each => each.id === target.bondId);
    return bond && (typed(bond.fromAtomId) || typed(bond.toAtomId)) ? "a bond to a typed label can't be erased in 3D" : undefined;
  }
  const own = molecule.bonds.filter(bond => bond.fromAtomId === target.atomId || bond.toAtomId === target.atomId);
  const neighbor = own.find(bond => typed(bond.fromAtomId === target.atomId ? bond.toAtomId : bond.fromAtomId));
  const index = molecule.atoms.findIndex(atom => atom.id === target.atomId);
  return neighbor && !typed(target.atomId) ? `${molecule.atoms[index]!.element}${index + 1} is next to a typed label` : undefined;
}

/** The flat drawing's delete, worked out once: what is left, and what went. */
interface Deletion { after: MoleculeObject; atoms: string[]; bonds: string[]; removed: MoleculeBond[] }

function planned(molecule: MoleculeObject, shape: EditShape, target: EraseTarget): { plan: ErasePlan; deletion?: Deletion } {
  const no = (reason: string) => ({ plan: { status: "refused", reason } as const });
  try {
    openingEngine(molecule, shape, true);
    const exists = "atomId" in target ? molecule.atoms.some(atom => atom.id === target.atomId) : molecule.bonds.some(bond => bond.id === target.bondId);
    if (!exists) return no(`the ${"atomId" in target ? "atom" : "bond"} is not in this molecule`);
    const typed = typedBallProblem(molecule, target);
    if (typed) return no(typed);
    const after = deleted(molecule, target);
    if (!after) return { plan: { status: "empties" } };
    const gone = (before: readonly { id: string }[], left: readonly { id: string }[]) => before.map(each => each.id).filter(id => !left.some(each => each.id === id));
    const [atoms, bonds] = [gone(molecule.atoms, after.atoms), gone(molecule.bonds, after.bonds)];
    if (!atoms.length && !bonds.length) return no("the flat drawing refused the erase");
    const zinc = zincComplexIssue(after);
    if (zinc) return no(zinc);
    // A broken ring's bonds stay "aromatic" in the flat drawing's delete, and a chain can't have them; writing them as the
    // Kekulé bonds the editor reads is a change `declaredChange` has no kind for. A ring the erase leaves whole is fine.
    const orders = nativeBondOrderResolution(after.atoms, after.bonds);
    if (orders.unresolvedAromaticBondCount || orders.nonRingAromaticBondCount) return no(AROMATIC_RING);
    const counts = drawnHydrogenCounts(after);
    const missing = after.atoms.find((_, i) => counts[i] === undefined);
    if (missing) return no(`the hydrogens on ${missing.element}${molecule.atoms.findIndex(atom => atom.id === missing.id) + 1} would not have a count the drawing can give`);
    // A lone metal has no shape: the engine molecule says so.
    engineMolecule(after, counts.flatMap((count, i) => Array<number>(count!).fill(i)));
    const cuts = piecesOf(after).length > piecesOf(molecule).length;
    // A hydrogen bond's ends lose no neighbor, and their pieces have nothing to settle.
    return { plan: { status: "erases", atoms, bonds, cuts }, deletion: { after, atoms, bonds, removed: chemicalBonds(molecule.bonds).filter(bond => bonds.includes(bond.id)) } };
  } catch (error) {
    return no(messageOf(error));
  }
}

export const erasePlan = (molecule: MoleculeObject, shape: EditShape, target: EraseTarget): ErasePlan => planned(molecule, shape, target).plan;

/**
 * The surviving shape, each end's hydrogens decided on its own. One that lost only single bonds and gains a hydrogen for
 * each keeps its own and gets the new ones along the bonds that went; one with too many drops the extra; only one that
 * lost a multiple bond, or gains more than it lost, gets new places (RDKit's, or plain geometry). A piece a cut made, but
 * the largest, slides away from its old partner, so that none touch before any settling.
 */
async function erasedStart(run: TimedEdit, input: EraseInput, { after, removed }: Deletion, cuts: boolean) {
  const { molecule, shape, tools } = input;
  const n = after.atoms.length;
  const oldOf = after.atoms.map(atom => molecule.atoms.findIndex(old => old.id === atom.id));
  const newOf = new Map(oldOf.map((old, i) => [old, i]));
  const counts = drawnHydrogenCounts(after);
  const lostAt = (i: number) => removed.filter(bond => [bond.fromAtomId, bond.toAtomId].includes(after.atoms[i]!.id));
  /** From the old partner across `bond` to the end `i`, in the opening shape. */
  const awayFrom = (i: number, bond: MoleculeBond) => {
    const other = molecule.atoms.findIndex(atom => atom.id === (bond.fromAtomId === after.atoms[i]!.id ? bond.toAtomId : bond.fromAtomId));
    return unit(sub(at(shape.drawn, oldOf[i]!), at(shape.drawn, other)));
  };
  const extra = new Set(after.atoms.flatMap((_, i) => shape.hydrogenParents.flatMap((parent, h) => parent === oldOf[i] ? [h] : []).slice(counts[i]!)));
  const kept = shape.hydrogenParents.flatMap((parent, h) => newOf.has(parent) && !extra.has(h) ? [h] : []);
  const gone = shape.hydrogenParents.flatMap((_, h) => kept.includes(h) ? [] : [h]);
  const parents = kept.map(h => newOf.get(shape.hydrogenParents[h]!)!);
  const full = Float64Array.from([...oldOf.flatMap(i => at(shape.drawn, i)), ...kept.flatMap(h => at(shape.hydrogens, h))]);
  const graph = engineMolecule(after, parents).graph;
  const length = (i: number) => hydrogenLength(graph.elements[i]!);

  const along: { parent: number; place: Vec3 }[] = [];
  const rebuilt: number[] = [];
  const ends = new Set<number>();
  for (const [i, count] of counts.entries()) {
    const lost = lostAt(i), more = count! - parents.filter(parent => parent === i).length;
    if (lost.length || more) ends.add(i);
    if (more <= 0) continue;
    if (lost.length === more && lost.every(bond => bond.order === "single")) {
      for (const bond of lost) along.push({ parent: i, place: add(at(full, i), awayFrom(i, bond), -length(i)) });
    } else rebuilt.push(i);
  }
  const given = rebuilt.length ? await givenHydrogens(run, tools, after, graph, full, n, rebuilt) : [];
  const placed = rebuilt.map(end => {
    const total = counts[end]!;
    const heavy = graph.neighbors[end]!.filter(i => i < n);
    const beyond = heavy.find(i => orderOf(graph, end, i) === "double");
    const plane = beyond === undefined ? undefined : planeBeyond(graph, full, end, beyond, unit(sub(at(full, beyond), at(full, end))));
    const lost = lostAt(end)[0];
    // RDKit's follow the way a flat atom happens to be bent; an atom left alone has nothing to turn them by, and gets a
    // tetrahedron with a corner along the bond that went.
    const rdkit = heavy.length ? given.flatMap(({ parent, place }) => parent === end ? [place] : []) : [];
    const places = rdkit.length === total && beyond === undefined ? rdkit
      : openPlaces(full, end, heavy, total, beyond !== undefined, plane ?? (heavy.length || !lost ? undefined : sub([0, 0, 0], awayFrom(end, lost))), length(end));
    // Never fewer places than hydrogens, and never two on one spot: the tetrahedral ones fill in.
    for (const more of [openPlaces(full, end, heavy, total, false, undefined, length(end)), openPlaces(full, end, [], 4, false, undefined, length(end))]) {
      for (const place of more) if (places.length < total && places.every(each => norm(sub(each, place)) > 0.5)) places.push(place);
    }
    return places;
  });
  const start = filledShape({ graph, drawnCount: n, ends: rebuilt }, full, placed);
  let out: Float64Array = Float64Array.from([...start.drawn, ...start.hydrogens.flat(), ...along.flatMap(({ place }) => place)]);
  const allParents = [...start.parents, ...along.map(({ parent }) => parent)];
  if (cuts) {
    const cutGraph = engineMolecule(after, allParents).graph;
    for (const piece of graphPieces(cutGraph).filter(each => each.some(i => ends.has(i))).slice(1)) {
      const sum = piece.filter(i => i < n).flatMap(i => lostAt(i).map(bond => awayFrom(i, bond))).reduce<Vec3>((all, v) => add(all, v), [0, 0, 0]);
      const away = norm(sum) > 1e-6 ? unit(sum) : [1, 0, 0] as Vec3;
      out = pieceApart(cutGraph, translatedPiece(out, piece, add([0, 0, 0], away, CUT_CLEARANCE)), piece, away);
    }
  }
  return { full: out, parents: allParents, gone, ends };
}

/**
 * Whether the atom surely is no center any more: two of its neighbors, hydrogens included, are one group (two hydrogens, two
 * methyls). Two ways round one ring that look alike are not: cis and trans still differ.
 */
function endedCenter(molecule: MoleculeObject, id: string): boolean {
  const { graph, classes } = classedGraph(molecule, true);
  const center = molecule.atoms.findIndex(atom => atom.id === id);
  const near = graph.neighbors[center]!;
  const apart = (from: number, to: number) => {
    const seen = new Set([center, from]);
    for (const i of seen) for (const j of graph.neighbors[i]!) if (i !== center) seen.add(j);
    return !seen.has(to);
  };
  return near.some((a, k) => near.slice(k + 1).some(b => classes[a] === classes[b] && apart(a, b)));
}

/**
 * The flat drawing's delete with named changes and nothing else, so that it agrees with the first shape `drawn`. Double
 * bonds first, because RDKit's check stops at a wrong double bond before it looks at any center: a side that is gone is
 * cleared, one the model doesn't show is opened. Then the centers: a mark that says other than the model goes, and a center
 * that lost its mark gets one RDKit reads right, or is named.
 */
async function erasedDrawing(run: TimedEdit, deletion: Deletion, drawn: Float64Array, parents: readonly number[],
  original: DrawingStereo): Promise<{ molecule: MoleculeObject; reading: DrawingStereo; declared: DeclaredChange } | Refusal> {
  const { atoms, bonds, removed } = deletion;
  let after = deletion.after;
  const lostNeighbor = new Set(removed.flatMap(bond => [bond.fromAtomId, bond.toAtomId]));
  let reading = await run.read(after);
  const could = original.possibleDoubles?.() ?? original.doubles;
  const can = reading.possibleDoubles?.() ?? reading.doubles;
  const graph = engineMolecule(after, parents).graph;
  const staleSides: string[] = [], opened: string[] = [];
  for (const bond of after.bonds) {
    // A side already open stays so.
    if (!can.has(bond.id) || bond.stereo) {
      if (original.doubles.has(bond.id)) staleSides.push(bond.id);
      continue;
    }
    const [a, b] = [bond.fromAtomId, bond.toAtomId].map(id => after.atoms.findIndex(atom => atom.id === id)) as [number, number];
    const { left, right } = neighborsOf(graph, after.atoms.length, a, b);
    const model = shownSide(drawn, a, b, left, right);
    const agrees = model !== undefined && model === shownSide(flatShape(after), a, b, left, right) && reading.doubles.has(bond.id);
    // A stated side that lost no neighbor can't disagree: if it does, the two disagreed before, and the check below says so.
    // One that was possible but unstated was left unknown on purpose (a wavy bond at its end went): it stays so.
    if (original.doubles.has(bond.id) ? !agrees && (lostNeighbor.has(bond.fromAtomId) || lostNeighbor.has(bond.toAtomId))
      : could.has(bond.id) ? reading.doubles.has(bond.id) : !agrees) opened.push(bond.id);
  }
  if (staleSides.length || opened.length) {
    after = refreshNativeSingleBondGraph(after, after.atoms, after.bonds.map(bond => staleSides.includes(bond.id) ? { ...bond, stereo: undefined }
      : opened.includes(bond.id) ? { ...bond, stereo: "either" as const } : bond));
    reading = await run.read(after);
  }

  // A mark goes only at a center that lost a neighbor, or where it stated nothing before.
  const marksGone: string[] = [];
  for (;;) {
    const named = /^the stereocenter at [A-Za-z*]+(\d+) would /.exec(reading.check(drawn) ?? "");
    const center = named ? after.atoms[Number(named[1]) - 1]?.id : undefined;
    const mark = center && (lostNeighbor.has(center) || !original.centers.has(center)) && after.bonds.find(bond => bond.fromAtomId === center &&
      ["wedge", "hashed"].includes(bond.display?.bondStyle ?? "") && !marksGone.includes(bond.id));
    if (!mark) break;
    marksGone.push(mark.id);
    after = { ...after, bonds: after.bonds.map(bond => bond.id === mark.id ? withoutMark(bond) : bond) };
    reading = await run.read(after);
  }
  let marked: string[] = [], unstated: string[] = [];
  for (const center of original.centers) {
    if (!after.atoms.some(atom => atom.id === center) || reading.centers.has(center)) continue;
    const tries = after.bonds.filter(each => each.fromAtomId === center && !each.display?.bondStyle).flatMap(bond => (["wedge", "hashed"] as const).map(style => ({ bond, style })));
    for (const { bond, style } of tries) {
      const tried = { ...after, bonds: after.bonds.map(each => each.id === bond.id ? { ...each, display: { ...each.display, bondStyle: style } } : each) };
      const read = await run.read(tried);
      if (!read.centers.has(center) || read.check(drawn) !== undefined) continue;
      [after, reading] = [tried, read];
      marked.push(bond.id);
      break;
    }
  }
  // After the last reading, every center stated before that exists and is not read any more is named, unless it surely ended.
  // A mark that stays at one says nothing any more: it goes too, so that the drawing doesn't pretend.
  for (let dirty = marksGone.length > 0 || marked.length > 0;; dirty = true) {
    if (dirty) {
      after = refreshNativeSingleBondGraph(after, after.atoms, after.bonds);
      reading = await run.read(after);
    }
    unstated = [...original.centers].filter(center => after.atoms.some(atom => atom.id === center) && !reading.centers.has(center) && !endedCenter(after, center));
    const own = after.bonds.filter(bond => unstated.includes(bond.fromAtomId) && ["wedge", "hashed"].includes(bond.display?.bondStyle ?? ""));
    if (!own.length) break;
    for (const { id } of own) {
      marked = marked.filter(each => each !== id);
      if (!marksGone.includes(id) && deletion.after.bonds.some(bond => bond.id === id && ["wedge", "hashed"].includes(bond.display?.bondStyle ?? ""))) marksGone.push(id);
    }
    after = { ...after, bonds: after.bonds.map(bond => own.includes(bond) ? withoutMark(bond) : bond) };
  }
  // Once, by ids: the drawing agrees with the first shape, and every side stated before is stated, cleared or opened (every
  // center is by the loop above).
  const problem = reading.check(drawn);
  const lost = [...original.doubles].find(id => after.bonds.some(bond => bond.id === id) && !reading.doubles.has(id) && !opened.includes(id) && !staleSides.includes(id));
  if (problem || lost) return refused(`the drawing and the model would disagree: ${problem ?? `the double bond ${lost} would lose its side`}`);
  return { molecule: after, reading, declared: { addedCarbons: [], addedBonds: [], erased: {
    atoms, bonds, marksGone: marksGone.filter(id => !marked.includes(id)), ...(opened.length ? { opened } : {}), ...(marked.length ? { marked } : {}),
    ...(staleSides.length ? { staleSides } : {}), ...(unstated.length ? { unstated } : {})
  } } };
}

export async function erase(input: EraseInput): Promise<EraseResult> {
  const { plan, deletion } = planned(input.molecule, input.shape, input.target);
  if (plan.status === "refused") return refused(plan.reason);
  const { molecule, shape, tools } = input;
  if (plan.status === "empties" || !deletion) {
    return {
      status: "erased", molecule: { ...molecule, atoms: [], bonds: [] }, shape: { drawn: new Float64Array(), hydrogens: new Float64Array(), hydrogenParents: [] },
      resting: true, settleOn: false, times: editTimer().times, gone: shape.hydrogenParents.map((_, h) => h),
      declared: { addedCarbons: [], addedBonds: [], erased: { atoms: molecule.atoms.map(atom => atom.id), bonds: molecule.bonds.map(bond => bond.id), marksGone: [] } }
    };
  }
  return timedEdit<Extract<EraseResult, { status: "erased" }>>(input, async run => {
    const original = await run.read(molecule, shape);
    const { full, parents, gone, ends } = await erasedStart(run, input, deletion, plan.cuts);
    const n = deletion.after.atoms.length;
    const drawing = await erasedDrawing(run, deletion, full.slice(0, 3 * n), parents, original);
    if ("status" in drawing) return drawing;
    const after = engineMolecule(drawing.molecule, parents);
    assertDrawnHydrogenCounts(drawing.molecule, { coords: full.slice(3 * n), parents }, after.standIns);
    // The first shape is never refused for what stands around a zinc: the new hydrogen stands along the bond that went, straight at
    // the zinc (1.9 to 2.2 Angstrom), and the settle moves it away. What is kept is asked of the zinc rules, frame by frame.
    const zinc = (coords: Float64Array, unjudged?: ReadonlySet<number>) => zincChange(after.graph, coords, full, n, after.graph, unjudged);
    run.timer.lap("flat");
    run.shapeTime();
    run.taken = true;

    // What a settled shape is measured against: the first shape's sides, in the new molecule's own numbers. A row it can't
    // read is left out, or a piece somewhere else would stop this one from ever settling.
    const ledger = sides(after.graph, full);
    const unread = new Set([...ledger].flatMap(([row, side]) => side === "unreadable" ? [row] : []));
    // A bond through a ring, or a trans double bond in a ring the erase opened (naphthalene's shared bond), that the first
    // shape has already refuses no frame.
    const [threaded, trans] = [bondThroughRing(after.graph, full), transRing(after.graph, full)].map(each => each !== undefined);
    const fits = (coords: Float64Array) => usableShape(after.graph, coords) && !drawing.reading.check(coords.slice(0, 3 * n)) &&
      !ledgerChange(ledger, sides(after.graph, coords), unread) && (threaded || !bondThroughRing(after.graph, coords)) &&
      (trans || !transRing(after.graph, coords));
    run.timer.lap("checks");
    const pieces = graphPieces(after.graph);
    const settling = pieces.filter(each => each.some(i => ends.has(i)));
    let kept: Float64Array = full, shown: Float64Array | undefined, resting = true, clean = true, note: GrowNote | undefined;
    for (const [k, piece] of settling.entries()) {
      // A frame is judged by the pieces settled so far and this one: the new hydrogen of a piece not settled yet still stands
      // where its bond went, and is no reason against a frame of this one. Its own turn comes, with the rest as settled by then.
      const later = new Set(settling.slice(k + 1).flat());
      const right = (coords: Float64Array) => fits(coords) && !zinc(coords, later);
      const next = await settleAndKeep({
        tools, after, plain: kept, time: run.time, settle: input.settle === true, timer: run.timer, right, piece: piece[0],
        onStart: begin => {
          if (k !== 0) return;
          shown = begin;
          input.onStart?.({ molecule: drawing.molecule, shape: split(begin, n, parents) });
        }
      });
      if (!next) return refused("the edit was canceled");
      kept = next.keep;
      resting &&= next.resting;
      clean &&= next.clean;
      note ??= next.note;
    }
    // Where no frame of a piece came out right, its first shape is kept, with its note: and a new hydrogen of it that stands
    // beside the zinc is turned away, or the next edit near it would be refused for the shape it is given.
    if (input.settle) kept = turnedFromZinc(after.graph, kept, n, fits);
    return {
      status: "erased", molecule: drawing.molecule, shape: split(shown ?? full, n, parents),
      ...(input.settle ? { settled: split(kept, n, parents) } : {}), resting, settleOn: clean && !resting && pieces.length === 1, ...(note ? { note } : {}),
      times: run.timer.times, gone, declared: drawing.declared
    };
  });
}
