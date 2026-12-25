import type { MoleculeAtom, MoleculeBond, Point } from "@chemdraft/chem-core";
import { smallestRingAtomIdsByBondId } from "@chemdraft/layout-engine";
import type { CdxElement } from "./cdxBinary";
import { elementFromCdxmlAtom, isCdxmlConnectionPoint } from "./cdxmlNodeReading";
import { cssPxToCdxml, formatNumber, formatPoint } from "./coordinates";
import { sha256Hex, utf8Bytes } from "./sha256";

/**
 * Where the hidden atoms of a closed group are written. The page shows the group as one atom. Another program drops that atom, takes
 * the hidden atoms where the file puts them and joins the k-th bond of BondOrdering to the k-th connection point of ConnectionOrder,
 * so their places decide each hand (R/S or E/Z) it reads inside the label and beside it.
 * - An unchanged or only moved drawing: they keep their places around the label.
 * - A changed flat drawing: they are placed anew as one small stiff piece, each connecting atom on the line of its drawn bond. A hand
 *   stated at a connecting atom is kept only by giving them the turn, flip or even scale that everything around the group had.
 * - A drawing with depth: they get that common motion, or are only shifted with the label. What may read differently is reported.
 */

const TOLERANCE = 1e-3; // The longest difference that is rounding, in px or points.
const STILL = 0.002; // An atom this near its stored place, in px, has not moved. The stored place is rounded to 0.001.
const PIECE_SHARE = 1 / 4; // A new piece reaches this share of the way to the outside atom of its second connecting atom.
const SHORTEST_END = 0.5; // The shortest drawn bond, in points, whose direction can be used.
const READABLE_WEDGE = 0.05; // A hidden wedge shorter than this share of the document's bond length may not be read.
const MOST_LEAN = Math.PI / 180; // How far off its drawn bond a drawn center may see a connecting atom that has depth.
const SMALL_RING = 7; // A double bond in a ring of up to this many atoms has no E/Z.

// A turn with an even scale is one complex number.
const NO_TURN: Point = { x: 1, y: 0 };
const plus = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const times = (a: Point, b: Point): Point => ({ x: a.x * b.x - a.y * b.y, y: a.x * b.y + a.y * b.x });
const scaled = (a: Point, by: number): Point => ({ x: a.x * by, y: a.y * by });
const mirror = (a: Point): Point => ({ x: a.x, y: -a.y });
const length = (a: Point) => Math.hypot(a.x, a.y);
const unit = (a: Point) => scaled(a, 1 / length(a));
const sum = (points: Point[]) => points.reduce(plus, { x: 0, y: 0 });
const mirrorIf = (mirrored: boolean) => (a: Point) => mirrored ? mirror(a) : a;

/** An atom as seen from the group's atom, in px. Its depth is its own; a group has none, because no reader uses it. */
interface Place extends Point {
  z?: number;
  /** The bond that leads to it, and its element. */
  look: string;
  /** The connection point its bond meets, counted as ConnectionOrder counts them. */
  end?: number;
}

/** What import records about the drawing around a closed group. It names no ids, so it holds in every copy. */
export interface OpenedSurroundings {
  atoms: Place[];
  /** Where every atom of the molecule stood from the group's atom, in px: x and y of each, in atom order. */
  places: number[];
  /** The molecule's depths and bond styles, and everything else about its atoms and bonds. */
  look: string;
  molecule: string;
  /** Drawn atoms had a depth, or only hidden ones had. Unclear: an xyz stood at another place on the page than its p. */
  depth?: "drawn" | "hidden" | "unclear";
}

interface Neighbor { bond: MoleculeBond; atom: MoleculeAtom }

export type Drawing = ReturnType<typeof drawingOf>;

export interface ClosedGroup {
  atom: MoleculeAtom;
  /** The group's node as opened. */
  source: CdxElement;
  /** Missing in a document that an older version saved. */
  opened?: OpenedSurroundings;
  /** Whether it was flipped an odd number of times since. */
  mirrored: boolean;
  /** Whether one of its bonds was drawn since. */
  redrawn: boolean;
  /** The neighbor at each connection point now; undefined where that can't be told for every bond. */
  ends?: (Neighbor | undefined)[];
}

/** `turn` is the motion of everything around a group, with which it is carried; "shifted" means only with the label. */
export interface HiddenPlan extends ReturnType<typeof motionOf> { way: "kept" | "anew" | "shifted" | "carried"; deep: boolean; flat: ReadonlySet<string> }

function summaryOf(atoms: readonly MoleculeAtom[], bonds: readonly MoleculeBond[]): Pick<OpenedSurroundings, "look" | "molecule"> {
  const numbers = new Map(atoms.map((atom, index) => [atom.id, index]));
  const ends = (bond: MoleculeBond) => [numbers.get(bond.fromAtomId), numbers.get(bond.toAtomId)];
  const styles = bonds.map(bond => [...ends(bond), bond.stereo, bond.display?.bondStyle].join(" ")).sort();
  const orders = bonds.map(bond => [...ends(bond).sort(), bond.order].join(" ")).sort();
  const kinds = atoms.map(atom => [atom.element, atom.isotope, atom.formalCharge, atom.markRadicals ?? 0, atom.hydrogenCount, atom.labelLiteral === true]);
  const digest = (value: unknown) => sha256Hex(utf8Bytes(JSON.stringify(value)));
  return { look: digest([styles, atoms.map(({ z }) => z)]), molecule: digest([orders, kinds]) };
}

export const placesFrom = (group: MoleculeAtom, atoms: readonly MoleculeAtom[]): number[] =>
  atoms.flatMap(atom => [atom.x - group.x, atom.y - group.y].map(value => Math.round(value * 1000) / 1000 || 0));
const allStandStill = (group: MoleculeAtom, atoms: readonly MoleculeAtom[], places: number[]) => places.length === 2 * atoms.length &&
  atoms.every((atom, index) => length(minus(minus(atom, group), { x: places[2 * index]!, y: places[2 * index + 1]! })) < STILL);

export function drawingOf(atoms: readonly MoleculeAtom[], bonds: readonly MoleculeBond[], groups: ReadonlySet<string>) {
  const byId = new Map(atoms.map(atom => [atom.id, { atom, neighbors: [] as Neighbor[] }]));
  for (const bond of bonds) {
    const from = byId.get(bond.fromAtomId);
    const to = byId.get(bond.toAtomId);
    if (!from || !to) continue;
    from.neighbors.push({ bond, atom: to.atom });
    to.neighbors.push({ bond, atom: from.atom });
  }
  let summary: ReturnType<typeof summaryOf> | undefined;
  return {
    atoms,
    bonds,
    neighbors: (atom: MoleculeAtom): readonly Neighbor[] => byId.get(atom.id)?.neighbors ?? [],
    isGroup: (atom: MoleculeAtom) => groups.has(atom.id),
    summary: () => summary ??= summaryOf(atoms, bonds),
    /** Whether a drawn atom that is no group has a depth, and whether any bond is a wedge or hash. */
    hasDepth: atoms.some(atom => !groups.has(atom.id) && Number.isFinite(atom.z)),
    hasWedge: bonds.some(isMarked)
  };
}

/** The neighbor at each connection point of `source`, by the names a BondOrdering gives the bonds; undefined where a bond isn't told. */
export function neighborsAtEnds(source: CdxElement, neighbors: readonly Neighbor[], order: readonly (string | undefined)[] | undefined,
  nameOf: (bond: MoleculeBond) => string | undefined): ClosedGroup["ends"] {
  const { points: { length: points }, isOrderTold } = readBody(source);
  const named = !isOrderTold || order?.includes(undefined) ? undefined : order?.slice(0, points).map(name => neighbors.find(({ bond }) => nameOf(bond) === name));
  const ends = named ?? (points === 1 && neighbors.length === 1 ? neighbors : []);
  return neighbors.every(neighbor => ends.filter(end => end === neighbor).length === 1) ? [...ends] : undefined;
}

const isMarked = ({ display }: MoleculeBond) => display?.bondStyle === "wedge" || display?.bondStyle === "hashed";
const isNarrowAt = (bond: MoleculeBond, atom: MoleculeAtom) => isMarked(bond) && bond.fromAtomId === atom.id;

export const outsideAtoms = (group: MoleculeAtom, drawing: Drawing, ends: ClosedGroup["ends"]): Place[] => drawing.neighbors(group).map(neighbor => {
  const { bond, atom } = neighbor;
  const look = [bond.order, bond.stereo, bond.display?.bondStyle, isNarrowAt(bond, group), atom.element].join(" ");
  const depth = atom.z !== undefined && !drawing.isGroup(atom) ? { z: atom.z } : {};
  return { ...minus(atom, group), ...depth, ...(ends ? { end: ends.indexOf(neighbor) } : {}), look };
});

const inside = (node: CdxElement): CdxElement[] => node.kids.flatMap(kid => [kid, ...inside(kid)]);
const isPoint = (node: CdxElement) => isCdxmlConnectionPoint(node.attrs);
type Body = ReturnType<typeof readBody>;

/**
 * The connection points of one nested fragment, in the order of its ConnectionOrder, or in file order where it has none. The order isn't
 * told where the list doesn't name each of several points exactly once.
 */
function pointsOf({ attrs, kids }: CdxElement) {
  const points = kids.filter(kid => kid.name === "n" && isPoint(kid));
  const ids = attrs.ConnectionOrder?.split(/\s+/).filter(Boolean) ?? [];
  const listed = ids.flatMap(id => points.find(point => point.attrs.id === id) ?? []);
  const isListed = ids.length === points.length && points.every(point => listed.includes(point));
  return { points: isListed ? listed : points, isOrderTold: isListed || !ids.length || points.length < 2 };
}

/** RDKit ignores ConnectionOrder and pairs BondOrdering with the points as they are written, so they are written in its order. */
function writeInOrder(fragment: CdxElement): void {
  const { points } = pointsOf(fragment);
  let next = 0;
  fragment.kids = fragment.kids.map(kid => kid.name === "n" && isPoint(kid) ? points[next++]! : kid);
}

const isGroupNode = (node: CdxElement) => node.kids.some(kid => kid.name === "fragment");

/**
 * What a group hides, in file order, but the connection points as `pointsOf` orders them. `flat` has the names that `flatParts` gives,
 * which begin with `name`.
 */
function readBody(group: CdxElement, name = "", flat?: ReadonlySet<string>) {
  const all = inside(group);
  const nodes = all.filter(node => node.name === "n");
  const bonds = all.filter(node => node.name === "b");
  const bondsAt = new Map<string | undefined, CdxElement[]>(nodes.map(node => [node.attrs.id, []]));
  for (const bond of bonds) for (const id of [bond.attrs.B, bond.attrs.E]) bondsAt.get(id)?.push(bond);
  // Without the connection points and the groups inside the group.
  const real = nodes.filter(node => !isPoint(node) && !isGroupNode(node));
  const atoms = new Map<string | undefined, CdxElement>(real.map(node => [node.attrs.id, node]));
  const fragments = group.kids.filter(kid => kid.name === "fragment").map(pointsOf);
  const points = fragments.flatMap(fragment => fragment.points);
  // The hidden atom at each connection point; undefined where it can't be told, as at a group inside.
  const connecting = points.map(point => {
    const bond = bondsAt.get(point.attrs.id)?.[0];
    const atom = atoms.get(bond?.attrs.B) ?? atoms.get(bond?.attrs.E);
    return atom && isPlace(pointOf(atom)) ? atom : undefined;
  });
  return {
    nodes, bonds, bondsAt, atoms, points, connecting, isOrderTold: fragments.every(fragment => fragment.isOrderTold),
    groups: new Set(nodes.filter(isGroupNode).map(node => node.attrs.id)),
    flat: new Set([...atoms.keys()].filter((_, index) => flat?.has(`${name} ${index}`))),
    flatBonds: new Set(bonds.filter((_, index) => flat?.has(`bond ${name} b${index}`)))
  };
}

const numbersOf = (text: string | undefined) => (text ?? "").trim().split(/\s+/).map(Number);
const depthOf = (node: CdxElement) => numbersOf(node.attrs.xyz)[2] ?? 0;
const pointIn = (text: string | undefined): Point => {
  const [x = NaN, y = NaN] = numbersOf(text);
  return { x, y };
};
const pointOf = ({ attrs }: CdxElement) => pointIn(attrs.p ?? attrs.xyz);
const isPlace = (point: Point) => Number.isFinite(point.x) && Number.isFinite(point.y);

/** Whether an xyz stands at another place on the page than the p beside it. */
const isProjected = ({ p, xyz }: Record<string, string>) =>
  p !== undefined && xyz !== undefined && !(length(minus(pointIn(p), pointIn(xyz))) < TOLERANCE);
const hiddenAtomsHaveDepth = (group: CdxElement) => [...readBody(group).atoms.values()].some(({ attrs }) => attrs.xyz !== undefined);

/** The depth of a molecule as opened. `drawn` are the attributes of the atoms on the page that are no closed groups. */
export function openedDepth(drawn: readonly Record<string, string>[], groups: readonly CdxElement[]): OpenedSurroundings["depth"] {
  if (drawn.some(isProjected) || groups.some(group => readBody(group).nodes.some(({ attrs }) => isProjected(attrs)))) return "unclear";
  return drawn.some(({ xyz }) => xyz !== undefined) ? "drawn" : groups.some(hiddenAtomsHaveDepth) ? "hidden" : undefined;
}

type Pair = [was: Place, now: Place];
const samePlace = (a: Omit<Place, "look">, b: Place) => length(minus(a, b)) < TOLERANCE && Math.abs((a.z ?? 0) - (b.z ?? 0)) < TOLERANCE;

/** The opened and the present state of each outside atom, if none was edited: by its end, or by its place where the file tells no ends. */
function pairUp(opened: Place[], now: Place[]): Pair[] | undefined {
  const pairs = now.flatMap((one): Pair[] => {
    const was = opened.find(({ look, end, ...place }) => look === one.look && end === one.end && (end !== undefined || samePlace(place, one)));
    return was ? [[was, one]] : [];
  });
  return pairs.length === now.length && now.length === opened.length ? pairs : undefined;
}

/** The turn and even scale, in depth too, that takes every opened place (mirrored first after an odd number of flips) to the present one. */
function commonTurn(pairs: Pair[], mirrored: boolean): Point | undefined {
  const flip = mirrorIf(mirrored);
  const weight = pairs.reduce((total, [was]) => total + length(was) ** 2, 0);
  const turn = weight > 0 ? scaled(sum(pairs.map(([was, now]) => times(now, mirror(flip(was))))), 1 / weight) : NO_TURN;
  const size = length(turn);
  const fits = pairs.every(([was, now]) => samePlace({ ...times(turn, flip(was)), z: size * (was.z ?? 0) }, now));
  return fits && size > TOLERANCE ? turn : undefined;
}

function motionOf({ atom, opened, mirrored, redrawn, ends }: ClosedGroup, drawing: Drawing) {
  const now = outsideAtoms(atom, drawing, ends);
  const pairs = opened && pairUp(opened.atoms, now);
  const { look, molecule } = drawing.summary();
  const edited = !!opened && opened.molecule !== molecule;
  const unchanged = opened?.look === look && !edited && !mirrored && !redrawn && allStandStill(atom, drawing.atoms, opened.places);
  return { turn: now.length ? pairs && commonTurn(pairs, mirrored) : NO_TURN, edited, unchanged };
}

/** The double bonds without a hand, wavy or in a small ring, and their C and N atoms, by name. A ring may close through what a label hides. */
function flatParts(groups: readonly ClosedGroup[], drawing: Drawing): Set<string> {
  const atoms = drawing.atoms.filter(atom => !drawing.isGroup(atom));
  const bonds: MoleculeBond[] = [];
  const hiddenEnds = new Map<string, string>();
  for (const { atom, source, ends } of groups) {
    const body = readBody(source);
    const nameOf = (id: string | undefined) => `${atom.id} ${[...body.atoms.keys()].indexOf(id)}`;
    for (const [id, { attrs }] of body.atoms) atoms.push({ ...atom, id: nameOf(id), element: elementFromCdxmlAtom(attrs.Element) ?? "" });
    for (const [index, { attrs }] of body.bonds.entries()) {
      const order = attrs.Order === "2" || attrs.Order === "1.5" ? "double" : "single";
      bonds.push({ id: `${atom.id} b${index}`, fromAtomId: nameOf(attrs.B), toAtomId: nameOf(attrs.E), order });
    }
    // A ring through two ends has the same size whichever bond meets which.
    const met = ends ?? (body.points.length < 3 ? drawing.neighbors(atom) : []);
    met.forEach((end, place) => hiddenEnds.set(`${atom.id} ${end?.bond.id}`, nameOf(body.connecting[place]?.attrs.id)));
  }
  const endOf = (bond: MoleculeBond, id: string) => hiddenEnds.get(`${id} ${bond.id}`) ?? id;
  bonds.push(...drawing.bonds.map(bond => ({ ...bond, fromAtomId: endOf(bond, bond.fromAtomId), toAtomId: endOf(bond, bond.toAtomId) })));
  const rings = smallestRingAtomIdsByBondId({ atoms, bonds });
  const doubles = bonds.filter(({ id, order, stereo }) =>
    stereo === "either" || ((order === "double" || order === "aromatic") && (rings.get(id)?.length ?? Infinity) <= SMALL_RING));
  const atDoubles = doubles.flatMap(({ fromAtomId, toAtomId }) => [fromAtomId, toAtomId]);
  const flat = atoms.filter(({ id, element }) => atDoubles.includes(id) && isCOrN(element));
  return new Set([...flat.map(({ id }) => id), ...doubles.map(({ id }) => `bond ${id}`)]);
}

/** The closed groups that hang together by bonds. A hand at one of them depends on where the next one's hidden atoms are. */
function bondedGroups(groups: readonly ClosedGroup[], drawing: Drawing): ClosedGroup[][] {
  const left = new Set(groups);
  return groups.map(first => {
    const found = left.delete(first) ? [first] : [];
    for (const group of found) {
      const around = drawing.neighbors(group.atom).map(({ atom }) => atom);
      found.push(...groups.filter(next => around.includes(next.atom) && left.delete(next)));
    }
    return found;
  });
}

export function planHiddenBodies(groups: readonly ClosedGroup[], drawing: Drawing): Map<ClosedGroup, HiddenPlan> {
  const depth = drawing.hasDepth ? "drawn" : groups.some(({ source }) => hiddenAtomsHaveDepth(source)) ? "hidden" : undefined;
  const flat = groups.length ? flatParts(groups, drawing) : new Set<string>();
  return new Map(bondedGroups(groups, drawing).flatMap(bonded => {
    const isDepthKept = bonded.every(({ opened }) => opened?.depth === depth);
    const deep = depth !== undefined || !isDepthKept;
    const motions = bonded.map(group => motionOf(group, drawing));
    const unchanged = motions.every(motion => motion.unchanged);
    const together = isDepthKept && motions.every(({ turn }, index) =>
      turn && length(minus(turn, motions[0]!.turn!)) < TOLERANCE && bonded[index]!.mirrored === bonded[0]!.mirrored);
    const carried = together && (deep || bonded.some(({ atom, source }) =>
      !drawing.neighbors(atom).length || statesHandAtEnd(readBody(source, atom.id, flat))));
    const way = unchanged && isDepthKept ? "kept" : carried ? "carried" : deep ? "shifted" : "anew";
    return bonded.map((group, index): [ClosedGroup, HiddenPlan] => [group, { ...motions[index]!, unchanged, way, deep, flat }]);
  }));
}

const displayOf = (bond: CdxElement) => bond.attrs.Display ?? "";
const isWedge = (bond: CdxElement) => displayOf(bond).includes("Wedge");
const isWedgeFrom = (bond: CdxElement, node: CdxElement) =>
  isWedge(bond) && (displayOf(bond).endsWith("End") ? bond.attrs.E : bond.attrs.B) === node.attrs.id;
const isHandTag = ({ name, attrs }: CdxElement) => name === "objecttag" && ["stereo", "cip"].includes((attrs.Name ?? "").trim().toLowerCase());
const tagTexts = (node: CdxElement) => node.kids.filter(isHandTag).flatMap(tag => [tag.attrs.Value ?? "", [tag, ...inside(tag)].map(({ text }) => text).join("")]);
const hasLetter = (node: CdxElement) => [node.attrs.AS ?? "", ...tagTexts(node)].some(text => /^\s*\(?[RS]\)?\s*$/i.test(text));
const hasWedge = (body: Body, node: CdxElement) => (body.bondsAt.get(node.attrs.id) ?? []).some(bond => isWedgeFrom(bond, node));
const statesHand = (body: Body, node: CdxElement) => hasLetter(node) || hasWedge(body, node);
const isCOrN = (element: string | undefined) => element === "C" || element === "N";

/**
 * A hidden double bond that can have E/Z: each end has one or two other bonds, so a C=O can't. Nor can it where those of an atom that
 * is no C or N are all double, as in N=S=O; a bond to a connection point never counts as double, as the bond on the page may have
 * been made single since the file was opened. A group inside may at any count: its label's bonds say nothing about the atom in it.
 */
function mayHaveEZ(body: Body, bond: CdxElement): boolean {
  if (bond.attrs.Order !== "2" || displayOf(bond) === "Wavy" || body.flatBonds.has(bond)) return false;
  return [bond.attrs.B, bond.attrs.E].every(id => {
    if (body.groups.has(id)) return true;
    const others = body.bondsAt.get(id)?.filter(other => other !== bond) ?? [];
    return (others.length === 1 || others.length === 2) &&
      (isCOrN(elementFromCdxmlAtom(body.atoms.get(id)?.attrs.Element)) || others.some(other => other.attrs.Order !== "2" || body.nodes.some(node => isPoint(node) && [other.attrs.B, other.attrs.E].includes(node.attrs.id))));
  });
}

/** Whether only words, not places, state the E/Z of a hidden double bond. */
const hasOnlyWords = (body: Body, bond: CdxElement) => bond.attrs.Order === "2" && !mayHaveEZ(body, bond) &&
  !body.flatBonds.has(bond) && [bond.attrs.BS ?? "", ...tagTexts(bond)].some(text => /^\s*\(?[EZ]\)?\s*$/i.test(text));
const doubleBondsAtEnd = (body: Body) =>
  body.connecting.flatMap(atom => atom ? body.bondsAt.get(atom.attrs.id)! : []).filter(bond => mayHaveEZ(body, bond));
const statesHandAtEnd = (body: Body) =>
  body.connecting.some(atom => atom && statesHand(body, atom)) || doubleBondsAtEnd(body).length > 0;
const statesAnyHand = (body: Body) =>
  [...body.atoms.values()].some(node => statesHand(body, node)) || body.bonds.some(bond => mayHaveEZ(body, bond) || hasOnlyWords(body, bond));

/** Whether an atom has a double bond that neither a wavy line nor a small ring keeps from having E/Z. */
const hasOpenDouble = (drawing: Drawing, atom: MoleculeAtom, flat: HiddenPlan["flat"]) => drawing.neighbors(atom).some(({ bond, atom: next }) =>
  bond.order === "double" && !flat.has(`bond ${bond.id}`) && [atom, next].every(end => drawing.neighbors(end).length > 1));

/** Whether a drawn center with a wedge, or a drawn double bond, stands beside the group. */
const handBeside = (group: MoleculeAtom, drawing: Drawing, flat: HiddenPlan["flat"]) => drawing.neighbors(group).some(({ atom }) =>
  hasOpenDouble(drawing, atom, flat) || (!drawing.isGroup(atom) && drawing.neighbors(atom).some(({ bond }) => isNarrowAt(bond, atom))));

/** Whether an atom can have a hand, by its bonds alone. */
const mayBeCenter = (drawing: Drawing, atom: MoleculeAtom, flat: HiddenPlan["flat"]) =>
  hasOpenDouble(drawing, atom, flat) || (drawing.neighbors(atom).length >= 3 && !flat.has(atom.id));
const mayHaveHand = (body: Body, group: MoleculeAtom, drawing: Drawing, flat: HiddenPlan["flat"]) =>
  [...body.atoms.keys()].some(id => body.bondsAt.get(id)!.length >= 3 && !body.flat.has(id)) || body.bonds.some(bond => mayHaveEZ(body, bond)) ||
  drawing.neighbors(group).some(({ atom }) => mayBeCenter(drawing, atom, flat));

/** Where each bond of the page meets the group. */
const endsOf = (body: Body, { ends }: ClosedGroup) => ends?.flatMap((neighbor, place) =>
  neighbor ? [{ atom: body.connecting[place], point: body.points[place]!, bond: neighbor.bond, outside: neighbor.atom }] : []);
type End = NonNullable<ReturnType<typeof endsOf>>[number];

const pagePoint = (atom: MoleculeAtom): Point => ({ x: cssPxToCdxml(atom.x), y: cssPxToCdxml(atom.y) });

/** Places the hidden part anew: evenly scaled, the first connecting atom at the label and the second on its own drawn bond. */
function newPiece(ends: End[], group: ClosedGroup): ((at: Point) => Point) | undefined {
  const label = pagePoint(group.atom);
  const toOutside = ({ outside }: End) => minus(pagePoint(outside), label);
  const endsAt = (atom: CdxElement | undefined) => ends.filter(end => end.atom === atom);
  const [first, second, third] = [...new Set(ends.map(({ atom }) => atom))].sort((a, b) => endsAt(b).length - endsAt(a).length);
  if (!first || third || ends.some(end => !end.atom || length(toOutside(end)) < SHORTEST_END)) return undefined;
  const origin = pointOf(first);
  const fromFirst = (at: Point) => mirrorIf(group.mirrored)(minus(at, origin));
  const place = (turn: Point) => (at: Point) => plus(label, times(turn, fromFirst(at)));
  if (second) {
    const reach = fromFirst(pointOf(second));
    if (endsAt(second).length > 1 || length(reach) < TOLERANCE) return undefined;
    return place(scaled(times(toOutside(endsAt(second)[0]!), mirror(reach)), PIECE_SHARE / length(reach) ** 2));
  }
  const turns = ends.flatMap(end => {
    const opened = fromFirst(pointOf(end.point));
    return length(opened) > TOLERANCE ? [times(unit(toOutside(end)), mirror(unit(opened)))] : [];
  });
  const best = sum(turns);
  return place(scaled(length(best) > TOLERANCE ? unit(best) : NO_TURN, PIECE_SHARE));
}

/** Text keeps its size and stays beside its atom. A frame no longer fits. */
function moveHidden(copy: CdxElement, place: (at: Point) => Point, shift: (node: CdxElement, by: Point) => void): void {
  for (const node of inside(copy)) {
    if (node.name === "fragment") delete node.attrs.BoundingBox;
    const at = pointOf(node);
    if (node.name !== "n" || !isPlace(at)) continue;
    const to = place(at);
    node.kids.filter(kid => kid.name !== "fragment").forEach(kid => shift(kid, minus(to, at)));
    node.attrs.p = `${formatNumber(to.x)} ${formatNumber(to.y)}`;
    delete node.attrs.xyz;
  }
}

/** Gives back the depths that left with the old places. */
function restoreDepth(body: Body, source: CdxElement, size: number): void {
  const opened = readBody(source).nodes;
  body.nodes.forEach((node, index) => {
    const was = opened[index]!;
    if (was.attrs.xyz !== undefined && node.attrs.xyz === undefined) node.attrs.xyz = `${node.attrs.p} ${formatNumber(size * depthOf(was))}`;
  });
}

function removeHandTags(node: CdxElement): void {
  node.kids = node.kids.filter(kid => !isHandTag(kid));
}

export function removeHand(node: CdxElement): void {
  for (const key of ["AS", "BS", "Geometry", "BondOrdering"]) delete node.attrs[key];
  removeHandTags(node);
}

/** Letters go where a wedge says the hand. Those alone are mirrored (a tag can't be), or go too where the molecule was edited: returns whether any did. */
function updateLetters(body: Body, mirrored: boolean, edited: boolean): boolean {
  let isLost = edited && body.bonds.some(bond => hasOnlyWords(body, bond));
  if (edited) body.bonds.forEach(removeHand);
  for (const node of body.atoms.values()) {
    const { AS } = node.attrs;
    const isDrawn = hasWedge(body, node);
    const isAlone = !isDrawn && hasLetter(node);
    if (isDrawn || edited || mirrored) removeHandTags(node);
    if (isDrawn) delete node.attrs.AS;
    else if (isAlone && edited) removeHand(node);
    else if (mirrored && (AS === "R" || AS === "S")) node.attrs.AS = AS === "R" ? "S" : "R";
    if (isAlone && !hasLetter(node)) isLost = true;
  }
  return isLost;
}

/** Takes out what is stated of a hand at a connecting atom. Returns whether there was any. */
function removeHandsAtEnds(body: Body): boolean {
  const doubles = doubleBondsAtEnd(body);
  for (const bond of doubles) {
    bond.attrs.Display = "Wavy";
    removeHand(bond);
  }
  const centers = new Set(body.connecting.filter(atom => atom && statesHand(body, atom)));
  for (const atom of centers) {
    for (const bond of body.bondsAt.get(atom!.attrs.id)!) if (isWedgeFrom(bond, atom!)) delete bond.attrs.Display;
    removeHand(atom!);
  }
  return doubles.length > 0 || centers.size > 0;
}

function hasUnreadableWedge(body: Body, bondLength: number): boolean {
  return body.bonds.filter(isWedge).some(({ attrs }) => {
    const [from, to] = [attrs.B, attrs.E].map(id => body.nodes.find(node => node.attrs.id === id));
    return !!from && !!to && length(minus(pointOf(from), pointOf(to))) < READABLE_WEDGE * bondLength;
  });
}

/** Whether a drawn center sees its hidden neighbor in another direction than its drawn bond to the label. */
function leansAway(ends: End[] | undefined, group: MoleculeAtom, drawing: Drawing, flat: HiddenPlan["flat"]): boolean {
  const spot = (atom: MoleculeAtom) => [cssPxToCdxml(atom.x), cssPxToCdxml(atom.y), cssPxToCdxml(atom.z ?? 0)];
  // Where only hidden atoms have a depth, a reader looks for depth at the drawn centers too, and not at their wedges.
  if (!ends || (!drawing.hasDepth && drawing.hasWedge)) return true;
  return ends.some(({ atom, outside }) => {
    if (drawing.isGroup(outside) || !mayBeCenter(drawing, outside, flat)) return false;
    if (!atom || !drawing.hasDepth) return true;
    const at = pointOf(atom);
    const [toLabel, toHidden] = [spot(group), [at.x, at.y, depthOf(atom)]].map(to => to.map((value, axis) => value - spot(outside)[axis]!));
    const lengths = Math.hypot(...toLabel!) * Math.hypot(...toHidden!);
    const cosine = toLabel!.reduce((total, value, axis) => total + value * toHidden![axis]!, 0) / lengths;
    return !(cosine >= Math.cos(MOST_LEAN));
  });
}

/** `copy` is the group's node about to be written, already shifted with its label. Returns whether a hand is left out or may read differently. */
export function placeHiddenBody(copy: CdxElement, group: ClosedGroup, plan: HiddenPlan, drawing: Drawing, bondLength: number,
  shift: (node: CdxElement, by: Point) => void): boolean {
  const { way, deep, turn = NO_TURN, flat } = plan;
  const body = readBody(copy, group.atom.id, flat);
  // After `body` is read, whose lists pair with those of the source by index.
  inside(copy).filter(node => node.name === "fragment").forEach(writeInOrder);
  const isLetterLost = !plan.unchanged && updateLetters(body, group.mirrored, plan.edited);
  // What was done to an older document before it was saved can't be told.
  const unsure = isLetterLost || (!group.opened && statesAnyHand(body));
  if (way === "shifted") return unsure || mayHaveHand(body, group.atom, drawing, flat);
  const ends = endsOf(body, group);
  if (way === "kept") {
    restoreDepth(body, group.source, 1);
    return deep && leansAway(ends, group.atom, drawing, flat);
  }
  if (way === "carried") {
    const label = pagePoint(group.atom);
    moveHidden(copy, at => plus(label, times(turn, mirrorIf(group.mirrored)(minus(at, label)))), shift);
    restoreDepth(body, group.source, length(turn));
    return unsure || (deep ? leansAway(ends, group.atom, drawing, flat) : handBeside(group.atom, drawing, flat));
  }
  const piece = ends && newPiece(ends, group);
  if (!piece) return unsure || handBeside(group.atom, drawing, flat) || statesAnyHand(body);
  moveHidden(copy, piece, shift);
  ends.forEach(({ point, outside }) => { point.attrs.p = formatPoint(outside); });
  const removed = removeHandsAtEnds(body);
  return removed || unsure || hasUnreadableWedge(body, bondLength) || ends.some(({ bond }) => bond.order === "double" && !flat.has(`bond ${bond.id}`));
}
