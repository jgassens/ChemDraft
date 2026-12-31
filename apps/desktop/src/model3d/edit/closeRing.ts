/**
 * An atom dropped on another: one single bond, made by the flat drawing's own function, one added hydrogen fewer
 * on each end. One start shape is not enough (most close hexane as a boat), so several are settled, each in a
 * session of its own and with the same two hydrogens giving way, and the lowest UFF energy among the sound ones
 * wins. The flat drawing keeps its long bond in this try-out: it is not laid out again.
 */
import { nativeDrawingStyleFromObjectStyle, type MoleculeObject } from "@chemdraft/chem-core";
import { createPhase4Document, nativeSingleBondHotkeyAtAtomTarget, type NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import {
  budget, checkTime, drawingCheck, engineMolecule, engineShape, failure, messageOf, refused, split, stereoChange, whole,
  type Budget, type EditShape, type EditTools, type Refusal
} from "./editEngine";
import { drawingChange, NEW_SIDE_UNSEEN } from "./drawingStereo";
import { newAxis, openingEngine, transRing } from "./editInput";
import {
  add, at, bondLength, bondsAway, cross, dihedral, dist, dot, editGraph, norm, orderOf, ringThrough, rotated, sideOf, soundShape,
  sub, turnableBonds, turned, turnSearch, unit, type Vec3
} from "./geometry";
import { checkedEdit, type DeclaredChange } from "./declaredChange";
import { crowding, editedAtomRefusal, editTimer, flatFree, settleAndKeep, usableShape } from "./growCarbon";
import { withNewPartIds } from "./newPartIds";
import { graphPieces, pieceCrowding, piecesOf, translatedPiece } from "./pieces";
import { zincChange } from "./zincEdit";

export interface CloseRingInput {
  molecule: MoleculeObject;
  shape: EditShape;
  /** The atom held, and the one it was dropped on. */
  fromAtomId: string;
  toAtomId: string;
  /** The two added hydrogens that give way, one on each, as shown at release. */
  hydrogens: readonly [number, number];
  tools: EditTools;
  signal?: AbortSignal;
  timeLimitMs?: number;
}

export type CloseRingResult =
  | { status: "closed"; molecule: MoleculeObject; shape: EditShape; energy: number; resting: boolean; tried: number; sound: number; ringSize: number }
  | { status: "joined"; molecule: MoleculeObject; shape: EditShape; resting: boolean; declared: DeclaredChange; reason?: undefined }
  | Refusal;

const MAX_STARTS = 16;
const MIN_START_MS = 40;
const FINAL_CHECK_MS = 20;

/** Hydrogen indices for the two drawn atom indices in the picture at release. */
export function nearestHydrogens(shape: EditShape, a: number, b: number): [number, number] | undefined {
  const own = (atom: number) => shape.hydrogenParents.flatMap((parent, h) => parent === atom ? [h] : []);
  return own(a).flatMap(x => own(b).map(y => [x, y] as [number, number]))
    .sort((p, q) => dist(shape.hydrogens, ...p) - dist(shape.hydrogens, ...q))[0];
}

/** Why `fromAtomId` can't be bonded to `toAtomId` in this try-out, or undefined; the snap asks it once per atom at the press. */
export function ringPartnerRefusal(molecule: MoleculeObject, shape: EditShape, fromAtomId: string, toAtomId: string): string | undefined {
  let engine;
  try { engine = openingEngine(molecule, shape, true); } catch (error) { return messageOf(error); }
  const [a, b] = [fromAtomId, toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id));
  if (a! < 0 || b! < 0) return "the atom is not in this molecule";
  if (a === b) return "an atom can't bond to itself";
  if (molecule.bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === [fromAtomId, toAtomId].sort().join())) {
    return "the two atoms are bonded already";
  }
  for (const i of [a!, b!]) {
    const name = `${molecule.atoms[i]!.element}${i + 1}`;
    const limit = editedAtomRefusal(molecule, engine, i);
    if (limit) return limit;
    if (!shape.hydrogenParents.includes(i)) return `${name} has no free place for a bond`;
    const orders = engine.graph.bonds.filter(bond => bond.a === i || bond.b === i).map(bond => bond.order);
    if (orders.includes("triple") || orders.filter(order => order === "double").length > 1) return `${name} is not an sp3 or sp2 atom`;
  }
  return undefined;
}

export async function closeRing(input: CloseRingInput): Promise<CloseRingResult> {
  const { molecule, shape, fromAtomId, toAtomId, tools } = input;
  const time = budget(input.timeLimitMs, input.signal);
  try {
    checkTime(time);
    const limit = ringPartnerRefusal(molecule, shape, fromAtomId, toAtomId);
    if (limit) return refused(limit);
    const [a, b] = [fromAtomId, toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
    const pieces = piecesOf(molecule);
    if (pieces.length > 1 && pieces.findIndex(piece => piece.has(fromAtomId)) !== pieces.findIndex(piece => piece.has(toAtomId))) {
      return await joinPieces(input, a, b, time);
    }
    const original = await drawingCheck(tools, molecule, time, shape);
    const n = molecule.atoms.length;
    const full = whole(shape);
    const [x, y] = input.hydrogens;
    if (shape.hydrogenParents[x] !== a || shape.hydrogenParents[y] !== b) return refused("those hydrogens are not on the two atoms");
    const ha = n + x, hb = n + y;

    const document = createPhase4Document();
    const [from, to] = [molecule.atoms[a]!, molecule.atoms[b]!];
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const target = { kind: "atom", atomId: fromAtomId, distanceToPointer: 0, objectId: molecule.id } as NativeMoleculeDeleteTarget;
    const done = nativeSingleBondHotkeyAtAtomTarget({ ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] }, target,
      { newAtomPoint: { x: to.x, y: to.y }, targetAtomId: toAtomId, direction: { x: (to.x - from.x) / length, y: (to.y - from.y) / length } });
    const made = done.document.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject | undefined;
    if (done.refusal || !made) return refused(`the flat drawing refused the bond${done.refusal ? ` (${done.refusal})` : ""}`);
    const closed = withNewPartIds(molecule, made);
    const declared = checkedEdit(molecule, closed, { addedCarbons: [], addedBonds: [[fromAtomId, toAtomId]] });
    if (declared) return refused(declared);

    const reading = await drawingCheck(tools, closed, time);
    // A wedge elsewhere that states a side only now must state the model's: no start could turn that atom over.
    const stated = reading.check(shape.drawn);
    const change = drawingChange(original, reading) ??
      (stated?.startsWith("the stereocenter") ? `the model doesn't match the new drawing: ${stated}` : undefined);
    if (change) return refused(change);
    const before = engineMolecule(molecule, shape.hydrogenParents);
    const keptHydrogens = shape.hydrogenParents.flatMap((_, h) => n + h === ha || n + h === hb ? [] : [h]);
    const parents = keptHydrogens.map(h => shape.hydrogenParents[h]!);
    const after = engineMolecule(closed, parents);
    const axis = newAxis(before.graph, after.graph);
    if (axis) return refused(axis);
    const withoutPair = (s: Float64Array) => Float64Array.from([...s.slice(0, 3 * n), ...keptHydrogens.flatMap(h => at(s, n + h))]);
    // A settled shape in the old structure's atoms: each hydrogen that gave way stands toward the other end.
    const asBefore = (s: Float64Array) => {
      const out = full.slice();
      out.set(s.slice(0, 3 * n));
      keptHydrogens.forEach((h, k) => out.set(at(s, n + k), 3 * (n + h)));
      out.set(add(at(s, a), unit(sub(at(s, b), at(s, a))), 1.09), 3 * ha);
      out.set(add(at(s, b), unit(sub(at(s, a), at(s, b))), 1.09), 3 * hb);
      return out;
    };

    const [away, awayB] = [bondsAway(before.graph, a), bondsAway(before.graph, b)];
    const onPath = (i: number) => away[i]! + awayB[i]! === away[b];
    const pathBonds = turnableBonds(before.graph).filter(bond => onPath(bond.axis[0]) && onPath(bond.axis[1]));
    const ringed = editGraph(before.graph.elements, [...before.graph.bonds, { a, b, order: "single" }]);
    const reach = bondLength(before.graph.elements[a]!, before.graph.elements[b]!, "single");
    if (!reach) return refused("the new bond has no known length");
    const toward = turnSearch(ringed, full, pathBonds, s => Math.max(reach, dist(s, a, b)), new Set([ha, hb]), performance.now() + time.left() / 4);

    // Point the selected hydrogen at the partner by rotating its end about the last chain bond.
    const face = (s: Float64Array, end: number, h: number, partner: number) => {
      const next = before.graph.neighbors[end]!.find(onPath)!;
      if (orderOf(before.graph, end, next) !== "single" || ringThrough(before.graph, end, next).length ||
        before.graph.neighbors[end]!.length !== 4) return s;
      const moving = sideOf(before.graph, end, next);
      return turned(s, { axis: [next, end], moving }, dihedral(s, h, next, end, partner));
    };
    const aim = (s: Float64Array) => face(face(s, a, ha, b), b, hb, a);
    let first = aim(toward);
    // Aim an unturnable end on the current shape.
    for (const [end, partner, lost] of [[a, b, ha], [b, a, hb]] as const) {
      const next = before.graph.neighbors[end]!.find(onPath)!;
      if (orderOf(before.graph, end, next) === "single" && !ringThrough(before.graph, end, next).length &&
          before.graph.neighbors[end]!.length === 4) continue;
      const near = before.graph.neighbors[end]!.filter(i => i !== lost);
      const hydrogens = near.filter(i => i >= n);
      if (hydrogens.length !== 1 || near.length !== 3) continue;
      const h = hydrogens[0]!;
      const origin = at(first, end);
      const direction = [...near.filter(i => i !== h), partner].reduce((sum, i) =>
        add(sum, unit(sub(origin, at(first, i)))), [0, 0, 0] as [number, number, number]);
      first = first.slice();
      first.set(add(origin, unit(direction), 1.09), h * 3);
    }
    // Reserve the original shape and spend the turns on bonds closest to either end.
    const distance = (i: number) => Math.min(away[i]!, awayB[i]!);
    const rank = ({ axis: [u, v] }: typeof pathBonds[number]) => Math.min(distance(u), distance(v));
    const turns = pathBonds.sort((p, q) => rank(p) - rank(q)).slice(0, (MAX_STARTS - 2) / 2)
      .flatMap(bond => [Math.PI / 3, -Math.PI / 3].map(angle => aim(turned(toward, bond, angle))));
    const gap = (s: Float64Array) => Math.abs(dist(s, a, b) - reach);
    const starts = [first, ...turns.sort((p, q) => gap(p) - gap(q))];
    if (first !== full) starts.push(full);

    type Choice = { shape: Float64Array; energy: number };
    let best: Choice | undefined, fallback: Choice | undefined;
    let sound = 0;
    let lastProblem = "";
    let tried = 0;
    for (const start of starts) {
      if (time.canceled) return refused("the edit was canceled");
      const left = time.left();
      if (left < MIN_START_MS + FINAL_CHECK_MS) break;
      const share = tried === 0 ? left / 4 : left / (starts.length - tried);
      const limit = budget(Math.max(MIN_START_MS, Math.min(share, left - FINAL_CHECK_MS)), input.signal);
      tried += 1;
      try {
        const settled = await engineShape(tools, after, withoutPair(start), limit, true);
        const problem = reading.check(settled.shape.slice(0, n * 3)) ?? soundShape(after.graph, settled.shape) ??
          zincChange(after.graph, settled.shape, full, n) ??
          transRing(after.graph, settled.shape) ??
          stereoChange(before, full, asBefore(settled.shape));
        if (problem) { lastProblem = problem; continue; }
        sound += 1;
        if (!settled.resting || settled.stopReason === "iteration-limit") {
          fallback ??= settled;
        } else if (!best || settled.energy < best.energy) best = settled;
      } catch (error) {
        lastProblem = failure(limit, error);
      } finally {
        limit.end();
      }
    }
    if (time.canceled) return refused("the edit was canceled");
    if (!tried) return refused("no ring was found in time");
    const winner = best ?? fallback;
    if (!winner) return refused(`no sound ring came out; bring the two ends closer first${lastProblem ? ` (${lastProblem})` : ""}`);
    return {
      status: "closed", molecule: closed, shape: split(winner.shape, n, parents), resting: !!best, energy: winner.energy, tried, sound, ringSize: away[b]! + 1
    };
  } catch (error) {
    return refused(failure(time, error));
  } finally {
    time.end();
  }
}


interface JoinDrawing { molecule: MoleculeObject; declared: DeclaredChange }

/** The held flat piece turned and slid rigidly, then bonded by the drawing's own function. */
function flatJoin(molecule: MoleculeObject, a: number, b: number): JoinDrawing | Refusal {
  const fromAtomId = molecule.atoms[a]!.id, toAtomId = molecule.atoms[b]!.id;
  const heldIds = piecesOf(molecule).find(piece => piece.has(fromAtomId))!;
  const heldOld = molecule.atoms.filter(atom => heldIds.has(atom.id));
  const otherOld = molecule.atoms.filter(atom => !heldIds.has(atom.id));
  const from = molecule.atoms[a]!, to = molecule.atoms[b]!;
  const length = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx;
  const piece = (atoms: MoleculeObject["atoms"]): MoleculeObject => {
    const ids = new Set(atoms.map(atom => atom.id));
    return { ...molecule, atoms, bonds: molecule.bonds.filter(bond => ids.has(bond.fromAtomId) && ids.has(bond.toAtomId)) };
  };
  const gap = (drawing: MoleculeObject, source: MoleculeObject["atoms"][number], direction: { x: number; y: number }) => {
    const rays = drawing.bonds.flatMap(bond => {
      if (bond.fromAtomId !== source.id && bond.toAtomId !== source.id) return [];
      const other = drawing.atoms.find(atom => atom.id === (bond.fromAtomId === source.id ? bond.toAtomId : bond.fromAtomId))!;
      return [Math.atan2(other.y - source.y, other.x - source.x)];
    });
    const own = Math.atan2(direction.y, direction.x);
    return Math.min(Infinity, ...rays.map(ray => Math.abs(Math.atan2(Math.sin(own - ray), Math.cos(own - ray)))));
  };
  let best: { atoms: MoleculeObject["atoms"]; free: boolean; gap: number; crowd: number } | undefined;
  for (let k = 0; k < 72; k++) {
    const angle = 2 * Math.PI * k / 72;
    const direction = { x: Math.cos(angle), y: Math.sin(angle) };
    const newFrom = { x: to.x + direction.x * length, y: to.y + direction.y * length };
    for (let turn = 0; turn < 72; turn++) {
      const theta = 2 * Math.PI * turn / 72, c = Math.cos(theta), s = Math.sin(theta);
      const atoms = heldOld.map(atom => {
        const x = atom.x - from.x, y = atom.y - from.y;
        return { ...atom, x: newFrom.x + c * x - s * y, y: newFrom.y + s * x + c * y };
      });
      const held = piece(atoms), other = piece(otherOld);
      const heldFrom = atoms.find(atom => atom.id === fromAtomId)!;
      const free = flatFree(other, to, newFrom, length) && flatFree(held, heldFrom, to, length);
      const wide = Math.min(gap(other, to, direction), gap(held, heldFrom, { x: -direction.x, y: -direction.y }));
      const crowd = crowding(other, to, newFrom, length) + crowding(held, heldFrom, to, length);
      const candidate = { atoms, free, gap: wide, crowd };
      if (!best || (candidate.free !== best.free ? candidate.free : candidate.free && candidate.gap > best.gap + 1e-9 ||
        (!candidate.free || candidate.gap >= best.gap - 1e-9) && candidate.crowd < best.crowd - 1e-9)) best = candidate;
    }
  }
  const moved = new Map(best!.atoms.map(atom => [atom.id, atom]));
  const drawing = { ...molecule, atoms: molecule.atoms.map(atom => moved.get(atom.id) ?? atom) };
  const document = createPhase4Document();
  const target = { kind: "atom", atomId: fromAtomId, distanceToPointer: 0, objectId: molecule.id } as NativeMoleculeDeleteTarget;
  const placedFrom = best!.atoms.find(atom => atom.id === fromAtomId)!;
  const done = nativeSingleBondHotkeyAtAtomTarget({ ...document, pages: [{ ...document.pages[0]!, objects: [drawing] }] }, target,
    { newAtomPoint: { x: to.x, y: to.y }, targetAtomId: toAtomId, direction: { x: (to.x - placedFrom.x) / length, y: (to.y - placedFrom.y) / length } });
  const made = done.document.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject | undefined;
  if (done.refusal || !made) return refused(`the flat drawing refused the bond${done.refusal ? ` (${done.refusal})` : ""}`);
  const joined = withNewPartIds(molecule, made);
  const declared: DeclaredChange = { addedCarbons: [], addedBonds: [[fromAtomId, toAtomId]], movedPiece: { atoms: [...heldIds] } };
  const problem = checkedEdit(molecule, joined, declared);
  return problem ? refused(problem) : { molecule: joined, declared };
}

/** Joining is not ring closing: one rigid start at the least crowded twist, then the growth rule keeps a sound-enough shape. */
async function joinPieces(input: CloseRingInput, a: number, b: number, time: Budget): Promise<CloseRingResult> {
  const { molecule, shape, tools } = input;
  const n = molecule.atoms.length;
  const full = whole(shape);
  const [x, y] = input.hydrogens;
  if (shape.hydrogenParents[x] !== a || shape.hydrogenParents[y] !== b) return refused("those hydrogens are not on the two atoms");
  const original = await drawingCheck(tools, molecule, time, shape);
  const made = flatJoin(molecule, a, b);
  if ("status" in made) return made;
  const reading = await drawingCheck(tools, made.molecule, time);
  const change = drawingChange(original, reading);
  if (change) return refused(change);
  const could = original.possibleDoubles?.() ?? original.doubles;
  const can = reading.possibleDoubles?.() ?? reading.doubles;
  if ([...can].some(id => !could.has(id) && !reading.doubles.has(id))) return refused(NEW_SIDE_UNSEEN);
  const before = engineMolecule(molecule, shape.hydrogenParents);
  const keptHydrogens = shape.hydrogenParents.flatMap((_, h) => h === x || h === y ? [] : [h]);
  const parents = keptHydrogens.map(h => shape.hydrogenParents[h]!);
  const after = engineMolecule(made.molecule, parents);
  const axis = newAxis(before.graph, after.graph);
  if (axis) return refused(axis);
  const withoutPair = (s: Float64Array) => Float64Array.from([...s.slice(0, 3 * n), ...keptHydrogens.flatMap(h => at(s, n + h))]);
  const opening = withoutPair(full);
  const ha = n + x, hb = n + y;
  const asBefore = (s: Float64Array) => {
    const out = full.slice();
    out.set(s.slice(0, 3 * n));
    keptHydrogens.forEach((h, k) => out.set(at(s, n + k), 3 * (n + h)));
    out.set(add(at(s, a), unit(sub(at(s, b), at(s, a))), 1.09), 3 * ha);
    out.set(add(at(s, b), unit(sub(at(s, a), at(s, b))), 1.09), 3 * hb);
    return out;
  };

  const moving = graphPieces(before.graph).find(piece => piece.includes(a))!;
  const length = bondLength(before.graph.elements[a]!, before.graph.elements[b]!, "single");
  if (!length) return refused("the new bond has no known length");
  const heldDirection = unit(sub(at(full, ha), at(full, a)));
  const bondDirection = unit(sub(at(full, hb), at(full, b)));
  const heldGoal: Vec3 = [-bondDirection[0], -bondDirection[1], -bondDirection[2]];
  const across = cross(heldDirection, heldGoal);
  const fallback = cross(heldDirection, Math.abs(heldDirection[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
  let start = rotated(full, moving, at(full, a), norm(across) > 1e-9 ? across : fallback, Math.atan2(norm(across), dot(heldDirection, heldGoal)));
  const destination = add(at(full, b), bondDirection, length);
  start = translatedPiece(start, moving, sub(destination, at(start, a)));
  const settledMoving = moving.flatMap(i => i < n ? [i] : i === ha || i === hb ? [] : [n + keptHydrogens.indexOf(i - n)]);
  let best = start, least = Infinity;
  for (let k = 0; k < 12; k++) {
    const candidate = rotated(start, moving, at(start, a), sub(at(start, b), at(start, a)), 2 * Math.PI * k / 12);
    const cost = pieceCrowding(after.graph, withoutPair(candidate), settledMoving);
    if (cost < least - 1e-9) [best, least] = [candidate, cost];
  }
  const plain = withoutPair(best);
  const wrong = (coords: Float64Array) => reading.check(coords.slice(0, 3 * n)) ?? transRing(after.graph, coords) ??
    stereoChange(before, full, asBefore(coords)) ?? zincChange(after.graph, coords, opening, n);
  const problem = wrong(plain);
  if (problem) return refused(problem);
  const kept = await settleAndKeep({
    tools, after, plain, time, settle: true, timer: editTimer(), right: coords => usableShape(after.graph, coords) && !wrong(coords),
    onStart: () => undefined, piece: a
  });
  if (!kept) return refused("the edit was canceled");
  return { status: "joined", molecule: made.molecule, shape: split(kept.keep, n, parents), resting: kept.resting, declared: made.declared };
}
