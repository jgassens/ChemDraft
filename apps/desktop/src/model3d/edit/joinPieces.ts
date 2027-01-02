/**
 * Two pieces of one drawing and model bonded by a drop: the held one comes over whole, in space and on the paper. What
 * `closeRing` takes, this takes: an ordinary bond with a hydrogen from each atom that gives one and has one (none from a
 * zinc; an end with none takes one bond more than its element can have), or a dative bond from the donor to the zinc
 * (`dative`), whichever of the two is held. The bond is always made, but for the rules for zinc: the flat place, the
 * readings and the settle each have a clock of their own, and none of them decides whether the bond is taken. A held piece
 * a repeat-unit bracket holds stays where it is in the flat drawing, and the bond is drawn as long as it is.
 */
import { isMetalSymbol, nativeDrawingStyleFromObjectStyle, type MoleculeObject, type ReservedPartIds } from "@chemdraft/chem-core";
import { bondGrowthAngleDegrees } from "@chemdraft/layout-engine";
import { createPhase4Document, nativeSingleBondHotkeyAtAtomTarget, type NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import { MODELED_METALS } from "../zinc";
import { CANCELED, dropDrawing, dropNote, flatBond, givingEnds, newlyOverfull, raisedEnds, type CloseRingInput, type CloseRingResult } from "./closeRing";
import { checkedEdit, type DeclaredChange } from "./declaredChange";
import { NEW_SIDE_UNSEEN, statedEnded } from "./drawingStereo";
import { dropMarks, drawnDative, flatShape, neighborsOf } from "./editDrawing";
import { budget, drawingCheck, engineMolecule, messageOf, refused, split, stereoChange, whole, type Budget, type EditShape, type Refusal } from "./editEngine";
import { transRing, transRings } from "./editInput";
import { exchangedFor } from "./exchange";
import { READING_LIMIT_MS } from "./editShape";
import { add, at, cross, dot, fullAtomPlaces, hydrogenLength, newBondLength, norm, raisedHydrogenPlaces, rotated, sub, unit, type Vec3 } from "./geometry";
import { crosses, crowding, editTimer, flatFree, segmentDistance, settleAndKeep, usableShape } from "./growCarbon";
import { noCenterRows } from "./ledger";
import { newPartIds, withNewPartIds } from "./newPartIds";
import { pieceCrowding, piecesOf, translatedPiece } from "./pieces";
import { shownSide, type SideSign } from "./setBondOrderShape";
import { lonePairDirection, zincChange, zincPlace } from "./zincEdit";

interface JoinDrawing { molecule: MoleculeObject; declared: DeclaredChange }

/** A double bond that can be E or Z only since the join, and the side the model shows of it: the flat place must draw that one. */
export interface SideWant { c: number; d: number; left: readonly number[]; right: readonly number[]; side: SideSign }

const TURNS = 72;
/** A new bond this near to 180 degrees from the only other bond of a bent atom reads as a longer bond: never chosen. */
const STRAIGHT = 10 * Math.PI / 180;
/** Milliseconds the flat place may look: then the best place found so far is taken. */
const FLAT_MS = 30;
/** Far enough that a piece moved there is in no other's way, for a zinc's open place or a donor's lone pair. */
const FAR: Vec3 = [1e4, 0, 0];

type Point = { x: number; y: number };

/**
 * The fixed piece's atoms and bonds in cells a bond long, so that each place of the held piece asks only what is near it.
 * `touch`: an atom within half a bond of another, or a third of one of a bond, or two bonds crossed; `crowd`: as `crowding`
 * counts it, for the whole held piece.
 */
function contactGrid(points: readonly Point[], bonds: readonly [number, number][], length: number) {
  const pad = 2 * length;
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const [x0, y0] = [Math.min(...xs) - pad, Math.min(...ys) - pad];
  const [nx, ny] = [Math.ceil((Math.max(...xs) + pad - x0) / length) + 1, Math.ceil((Math.max(...ys) + pad - y0) / length) + 1];
  const atomCells: number[][] = Array.from({ length: nx * ny }, () => []);
  const bondCells: number[][] = Array.from({ length: nx * ny }, () => []);
  const cell = (x: number, y: number) => [Math.floor((x - x0) / length), Math.floor((y - y0) / length)] as const;
  points.forEach((p, i) => { const [cx, cy] = cell(p.x, p.y); atomCells[cy * nx + cx]!.push(i); });
  bonds.forEach(([u, v], k) => {
    const [p, q] = [points[u]!, points[v]!];
    const [ax, ay] = cell(Math.min(p.x, q.x), Math.min(p.y, q.y)), [bx, by] = cell(Math.max(p.x, q.x), Math.max(p.y, q.y));
    for (let cy = ay; cy <= by; cy++) for (let cx = ax; cx <= bx; cx++) bondCells[cy * nx + cx]!.push(k);
  });
  const seen = new Int32Array(bonds.length);
  let stamp = 0;
  /** Each bond near (x, y), once. */
  const near = (x: number, y: number, visit: (k: number) => void, atoms?: (i: number) => void) => {
    stamp += 1;
    const [cx, cy] = cell(x, y);
    for (let j = Math.max(0, cy - 1); j <= Math.min(ny - 1, cy + 1); j++) for (let i = Math.max(0, cx - 1); i <= Math.min(nx - 1, cx + 1); i++) {
      if (atoms) for (const a of atomCells[j * nx + i]!) atoms(a);
      for (const k of bondCells[j * nx + i]!) if (seen[k] !== stamp) { seen[k] = stamp; visit(k); }
    }
  };
  return (held: readonly Point[], heldBonds: readonly [number, number][]): { touch: boolean; crowd: number } => {
    let touch = false, crowd = 0;
    for (const p of held) {
      near(p.x, p.y, k => {
        const s = segmentDistance(p, points[bonds[k]![0]]!, points[bonds[k]![1]]!);
        crowd += Math.max(0, length - 2 * s);
        if (s < length / 3) touch = true;
      }, i => {
        const d = Math.hypot(points[i]!.x - p.x, points[i]!.y - p.y);
        crowd += Math.max(0, length - d);
        if (d < length / 2) touch = true;
      });
    }
    for (const [u, v] of heldBonds) {
      const [p, q] = [held[u]!, held[v]!];
      near((p.x + q.x) / 2, (p.y + q.y) / 2, k => {
        if (!crosses(p, q, points[bonds[k]![0]]!, points[bonds[k]![1]]!)) return;
        crowd += length / 2;
        touch = true;
      }, i => {
        const s = segmentDistance(points[i]!, p, q);
        crowd += Math.max(0, length - 2 * s);
        if (s < length / 3) touch = true;
      });
    }
    return { touch, crowd };
  };
}

/**
 * The held flat piece turned and slid rigidly, never mirrored, then bonded by the drawing's own function (a dative arrow
 * from `donor` by its Dative tool). The whole held piece is judged against the whole other one: nothing on anything where
 * that is possible, then on the page, then the angles at the two ends (the drawing's own growth angle at an atom with one
 * bond, the middle of the widest opening at an atom with more), then the least crowded; never refused for room. Those angles
 * are tried exactly, the 72 turns are the fallback, and no place runs straight on from the one bond of a bent atom.
 * `sides`: each new double bond's side the model shows, which the place must draw.
 */
export function flatJoin(molecule: MoleculeObject, a: number, b: number, heldIds: ReadonlySet<string>,
  options: { dative?: { donor: string; metal: string }; page?: { width: number; height: number }; sides?: readonly SideWant[]; reserved?: ReservedPartIds;
    /** The ends that give no hydrogen (`DeclaredChange.dropped.full`), for the flat drawing's own guard. */
    fullEnds?: readonly string[];
    /** The ends whose hydrogens the drawing's valence rules raise (`DeclaredChange.dropped.raised`), for the same guard. */
    raisedEnds?: readonly { id: string; hydrogens: number }[] }): JoinDrawing | Refusal {
  const fromAtomId = molecule.atoms[a]!.id, toAtomId = molecule.atoms[b]!.id;
  const index = new Map(molecule.atoms.map((atom, i) => [atom.id, i]));
  const held = molecule.atoms.flatMap((atom, i) => heldIds.has(atom.id) ? [i] : []);
  const other = molecule.atoms.flatMap((atom, i) => heldIds.has(atom.id) ? [] : [i]);
  const local = new Map([...held, ...other].map(i => [i, heldIds.has(molecule.atoms[i]!.id) ? held.indexOf(i) : other.indexOf(i)]));
  const ends = molecule.bonds.map(bond => [index.get(bond.fromAtomId)!, index.get(bond.toAtomId)!] as [number, number]);
  if (ends.some(([u, v]) => heldIds.has(molecule.atoms[u]!.id) !== heldIds.has(molecule.atoms[v]!.id))) return refused("the held atoms are bonded to the others");
  const bondsOf = (atoms: readonly number[]) => ends.filter(([u]) => atoms.includes(u)).map(([u, v]) => [local.get(u)!, local.get(v)!] as [number, number]);
  const [heldBonds, otherBonds] = [bondsOf(held), bondsOf(other)];
  const from = molecule.atoms[a]!, to = molecule.atoms[b]!;
  const length = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx;
  const piece = (atoms: readonly number[]): MoleculeObject => {
    const ids = new Set(atoms.map(i => molecule.atoms[i]!.id));
    return { ...molecule, atoms: atoms.map(i => molecule.atoms[i]!), bonds: molecule.bonds.filter(bond => ids.has(bond.fromAtomId) && ids.has(bond.toAtomId)) };
  };
  const [heldPiece, otherPiece] = [piece(held), piece(other)];
  const apart = (x: number, y: number) => Math.abs(Math.atan2(Math.sin(x - y), Math.cos(x - y)));
  /** How a new bond leaves `source`: the directions wanted, how far a direction is from them, and whether it runs straight on. */
  const outlook = (drawing: MoleculeObject, source: Point & { id: string }) => {
    const rays = drawing.bonds.flatMap(bond => {
      if (bond.fromAtomId !== source.id && bond.toAtomId !== source.id) return [];
      const next = drawing.atoms.find(atom => atom.id === (bond.fromAtomId === source.id ? bond.toAtomId : bond.fromAtomId))!;
      return [Math.atan2(next.y - source.y, next.x - source.x)];
    });
    // One bond: the angle the drawing itself grows a bond at, on both sides of it. More: the middle of each widest opening.
    const grown = rays.length === 1 ? bondGrowthAngleDegrees(source.id, drawing.bonds) * Math.PI / 180 : 0;
    const sorted = [...rays].sort((p, q) => p - q);
    const openings = sorted.map((ray, i) => ({ ray, width: (sorted[(i + 1) % sorted.length]! - ray + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI }));
    const widest = Math.max(0, ...openings.map(opening => opening.width));
    const wanted = rays.length === 1 ? [rays[0]! + grown, ...grown < Math.PI - 1e-9 ? [rays[0]! - grown] : []]
      : openings.filter(opening => opening.width > widest - 1e-9).map(opening => opening.ray + opening.width / 2);
    const miss = (direction: number) => rays.length === 0 ? 0 : rays.length === 1 ? Math.abs(apart(direction, rays[0]!) - grown)
      : widest / 2 - Math.min(...rays.map(ray => apart(direction, ray)));
    const straight = (direction: number) => rays.length === 1 && grown < Math.PI - 1e-9 && apart(direction, rays[0]!) > Math.PI - STRAIGHT;
    return { wanted, miss, straight };
  };
  // The fixed atom's new bond leaves at angle `phi` from it; the held atom's, toward the fixed one, at `beta` in the held
  // piece's own frame, so that the piece turns by phi + 180 - beta. The wanted angles come first, then the 72 turns.
  const grid = Array.from({ length: TURNS }, (_, k) => 2 * Math.PI * k / TURNS);
  const [fixedOutlook, heldOutlook] = [outlook(otherPiece, to), outlook(heldPiece, from)];
  const fixedEnd = [...fixedOutlook.wanted, ...grid].map(phi => {
    const point = { x: to.x + Math.cos(phi) * length, y: to.y + Math.sin(phi) * length };
    return { phi, free: flatFree(otherPiece, to, point, length), crowd: crowding(otherPiece, to, point, length), miss: fixedOutlook.miss(phi), straight: fixedOutlook.straight(phi) };
  });
  const heldEnd = [...heldOutlook.wanted, ...grid].map(beta => {
    const point = { x: from.x + Math.cos(beta) * length, y: from.y + Math.sin(beta) * length };
    return { beta, free: flatFree(heldPiece, from, point, length), crowd: crowding(heldPiece, from, point, length), miss: heldOutlook.miss(beta), straight: heldOutlook.straight(beta) };
  });
  const contact = contactGrid(other.map(i => molecule.atoms[i]!), otherBonds, length);
  const relative = held.map(i => ({ x: molecule.atoms[i]!.x - from.x, y: molecule.atoms[i]!.y - from.y }));
  const otherBox = other.map(i => molecule.atoms[i]!).reduce((box, p) => ({
    left: Math.min(box.left, p.x), top: Math.min(box.top, p.y), right: Math.max(box.right, p.x), bottom: Math.max(box.bottom, p.y)
  }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
  const margin = length / 2;
  const sideCoords = new Float64Array(3 * molecule.atoms.length);
  // The best ends first, so that the clock leaves the best found so far, and a free place on the page ends the search early.
  const order = fixedEnd.flatMap(f => heldEnd.flatMap(h => f.straight || h.straight ? [] : [{
    phi: f.phi, beta: h.beta, miss: Math.max(f.miss, h.miss), free: f.free && h.free, crowd: f.crowd + h.crowd
  }])).sort((p, q) => p.miss - q.miss || p.crowd - q.crowd);
  const deadline = performance.now() + FLAT_MS;
  type Best = { phi: number; beta: number; free: boolean; onPage: boolean; miss: number; crowd: number };
  let best: Best | undefined;
  const better = (c: Best, d: Best) => c.free !== d.free ? c.free : c.onPage !== d.onPage ? c.onPage
    : c.free ? c.miss < d.miss - 1e-9 || (c.miss <= d.miss + 1e-9 && c.crowd < d.crowd - 1e-9) : c.crowd < d.crowd - 1e-9 || (c.crowd <= d.crowd + 1e-9 && c.miss < d.miss - 1e-9);
  const placeAt = (phi: number, beta: number) => {
    const theta = phi + Math.PI - beta;
    return { c: Math.cos(theta), s: Math.sin(theta), start: { x: to.x + Math.cos(phi) * length, y: to.y + Math.sin(phi) * length } };
  };
  for (const [tried, { phi, beta, miss, free: endsFree, crowd: endsCrowd }] of order.entries()) {
    // Nothing after a free place on the page can be better than it but by angles as true.
    if (best?.free && best.onPage && miss > best.miss + 1e-9) break;
    if (best && tried % 64 === 0 && performance.now() > deadline) break;
    const { c, s, start } = placeAt(phi, beta);
    const points = relative.map(p => ({ x: start.x + c * p.x - s * p.y, y: start.y + s * p.x + c * p.y }));
    if (options.sides?.length) {
      const put = (i: number) => {
        const p = heldIds.has(molecule.atoms[i]!.id) ? points[local.get(i)!]! : molecule.atoms[i]!;
        sideCoords.set([p.x, p.y, 0], 3 * i);
      };
      if (options.sides.some(want => {
        [want.c, want.d, ...want.left, ...want.right].forEach(put);
        return shownSide(sideCoords, want.c, want.d, want.left, want.right) !== want.side;
      })) continue;
    }
    const near = contact(points, heldBonds);
    let onPage = true;
    if (options.page) {
      const [xs, ys] = [points.map(p => p.x), points.map(p => p.y)];
      onPage = Math.min(otherBox.left, ...xs) >= margin && Math.min(otherBox.top, ...ys) >= margin &&
        Math.max(otherBox.right, ...xs) <= options.page.width - margin && Math.max(otherBox.bottom, ...ys) <= options.page.height - margin;
    }
    const candidate = { phi, beta, free: endsFree && !near.touch, onPage, miss, crowd: endsCrowd + near.crowd };
    if (!best || better(candidate, best)) best = candidate;
  }
  if (!best) return refused(NEW_SIDE_UNSEEN);
  const { c, s, start } = placeAt(best.phi, best.beta);
  const drawing = { ...molecule, atoms: molecule.atoms.map((atom, i) => {
    if (!heldIds.has(atom.id)) return atom;
    const p = relative[local.get(i)!]!;
    return { ...atom, x: start.x + c * p.x - s * p.y, y: start.y + s * p.x + c * p.y };
  }) };
  const document = createPhase4Document();
  const target = { kind: "atom", atomId: fromAtomId, distanceToPointer: 0, objectId: molecule.id } as NativeMoleculeDeleteTarget;
  const done = nativeSingleBondHotkeyAtAtomTarget({ ...document, pages: [{ ...document.pages[0]!, objects: [drawing] }] }, target,
    { newAtomPoint: { x: to.x, y: to.y }, targetAtomId: toAtomId, direction: { x: (to.x - start.x) / length, y: (to.y - start.y) / length } });
  const made = done.document.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject | undefined;
  if (done.refusal || !made) return refused(`the flat drawing refused the bond${done.refusal ? ` (${done.refusal})` : ""}`);
  const bonded = withNewPartIds(molecule, made, options.reserved);
  const newBond = bonded.bonds.find(bond => !molecule.bonds.some(old => old.id === bond.id));
  const joined = options.dative && newBond ? drawnDative(bonded, newBond.id, options.dative.donor) : bonded;
  if (!joined) return refused("the flat drawing refused the dative bond");
  const movedPiece = { atoms: held.map(i => molecule.atoms[i]!.id) };
  const declared: DeclaredChange = options.dative
    ? { addedCarbons: [], addedBonds: [[options.dative.donor, options.dative.metal]], addedDative: true, movedPiece }
    : { addedCarbons: [], addedBonds: [[fromAtomId, toAtomId]], movedPiece,
      ...(options.fullEnds?.length || options.raisedEnds?.length ? { dropped: {
        ...(options.fullEnds?.length ? { full: options.fullEnds } : {}), ...(options.raisedEnds?.length ? { raised: options.raisedEnds } : {}) } } : {}) };
  const problem = checkedEdit(molecule, joined, declared);
  return problem ? refused(problem) : { molecule: joined, declared };
}

/**
 * Joining is not ring closing: one rigid start at the least crowded twist, the held end at the fixed one's open place (the
 * hydrogen that gives way, where a full end takes the bond, a zinc's freest place, a donor's lone pair) at the bond's usual
 * length, then the growth rule keeps a sound-enough shape. `time`: the caller's, for its gate; the settle here has a clock
 * of its own.
 */
export async function joinPieces(input: CloseRingInput, a: number, b: number, time: Budget): Promise<CloseRingResult> {
  const first = await joinOnce(input, a, b, time, true);
  if (first.status !== "refused" || !first.exchanged) return first;
  // The model's side at a double bond the join makes E/Z, where two equal groups are drawn the other way round: once more from
  // the drawing with the two exchanged in their flat places, every check again.
  const second = await joinOnce({ ...input, molecule: first.exchanged }, a, b, time, false);
  if (second.status === "joined") return { ...second, from: first.exchanged };
  // Neither drawing can show the model's side: the bond is made all the same, that side drawn as open.
  return await joinOnce(input, a, b, time, false);
}

type Joining = Exclude<CloseRingResult, Refusal> | Refusal & { exchanged?: MoleculeObject };

/** The freest of `places` at `end`: the one whose point a bond away has the most room to the nearest other atom. */
function freestPlace(full: Float64Array, end: number, places: readonly Vec3[]): Vec3 {
  const room = (place: Vec3) => {
    const point = add(at(full, end), place, 1.5);
    let least = Infinity;
    for (let i = 0; i < full.length / 3; i++) if (i !== end) least = Math.min(least, norm(sub(at(full, i), point)));
    return least;
  };
  return places.reduce((best, place) => room(place) > room(best) + 1e-9 ? place : best);
}

async function joinOnce(input: CloseRingInput, a: number, b: number, _time: Budget, mayExchange: boolean): Promise<Joining> {
  const { molecule, shape, tools } = input;
  const n = molecule.atoms.length;
  const full = whole(shape);
  const dative = input.dative === true;
  const metal = (i: number) => isMetalSymbol(molecule.atoms[i]!.element);
  // The atoms that give a hydrogen, in the order `givingHydrogens` names theirs: never a metal, and neither for a dative bond.
  const giving = dative ? [] : [a, b].filter(i => !metal(i));
  const ends = givingEnds(shape, giving, input.hydrogens);
  if (typeof ends === "string") return refused(ends);
  const given = [...ends.lost.values()];
  const ids = molecule.atoms.map(atom => atom.id);
  const heldIds = new Set(input.moving ?? piecesOf(molecule).find(piece => piece.has(ids[a]!))!);
  if (!heldIds.has(ids[a]!) || heldIds.has(ids[b]!)) return refused("the held atom does not come over, or the one it was dropped on does");
  // A repeat-unit bracket stays where it is: a piece it holds is not moved in the flat drawing.
  const stays = input.bracketed?.(heldIds) === true;
  const zinc = metal(a) ? a : metal(b) ? b : undefined;
  const donor = zinc === a ? b : a;
  const reads = budget(READING_LIMIT_MS, input.signal);
  const read = (drawing: MoleculeObject, opening?: EditShape) => drawingCheck(tools, drawing, reads, opening);
  let settleTime: Budget | undefined;
  try {
    const original = await read(molecule, shape);
    const before = engineMolecule(molecule, shape.hydrogenParents);
    const lost = new Map([...ends.lost].map(([end, h]) => [end, n + h]));
    const gone = new Set(lost.values());
    const keptHydrogens = shape.hydrogenParents.flatMap((_, h) => gone.has(n + h) ? [] : [h]);
    // The graph after the bond, for the start: where the flat drawing puts the atoms is no part of it.
    const [bondId] = newPartIds(molecule, "bond", 1, input.reserved);
    const sketch = { ...molecule, bonds: [...molecule.bonds, { id: bondId!, fromAtomId: ids[dative ? donor : a]!, toAtomId: ids[dative ? zinc! : b]!, order: "single" as const,
      ...(dative ? { display: { bondStyle: "dashed" as const, dativeArrow: true as const } } : {}) }] };
    // The hydrogens the flat drawing's valence rules add at an end (a sulfur's third bond): the model gets them too. Counted from what the flat
    // drawing makes of the bond (`flatBond`), which clears a stated hydrogen count at each end, as the trial bond does not.
    const counted = zinc !== undefined || dative ? undefined : flatBond(molecule, a, b, input.reserved);
    const raised = !counted ? [] : raisedEnds(molecule, "status" in counted ? sketch : counted, [a, b], new Set(ends.lost.keys()));
    const parents = [...keptHydrogens.map(h => shape.hydrogenParents[h]!), ...raised.flatMap(({ index, extra }) => Array<number>(extra).fill(index))];
    const sketched = engineMolecule(sketch, parents);
    const other = (end: number) => end === a ? b : a;
    const withoutPair = (s: Float64Array) => Float64Array.from([...s.slice(0, 3 * n), ...keptHydrogens.flatMap(h => at(s, n + h)),
      ...raised.flatMap(({ index, extra }) => raisedHydrogenPlaces(s, index, before.graph.neighbors[index]!.filter(i => !gone.has(i)), at(s, other(index)), extra,
        hydrogenLength(before.graph.elements[index]!)).flat())]);
    // A settled shape in the old structure's atoms: each hydrogen that gave way stands toward the other end.
    const asBefore = (s: Float64Array) => {
      const out = full.slice();
      out.set(s.slice(0, 3 * n));
      keptHydrogens.forEach((h, k) => out.set(at(s, n + k), 3 * (n + h)));
      for (const [end, h] of lost) out.set(add(at(s, end), unit(sub(at(s, other(end)), at(s, end))), 1.09), 3 * h);
      return out;
    };

    // The held piece, hydrogens with their atoms, comes over rigidly.
    const moving = before.graph.elements.flatMap((_, i) => heldIds.has(ids[i < n ? i : shape.hydrogenParents[i - n]!]!) ? [i] : []);
    const staying = before.graph.elements.flatMap((_, i) => moving.includes(i) ? [] : [i]);
    const length = newBondLength(before.graph.elements[a]!, before.graph.elements[b]!);
    // Each end's way out, with the other piece out of its way: where its hydrogen was, or where a full end takes the bond.
    const outOf = (end: number, apart: Float64Array): Vec3 => {
      const h = lost.get(end);
      if (h !== undefined) return unit(sub(at(full, h), at(full, end)));
      const near = before.graph.neighbors[end]!;
      if (MODELED_METALS.includes(before.graph.elements[end]!)) return zincPlace(apart, end, near);
      return ends.full.includes(end) ? freestPlace(apart, end, fullAtomPlaces(apart, end, near)) : lonePairDirection(apart, end, near);
    };
    const fixedOut = outOf(b, translatedPiece(full, moving, FAR));
    const heldOut = outOf(a, translatedPiece(full, staying, FAR));
    const heldGoal: Vec3 = [-fixedOut[0], -fixedOut[1], -fixedOut[2]];
    const across = cross(heldOut, heldGoal);
    const fallback = cross(heldOut, Math.abs(heldOut[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
    let start = rotated(full, moving, at(full, a), norm(across) > 1e-9 ? across : fallback, Math.atan2(norm(across), dot(heldOut, heldGoal)));
    start = translatedPiece(start, moving, sub(add(at(full, b), fixedOut, length), at(start, a)));
    // The raised ends' new hydrogens come after the kept ones, with their atom.
    const firstRaised = n + keptHydrogens.length;
    const settledMoving = [...moving.flatMap(i => i < n ? [i] : gone.has(i) ? [] : [n + keptHydrogens.indexOf(i - n)]),
      ...raised.flatMap(({ index, extra }, k) => heldIds.has(ids[index]!) ? Array.from({ length: extra }, (_, j) => firstRaised + raised.slice(0, k).reduce((sum, r) => sum + r.extra, 0) + j) : [])];
    // Room is no reason: a start with an atom as near the zinc as a partner, or a bond through a ring, is only tried last.
    // A ring the two pieces hold trans already is no fault of a start.
    const transBefore = transRings(before.graph, full);
    const threaded = (coords: Float64Array) => (transRing(sketched.graph, coords, transBefore) ?? zincChange(sketched.graph, coords, full, n, before.graph)) !== undefined;
    let best = start, least = Infinity;
    for (let k = 0; k < 12; k++) {
      const candidate = rotated(start, moving, at(start, a), sub(at(start, b), at(start, a)), 2 * Math.PI * k / 12);
      const coords = withoutPair(candidate);
      const cost = pieceCrowding(sketched.graph, coords, settledMoving) + (threaded(coords) ? 1e6 : 0);
      if (cost < least - 1e-9) [best, least] = [candidate, cost];
    }
    const plain = withoutPair(best);

    const fullIds = ends.full.map(i => ids[i]!);
    const raisedDecl = raised.map(({ id, hydrogens }) => ({ id, hydrogens }));
    const dativeEnds = dative ? { donor: ids[donor]!, metal: ids[zinc!]! } : undefined;
    const options = { ...(dativeEnds ? { dative: dativeEnds } : {}), ...(input.page ? { page: input.page } : {}), ...(input.reserved ? { reserved: input.reserved } : {}),
      ...(raisedDecl.length ? { raisedEnds: raisedDecl } : {}) };
    const inPlace = (): JoinDrawing | Refusal => {
      const bonded = flatBond(molecule, a, b, input.reserved, dativeEnds);
      if ("status" in bonded) return bonded;
      return { molecule: bonded, declared: dativeEnds ? { addedCarbons: [], addedBonds: [[dativeEnds.donor, dativeEnds.metal]], addedDative: true }
        : { addedCarbons: [], addedBonds: [[ids[a]!, ids[b]!]] } };
    };
    // The flat drawing's own guard knows nothing of the ends that give no hydrogen: told here.
    const withFull = (drawing: JoinDrawing | Refusal): JoinDrawing | Refusal => "status" in drawing || !(fullIds.length || raisedDecl.length) ? drawing
      : { ...drawing, declared: { ...drawing.declared, dropped: { ...(fullIds.length ? { full: fullIds } : {}), ...(raisedDecl.length ? { raised: raisedDecl } : {}) } } };
    let made = withFull(stays ? inPlace() : flatJoin(molecule, a, b, heldIds, { ...options, fullEnds: fullIds }));
    if ("status" in made) return made;
    let reading = await read(made.molecule);
    const could = original.possibleDoubles?.() ?? original.doubles;
    // A double bond that can be E or Z only now is drawn as the model shows it: the held piece is placed so.
    const wants = (drawing: MoleculeObject, can: ReadonlySet<string>): SideWant[] => drawing.bonds.flatMap(bond => {
      if (!can.has(bond.id) || could.has(bond.id) || bond.stereo) return [];
      const [c, d] = [ids.indexOf(bond.fromAtomId), ids.indexOf(bond.toAtomId)];
      const { left, right } = neighborsOf(sketched.graph, n, c, d);
      const side = shownSide(plain, c, d, left, right);
      return side ? [{ c, d, left, right, side }] : [];
    });
    const can = reading.possibleDoubles?.() ?? reading.doubles;
    const sides = stays ? [] : wants(made.molecule, can);
    const flat = flatShape(made.molecule);
    if (sides.some(want => shownSide(flat, want.c, want.d, want.left, want.right) !== want.side)) {
      // What the model shows names the double bond, for two equal groups at its end that the drawing may show the other way round.
      const mismatch = reading.check(plain.slice(0, 3 * n));
      const sided = withFull(flatJoin(molecule, a, b, heldIds, { ...options, sides, fullEnds: fullIds }));
      if ("status" in sided) {
        const exchanged = mayExchange && mismatch
          ? [ids[a]!, ids[b]!].flatMap(id => exchangedFor(molecule, id, mismatch, { could, can }, input.referred) ?? [])[0] : undefined;
        if (exchanged) return { ...sided, exchanged };
        // No place shows the model's side: the place stays, and that side is drawn as open (`dropDrawing`).
      } else {
        made = sided;
        reading = await read(made.molecule);
      }
    }
    // Sides and marks: what the drawing can't show is drawn open, and a mark that says other than the start goes or turns over.
    const drawing = await dropDrawing(original, made.molecule, plain, sketched.graph, [a, b], drawn => read(drawn));
    if ("status" in drawing) return drawing;
    let [final, marks] = [drawing.molecule, { gone: [] as string[], turned: [] as string[] }];
    reading = drawing.free;
    if (drawing.candidates.length) {
      const marked = await dropMarks(final, drawing.candidates, plain.slice(0, 3 * n), drawn => read(drawn));
      if (marked.problem) return refused(`the model doesn't match the new drawing: ${marked.problem}`);
      [final, reading, marks] = [marked.molecule, marked.reading, { gone: marked.gone, turned: marked.turned }];
    }
    const dropped = Object.fromEntries(Object.entries({ full: fullIds, raised: raisedDecl, marksGone: marks.gone, marksTurned: marks.turned, opened: drawing.opened })
      .filter(([, list]) => list.length));
    const declared: DeclaredChange = { ...made.declared, ...(Object.keys(dropped).length ? { dropped } : {}) };
    const fault = checkedEdit(molecule, final, declared);
    if (fault) return refused(fault);
    const after = engineMolecule(final, parents);
    // The gate is chemistry alone: the drawing's stereo and every side kept. Room and strain only choose the shape kept.
    const noCenters = noCenterRows(final, after.graph, reading.centers, before.graph.elements);
    const chemistry = (coords: Float64Array) => reading.check(coords.slice(0, 3 * n)) ?? stereoChange(before, full, asBefore(coords), noCenters);
    const problem = chemistry(plain);
    if (problem) return refused(problem);
    // The bond is taken: the settle's clock only shortens it.
    const aroundZinc = (coords: Float64Array) => zincChange(after.graph, coords, full, n, before.graph);
    settleTime = budget(input.timeLimitMs, input.signal);
    const kept = await settleAndKeep({
      tools, after, plain, time: settleTime, settle: true, timer: editTimer(), onStart: () => undefined, piece: a,
      right: coords => usableShape(after.graph, coords) && !(chemistry(coords) ?? transRing(after.graph, coords, transBefore) ?? aroundZinc(coords)), threaded
    });
    if (!kept) return refused(CANCELED);
    // As every edit: an atom as near the zinc as a partner is never stored, not even as the start kept when nothing settled.
    const changed = aroundZinc(kept.keep);
    if (changed) return refused(changed);
    // The engine that did not end well kept a start or a frame it gave on the way; a bond through a ring or a tight shape stands strained.
    const shapeNote = !kept.clean ? "unsettled" as const : kept.note ? "strained" as const : undefined;
    const stated = statedEnded(original, reading, new Set(marks.gone.map(id => final.bonds.find(bond => bond.id === id)!.fromAtomId)), new Set(drawing.opened));
    const note = dropNote({ shape: shapeNote, overfull: newlyOverfull(molecule, final), opened: drawing.opened, marks: [...marks.gone, ...marks.turned],
      hydrogens: raised.map(({ id }) => id), ...stated });
    return {
      status: "joined", molecule: final, shape: split(kept.keep, n, parents), resting: kept.resting, declared, gone: given,
      settleOn: kept.clean && !kept.resting && piecesOf(final).length === 1, ...(note ? { note } : {})
    };
  } catch (error) {
    return refused(input.signal?.aborted ? CANCELED : messageOf(error));
  } finally {
    reads.end();
    settleTime?.end();
  }
}
