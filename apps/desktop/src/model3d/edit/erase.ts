/**
 * The Eraser and Delete on a model. The flat drawing's own delete decides exactly what goes. Surviving atoms whose
 * bonds did not change keep every coordinate and hydrogen; atoms that lost a bond get the drawing's own hydrogen count,
 * one new hydrogen toward each erased neighbor. A cut leaves both pieces in the object and settles each on its own.
 */
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { refreshNativeSingleBondGraph } from "@chemdraft/document-workflow-core";
import { atomPullStandIns, drawnHydrogenCounts } from "../../atomPull/engineInput";
import { applyNativeMoleculeDeleteTarget, createPhase4Document, type NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { zincComplexIssue } from "../zinc";
import { checkedEdit, ownMark, withoutMark, type DeclaredChange } from "./declaredChange";
import { drawingChange, NEW_SIDE_UNSEEN, type DrawingStereo } from "./drawingStereo";
import { drawnOrder, flatShape, neighborsOf } from "./editDrawing";
import {
  engineMolecule, messageOf, refused, split, whole, type EditShape, type EditTools, type Refusal
} from "./editEngine";
import { openingEngine } from "./editInput";
import { givenHydrogens, timedEdit, type TimedEdit } from "./editShape";
import { add, at, hydrogenLength, norm, orderOf, protectedAxis, sub, unit, type EditGraph, type Vec3 } from "./geometry";
import { editTimer, settleAndKeep, usableShape, type EditTimes, type GrowNote } from "./growCarbon";
import { ledgerChange, sides } from "./ledger";
import { mirroredOver, type Referred } from "./mirror";
import { graphPieces, pieceApart, piecesOf, translatedPiece } from "./pieces";
import { filledShape, inLine, openPlaces, planeBeyond, shownSide, type OrderStart } from "./setBondOrderShape";
import { classedGraph } from "./setBondOrderGroups";
import { zincChange } from "./zincEdit";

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
  referred?: Referred;
}

export type EraseResult =
  | {
    status: "erased"; molecule: MoleculeObject; shape: EditShape; settled?: EditShape; resting: boolean; settleOn: boolean;
    note?: GrowNote; times: EditTimes; gone: readonly number[]; declared: DeclaredChange;
    mirrored?: { molecule: MoleculeObject; over: readonly string[] };
  }
  | Refusal;

const ownPage = (molecule: MoleculeObject): ChemDraftDocument => {
  const document = createPhase4Document();
  return { ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] };
};

function targetOf(molecule: MoleculeObject, target: EraseTarget): NativeMoleculeDeleteTarget {
  return "atomId" in target
    ? { kind: "atom", atomId: target.atomId, distanceToPointer: 0, objectId: molecule.id }
    : { kind: "bond", bondId: target.bondId, terminalAtomId: target.litAtomId, distanceToPointer: 0, objectId: molecule.id } as unknown as NativeMoleculeDeleteTarget;
}

function deletedDrawing(molecule: MoleculeObject, target: EraseTarget): MoleculeObject | undefined {
  const done = applyNativeMoleculeDeleteTarget(ownPage(molecule), targetOf(molecule, target));
  return done.pages[0]!.objects.find((object): object is MoleculeObject => object.id === molecule.id && object.type === "molecule");
}

function difference<T>(before: readonly T[], after: readonly T[]): T[] {
  const left = new Set(after);
  return before.filter(each => !left.has(each));
}

function erasedParts(molecule: MoleculeObject, after: MoleculeObject) {
  return {
    atoms: difference(molecule.atoms.map(atom => atom.id), after.atoms.map(atom => atom.id)),
    bonds: difference(molecule.bonds.map(bond => bond.id), after.bonds.map(bond => bond.id))
  };
}

function typedBallProblem(molecule: MoleculeObject, target: EraseTarget): string | undefined {
  const standIns = new Set(atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, [])).atoms);
  const typed = (id: string) => {
    const index = molecule.atoms.findIndex(atom => atom.id === id);
    return index >= 0 && (standIns.has(index) || molecule.atoms[index]!.labelLiteral || molecule.atoms[index]!.labelAsGroup);
  };
  const name = (id: string) => {
    const index = molecule.atoms.findIndex(atom => atom.id === id);
    return `${molecule.atoms[index]!.element}${index + 1}`;
  };
  if ("bondId" in target) {
    const bond = molecule.bonds.find(each => each.id === target.bondId);
    if (bond && (typed(bond.fromAtomId) || typed(bond.toAtomId))) return "a bond to a typed label can't be erased in 3D";
    return undefined;
  }
  const own = molecule.bonds.filter(bond => bond.fromAtomId === target.atomId || bond.toAtomId === target.atomId);
  const neighbor = own.find(bond => typed(bond.fromAtomId === target.atomId ? bond.toAtomId : bond.fromAtomId));
  return neighbor && !typed(target.atomId) ? `${name(target.atomId)} is next to a typed label` : undefined;
}

export function erasePlan(molecule: MoleculeObject, shape: EditShape, target: EraseTarget): ErasePlan {
  try {
    openingEngine(molecule, shape, true);
    const exists = "atomId" in target ? molecule.atoms.some(atom => atom.id === target.atomId) : molecule.bonds.some(bond => bond.id === target.bondId);
    if (!exists) return { status: "refused", reason: `the ${"atomId" in target ? "atom" : "bond"} is not in this molecule` };
    const typed = typedBallProblem(molecule, target);
    if (typed) return { status: "refused", reason: typed };
    const after = deletedDrawing(molecule, target);
    if (!after) return { status: "empties" };
    const parts = erasedParts(molecule, after);
    if (!parts.atoms.length && !parts.bonds.length) return { status: "refused", reason: "the flat drawing refused the erase" };
    const zinc = zincComplexIssue(after);
    if (zinc) return { status: "refused", reason: zinc };
    const [was, now] = [drawnHydrogenCounts(molecule), drawnHydrogenCounts(after)];
    const old = new Map(molecule.atoms.map((atom, i) => [atom.id, i]));
    const removedBonds = molecule.bonds.filter(bond => parts.bonds.includes(bond.id));
    for (const [i, atom] of after.atoms.entries()) {
      const before = old.get(atom.id)!;
      const touched = removedBonds.some(bond => bond.fromAtomId === atom.id || bond.toAtomId === atom.id);
      if (now[i] === undefined || (!touched && now[i] !== was[before])) {
        return { status: "refused", reason: `the hydrogens on ${atom.element}${before + 1} would not have a count the drawing can give` };
      }
    }
    const parents = now.flatMap((count, i) => Array<number>(count!).fill(i));
    engineMolecule(after, parents);
    const cuts = piecesOf(after).length > piecesOf(molecule).length;
    return { status: "erases", ...parts, cuts };
  } catch (error) {
    return { status: "refused", reason: messageOf(error) };
  }
}

interface ErasedStart extends OrderStart {
  gone: number[];
  keptOld: number[];
  oldDrawn: number[];
}

/** The surviving shape, with new hydrogens placed by the same helpers as a lowered bond order. */
async function erasedStart(run: TimedEdit, input: EraseInput, after: MoleculeObject, erased: readonly string[]): Promise<ErasedStart | Refusal> {
  const { molecule, shape, tools } = input;
  const n = molecule.atoms.length;
  const oldDrawn = after.atoms.map(atom => molecule.atoms.findIndex(old => old.id === atom.id));
  const oldToNew = new Map(oldDrawn.map((old, i) => [old, i]));
  const keptOld = shape.hydrogenParents.flatMap((parent, h) => oldToNew.has(parent) ? [h] : []);
  const gone = shape.hydrogenParents.flatMap((_, h) => keptOld.includes(h) ? [] : [h]);
  const parents = keptOld.map(h => oldToNew.get(shape.hydrogenParents[h]!)!);
  const full = Float64Array.from([
    ...oldDrawn.flatMap(i => at(shape.drawn, i)),
    ...keptOld.flatMap(h => at(shape.hydrogens, h))
  ]);
  const graph = engineMolecule(after, parents).graph;
  const removed = molecule.bonds.filter(bond => erased.includes(bond.id));
  const ends = after.atoms.flatMap((atom, i) => removed.some(bond => bond.fromAtomId === atom.id || bond.toAtomId === atom.id) ? [i] : []);
  const counts = drawnHydrogenCounts(after);
  const single = ends.every(end => {
    const oldId = after.atoms[end]!.id;
    const lost = removed.filter(bond => bond.fromAtomId === oldId || bond.toAtomId === oldId);
    return lost.every(bond => bond.order === "single") && counts[end]! - parents.filter(parent => parent === end).length === lost.length;
  });
  const given = !single && ends.length ? await givenHydrogens(run, tools, after, graph, full, after.atoms.length, ends) : [];
  const placed: Vec3[][] = [];
  const fresh: { parent: number; place: Vec3 }[] = [];
  for (const end of ends) {
    const oldEnd = oldDrawn[end]!;
    const own = parents.filter(parent => parent === end).length;
    const total = counts[end]!;
    if (total < own) return refused(`the drawing gives ${molecule.atoms[oldEnd]!.element}${oldEnd + 1} fewer hydrogens than it had`);
    const heavy = graph.neighbors[end]!.filter(i => i < after.atoms.length);
    const flat = heavy.some(i => orderOf(graph, end, i) === "double");
    const beyond = heavy.find(i => orderOf(graph, end, i) === "double");
    const axis = beyond === undefined ? undefined : unit(sub(at(full, beyond), at(full, end)));
    const plane = beyond === undefined ? undefined : planeBeyond(graph, full, end, beyond, axis!);
    const directions = removed.flatMap(bond => {
      if (bond.fromAtomId !== molecule.atoms[oldEnd]!.id && bond.toAtomId !== molecule.atoms[oldEnd]!.id) return [];
      const other = molecule.atoms.findIndex(atom => atom.id === (bond.fromAtomId === molecule.atoms[oldEnd]!.id ? bond.toAtomId : bond.fromAtomId));
      return [{ other, direction: unit(sub(at(shape.drawn, other), at(shape.drawn, oldEnd))) }];
    });
    // An atom left alone has no neighbor to turn RDKit's places by: its own are tetrahedral, one along the bond that went.
    const fromRdkit = heavy.length ? given.flatMap(({ parent, place }) => parent === end ? [place] : []) : [];
    let places = fromRdkit.length === total && !plane && !(flat && heavy.some(i => inLine(full, i, end, heavy[0]!)))
      ? fromRdkit : openPlaces(full, end, heavy, total, flat, plane ?? (heavy.length ? undefined : directions[0]?.direction), hydrogenLength(graph.elements[end]!));
    if (!single && places.length !== total) return refused(`the hydrogens on ${molecule.atoms[oldEnd]!.element}${oldEnd + 1} have no places the model can hold`);
    if (single) {
      for (const { direction } of directions) fresh.push({ parent: end, place: add(at(full, end), direction, hydrogenLength(graph.elements[end]!)) });
      placed.push([]);
      continue;
    }
    const used = new Set<number>();
    for (const { direction } of directions) {
      const wanted = add(at(full, end), direction, hydrogenLength(graph.elements[end]!));
      const nearest = places.map((place, i) => ({ i, distance: norm(sub(place, wanted)) })).filter(({ i }) => !used.has(i))
        .sort((a, b) => a.distance - b.distance)[0];
      if (nearest) {
        places = places.map((place, i) => i === nearest.i ? wanted : place);
        used.add(nearest.i);
      }
    }
    placed.push(places);
  }
  if (single) {
    return {
      drawn: full.slice(0, 3 * after.atoms.length), hydrogens: [...keptOld.map(h => at(shape.hydrogens, h)), ...fresh.map(({ place }) => place)],
      parents: [...parents, ...fresh.map(({ parent }) => parent)], gone, keptOld, oldDrawn
    };
  }
  const start = filledShape({ graph, drawnCount: after.atoms.length, ends }, full, placed);
  return { ...start, gone, keptOld, oldDrawn };
}

/** New hydrogens take the old neighbor's place in the ledger, so a surviving center is compared by named neighbors. */
function oldNumbering(start: ErasedStart, before: EditGraph, afterCount: number, molecule: MoleculeObject, erasedBonds: readonly string[]) {
  const n = molecule.atoms.length;
  const replacements = new Map<number, number>();
  for (let h = start.keptOld.length; h < start.parents.length; h++) {
    const parent = start.parents[h]!;
    const oldParent = start.oldDrawn[parent]!;
    const oldId = molecule.atoms[oldParent]!.id;
    const candidates = molecule.bonds.filter(bond => erasedBonds.includes(bond.id) && [bond.fromAtomId, bond.toAtomId].includes(oldId))
      .map(bond => molecule.atoms.findIndex(atom => atom.id === (bond.fromAtomId === oldId ? bond.toAtomId : bond.fromAtomId)));
    if (candidates.length === 1) replacements.set(h, candidates[0]!);
  }
  let fresh = before.elements.length;
  return (i: number) => i < afterCount ? start.oldDrawn[i]!
    : i - afterCount < start.keptOld.length ? n + start.keptOld[i - afterCount]!
      : replacements.get(i - afterCount) ?? fresh++;
}

function erasedAxisProblem(before: EditGraph, after: EditGraph, start: ErasedStart, erasedBonds: readonly string[], molecule: MoleculeObject): string | undefined {
  for (const { a, b, order } of after.bonds) {
    if (order !== "single" || !protectedAxis(after, a, b)) continue;
    const old = orderOf(before, start.oldDrawn[a]!, start.oldDrawn[b]!);
    if (old !== "single" || !protectedAxis(before, start.oldDrawn[a]!, start.oldDrawn[b]!)) return "the edit would create a protected axis";
  }
  for (const { a, b, order } of before.bonds) {
    if (order !== "single" || !protectedAxis(before, a, b)) continue;
    const oldBond = molecule.bonds.find(bond => [bond.fromAtomId, bond.toAtomId].includes(molecule.atoms[a]?.id ?? "") &&
      [bond.fromAtomId, bond.toAtomId].includes(molecule.atoms[b]?.id ?? ""));
    if (oldBond && erasedBonds.includes(oldBond.id)) continue;
    const nowA = start.oldDrawn.indexOf(a), nowB = start.oldDrawn.indexOf(b);
    if (nowA >= 0 && nowB >= 0 && !protectedAxis(after, nowA, nowB)) return "the edit would end a protected axis";
  }
  return undefined;
}

interface ErasedDrawing {
  molecule: MoleculeObject;
  reading: DrawingStereo;
  declared: DeclaredChange;
  mirrored?: { molecule: MoleculeObject; over: readonly string[] };
}

/** Whether the atom surely is no center any more: two of its neighbors, hydrogens included, are of one class. */
function endedCenter(molecule: MoleculeObject, id: string): boolean {
  const { graph, classes } = classedGraph(molecule, true);
  const near = graph.neighbors[molecule.atoms.findIndex(atom => atom.id === id)]!;
  return new Set(near.map(i => classes[i])).size < near.length;
}

/** Keeps every surviving mark that still agrees with the model, drops an opposite one, and reads new double-bond sides. */
async function erasedDrawing(run: TimedEdit, input: EraseInput, plan: Extract<ErasePlan, { status: "erases" }>, start: ErasedStart,
  original: DrawingStereo): Promise<ErasedDrawing | Refusal> {
  const { molecule, shape, referred } = input;
  let after = deletedDrawing(molecule, input.target)!;
  const marksGone: string[] = [];
  let reading = await run.read(after);
  for (;;) {
    const issue = reading.check(start.drawn);
    const named = /^the stereocenter at [A-Za-z*]+(\d+) would /.exec(issue ?? "");
    const marked = named && after.bonds.find(bond => bond.fromAtomId === after.atoms[Number(named[1]) - 1]?.id &&
      ["wedge", "hashed"].includes(bond.display?.bondStyle ?? "") && !marksGone.includes(bond.id));
    if (!marked) break;
    marksGone.push(marked.id);
    after = { ...after, bonds: after.bonds.map(bond => bond.id === marked.id ? withoutMark(bond) : bond) };
    reading = await run.read(after);
  }

  const marked: { id: string; style: "wedge" | "hashed" }[] = [];
  const unstated: string[] = [];
  for (const center of original.centers) {
    if (!after.atoms.some(atom => atom.id === center) || reading.centers.has(center)) continue;
    const candidates = after.bonds.filter(bond => bond.fromAtomId === center && !bond.display?.bondStyle);
    let found = false;
    for (const bond of candidates) {
      for (const style of ["wedge", "hashed"] as const) {
        const tried = { ...after, bonds: after.bonds.map(each => each.id === bond.id ? { ...each, display: { ...each.display, bondStyle: style } } : each) };
        const read = await run.read(tried);
        if (!read.centers.has(center) || read.check(start.drawn) !== undefined) continue;
        after = tried;
        reading = read;
        marked.push({ id: bond.id, style });
        found = true;
        break;
      }
      if (found) break;
    }
    // No mark can keep it: the erase still goes through, and says so unless the center keeps a mark or surely ended with its neighbor.
    if (!found && !ownMark(after, center) && !endedCenter(after, center)) unstated.push(center);
  }

  const could = original.possibleDoubles?.() ?? original.doubles;
  let can = reading.possibleDoubles?.() ?? reading.doubles;
  const staleSides = [...original.doubles].filter(id => after.bonds.some(bond => bond.id === id) && !can.has(id));
  if (staleSides.length) {
    after = refreshNativeSingleBondGraph(after, after.atoms, after.bonds.map(bond => staleSides.includes(bond.id) ? { ...bond, stereo: undefined } : bond));
    reading = await run.read(after);
    can = reading.possibleDoubles?.() ?? reading.doubles;
  }
  const over: string[] = [], opened: string[] = [];
  const graph = engineMolecule(after, start.parents).graph;
  for (const id of can) {
    if (could.has(id)) continue;
    const bond = after.bonds.find(each => each.id === id)!;
    const [a, b] = [bond.fromAtomId, bond.toAtomId].map(atomId => after.atoms.findIndex(atom => atom.id === atomId));
    const { left, right } = neighborsOf(graph, after.atoms.length, a, b);
    const [model, drawing] = [shownSide(start.drawn, a, b, left, right), shownSide(flatShape(after), a, b, left, right)];
    if (!model || !drawing) opened.push(id);
    else if (model !== drawing) over.push(id);
  }
  let mirrored: ErasedDrawing["mirrored"];
  if (over.length) {
    let base = molecule;
    for (const id of over) {
      const turned = mirroredOver(base, id, referred);
      if ("reason" in turned) return refused(turned.reason);
      base = turned;
    }
    const other = original.differs?.(base);
    if (other) return refused(`the drawing turned to match the model would be another compound: ${other}`);
    mirrored = { molecule: base, over };
    after = deletedDrawing(base, input.target)!;
    after = { ...after, bonds: after.bonds.map(bond => {
      const plain = staleSides.includes(bond.id) ? { ...bond, stereo: undefined } : bond;
      if (marksGone.includes(bond.id)) return withoutMark(plain);
      const added = marked.find(each => each.id === bond.id);
      return added ? { ...plain, display: { ...plain.display, bondStyle: added.style } } : plain;
    }) };
    if (staleSides.length || marked.length) after = refreshNativeSingleBondGraph(after, after.atoms, after.bonds);
    reading = await run.read(after);
  }
  for (const id of opened) {
    const made = drawnOrder(after, id, "double", true);
    if ("status" in made) return refused(NEW_SIDE_UNSEEN);
    after = made;
  }
  if (opened.length) reading = await run.read(after);
  if (marked.length && !mirrored) {
    after = refreshNativeSingleBondGraph(after, after.atoms, after.bonds);
    reading = await run.read(after);
  }
  const declared: DeclaredChange = {
    addedCarbons: [], addedBonds: [],
    erased: {
      atoms: plan.atoms, bonds: plan.bonds, marksGone, ...(opened.length ? { opened } : {}), ...(marked.length ? { marked: marked.map(({ id }) => id) } : {}),
      ...(staleSides.length ? { staleSides } : {}), ...(unstated.length ? { unstated } : {})
    }
  };
  const basis = mirrored?.molecule ?? molecule;
  const finalCan = reading.possibleDoubles?.() ?? reading.doubles;
  const fault = checkedEdit(basis, after, declared) ?? drawingChange(original, reading, { could, can: finalCan });
  if (fault) return refused(fault);
  const missing = [...finalCan].filter(id => !could.has(id) && !reading.doubles.has(id) && !opened.includes(id));
  if (missing.length) return refused(NEW_SIDE_UNSEEN);
  return { molecule: after, reading, declared, ...(mirrored ? { mirrored } : {}) };
}

export async function erase(input: EraseInput): Promise<EraseResult> {
  const plan = erasePlan(input.molecule, input.shape, input.target);
  if (plan.status === "refused") return refused(plan.reason);
  if (plan.status === "empties") {
    const { times } = editTimer();
    return {
      status: "erased", molecule: { ...input.molecule, atoms: [], bonds: [] }, shape: { drawn: new Float64Array(), hydrogens: new Float64Array(), hydrogenParents: [] },
      resting: true, settleOn: false, times, gone: input.shape.hydrogenParents.map((_, h) => h),
      declared: { addedCarbons: [], addedBonds: [], erased: { atoms: input.molecule.atoms.map(atom => atom.id), bonds: input.molecule.bonds.map(bond => bond.id), marksGone: [] } }
    };
  }
  const { molecule, shape, tools } = input;
  return timedEdit<Extract<EraseResult, { status: "erased" }>>(input, async run => {
    const before = openingEngine(molecule, shape, true);
    const original = await run.read(molecule, shape);
    const made = await erasedStart(run, input, deletedDrawing(molecule, input.target)!, plan.bonds);
    if ("status" in made) return made;
    let start = made;
    // New hydrogens left by a cut would point at each other: move the smallest piece this cut made before any engine session.
    const n = start.oldDrawn.length;
    const touchedAtoms = new Set(molecule.bonds.filter(bond => plan.bonds.includes(bond.id)).flatMap(bond => [bond.fromAtomId, bond.toAtomId])
      .map(id => start.oldDrawn.indexOf(molecule.atoms.findIndex(atom => atom.id === id))).filter(i => i >= 0));
    let full: Float64Array = Float64Array.from([...start.drawn, ...start.hydrogens.flat()]);
    let after = engineMolecule(deletedDrawing(molecule, input.target)!, start.parents);
    if (plan.cuts) {
      const moving = graphPieces(after.graph).filter(piece => piece.some(i => touchedAtoms.has(i))).at(-1)!;
      const oldBond = molecule.bonds.find(bond => plan.bonds.includes(bond.id) && !plan.atoms.includes(bond.fromAtomId) && !plan.atoms.includes(bond.toAtomId));
      let away: Vec3 = [1, 0, 0];
      if (oldBond) {
        const a = start.oldDrawn.indexOf(molecule.atoms.findIndex(atom => atom.id === oldBond.fromAtomId));
        const b = start.oldDrawn.indexOf(molecule.atoms.findIndex(atom => atom.id === oldBond.toAtomId));
        const direction = unit(sub(at(full, b), at(full, a)));
        // `direction` runs from a to b: the piece holding a goes the other way.
        away = moving.includes(a) ? [-direction[0], -direction[1], -direction[2]] : direction;
      }
      // The contact clearance is in addition to the old bond's length, not merely a van der Waals gap.
      full = translatedPiece(full, moving, add([0, 0, 0], away, 1.5));
      full = pieceApart(after.graph, full, moving, away);
      start = { ...start, drawn: full.slice(0, 3 * n), hydrogens: Array.from({ length: start.parents.length }, (_, h) => at(full, n + h)) };
    }
    const drawing = await erasedDrawing(run, input, plan, start, original);
    if ("status" in drawing) return drawing;
    after = engineMolecule(drawing.molecule, start.parents);
    run.timer.lap("flat");
    run.shapeTime();
    const axis = erasedAxisProblem(before.graph, after.graph, start, plan.bonds, molecule);
    if (axis) return refused(axis);
    const number = oldNumbering(start, before.graph, n, molecule, plan.bonds);
    const was = sides(before.graph, whole(shape));
    const now = sides(after.graph, full, number, before.graph.elements);
    const name = (id: string) => { const i = molecule.atoms.findIndex(atom => atom.id === id); return `${before.graph.elements[i]}${i + 1}`; };
    const touched = new Set(molecule.bonds.filter(bond => plan.bonds.includes(bond.id)).flatMap(bond => [bond.fromAtomId, bond.toAtomId]).map(name));
    // An erased atom has no row in the new ledger, whether or not a bond of it went (a loose atom has none).
    const erased = new Set(plan.atoms.map(name));
    const ended = new Set([...was].flatMap(([row]) => !now.has(row) && ([...touched].some(each => row.includes(each)) ||
      (row.match(/[A-Z][a-z]?\d+/g) ?? []).some(each => erased.has(each))) ? [row] : []));
    const wrong = (coords: Float64Array) => {
      const problem = drawing.reading.check(coords.slice(0, 3 * n));
      const current = sides(after.graph, coords, number, before.graph.elements);
      return (problem && `the model doesn't match the new drawing: ${problem}`) ?? ledgerChange(was, current, ended) ?? zincChange(after.graph, coords, full, n, after.graph);
    };
    const problem = wrong(full);
    if (problem) return refused(problem);
    run.timer.lap("checks");
    run.taken = true;
    const pieces = graphPieces(after.graph);
    const settling = pieces.filter(piece => piece.some(i => touchedAtoms.has(i)));
    let kept: Float64Array = full, shown: Float64Array | undefined, resting = true, clean = true;
    let note: GrowNote | undefined;
    for (const [k, piece] of settling.entries()) {
      const next = await settleAndKeep({
        tools, after, plain: k === 0 ? full : kept, time: run.time, settle: input.settle === true, timer: run.timer,
        right: coords => usableShape(after.graph, coords) && !wrong(coords),
        onStart: begin => {
          if (k !== 0) return;
          shown = begin;
          input.onStart?.({ molecule: drawing.molecule, shape: split(begin, n, start.parents) });
        },
        piece: piece[0]
      });
      if (!next) return refused("the edit was canceled");
      kept = next.keep;
      resting &&= next.resting;
      clean &&= next.clean;
      note = note ?? next.note;
    }
    return {
      status: "erased", molecule: drawing.molecule, shape: split(shown ?? full, n, start.parents),
      ...(input.settle ? { settled: split(kept, n, start.parents) } : {}), resting, settleOn: clean && !resting && pieces.length === 1, ...(note ? { note } : {}),
      times: run.timer.times, gone: start.gone, declared: drawing.declared, ...(drawing.mirrored ? { mirrored: drawing.mirrored } : {})
    };
  });
}
