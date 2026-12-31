/** Two pieces of one drawing and model bonded by a drop: the held one comes over whole, in space and on the paper. */
import { nativeDrawingStyleFromObjectStyle, type MoleculeObject } from "@chemdraft/chem-core";
import { createPhase4Document, nativeSingleBondHotkeyAtAtomTarget, type NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import type { CloseRingInput, CloseRingResult } from "./closeRing";
import { checkedEdit, type DeclaredChange } from "./declaredChange";
import { drawingChange, NEW_SIDE_UNSEEN } from "./drawingStereo";
import { drawingCheck, engineMolecule, refused, split, stereoChange, whole, type Budget, type Refusal } from "./editEngine";
import { newAxis, transRing } from "./editInput";
import { add, at, bondLength, cross, dot, norm, rotated, sub, unit, type Vec3 } from "./geometry";
import { crowding, editTimer, flatFree, settleAndKeep, usableShape } from "./growCarbon";
import { withNewPartIds } from "./newPartIds";
import { graphPieces, pieceCrowding, piecesOf, translatedPiece } from "./pieces";
import { zincChange } from "./zincEdit";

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
export async function joinPieces(input: CloseRingInput, a: number, b: number, time: Budget): Promise<CloseRingResult> {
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
    stereoChange(before, full, asBefore(coords)) ?? zincChange(after.graph, coords, opening, n, before.graph);
  const problem = wrong(plain);
  if (problem) return refused(problem);
  const kept = await settleAndKeep({
    tools, after, plain, time, settle: true, timer: editTimer(), right: coords => usableShape(after.graph, coords) && !wrong(coords),
    onStart: () => undefined, piece: a
  });
  if (!kept) return refused("the edit was canceled");
  return { status: "joined", molecule: made.molecule, shape: split(kept.keep, n, parents), resting: kept.resting, declared: made.declared, gone: input.hydrogens };
}
