import {
  chemicalBonds, isDativeBond, isHydrogenBond, type ChemDraftDocument, type DocumentObject, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import type { ExportWarning } from "@chemdraft/export-engine";
import { reflectPointAcrossLine } from "@chemdraft/layout-engine";
import { drawsStereo } from "./drawnStereo";
import { nativeBondLengthPx, normalizeNativeMoleculeGeometry } from "./molecule";

/**
 * The flat drawing: where the atoms of a tilted molecule stood before its first tilt.
 *
 * A tilt squeezes the picture, and a squeezed picture can read as another isomer, or as none. The molecule keeps
 * meaning what was drawn, so that drawing is stored beside the picture, in `compatibility.unknown.flatDrawing`. The bag
 * is open in the file format, so releases that do not know the record keep it as it is.
 *
 * What counts as the molecule is read from `moleculeBeforeTilt`; what the page shows is the molecule itself. An edit of
 * the chemistry is made in both: atoms and bonds are the molecule's own, and what the edit added is given a place in the
 * flat drawing (`carriedPositions`). So the record ends only where a new drawing replaces the old one (`withoutFlatDrawing`).
 */
export const flatDrawingKey = "flatDrawing";

export interface FlatDrawing {
  readonly v: 1;
  /** Where each atom stood, by atom id, in page units. Only the shape counts, not the place. */
  readonly atoms: Readonly<Record<string, readonly [number, number]>>;
  /** Flat drawings of molecules joined to this one, each with a place of its own. Gone with the next commit. */
  readonly joined?: readonly FlatDrawing["atoms"][];
  /** Key of the graph the record was written for (`graphKey`). */
  readonly graph: string;
  /** Key of the picture as it was last committed (`pictureKey`), read only when a file is opened. */
  readonly seen: string;
}

/** Farther out than any page reaches. A coordinate a file cannot hold is a broken record. */
const COORDINATE_LIMIT = 100_000;
/** Closer than this, two drawings differ only by how a tilt rounds coordinates (to 0.001). */
const SAME_PLACE_PX = 0.005;
/** Closer than this, two atoms share a place in the flat drawing: no atom that an edit added may land so. */
const SHARED_PLACE_PX = 2;
/** A picture squeezed thinner than this is edge-on there (within about 7 degrees of it): it shows no side to carry over. */
const EDGE_ON = 0.24;

const byText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

/** 53 bits of a text, so that the file holds a short key and not the text. */
function shortKey(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** The narrow end of these marks says which atom they describe, so their direction is chemistry. */
const isStereoMark = (style: string | undefined): style is "wedge" | "hashed" | "wavy" =>
  style === "wedge" || style === "hashed" || style === "wavy";

/**
 * The one spelling of a molecule's graph: each atom by the fields the caller compares, each bond by its ends, order, mark
 * and E/Z. Positions and looks are left out, and so is a hydrogen bond: it is no chemical bond, so it may come and go.
 * `marked` says on which bonds a wedge, hash or wavy mark states something.
 */
export function moleculeGraphText(molecule: MoleculeObject, atomFields: (atom: MoleculeAtom) => readonly unknown[],
  marked: (bond: MoleculeBond) => boolean = () => true): string {
  const bondKey = (bond: MoleculeBond): string => {
    const style = bond.display?.bondStyle;
    const mark = isStereoMark(style) && marked(bond) ? style : isDativeBond(bond) ? "dative" : "";
    const ends = [bond.fromAtomId, bond.toAtomId];
    return JSON.stringify([mark ? ends : ends.sort(byText), bond.order, mark, bond.stereo ?? ""]);
  };
  const atoms = molecule.atoms.map((atom) => JSON.stringify(atomFields(atom)));
  return JSON.stringify([atoms.sort(byText), chemicalBonds(molecule.bonds).map(bondKey).sort(byText)]);
}

/** Atoms and bonds without positions or looks. */
const graphKey = (molecule: MoleculeObject): string => shortKey(moleculeGraphText(molecule,
  (atom) => [atom.id, atom.element, atom.formalCharge, atom.isotope ?? 0, atom.hydrogenCount ?? -1]));

function pictureKey(molecule: MoleculeObject): string {
  return shortKey(JSON.stringify(molecule.atoms.map(({ id, x, y }) => [id, x, y]).sort((a, b) => byText(String(a[0]), String(b[0])))));
}

type Positions = ReadonlyMap<string, readonly [number, number]>;

interface StoredRecord { positions: Positions; joined: readonly Positions[]; graph: string; seen: string }

/** The record as stored when its form is right: nothing in a file is trusted. */
function storedRecord(molecule: MoleculeObject): StoredRecord | undefined {
  const record = molecule.compatibility?.unknown[flatDrawingKey] as Partial<FlatDrawing> | null | undefined;
  if (typeof record !== "object" || record === null || record.v !== 1 || typeof record.graph !== "string" || typeof record.seen !== "string" ||
      !Array.isArray(record.joined ?? [])) return undefined;
  const [positions, ...joined] = [record.atoms, ...(record.joined ?? [])].map(readPlaces);
  return positions && joined.every((piece) => piece !== undefined) ? { positions, joined: joined as Positions[], graph: record.graph, seen: record.seen } : undefined;
}

function readPlaces(atoms: unknown): Positions | undefined {
  if (typeof atoms !== "object" || atoms === null || Array.isArray(atoms)) return undefined;
  const places = Object.entries(atoms as Record<string, unknown>);
  return places.every(([, point]) => Array.isArray(point) && point.length === 2 &&
    point.every((value) => typeof value === "number" && Math.abs(value) <= COORDINATE_LIMIT)) ? new Map(places as [string, [number, number]][]) : undefined;
}

/** Whether the record was written for this very graph, atom by atom. */
const isWrittenFor = (record: StoredRecord, molecule: MoleculeObject): boolean => record.joined.length === 0 && molecule.atoms.length > 0 &&
  record.positions.size === molecule.atoms.length && molecule.atoms.every(({ id }) => record.positions.has(id)) && record.graph === graphKey(molecule);

type Point = readonly [number, number];
const plus = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
const minus = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];

/** A direction of the picture as it lies in the flat drawing. */
type Turn = (offset: Point) => Point;
const asDrawn: Turn = (offset) => offset;
const lengthOf = ([x, y]: Point): number => Math.hypot(x, y);
const angleOf = ([x, y]: Point): number => Math.atan2(y, x);
const towards = (angle: number, length: number): Point => [length * Math.cos(angle), length * Math.sin(angle)];
const rotationBy = (angle: number): Turn => ([x, y]) => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)];

/**
 * How the picture lies to the flat drawing about atom `from`, or over the whole of `ids` without one: the one place that
 * says whether the picture is turned over. It is read from the nearest atoms that bonds lead to among `ids` and that do
 * not lie on one line, so a tilt of a part counts where it is. The answer takes a direction of the picture into the flat
 * drawing: mirrored where the picture is a mirror image, turned back where it is upside down, else as it stands. None
 * where the picture is edge-on there and shows no side.
 */
function pictureToFlat(flat: Positions, shown: Positions, ids: ReadonlySet<string>, bonds: readonly MoleculeBond[], from?: string): Turn | undefined {
  const near = new Set(from === undefined ? ids : [from]);
  for (;;) {
    let n = 0, fx = 0, fy = 0, sx = 0, sy = 0;
    for (const id of near) {
      const f = flat.get(id)!, s = shown.get(id)!;
      n++; fx += f[0]; fy += f[1]; sx += s[0]; sy += s[1];
    }
    let xx = 0, xy = 0, yy = 0, ux = 0, uy = 0, vx = 0, vy = 0;
    for (const id of near) {
      const [x, y] = minus(flat.get(id)!, [fx / n, fy / n]), [u, v] = minus(shown.get(id)!, [sx / n, sy / n]);
      xx += x * x; xy += x * y; yy += y * y; ux += u * x; uy += u * y; vx += v * x; vy += v * y;
    }
    const det = xx * yy - xy * xy;
    if (det > 1e-3 * (xx + yy) * (xx + yy)) {
      // The linear map that brings the flat drawing closest to the picture.
      const a = (ux * yy - uy * xy) / det, b = (uy * xx - ux * xy) / det, c = (vx * yy - vy * xy) / det, d = (vy * xx - vx * xy) / det;
      const side = a * d - b * c;
      if (!(Math.abs(2 * side) > EDGE_ON * (a * a + b * b + c * c + d * d))) return undefined;
      if (side < 0) {
        const mirror = Math.atan2(c + b, a - d), cos = Math.cos(mirror), sin = Math.sin(mirror);
        return ([x, y]) => [cos * x + sin * y, sin * x - cos * y];
      }
      const turn = Math.atan2(c - b, a + d);
      return Math.cos(turn) < 0 ? rotationBy(-turn) : asDrawn;
    }
    const size = near.size;
    for (const { fromAtomId, toAtomId } of bonds) {
      if (near.has(fromAtomId) && ids.has(toAtomId)) near.add(toAtomId);
      else if (near.has(toAtomId) && ids.has(fromAtomId)) near.add(fromAtomId);
    }
    if (near.size === size) return asDrawn;
  }
}

/** The directions from atom `near` between its bonds, the middle of the widest gap first. */
function freeDirections(placed: Positions, bonds: readonly MoleculeBond[], near: string): number[] {
  const angles = bonds.flatMap(({ fromAtomId, toAtomId }) => {
    const end = fromAtomId === near ? toAtomId : toAtomId === near ? fromAtomId : undefined;
    return end !== undefined && placed.has(end) ? [angleOf(minus(placed.get(end)!, placed.get(near)!))] : [];
  }).sort((a, b) => a - b);
  return angles.map((angle, index) => {
    const width = (angles[index + 1] ?? angles[0]! + 2 * Math.PI) - angle;
    return { width, middle: angle + width / 2 };
  }).sort((a, b) => b.width - a.width).map(({ middle }) => middle);
}

const sharesPlace = (point: Point, others: Iterable<Point>): boolean => {
  for (const other of others) if (lengthOf(minus(point, other)) < SHARED_PLACE_PX) return true;
  return false;
};
/** Whether an atom of `spots` would stand on one of `placed` or on another of `spots`. */
const crowded = (spots: Positions, placed: Positions): boolean => {
  const taken = [...placed.values()];
  for (const spot of spots.values()) {
    if (sharesPlace(spot, taken)) return true;
    taken.push(spot);
  }
  return false;
};
/** The nearest point to `spot` where no atom of `placed` stands. */
function freePlace(spot: Point, placed: Positions): Point {
  for (let ring = 0; ; ring++) {
    for (let step = 0; step < (ring === 0 ? 1 : 12); step++) {
      const point = plus(spot, towards(step * Math.PI / 6, ring * 2 * SHARED_PLACE_PX));
      if (!sharesPlace(point, placed.values())) return point;
    }
  }
}

/**
 * Where the atoms of `molecule` stand in the flat drawing of `record`, which may have been written before an edit. An atom
 * it knows stays where it is. What an edit added is placed from its bonded neighbor with the offset it has in the picture,
 * new atoms that are bonded together as one rigid piece, and so is a molecule that was joined, with its own flat drawing.
 * Where the picture is turned over (`pictureToFlat`), the offset is mirrored, and so is a new piece, unless it states a
 * hand of its own: that one is only turned, as a joined drawing is. A part with no bond to the rest keeps its offset to
 * the middle of the picture. No added atom lands on the place of another. None when no atom is known.
 */
function carriedPositions({ positions, joined }: StoredRecord, molecule: MoleculeObject): Positions | undefined {
  const known = molecule.atoms.map(({ id }) => id).filter((id) => positions.has(id));
  if (known.length === 0) return undefined;
  const shown = positionsOf(molecule.atoms), placed = new Map(known.map((id) => [id, positions.get(id)!]));
  // A bond to a missing atom leads nowhere; the commit refuses it, as on any molecule.
  const whole = ({ fromAtomId, toAtomId }: MoleculeBond): boolean => shown.has(fromAtomId) && shown.has(toAtomId);
  const chemical = chemicalBonds(molecule.bonds).filter(whole), bonds = [...chemical, ...molecule.bonds.filter(isHydrogenBond).filter(whole)];
  const added = new Set(molecule.atoms.map(({ id }) => id).filter((id) => !placed.has(id)));
  const middleOf = (points: Positions, ids: readonly string[]) => middle(ids.map((id) => points.get(id)!));

  /**
   * `spot` for new atom `id` beside `near`. Of two ligands at one end of a double bond, a tilt can bring the new one to
   * the side of the other, where the drawing says no E or Z. It is mirrored to the free side then, unless the picture has
   * both on one side.
   */
  const besideNeighbor = (id: string, near: string, spot: Point): Point => {
    const at = placed.get(near)!;
    const ends = chemical.flatMap(({ fromAtomId, toAtomId, order }) => {
      const end = fromAtomId === near ? toAtomId : toAtomId === near ? fromAtomId : undefined;
      return end !== undefined && placed.has(end) ? [{ end, order }] : [];
    });
    const axis = ends.find(({ order }) => order === "double")?.end, ligand = ends.find(({ end }) => end !== axis)?.end;
    if (axis === undefined || ligand === undefined || ends.length !== 2) return spot;
    const onOneSide = (points: Positions, point: Point): boolean => {
      const [ax, ay] = minus(points.get(axis)!, points.get(near)!);
      const [one, other] = [point, points.get(ligand)!].map((to) => minus(to, points.get(near)!)).map(([x, y]) => ax * y - ay * x);
      return one! * other! > 1;
    };
    if (!onOneSide(placed, spot) || onOneSide(shown, shown.get(id)!)) return spot;
    const [from, to] = [at, placed.get(axis)!].map(([x, y]) => ({ x, y })), mirrored = reflectPointAcrossLine({ x: spot[0], y: spot[1] }, from!, to!);
    return [mirrored.x, mirrored.y];
  };

  /**
   * The direction of new atom `id` from `near` when `near` has one bond, to `other`: straight ahead would say neither E
   * nor Z, so it is 120 degrees off that bond. Its side of the bond is the one the picture has it on, told against an
   * atom beyond `other`, which holds also in a mirrored picture. Where the picture gives no side, the chain keeps its
   * zigzag. Undefined where the bonds are not bent: `near` has no bond or several, the piece joins it by several, or it
   * is a triple bond or between two double bonds.
   */
  const bentDirection = (id: string, near: string, piece: readonly string[]): number | undefined => {
    const bondsAt = (atom: string) => chemical.flatMap(({ fromAtomId, toAtomId, order }) => {
      const end = fromAtomId === atom ? toAtomId : toAtomId === atom ? fromAtomId : undefined;
      return end !== undefined ? [{ end, order }] : [];
    });
    const old = bondsAt(near).filter(({ end }) => placed.has(end)), fresh = bondsAt(near).filter(({ end }) => piece.includes(end));
    if (old.length !== 1 || fresh.length !== 1) return undefined;
    const [{ end: other, order }] = old as [{ end: string; order: MoleculeBond["order"] }];
    const orders = [order, fresh[0]!.order];
    if (orders.includes("triple") || orders.every((value) => value === "double")) return undefined;
    // +1 or -1 for the side of the bond on which `atom` stands, 0 on its line.
    const sideOf = (points: Positions, atom: string): number => {
      const [ax, ay] = minus(points.get(other)!, points.get(near)!), [x, y] = minus(points.get(atom)!, points.get(near)!);
      const cross = ax * y - ay * x;
      return Math.abs(cross) > 1e-3 * Math.hypot(ax, ay) * Math.hypot(x, y) ? Math.sign(cross) : 0;
    };
    const beyond = bondsAt(other).map(({ end }) => end).filter((end) => end !== near && placed.has(end) && sideOf(placed, end) !== 0);
    const told = beyond.find((end) => sideOf(shown, end) !== 0), shownSide = sideOf(shown, id);
    const side = beyond.length === 0 ? shownSide || 1
      : told !== undefined && shownSide !== 0 ? shownSide * sideOf(shown, told) * sideOf(placed, told) : -sideOf(placed, beyond[0]!);
    return angleOf(minus(placed.get(other)!, placed.get(near)!)) + side * 2 * Math.PI / 3;
  };

  const place = (first: string, near?: string) => {
    const piece = joined.find((atoms) => atoms.has(first)), shape = piece ?? shown;
    const ids = piece ? [...added].filter((id) => piece.has(id)) : [first];
    // The list grows while it is walked: every added atom that bonds lead to belongs to the piece.
    if (!piece) for (const id of ids) for (const { fromAtomId, toAtomId } of bonds) {
      const next = fromAtomId === id ? toAtomId : toAtomId === id ? fromAtomId : id;
      if (added.has(next) && !ids.includes(next) && !joined.some((atoms) => atoms.has(next))) ids.push(next);
    }
    const around = (spot: Point, anchor: Point, turn: Turn): Map<string, Point> =>
      new Map(ids.map((id) => [id, plus(spot, turn(minus(shape.get(id)!, anchor)))]));
    let spots: Map<string, Point>;
    if (near === undefined) {
      const turn = pictureToFlat(placed, shown, new Set(known), bonds) ?? asDrawn;
      spots = around(plus(middleOf(positions, known), turn(minus(middleOf(shown, ids), middleOf(shown, known)))), middleOf(shape, ids), asDrawn);
    } else {
      const at = placed.get(near)!, offset = minus(shown.get(first)!, shown.get(near)!);
      const host = pictureToFlat(placed, shown, new Set(placed.keys()), bonds, near);
      // Edge-on, the new bond bends off a single bond, and else takes the widest gap.
      const bent = host ? undefined : bentDirection(first, near, ids);
      const toward = host ? host(offset) : towards(bent ?? freeDirections(placed, bonds, near)[0] ?? angleOf(offset),
        lengthOf(offset) > SHARED_PLACE_PX ? lengthOf(offset) : nativeBondLengthPx);
      const statesHand = () => molecule.bonds.some(({ fromAtomId, display }) => isStereoMark(display?.bondStyle) && ids.includes(fromAtomId));
      const mirrors = host !== undefined && !piece && !statesHand();
      // A drawing with a hand of its own is turned, never mirrored: the new bond leaves it the way its own picture has it.
      const own = !mirrors && piece ? (pictureToFlat(piece, shown, new Set(ids), bonds, first) ?? asDrawn)(offset) : offset;
      spots = around(besideNeighbor(first, near, plus(at, toward)), shape.get(first)!, mirrors ? host : rotationBy(angleOf(toward) - angleOf(own)));
      if (crowded(spots, placed)) {
        // The whole piece swings about its neighbor into a free gap.
        // A bent bond first swings on its own side, so that it does not straighten out and lose E or Z.
        const free = [...(bent === undefined ? [] : [1, -1, 2, -2, 3, -3].map((step) => bent + step * Math.PI / 12)),
          ...freeDirections(placed, bonds, near), ...Array.from({ length: 23 }, (_, step) => angleOf(toward) + (step + 1) * Math.PI / 12)];
        for (const angle of free) {
          const turn = rotationBy(angle - angleOf(minus(spots.get(first)!, at)));
          const swung = new Map([...spots].map(([id, spot]) => [id, plus(at, turn(minus(spot, at)))]));
          if (crowded(swung, placed)) continue;
          spots = swung;
          break;
        }
      }
    }
    for (const [id, spot] of spots) {
      placed.set(id, freePlace(spot, placed));
      added.delete(id);
    }
  };
  while (added.size > 0) {
    const bond = bonds.find(({ fromAtomId, toAtomId }) => added.has(fromAtomId) !== added.has(toAtomId));
    if (!bond) place([...added][0]!);
    else if (added.has(bond.fromAtomId)) place(bond.fromAtomId, bond.toAtomId);
    else place(bond.toAtomId, bond.fromAtomId);
  }
  return placed;
}

const readPositions = new WeakMap<MoleculeObject, { compatibility: unknown; atoms: unknown; bonds: unknown; positions: Positions | undefined }>();

/** The flat drawing's positions when the molecule has a record, carried over any edit made since it was written. */
function flatPositions(molecule: MoleculeObject): Positions | undefined {
  if (molecule.compatibility?.unknown[flatDrawingKey] === undefined) return undefined;
  const { compatibility, atoms, bonds } = molecule;
  const known = readPositions.get(molecule);
  if (known && known.compatibility === compatibility && known.atoms === atoms && known.bonds === bonds) return known.positions;
  const record = storedRecord(molecule);
  const positions = record && (isWrittenFor(record, molecule) ? record.positions : carriedPositions(record, molecule));
  readPositions.set(molecule, { compatibility, atoms, bonds, positions });
  return positions;
}

/** Whether the molecule is tilted: it has a flat drawing. */
export function isTilted(molecule: MoleculeObject): boolean {
  return flatPositions(molecule) !== undefined;
}

function withRecord(molecule: MoleculeObject, positions: Positions, joined: readonly Positions[] = []): MoleculeObject {
  const record: FlatDrawing = { v: 1, atoms: Object.fromEntries(positions), ...(joined.length > 0 ? { joined: joined.map((piece) => Object.fromEntries(piece)) } : {}),
    graph: graphKey(molecule), seen: pictureKey(molecule) };
  return { ...molecule, compatibility: { warnings: [], ...molecule.compatibility,
    unknown: { ...molecule.compatibility?.unknown, [flatDrawingKey]: record } } };
}

/** `molecule` with its record written for the atoms, bonds and picture it has now, or without one that is broken. */
export function withSettledFlatDrawing(molecule: MoleculeObject): MoleculeObject {
  const record = storedRecord(molecule), positions = flatPositions(molecule);
  if (!record || !positions) return withoutFlatDrawing(molecule);
  return isWrittenFor(record, molecule) && record.seen === pictureKey(molecule) ? molecule : withRecord(molecule, positions);
}

/** The molecule without the record: the picture is what it means. The same object when it has none. */
export function withoutFlatDrawing(molecule: MoleculeObject): MoleculeObject {
  if (molecule.compatibility?.unknown[flatDrawingKey] === undefined) return molecule;
  const { [flatDrawingKey]: _record, ...unknown } = molecule.compatibility.unknown;
  return { ...molecule, compatibility: { ...molecule.compatibility, unknown } };
}

const positionsOf = (atoms: readonly MoleculeAtom[]): Positions => new Map(atoms.map(({ id, x, y }) => [id, [x, y]]));

function middle(points: Iterable<readonly [number, number]>): [number, number] {
  let x = 0, y = 0, count = 0;
  for (const point of points) { x += point[0]; y += point[1]; count++; }
  return count === 0 ? [0, 0] : [x / count, y / count];
}

/** From the middle of the flat drawing to the middle of the picture: the record does not follow a move across the page. */
function offsetToPicture(atoms: readonly MoleculeAtom[], positions: Positions): [number, number] {
  const flat = middle(atoms.map((atom) => positions.get(atom.id)!)), shown = middle(atoms.map(({ x, y }) => [x, y] as const));
  const dx = shown[0] - flat[0], dy = shown[1] - flat[1];
  // Rounding alone must not shift a drawing that never moved.
  return Math.hypot(dx, dy) < SAME_PLACE_PX ? [0, 0] : [dx, dy];
}

const flatMolecules = new WeakMap<MoleculeObject, { atoms: unknown; positions: Positions; flat: MoleculeObject }>();

/**
 * The molecule as it was drawn before it was tilted, about the middle of its present picture, with no depth and no
 * record: what every reading of its stereochemistry reads, and what Clean Up starts from. A molecule that is not
 * tilted is returned as it is.
 */
export function moleculeBeforeTilt(molecule: MoleculeObject): MoleculeObject {
  const positions = flatPositions(molecule);
  if (!positions) return molecule;
  const known = flatMolecules.get(molecule);
  if (known && known.atoms === molecule.atoms && known.positions === positions) return known.flat;
  const [dx, dy] = offsetToPicture(molecule.atoms, positions);
  const { transform, ...rest } = withoutFlatDrawing(molecule);
  const { tiltXDegrees: _x, tiltYDegrees: _y, ...untilted } = transform ?? {};
  const flat = normalizeNativeMoleculeGeometry({ ...rest, ...(transform ? { transform: untilted as MoleculeObject["transform"] } : {}),
    atoms: molecule.atoms.map(({ z: _z, ...atom }) => {
      const [x, y] = positions.get(atom.id)!;
      return { ...atom, x: x + dx, y: y + dy };
    }) } as MoleculeObject);
  flatMolecules.set(molecule, { atoms: molecule.atoms, positions, flat });
  return flat;
}

/**
 * `tilted`, a tilt of `before`, with the drawing from before the first tilt. A later tilt keeps the first record. A tilt
 * that ends on that drawing again needs none: later edits then read what is drawn, as in any flat molecule. It gets the
 * exact positions, so that rounding is no change to anybody. While there is depth from the tilt the record stays, however
 * small the tilt. Depth a file brought (`fileDepth`) is not from the tilt once the angles are back at 0.
 */
export function withFlatDrawingOfTilt(before: MoleculeObject, tilted: MoleculeObject, turnDegrees = 0, fileDepth = false): MoleculeObject {
  const earlier = flatPositions(before);
  let positions = earlier ?? positionsOf(before.atoms);
  if (turnDegrees !== 0) positions = mapped(positions, turnBy(turnDegrees));
  const [dx, dy] = offsetToPicture(tilted.atoms, positions);
  const depth = tilted.atoms.reduce((sum, { z }) => sum + (z ?? 0), 0) / tilted.atoms.length;
  const { tiltXDegrees = 0, tiltYDegrees = 0 } = tilted.transform ?? {};
  const depthIsTheFiles = fileDepth && tiltXDegrees === 0 && tiltYDegrees === 0 && before.transform !== tilted.transform;
  const flatAgain = tilted.atoms.every(({ id, x, y, z }) => {
    const [flatX, flatY] = positions.get(id)!;
    return [flatX + dx - x, flatY + dy - y, depthIsTheFiles ? 0 : (z ?? 0) - depth].every((distance) => Math.abs(distance) < SAME_PLACE_PX);
  });
  if (!flatAgain) return withRecord(tilted, positions);
  const untouched = new Map(before.atoms.map((atom) => [atom.id, atom.z]));
  return normalizeNativeMoleculeGeometry({ ...withoutFlatDrawing(tilted), atoms: tilted.atoms.map(({ z, ...atom }) => {
    const [x, y] = positions.get(atom.id)!, own = earlier ? z : untouched.get(atom.id);
    return { ...atom, x: x + dx, y: y + dy, ...(own === undefined ? {} : { z: own }) };
  }) });
}

/** Whether an edit left the flat drawing where it was: `after` has one if `before` had, and no atom of both moved in it. */
export function keepsFlatDrawing(before: MoleculeObject, after: MoleculeObject): boolean {
  const start = flatPositions(before), end = flatPositions(after);
  return !start || !end ? start === end : [...end].every(([id, [x, y]]) => !start.has(id) || (start.get(id)![0] === x && start.get(id)![1] === y));
}

type PointMap = (x: number, y: number) => [number, number];
const mapped = (positions: Positions, map: PointMap): Positions => new Map([...positions].map(([id, [x, y]]) => [id, map(x, y)]));
const turnBy = (degrees: number): PointMap => {
  const angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  return (x, y) => [x * cos - y * sin, x * sin + y * cos];
};

/** Same value, whatever order the keys of its objects were written in. */
const sameValue = (a: unknown, b: unknown): boolean => {
  const sorted = (_key: string, value: unknown) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => byText(x, y))) : value;
  return JSON.stringify(a, sorted) === JSON.stringify(b, sorted);
};

/**
 * Whether `after` is the whole of tilted `before` moved or turned as one piece, as a drag or Rotate on the canvas does,
 * with its flat drawing taken along exactly: every atom went through one turn and shift with its depth kept, the flat
 * drawing turned by that same angle (it keeps only its shape, so its own place may differ), and the rest of the stored
 * record is the same but for the picture key (`seen`), which follows every commit. A mirror, a stretch, an atom moved on
 * its own, a changed graph or any other change of the record is not this.
 */
export function carriesFlatDrawing(before: MoleculeObject, after: MoleculeObject): boolean {
  const from = storedRecord(before), to = storedRecord(after);
  if (!from || !to || from.graph !== to.graph || from.joined.length > 0 || to.joined.length > 0 ||
      from.positions.size !== to.positions.size || before.atoms.length === 0 || before.atoms.length !== after.atoms.length) return false;
  const beforeRecord = before.compatibility!.unknown[flatDrawingKey], afterRecord = after.compatibility!.unknown[flatDrawingKey];
  const { seen: _seen, atoms: _atoms, ...restBefore } = beforeRecord as FlatDrawing;
  const { seen: _seenAfter, atoms: _atomsAfter, ...restAfter } = afterRecord as FlatDrawing;
  if (!sameValue(restBefore, restAfter) || !sameValue({ ...before.compatibility, unknown: { ...before.compatibility!.unknown, [flatDrawingKey]: null } },
    { ...after.compatibility, unknown: { ...after.compatibility!.unknown, [flatDrawingKey]: null } })) return false;
  const atomsAfter = new Map(after.atoms.map((atom) => [atom.id, atom]));
  if (before.atoms.some(({ id, z }) => atomsAfter.get(id)?.z !== z)) return false;
  // The angle from the two atoms farthest apart in `before`; one atom alone has none to read.
  const [first] = before.atoms;
  const far = before.atoms.reduce((best, atom) => lengthOf([atom.x - first!.x, atom.y - first!.y]) > lengthOf([best.x - first!.x, best.y - first!.y]) ? atom : best, first!);
  const firstAfter = atomsAfter.get(first!.id), farAfter = atomsAfter.get(far.id);
  if (!firstAfter || !farAfter) return false;
  const angle = far === first ? 0 : angleOf([farAfter.x - firstAfter.x, farAfter.y - firstAfter.y]) - angleOf([far.x - first!.x, far.y - first!.y]);
  const turn = turnBy(angle * 180 / Math.PI);
  let magnitude = 1;
  for (const atom of [...before.atoms, ...after.atoms]) magnitude = Math.max(magnitude, Math.abs(atom.x), Math.abs(atom.y));
  for (const points of [from.positions, to.positions]) for (const [x, y] of points.values()) magnitude = Math.max(magnitude, Math.abs(x), Math.abs(y));
  // Rounding of the turn itself, nothing a drawing could be changed by: far below SAME_PLACE_PX.
  const tolerance = 1e-9 * magnitude;
  const rigid = (pairs: readonly (readonly [Point, Point])[]): boolean => {
    const [start] = pairs;
    if (!start) return true;
    const shift = minus(start[1], turn(...start[0]));
    return pairs.every(([was, now]) => lengthOf(minus(now, plus(turn(...was), shift))) <= tolerance);
  };
  const atomPairs = before.atoms.map(({ id, x, y }) => [[x, y], [atomsAfter.get(id)!.x, atomsAfter.get(id)!.y]] as const);
  const recordPairs = [...from.positions].map(([id, point]) => to.positions.has(id) ? [point, to.positions.get(id)!] as const : undefined);
  return recordPairs.every((pair) => pair !== undefined) && rigid(atomPairs) && rigid(recordPairs as (readonly [Point, Point])[]);
}

/** What an operation on the whole molecule did to the page: a turn, a mirror, or a change of size. */
export type WholeMoleculeMotion =
  | { readonly turnDegrees: number }
  | { readonly mirror: "horizontal" | "vertical" }
  | { readonly scaleX: number; readonly scaleY: number };

/**
 * `moved`, the whole of `before` after `motion`, with its flat drawing taken along. A mirror must reach the record, or
 * the molecule would still mean the hand from before the flip. A turn and a change of size only keep the way back at the
 * same angle and size. A stretch in one direction squeezes the picture, as a tilt does, so the record takes the mean size.
 */
export function withFlatDrawingMoved(before: MoleculeObject, moved: MoleculeObject, motion: WholeMoleculeMotion): MoleculeObject {
  const positions = flatPositions(before);
  if (!positions) return moved;
  const size = "scaleX" in motion ? Math.sqrt(motion.scaleX * motion.scaleY) : 1;
  const map: PointMap = "turnDegrees" in motion ? turnBy(motion.turnDegrees)
    : "mirror" in motion ? (x, y) => motion.mirror === "horizontal" ? [-x, y] : [x, -y]
      : (x, y) => [x * size, y * size];
  const next = mapped(positions, map);
  return [...next.values()].every((point) => point.every((value) => Math.abs(value) <= COORDINATE_LIMIT))
    ? withRecord(moved, next) : moved;
}

/**
 * `joined`, holding every atom of `host` and of `absorbed` (on the new ids of `atomIds`), with both flat drawings. The one
 * of `absorbed` gets its place from the bond that joins the two. A part that was never tilted is its own flat drawing.
 */
export function withJoinedFlatDrawings(host: MoleculeObject, absorbed: MoleculeObject, atomIds: ReadonlyMap<string, string>,
  joined: MoleculeObject): MoleculeObject {
  if (!isTilted(host) && !isTilted(absorbed)) return joined;
  const own = isTilted(host) ? storedRecord(host)! : { positions: positionsOf(host.atoms), joined: [] };
  const piece = new Map(moleculeBeforeTilt(absorbed).atoms.map(({ id, x, y }) => [atomIds.get(id) ?? id, [x, y] as const]));
  return withRecord(joined, own.positions, [...own.joined, piece]);
}

const mapMolecules = (document: ChemDraftDocument, map: (molecule: MoleculeObject) => MoleculeObject): ChemDraftDocument => {
  const pages = document.pages.map((page) => {
    const objects = page.objects.map((object): DocumentObject =>
      object.type === "molecule" && object.compatibility?.unknown[flatDrawingKey] !== undefined ? map(object) : object);
    return objects.some((object, index) => object !== page.objects[index]) ? { ...page, objects } : page;
  });
  return pages.some((page, index) => page !== document.pages[index]) ? { ...document, pages } : document;
};

/** What a commit does to the records: each is written for the molecule as it is now (`withSettledFlatDrawing`). */
export const withCommittedFlatDrawings = (document: ChemDraftDocument): ChemDraftDocument => mapMolecules(document, withSettledFlatDrawing);

export const FLAT_DRAWING_DROPPED_CODE = "document.flat_drawing_dropped";

/**
 * A document as read from a file, without the records that do not describe it: broken ones, and those of a molecule that
 * a release without the record edited, moved or flipped. Only then can the picture have changed unseen, so `seen` is
 * asked here and nowhere else. One warning tells the user that these molecules now mean what their picture shows;
 * `source` names the document it is about when an open offers two.
 */
export function openedFlatDrawings(document: ChemDraftDocument, source?: string):
  { document: ChemDraftDocument; warnings: { code: string; message: string; sourceObjectId?: string }[] } {
  const dropped: MoleculeObject[] = [];
  const opened = mapMolecules(document, (molecule) => {
    const record = storedRecord(molecule);
    if (record && isWrittenFor(record, molecule) && record.seen === pictureKey(molecule)) return molecule;
    dropped.push(molecule);
    return withoutFlatDrawing(molecule);
  });
  const named = dropped.filter(drawsStereo);
  if (named.length === 0) return { document: opened, warnings: [] };
  return { document: opened, warnings: [{ code: FLAT_DRAWING_DROPPED_CODE,
    message: `${source ? `${source}: ` : ""}${named.length === 1
      ? "A tilted structure no longer matches its stored flat drawing. It is now read as it is drawn."
      : `${named.length} tilted structures no longer match their stored flat drawings. They are now read as they are drawn.`}`,
    ...(named.length === 1 ? { sourceObjectId: named[0]!.id } : {}) }] };
}

export const WRITTEN_BEFORE_TILT_CODE = "export.written_from_flat_drawing";

/**
 * The line that goes with a text (SMILES, InChI, a name) written from the flat drawing, or none: a molecule that is not
 * tilted, or that has no stereochemistry, reads the same from its picture. `number`: its place in the export, from 1.
 */
export function writtenBeforeTiltWarnings(molecule: MoleculeObject, number: number): ExportWarning[] {
  return isTilted(molecule) && drawsStereo(molecule) ? [{ code: WRITTEN_BEFORE_TILT_CODE, severity: "info", objectId: molecule.id,
    message: `Molecule ${number} is tilted; written from the drawing before the tilt.` }] : [];
}
