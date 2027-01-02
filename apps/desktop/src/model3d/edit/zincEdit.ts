/**
 * What an edit in 3D has to know of zinc: how long a bond to it is, where a new partner stands, which donors can give
 * a dative bond, and whether a shape still has the zinc it had. A molecule without zinc has no `zincs` in its graph, and
 * nothing here is asked further. Which complexes there are is `model3d/zinc.ts`'s to say, of the drawing after an edit
 * (`zincEditProblem`): no second rule here.
 */
import { isMetalSymbol, type MoleculeObject } from "@chemdraft/chem-core";
import { nativeAtomValenceForCharge, nativeBondOrderResolution, nativeElementFromAtomLabel } from "@chemdraft/layout-engine";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { hasZinc, MODELED_METALS, zincComplexIssue, zincDativeBonds } from "../zinc";
import { add, at, cross, dist, dot, editGraph, norm, sub, unit, type EditGraph, type Vec3 } from "./geometry";

/**
 * Angstrom: how long a bond to zinc may be, by the partner's element. A quarter of an Angstrom, as for every other
 * bond, around the lengths the engine aims at (O 1.96 to 2.16, N 2.00 to 2.20, Cl 2.25, S 2.29, I 2.55), and for O and N
 * down to the 1.83 of an engine without zinc's measured lengths, with a tenth to spare. A carbon, which a zinc holds at
 * any count, not only below four partners (plain UFF, about 1.95), as much on either side.
 */
const ZINC_BOND: Readonly<Record<string, readonly [number, number]>> = {
  O: [1.71, 2.41], N: [1.73, 2.45], Cl: [2.0, 2.5], S: [2.04, 2.54], I: [2.3, 2.8], C: [1.7, 2.3]
};
/** As near as an atom may come that zinc does not hold: to 2.45, and one bonded to a partner, or a hydrogen, to 2. */
const APART = 2.45;
const BESIDE = 2;
/** What a distance may shrink by that was there before the edit and is short already. */
const SLACK = 0.1;

/** The range of a bond to zinc between two elements, or undefined: no zinc, or a partner without one. */
export const zincBondRange = (a: string, b: string): readonly [number, number] | undefined =>
  a === "Zn" ? ZINC_BOND[b] : b === "Zn" ? ZINC_BOND[a] : undefined;

/** Where a new bond to zinc starts: the middle of its range; the engine settles it. */
export function zincBondLength(a: string, b: string): number | undefined {
  const range = zincBondRange(a, b);
  return range && (range[0] + range[1]) / 2;
}

/**
 * Whether the atom is the zinc or holds it. Only the page's hover words still ask this: the edits ask the zinc rules of
 * the drawing after them (`zincEditProblem`).
 */
export function zincAtomRefusal({ atoms, bonds }: MoleculeObject, atomId: string): string | undefined {
  const zincs = new Set(atoms.filter(atom => atom.element === "Zn").map(atom => atom.id));
  if (!zincs.size) return undefined;
  const index = atoms.findIndex(atom => atom.id === atomId);
  if (index < 0) return undefined;
  const name = `${atoms[index]!.element}${index + 1}`;
  if (zincs.has(atomId)) return `${name} is the zinc`;
  return bonds.some(({ order, fromAtomId: a, toAtomId: b }) => order !== "hydrogen" &&
    ((a === atomId && zincs.has(b)) || (b === atomId && zincs.has(a)))) ? `${name} holds the zinc` : undefined;
}

export const ZINC_CHANGED = "the atoms around the zinc would change";
export const ZINC_HYDROGEN = "an atom that holds the zinc would lose a hydrogen";

/** The handedness of four atoms, seen from the last: 1 or -1 for clear corners, near 0 when they lie in one plane. */
function hand(shape: ArrayLike<number>, [a, b, c, d]: readonly number[]): number {
  const [u, v, w] = [a!, b!, c!].map(i => unit(sub(at(shape, i), at(shape, d!))));
  return dot(cross(u!, v!), w!);
}
/** Below this a handedness can't be told, as in the ledger; of five or six partners only four that stand clearly count. */
const UNTOLD = 0.06;
const CLEAR = 0.3;

const fours = (list: readonly number[]) => list.flatMap((a, i) => list.slice(i + 1).flatMap((b, j) =>
  list.slice(i + j + 2).flatMap((c, k) => list.slice(i + j + k + 3).map(d => [a, b, c, d]))));

/**
 * Why `shape` (of `graph`, an edit's result) does not have the zinc the shape `before` (of `old`, the graph before the
 * edit) had, or undefined: a partner out of its range, another atom come as near as a partner, or four partners turned
 * over. What was out of range before the edit may stay so, and no more; a partner the edit brings (or a zinc it makes)
 * has its range alone, and a zinc whose partners changed has no handedness to keep. The first `drawnCount` atoms are
 * those of `before`. A donor's own four groups are in the ledger, as every atom's are. `unjudged`: atoms not asked about being
 * near a zinc (no partner of one): a piece an erase has not settled yet, whose new hydrogen stands where the bond went.
 */
export function zincChange(graph: EditGraph, shape: ArrayLike<number>, before: ArrayLike<number>, drawnCount: number, old: EditGraph,
  unjudged?: ReadonlySet<number>): string | undefined {
  for (const zinc of graph.zincs ?? []) {
    const partners = graph.neighbors[zinc]!;
    const oldZinc = zinc < drawnCount && old.elements[zinc] === "Zn";
    const kept = (i: number) => oldZinc && i < drawnCount && old.neighbors[zinc]!.includes(i);
    for (const partner of partners) {
      const [least, most] = zincBondRange("Zn", graph.elements[partner]!) ?? [0, 0];
      const now = dist(shape, zinc, partner);
      const was = kept(partner) ? dist(before, zinc, partner) : least;
      if (!(now >= Math.min(least, was) && now <= Math.max(most, was))) return ZINC_CHANGED;
    }
    for (const [i, element] of graph.elements.entries()) {
      if (i === zinc || partners.includes(i) || unjudged?.has(i)) continue;
      const beside = element === "H" || graph.neighbors[i]!.some(near => partners.includes(near));
      const least = beside ? BESIDE : Math.max(APART, zincBondRange("Zn", element)?.[1] ?? 0);
      const was = oldZinc && i < drawnCount ? dist(before, zinc, i) - SLACK : Infinity;
      if (!(dist(shape, zinc, i) >= Math.min(least, was))) return ZINC_CHANGED;
    }
    // Told by the same partners only: one more or one less makes another shape of them.
    if (!partners.every(kept) || partners.length !== old.neighbors[zinc]!.length) continue;
    const told = partners.length === 4 ? UNTOLD : CLEAR;
    for (const four of fours(partners)) {
      const was = hand(before, four);
      if (Math.abs(was) > told && !(hand(shape, four) * Math.sign(was) > UNTOLD)) return ZINC_CHANGED;
    }
  }
  return undefined;
}

/** How near another atom a turned hydrogen may stand, and how many of the freest directions are tried. */
const TURNED_ROOM = 1.5;
const TURNED_TRIES = 6;

/**
 * An edit that kept a shape whose new hydrogen (of the atoms from `first` on) stands nearer than `BESIDE` to a zinc, as an
 * erase's does where no settled frame came out right: that hydrogen turned about its own parent, at its own length, to the
 * freest direction that is beside no zinc and no atom, if one is there and `fits` (the edit's other checks: sides, rings)
 * accepts the shape; else it stays. Without that the next edit near it would be refused for the shape it is given.
 */
export function turnedFromZinc(graph: EditGraph, shape: Float64Array, first: number, fits: (shape: Float64Array) => boolean): Float64Array {
  let out = shape;
  const count = graph.elements.length;
  for (const zinc of graph.zincs ?? []) {
    for (let h = first; h < count; h++) {
      if (graph.elements[h] !== "H" || dist(out, zinc, h) >= BESIDE) continue;
      const parent = graph.neighbors[h]![0];
      if (parent === undefined || parent === zinc) continue;
      const length = dist(out, parent, h);
      const room = (p: Vec3) => Math.min(...Array.from({ length: count }, (_, j) => j === parent || j === h ? Infinity : norm(sub(at(out, j), p))));
      const tries = Array.from({ length: 128 }, (_, k): Vec3 => {
        const y = 1 - 2 * (k + 0.5) / 128, r = Math.sqrt(1 - y * y), turn = k * Math.PI * (3 - Math.sqrt(5));
        return add(at(out, parent), [r * Math.cos(turn), y, r * Math.sin(turn)], length);
      }).map(place => ({ place, room: room(place) }))
        .filter(({ place, room: free }) => free >= TURNED_ROOM && (graph.zincs ?? []).every(metal => norm(sub(at(out, metal), place)) >= BESIDE))
        .sort((p, q) => q.room - p.room).slice(0, TURNED_TRIES);
      for (const { place } of tries) {
        const trial = out.slice();
        trial.set(place, 3 * h);
        if (!fits(trial)) continue;
        out = trial;
        break;
      }
    }
  }
  return out;
}

/**
 * For a settle that goes on after an edit stored `kept`: why a frame of the drawn atoms, which is all such a settle's
 * checks are given, has not the zinc `kept` had, or undefined. No function where there is no zinc.
 */
export function zincKept(graph: EditGraph, kept: Float64Array, drawnCount: number): ((drawn: Float64Array) => string | undefined) | undefined {
  if (!graph.zincs) return undefined;
  const drawn = editGraph(graph.elements.slice(0, drawnCount), graph.bonds.filter(({ a, b }) => a < drawnCount && b < drawnCount));
  const before = kept.slice(0, 3 * drawnCount);
  return frame => zincChange(drawn, frame, before, drawnCount, drawn);
}

/**
 * Why the drawing `after`, an edit of `before`, can't be modeled for its zinc, or undefined: what the zinc rules refuse
 * (`zincComplexIssue`), or a donor that would give more dative bonds than it has lone pairs, which those rules don't ask.
 * A donor that had too many before keeps them. Nothing is asked of a drawing without zinc.
 */
export function zincEditProblem(before: MoleculeObject, after: MoleculeObject): string | undefined {
  if (!hasZinc(after)) return undefined;
  const issue = zincComplexIssue(after);
  if (issue) return issue;
  const was = overgiven(before);
  return overgiven(after).find(({ id }) => !was.some(each => each.id === id))?.reason;
}

/** The donors of dative bonds to zinc with more of them than lone pairs, each with the reason. */
function overgiven(molecule: MoleculeObject): { id: string; reason: string }[] {
  const given = dativeGiven(molecule);
  if (!given.size) return [];
  const pairs = lonePairsOf(molecule);
  return [...given].flatMap(([id, count]) => {
    const index = molecule.atoms.findIndex(atom => atom.id === id);
    const atom = molecule.atoms[index]!;
    if (drawnElement(atom.element) === "C") return [{ id, reason: NO_LONE_PAIR }];
    const left = pairs(index) ?? count;
    const name = `${atom.element}${index + 1}`;
    return count <= left ? [] : [{ id, reason: left ? `${name} has only ${left} lone pair${left === 1 ? "" : "s"} to give` : `${name} has no lone pair to give` }];
  });
}

/** The element a drawn label names, said once for this file. */
const drawnElement = (label: string) => nativeElementFromAtomLabel(label);

/** How many dative bonds to zinc each donor gives, by its id. */
const dativeGiven = (molecule: MoleculeObject): Map<string, number> => {
  const given = new Map<string, number>();
  for (const { donorAtomId } of zincDativeBonds(molecule)) given.set(donorAtomId, (given.get(donorAtomId) ?? 0) + 1);
  return given;
};

/** The lone pairs of the drawn atom at an index, by the octet (`lonePairs`), bonds, hydrogens and unpaired electrons used; undefined for an element with no octet. */
function lonePairsOf(molecule: MoleculeObject): (index: number) => number | undefined {
  const counts = drawnHydrogenCounts(molecule);
  const resolution = nativeBondOrderResolution(molecule.atoms, molecule.bonds);
  return index => {
    const atom = molecule.atoms[index]!;
    const element = drawnElement(atom.element);
    if (!element) return undefined;
    return lonePairs(element, atom.formalCharge, (resolution.bondOrderUsage.get(atom.id) ?? 0) + (counts[index] ?? 0) + (atom.markRadicals ?? 0));
  };
}

/**
 * From the drawing alone: whether the atom would hold a zinc, or one more, with a dative bond when the Bond tool joins the
 * two (a drop, not a click). It does when it is no metal and no carbon, the drawing gives it no hydrogen to give for an
 * ordinary bond, and a lone pair is left after the dative bonds it gives already. An atom with a hydrogen (an OH, an NH) makes
 * the ordinary bond and loses it. No charge is ever changed by either.
 */
export function holdsByDative(molecule: MoleculeObject, atomId: string): boolean {
  const index = molecule.atoms.findIndex(atom => atom.id === atomId);
  const atom = molecule.atoms[index];
  const element = atom && drawnElement(atom.element);
  if (!atom || !element || element === "C" || isMetalSymbol(atom.element) || drawnHydrogenCounts(molecule)[index]) return false;
  return (dativeGiven(molecule).get(atomId) ?? 0) < (lonePairsOf(molecule)(index) ?? 0);
}

/**
 * Whether a drop of `aId` on `bId` (or the reverse) makes a dative bond, for every place that decides it: by the Dative Bond
 * tool (`tool`) always, by any other when one end is the zinc and the other `holdsByDative`.
 */
export function dativeDrop(molecule: MoleculeObject, aId: string, bId: string, tool = false): boolean {
  if (tool) return true;
  const [a, b] = [aId, bId].map(id => molecule.atoms.find(atom => atom.id === id));
  if (!a || !b || MODELED_METALS.includes(a.element) === MODELED_METALS.includes(b.element)) return false;
  return holdsByDative(molecule, MODELED_METALS.includes(a.element) ? bId : aId);
}

export const NO_LONE_PAIR = "carbon has no lone pair to give";
/** What follows an atom's name where the Bond tool can't join it to a zinc: no hydrogen to give, and no lone pair (a carbon) or none left (`holdsByDative`). */
export const NO_GIVE_SAID = "has no hydrogen or lone pair to give to the zinc";
export const NO_PAIR_LEFT_SAID = "has no lone pair left for the zinc";

/**
 * The lone pairs of an atom of `element` with `charge` and `used` bonds (lines, hydrogens and unpaired electrons), by the
 * octet the app counts its valence with (`nativeAtomValenceForCharge`): its valence electrons are 8 less that valence.
 */
export function lonePairs(element: Parameters<typeof nativeAtomValenceForCharge>[0], charge: number, used: number): number {
  return Math.max(0, Math.floor((8 - nativeAtomValenceForCharge(element, charge) - used) / 2));
}

/**
 * The direction a new partner of the zinc stands in: the freest of the places a tetrahedron of what is there leaves, up to
 * four partners, then of those opposite each partner, a fifth and a sixth place. Freest: farthest from every other atom.
 */
export function zincPlace(full: Float64Array, zinc: number, partners: readonly number[]): Vec3 {
  const places = placesAround(full, zinc, partners);
  return places.reduce((best, place) => room(full, zinc, place) > room(full, zinc, best) + 1e-9 ? place : best);
}

/** Every place `zincPlace` chooses from, the freest first: a dropped donor may not reach the freest. */
export function zincPlaces(full: Float64Array, zinc: number, partners: readonly number[]): Vec3[] {
  const places = placesAround(full, zinc, partners).map(place => ({ place, room: room(full, zinc, place) }));
  return places.sort((p, q) => q.room - p.room).map(({ place }) => place);
}

/** How far the nearest other atom is from a point 2 Angstrom from the zinc along `direction`. */
function room(full: Float64Array, zinc: number, direction: Vec3): number {
  const point = add(at(full, zinc), direction, 2);
  let least = Infinity;
  for (let i = 0; i < full.length / 3; i++) if (i !== zinc) least = Math.min(least, norm(sub(at(full, i), point)));
  return least;
}

function placesAround(full: Float64Array, zinc: number, partners: readonly number[]): Vec3[] {
  const from = at(full, zinc);
  const rays = partners.map(i => unit(sub(at(full, i), from)));
  const out = unit(rays.reduce<Vec3>((sum, ray) => sub(sum, ray), [0, 0, 0]));
  const some = (axis: Vec3) => unit(cross(axis, Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  let places: Vec3[];
  if (!rays.length) places = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  else if (rays.length >= 4) places = rays.map(ray => [-ray[0], -ray[1], -ray[2]] as Vec3);
  else if (rays.length === 3) places = [norm(rays.reduce<Vec3>((sum, ray) => add(sum, ray), [0, 0, 0])) < 0.1 ? unit(cross(sub(rays[1]!, rays[0]!), sub(rays[2]!, rays[0]!))) : out];
  else if (rays.length === 2) {
    // The two other corners of a tetrahedron, above and below the plane of the two partners.
    const lead = norm(add(rays[0]!, rays[1]!)) < 0.1 ? some(rays[0]!) : out;
    const side = norm(cross(rays[0]!, rays[1]!)) < 0.1 ? some(lead) : unit(cross(rays[0]!, rays[1]!));
    const half = Math.acos(Math.sqrt(1 / 3));
    places = [1, -1].map(k => unit(add(add([0, 0, 0], lead, Math.cos(half)), side, k * Math.sin(half))));
  } else {
    // Three corners round the way out, 109.5 degrees from the one partner.
    const side = some(out), other = cross(out, side), spread = Math.acos(1 / 3);
    places = [0, 1, 2].map(k => unit(add(add(add([0, 0, 0], out, Math.cos(spread)), side, Math.sin(spread) * Math.cos((2 * Math.PI * k) / 3)),
      other, Math.sin(spread) * Math.sin((2 * Math.PI * k) / 3))));
  }
  return places;
}

/** The way a donor's lone pair points: away from all its bonds, hydrogens included; across two in line, or any way for none. */
export function lonePairDirection(full: Float64Array, donor: number, neighbors: readonly number[]): Vec3 {
  const from = at(full, donor);
  const rays = neighbors.map(i => unit(sub(at(full, i), from)));
  const out = rays.reduce<Vec3>((sum, ray) => sub(sum, ray), [0, 0, 0]);
  if (norm(out) >= 0.1) return unit(out);
  return rays.length ? unit(cross(rays[0]!, Math.abs(rays[0]![0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])) : [1, 0, 0];
}
