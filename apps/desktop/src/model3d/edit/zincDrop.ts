/**
 * Starts for a donor dropped on a zinc, or the zinc on a donor (`closeRing` with a metal at one end). The engine keeps the
 * arrangement its start has round the zinc, and a long bond to zinc makes its first step large, so a start must already
 * stand as the zinc will: the donor in one of the zinc's free places (`zincPlaces`), at the bond's starting length, its
 * lone pair toward the zinc, nothing on anything. Turning bonds does that where the ligand lets it; where it falls short,
 * the donor is pulled onto its place with the new bond, so that the ligand bends with it and the old partners give way.
 * Before any of that, the plan refuses a ring the drawing's double bond can't let close (`turnedOverRefusal`).
 */
import {
  add, at, bondsAway, dot, norm, orderOf, sideOf, sub, turnableBonds, turnSearch, unit, type EditGraph, type TurnableBond, type Vec3
} from "./geometry";
import { doubleBondRuns, runRow, sides } from "./ledger";
import { pieceCrowding } from "./pieces";
import { lonePairDirection, zincPlaces } from "./zincEdit";

export interface ZincDropInput {
  /** The molecule before the bond, and with it. */
  before: EditGraph;
  ringed: EditGraph;
  /** The shape before the bond, every engine atom of `before`. */
  full: Float64Array;
  donor: number;
  zinc: number;
  /** Where the new bond starts (`editBondLength`). */
  reach: number;
  /** The bonds that turn the donor about the zinc: those on the way from one to the other. */
  bonds: readonly TurnableBond[];
  /** Atoms that take no part in collisions: the hydrogen that gives way for an ordinary bond. */
  ignore: ReadonlySet<number>;
  /** When the turning ends, for every place together. */
  deadline: number;
}

/** A lone pair a right angle off the zinc counts as much as this many Angstrom off the place. */
const LONE_PAIR_WEIGHT = 1;
/** The bond's length counts more than its direction: the engine pulls hard on a long bond to zinc. */
const RADIAL_WEIGHT = 3;
/** Square Angstrom of contacts overlapped by what hangs beyond the donor, as Angstrom off the place. */
const CROWD_WEIGHT = 4;
/** Small turns, both ways, after the coarse ones. */
const FINE = [1, 2, 4, 7].flatMap(degrees => [degrees, -degrees]).map(degrees => (degrees * Math.PI) / 180);
/** Angstrom: a donor turned this near its place needs no pull. */
const ON_PLACE = 0.25;
/** The largest ring through a zinc that can't hold a double bond the trans way: its long bonds make it as a larger one. */
const CIS_RING = 5;

/**
 * For each free place round the zinc, the freest first: the place, and the shape whose turned bonds bring the donor
 * nearest to it with its lone pair toward the zinc. Plain geometry: the zinc and what holds it stay where they are, and
 * what hangs beyond the donor turns out of the way by its own bonds.
 */
export function aimedAtPlaces(input: ZincDropInput): { place: Vec3; shape: Float64Array }[] {
  const { before, ringed, full, donor, zinc, reach, ignore } = input;
  const places = zincPlaces(full, zinc, before.neighbors[zinc]!);
  // Each bond turns its side away from the zinc.
  const fromZinc = bondsAway(before, zinc);
  const turning = (bond: TurnableBond, atom: number): TurnableBond => bond.moving.includes(atom) ? bond
    : { axis: [bond.axis[1], bond.axis[0]], moving: sideOf(before, bond.axis[0], bond.axis[1]), angles: bond.angles };
  const next = before.neighbors[donor]!.find(i => fromZinc[i] === fromZinc[donor]! - 1)!;
  // Nothing hangs beyond a donor whose other side comes back to the zinc (a ring through both).
  const side = sideOf(before, donor, next);
  const beyond = new Set(side.includes(zinc) ? [donor] : side);
  // Beyond the donor only crowding counts: it is out of the collision test, or it could never turn clear.
  const far = [...beyond].filter(i => i !== donor && !(before.elements[i] === "H" && before.neighbors[i]!.includes(donor)));
  const outward = turnableBonds(before).filter(({ axis }) => axis.every(i => beyond.has(i)))
    .map(bond => turning(bond, fromZinc[bond.axis[0]]! > fromZinc[bond.axis[1]]! ? bond.axis[0] : bond.axis[1]));
  const bonds = [...input.bonds.map(bond => turning(bond, donor)), ...outward];
  const fine = bonds.map(bond => ({ ...bond, angles: FINE }));
  const skip = new Set([...ignore, ...far]);
  const own = before.neighbors[donor]!.filter(i => !ignore.has(i));
  return places.map((place, k) => {
    const cost = (shape: Float64Array) => {
      const ray = sub(at(shape, donor), at(shape, zinc));
      const off = Math.acos(Math.max(-1, Math.min(1, dot(unit(ray), place))));
      const pair = 1 - dot(lonePairDirection(shape, donor, own), unit([-ray[0], -ray[1], -ray[2]]));
      return RADIAL_WEIGHT * Math.abs(norm(ray) - reach) + reach * off + LONE_PAIR_WEIGHT * pair + CROWD_WEIGHT * pieceCrowding(ringed, shape, far);
    };
    const until = performance.now() + (input.deadline - performance.now()) / (places.length - k);
    const coarse = turnSearch(ringed, full, bonds, cost, skip, (performance.now() + until) / 2);
    return { place, shape: turnSearch(ringed, coarse, fine, cost, skip, until) };
  });
}

/**
 * The starts for the drop, one for each free place, the freest first: the turned shape where it brings the donor onto
 * its place, else the shape `pull` brings it there from (the turned one where the pull fails).
 */
export async function zincDropStarts(input: ZincDropInput, pull: (start: Float64Array, target: Vec3) => Promise<Float64Array>): Promise<Float64Array[]> {
  const starts: Float64Array[] = [];
  for (const { place, shape } of aimedAtPlaces(input)) {
    const target = add(at(input.full, input.zinc), place, input.reach);
    if (norm(sub(at(shape, input.donor), target)) <= ON_PLACE) starts.push(shape);
    else starts.push(await pull(shape, target).catch(() => shape));
  }
  return starts;
}

/**
 * Why the bond from `donor` to `zinc` can't be made without turning a double bond over, or undefined. Each shortest way
 * from one to the other makes a ring with the bond; a ring of five or fewer must have the ring neighbors of its double
 * bond on one side, so one the drawing holds the other way can't be made. The zinc comes where `toward` points from the
 * donor (its lone pair, or the hydrogen that gives way). Plain geometry of the model as it is.
 */
export function turnedOverRefusal(graph: EditGraph, full: Float64Array, zinc: number, donor: number, toward: Vec3): string | undefined {
  const away = bondsAway(graph, zinc);
  const size = away[donor]! + 1;
  if (size > CIS_RING) return undefined;
  const ways = (end: number): number[][] => end === zinc ? [[zinc]]
    : graph.neighbors[end]!.filter(i => away[i] === away[end]! - 1).flatMap(i => ways(i).map(rest => [end, ...rest]));
  for (const path of ways(donor)) {
    for (let k = 0; k + 2 < path.length; k++) {
      const [u, v] = [path[k]!, path[k + 1]!];
      if (orderOf(graph, u, v) !== "double") continue;
      const axis = unit(sub(at(full, v), at(full, u)));
      const across = (ray: Vec3) => unit(add(ray, axis, -dot(ray, axis)));
      const ringSide = (end: number, next: number | undefined) => across(next === undefined ? toward : sub(at(full, next), at(full, end)));
      if (dot(ringSide(u, k ? path[k - 1] : undefined), ringSide(v, path[k + 2])) > -0.5) continue;
      const run = doubleBondRuns(graph).find(each => each.length === 2 && each.includes(u) && each.includes(v));
      const row = run && runRow(graph, run);
      const side = row && sides(graph, full).get(row);
      if (side === "cis" || side === "trans") return `the ring of ${size} atoms would turn ${row} over`;
    }
  }
  return undefined;
}
