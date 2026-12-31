/** The connected molecules one drawing and model can hold, and rigid moves that keep those pieces apart. */
import { chemicalBonds, type DocumentPage, type DocumentPatch, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import { committedElectronMarkAssignments, nativeChargeMarkCenter } from "@chemdraft/document-workflow-core";
import { transformPointForObject } from "@chemdraft/layout-engine";
import type { EditShape } from "./editEngine";
import { add, at, contactLimit, dist, editGraph, norm, sub, unit, type EditGraph, type Vec3 } from "./geometry";

/** The molecule's pieces as sets of atom ids, by its chemical bonds (a dative bond holds, a hydrogen bond does not), largest first. */
export function piecesOf(molecule: MoleculeObject): readonly ReadonlySet<string>[] {
  return graphPieces(shapeGraph(molecule, [])).map(piece => new Set(piece.map(i => molecule.atoms[i]!.id)));
}

function shapeGraph(molecule: MoleculeObject, hydrogenParents: readonly number[]): EditGraph {
  const index = new Map(molecule.atoms.map((atom, i) => [atom.id, i]));
  return editGraph([...molecule.atoms.map(atom => atom.element), ...hydrogenParents.map(() => "H")], [
    ...chemicalBonds(molecule.bonds).map(bond => ({ a: index.get(bond.fromAtomId)!, b: index.get(bond.toAtomId)!, order: bond.order })),
    ...hydrogenParents.map((parent, h) => ({ a: parent, b: molecule.atoms.length + h, order: "single" }))
  ]);
}

/** Every engine atom in each connected piece, hydrogens with their parents, largest first. */
export function graphPieces(graph: EditGraph): number[][] {
  const unseen = new Set(graph.elements.keys());
  const pieces: number[][] = [];
  while (unseen.size) {
    const first = unseen.values().next().value!;
    unseen.delete(first);
    const piece = [first];
    for (let k = 0; k < piece.length; k++) {
      for (const next of graph.neighbors[piece[k]!]!) if (unseen.delete(next)) piece.push(next);
    }
    pieces.push(piece.sort((a, b) => a - b));
  }
  return pieces.sort((a, b) => b.length - a.length || a[0]! - b[0]!);
}

/** `full` with one engine piece translated; every other coordinate is exactly as it was. */
export function translatedPiece(full: Float64Array, piece: readonly number[], offset: Vec3): Float64Array {
  const out = full.slice();
  for (const i of piece) out.set(add(at(full, i), offset), 3 * i);
  return out;
}

/** Whether the moving engine atoms touch another piece, by `soundShape`'s contact limits. */
export function pieceTouches(graph: EditGraph, full: Float64Array, moving: readonly number[]): boolean {
  const own = new Set(moving);
  return moving.some(i => graph.elements.some((_, j) => {
    if (own.has(j)) return false;
    const limit = contactLimit(graph, i, j);
    return limit !== undefined && dist(full, i, j) < limit;
  }));
}

/** Squared contact overlap of one piece with the others: zero when nothing touches. */
export function pieceCrowding(graph: EditGraph, full: Float64Array, moving: readonly number[]): number {
  const own = new Set(moving);
  let cost = 0;
  for (const i of moving) for (let j = 0; j < graph.elements.length; j++) {
    if (own.has(j)) continue;
    const limit = contactLimit(graph, i, j);
    if (limit !== undefined) cost += Math.max(0, limit - dist(full, i, j)) ** 2;
  }
  return cost;
}

/** Slide a settled piece away from the others, along the old bond's direction when given. */
export function pieceApart(graph: EditGraph, full: Float64Array, moving: readonly number[], direction?: Vec3): Float64Array {
  if (!pieceTouches(graph, full, moving)) return full;
  const others = graph.elements.flatMap((_, i) => moving.includes(i) ? [] : [i]);
  const center = (atoms: readonly number[]) => atoms.reduce<Vec3>((sum, i) => add(sum, at(full, i), 1 / atoms.length), [0, 0, 0]);
  const ray = direction ?? sub(center(moving), center(others));
  const away = norm(ray) > 1e-9 ? unit(ray) : [1, 0, 0] as Vec3;
  let out = full;
  let step = 0.1;
  for (let k = 0; pieceTouches(graph, out, moving); k++) {
    out = translatedPiece(out, moving, add([0, 0, 0], away, step));
    if (k === 50) step *= 2;
  }
  // A small margin keeps rounding at storage from putting a pair back on its contact limit.
  return translatedPiece(out, moving, add([0, 0, 0], away, 0.01));
}

/**
 * The whole piece of `atomId` slid, never turned or bent, so that the atom ends at `to`; `stopped`: just before it
 * would touch another piece. Plain geometry, hydrogens included.
 */
export function movePiece(molecule: MoleculeObject, shape: EditShape, atomId: string, to: Vec3): { shape: EditShape; stopped: boolean } {
  const graph = shapeGraph(molecule, shape.hydrogenParents);
  const n = molecule.atoms.length;
  const index = molecule.atoms.findIndex(atom => atom.id === atomId);
  if (index < 0) return { shape, stopped: true };
  const pieces = graphPieces(graph);
  const piece = pieces.find(each => each.includes(index))!;
  const full = Float64Array.from([...shape.drawn, ...shape.hydrogens]);
  const offset = sub(to, at(full, index));
  const asShape = (coords: Float64Array): EditShape => ({ drawn: coords.slice(0, 3 * n), hydrogens: coords.slice(3 * n), hydrogenParents: shape.hydrogenParents });
  if (pieces.length === 1 || norm(offset) === 0) return { shape: asShape(translatedPiece(full, piece, offset)), stopped: false };
  const atStep = (t: number) => translatedPiece(full, piece, add([0, 0, 0], offset, t));
  const steps = Math.max(1, Math.ceil(norm(offset) / 0.1));
  let safe = 0;
  let hit: number | undefined;
  for (let k = 1; k <= steps; k++) {
    const t = k / steps;
    if (pieceTouches(graph, atStep(t), piece)) { hit = t; break; }
    safe = t;
  }
  if (hit === undefined) return { shape: asShape(atStep(1)), stopped: false };
  let low = safe, high = hit;
  for (let k = 0; k < 24; k++) {
    const middle = (low + high) / 2;
    if (pieceTouches(graph, atStep(middle), piece)) high = middle;
    else low = middle;
  }
  return { shape: asShape(atStep(low)), stopped: true };
}

/** Angstrom beyond the contact limits used after a cut, so two molecules read as separate on screen. */
export const CUT_CLEARANCE = 1.5;

/** A direction of unit length, or a deterministic fallback for coincident points. */
export function awayDirection(from: Vec3, to: Vec3): Vec3 {
  const ray = sub(to, from);
  return norm(ray) > 1e-9 ? unit(ray) : [1, 0, 0];
}

/**
 * The electron marks (charges, radicals, lone pairs) that atoms of `atomIds` own (`committedElectronMarkAssignments`), carried
 * with a flat piece moved rigidly from `before` to `after`, both as the page draws them: each stays as far from its atom as it
 * was, and it and that offset turn as the piece turned, never mirrored. `owner`: the molecule that holds the atoms after, and
 * their ids there (a merge's new ones); `after` and the same ids by default. Each mark moved names its atom from then on.
 * For the join of two pieces of one drawing, and of two models.
 */
export function movedPieceMarks(page: DocumentPage, before: MoleculeObject, after: MoleculeObject, atomIds: readonly string[],
  owner: { objectId: string; atomIds?: ReadonlyMap<string, string> } = { objectId: after.id }): DocumentPatch[] {
  const newId = (id: string) => owner.atomIds?.get(id) ?? id;
  const now = new Map(after.atoms.map(atom => [atom.id, atom]));
  const pairs = atomIds.flatMap(id => {
    const was = before.atoms.find(atom => atom.id === id), is = now.get(newId(id));
    return was && is ? [{ id, from: transformPointForObject(before, was), to: transformPointForObject(after, is) }] : [];
  });
  const marks = page.objects.filter((object): object is ElectronMarkObject => object.type === "electron-mark");
  if (!pairs.length || !marks.length) return [];
  const turn = pieceTurn(pairs);
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const owners = committedElectronMarkAssignments(page).anchorByMarkId;
  const byId = new Map(pairs.map(pair => [pair.id, pair]));
  return marks.flatMap((mark): DocumentPatch[] => {
    const atom = owners.get(mark.id);
    const pair = atom?.objectId === before.id ? byId.get(atom.atomId) : undefined;
    if (!pair) return [];
    const center = nativeChargeMarkCenter(mark);
    const [dx, dy] = [center.x - pair.from.x, center.y - pair.from.y];
    const x = pair.to.x + cos * dx - sin * dy, y = pair.to.y + sin * dx + cos * dy;
    const degrees = turn * 180 / Math.PI;
    return [{ op: "updateObject", objectId: mark.id, changes: {
      x: x - mark.width / 2, y: y - mark.height / 2, anchor: { kind: "atom", objectId: owner.objectId, atomId: newId(pair.id) },
      atomAssociation: "explicit", ...(Math.abs(degrees) >= 0.05 ? { rotation: ((mark.rotation + degrees) % 360 + 360) % 360 } : {})
    } }];
  });
}

/** The turn, in radians on the page, that best takes the points `from` to `to` about their middles; none for one point. */
function pieceTurn(pairs: readonly { from: { x: number; y: number }; to: { x: number; y: number } }[]): number {
  const mean = (key: "from" | "to") => pairs.reduce((sum, pair) => ({ x: sum.x + pair[key].x / pairs.length, y: sum.y + pair[key].y / pairs.length }), { x: 0, y: 0 });
  const [m, n] = [mean("from"), mean("to")];
  let dot = 0, cross = 0;
  for (const { from, to } of pairs) {
    const [px, py, qx, qy] = [from.x - m.x, from.y - m.y, to.x - n.x, to.y - n.y];
    dot += px * qx + py * qy;
    cross += px * qy - py * qx;
  }
  return Math.hypot(dot, cross) > 1e-9 ? Math.atan2(cross, dot) : 0;
}
