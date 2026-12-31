/**
 * The Bond tool on an atom of the model: one carbon and one single bond more, made by the flat drawing's own
 * function, in the place of the added hydrogen clicked. An element key can put an atom of its element there instead
 * (`element`), which is that element from the first reading on: a CHF center exists only with the fluorine. Only
 * chemistry refuses, and only before the engine starts; after that the bond is taken and the engine makes room as it can.
 * Every atom whose bonding is unchanged keeps its start coordinates exactly, hydrogens included; the new atom's hydrogens
 * are RDKit's, as every other added hydrogen.
 *
 * A zinc gives no hydrogen for a new partner: the partner stands in the freest place at it (`zincPlace`). The Dative Bond
 * tool on a donor puts a new zinc there (`dative`), held by an arrow from the donor, which keeps its hydrogens: the zinc
 * stands where the donor's lone pair points. What a zinc may hold is asked of the zinc rules, of the drawing after it.
 */
import { chemicalBonds, isMetalSymbol, nativeDrawingStyleFromObjectStyle, type MoleculeObject, type ReservedPartIds } from "@chemdraft/chem-core";
import { nativeElementFromAtomLabel } from "@chemdraft/layout-engine";
import { assertDrawnHydrogenCounts, atomPullStandIns, drawnHydrogenCounts } from "../../atomPull/engineInput";
import { bounded, DeadlinePassed } from "../../atomPull/engineLink";
import {
  createPhase4Document, nativeSingleBondHotkeyAtAtomTarget, previewNativeMoleculeBondGrowth, type NativeMoleculeDeleteTarget, type PagePoint
} from "../../documentWorkflow";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { hasZinc, MODELED_METALS } from "../zinc";
import { drawingChange, NEW_SIDE_UNSEEN } from "./drawingStereo";
import { drawnDative, drawnElement } from "./editDrawing";
import { newAxis, openingEngine } from "./editInput";
import { checkedEdit, type DeclaredChange } from "./declaredChange";
import { equalGroupsExchanged } from "./exchange";
import {
  budget, checkTime, drawingCheck, engineMolecule, engineShape, failure, messageOf, refused, split, stereoChange, whole, workerHydrogens,
  type Budget, type EditShape, type EditTools, type EngineMolecule, type Refusal
} from "./editEngine";
import {
  add, at, bondsAway, bondsAwayWithin, bondThroughRing, cross, dihedral, dist, editBondLength, hydrogenLength, ringThrough, soundShape, sub, turnableBonds, turnSearch,
  unit, VDW, withoutDativeToZinc, type EditGraph, type TurnableBond, type Vec3
} from "./geometry";
import { newPartIds, withNewPartIds } from "./newPartIds";
import { piecesOf } from "./pieces";
import { modelElementRefusal } from "./typedAtom";
import { lonePairDirection, NO_LONE_PAIR, zincChange, zincEditProblem, zincPlace } from "./zincEdit";

/** Milliseconds: the flat place, the 3D place with hydrogens, the start's checks, the engine's acceptance, the settle and its checks. */
export interface EditTimes { flat?: number; shape?: number; checks?: number; engineOpen?: number; settle?: number; settledChecks?: number }

export interface GrowCarbonInput {
  molecule: MoleculeObject;
  shape: EditShape;
  atomId: string;
  /** The new atom's element, as an element key names it; a carbon when left out. */
  element?: string;
  /** The new atom's charge (a typed "O-"); none when left out, but for the zinc of `dative`: 2. */
  charge?: number;
  /** The new atom is `element`, a metal the model holds, held by a dative bond from the clicked atom; no hydrogen goes. */
  dative?: true;
  /** The open place: one of the atom's added hydrogens, by its index in `shape`; `defaultGrowPlace` by default. */
  place?: number;
  tools: EditTools;
  signal?: AbortSignal;
  timeLimitMs?: number;
  /** Also settle off screen; the page shows the start meanwhile (`onStart`) and eases into the settled shape. */
  settle?: boolean;
  /** The engine accepted the start shape: called before it settles. */
  onStart?: (start: { molecule: MoleculeObject; shape: EditShape; newAtomId: string }) => void;
  /** The page: flat places whose drawing stays on it come first, then those that fit it once moved back whole. */
  page?: { width: number; height: number };
  /** Something else in the document refers to one of these atoms or bonds: two equal groups are not exchanged there. */
  referred?: (atoms: ReadonlySet<string>, bonds: ReadonlySet<string>) => boolean;
  /** Ids the document still names beyond the molecule's own (`reservedPartIdsInDocument`): the new atom and bond never take one. */
  reserved?: ReservedPartIds;
}

/**
 * What a kept shape still lacks: a bond through a ring or an engine that did not end well (both: the page does not
 * settle on), or atoms crowded or strained.
 */
export type GrowNote = "threaded" | "engine" | "tight";

export type GrowCarbonResult =
  | {
    status: "grown"; molecule: MoleculeObject; newAtomId: string; resting: boolean; times: EditTimes; note?: GrowNote;
    /**
     * The page may settle on from what is kept: only after the clock alone ended a settle with right shapes. After
     * any other end it could walk into a wrong shape without this edit's checks.
     */
    settleOn: boolean;
    /**
     * The start shown first: the new carbon in the clicked hydrogen's place, or, where the engine could not take that,
     * the same with single bonds near the atom turned clear (never a stereo side).
     */
    shape: EditShape;
    /** What is kept, when asked to settle: settled, or the start with the right chemistry the engine could not settle. */
    settled?: EditShape;
    /** The drawing grown from, when not the input's: two equal groups exchanged in their flat places (`exchange.ts`). */
    from?: MoleculeObject;
    /** What changed, for the final check (`declaredChange`), against `from` or the input's drawing. */
    declared: DeclaredChange;
  }
  | Refusal;

/** A label typed in the flat drawing that is more than one element, with or without a charge ("NH3", "OMe"). */
export const typedLabel = (atom: MoleculeObject["atoms"][number]) => atom.labelAsGroup === true ||
  (atom.labelLiteral === true && nativeElementFromAtomLabel(atom.element.trim()) !== atom.element.trim());

/**
 * Why an atom can't be edited in this try-out, or undefined. Full stereo, charges and labels come later. `keepsCharge`: the
 * edit leaves a charge as it is (an element key's, a zinc's new partner, a dative bond), so that a charge is no reason;
 * `dative`: the edit is a dative bond to the zinc, so that a stated mark on the double bond of an imine is no reason.
 * `wideEnd`: the edit joins two pieces, so that the wide end of a wedge or hashed bond is no reason: it is not the center the
 * mark states, and nothing about that center changes. The narrow end and a wavy bond still are.
 */
export function editedAtomRefusal(molecule: MoleculeObject, engine: EngineMolecule, index: number, keepsCharge = false, dative = false, wideEnd = false): string | undefined {
  const atom = molecule.atoms[index]!;
  const name = `${atom.element}${index + 1}`;
  if (molecule.rotation) return "a tilted drawing can't be edited in 3D yet";
  if (engine.standIns.includes(index) || typedLabel(atom)) return `${name} is a typed label`;
  if (atom.formalCharge && !keepsCharge) return `${name} has a charge`;
  if (atom.hydrogenCount !== undefined) return `${name} has a stated hydrogen count`;
  const own = molecule.bonds.filter(bond => bond.fromAtomId === atom.id || bond.toAtomId === atom.id);
  const marked = own.filter(bond => ["wedge", "hashed", "wavy"].includes(bond.display?.bondStyle ?? ""));
  if (marked.some(bond => !wideEnd || bond.display?.bondStyle === "wavy" || bond.fromAtomId === atom.id)) return `${name} carries a wedge or hashed bond`;
  // A dative bond to the zinc leaves the drawing its stereo is read from (`withoutZincDativeBonds`) as it was.
  if (!dative && own.some(bond => bond.stereo)) return `${name} carries a stated stereo mark`;
  return undefined;
}

/**
 * The drawing with one new atom of `element` on `atomId`, at its place, without asking the flat drawing where: enough for
 * the checks of what the change means. `dative`: held by an arrow from `atomId`.
 */
export function sketchGrowth(molecule: MoleculeObject, atomId: string, element: string, charge = 0, dative = false): { molecule: MoleculeObject; newAtomId: string } {
  const [[id], [bond]] = [newPartIds(molecule, "atom", 1), newPartIds(molecule, "bond", 1)];
  const from = molecule.atoms.find(atom => atom.id === atomId)!;
  return {
    newAtomId: id!,
    molecule: {
      ...molecule, atoms: [...molecule.atoms, { id: id!, element, x: from.x, y: from.y, formalCharge: charge }],
      bonds: [...molecule.bonds, { id: bond!, fromAtomId: from.id, toAtomId: id!, order: "single", ...(dative ? { display: { bondStyle: "dashed", dativeArrow: true } } : {}) }]
    }
  };
}

/** What a growth declares: the new atom, its bond, and what of the new atom is not a plain carbon on an ordinary bond. */
export function grownDeclared(atomId: string, newAtomId: string, element = "C", charge = 0, dative = false): DeclaredChange {
  return {
    addedCarbons: [newAtomId], addedBonds: [[atomId, newAtomId]], ...(element === "C" ? {} : { addedElement: element }),
    ...(charge ? { addedCharge: charge } : {}), ...(dative ? { addedDative: true as const } : {})
  };
}

/**
 * Why the atom can't hold a new zinc by a dative bond, or undefined: from the drawing alone, so that a hover can ask it.
 * A carbon has no lone pair, a metal gives none, and the rest is the zinc rules' to say, of the drawing with the zinc.
 */
export function dativeGrowthRefusal(molecule: MoleculeObject, shape: EditShape, atomId: string): string | undefined {
  try {
    const engine = openingEngine(molecule, shape, true);
    const index = molecule.atoms.findIndex(atom => atom.id === atomId);
    if (index < 0) return "the atom is not in this molecule";
    const element = engine.graph.elements[index]!;
    if (element === "C") return NO_LONE_PAIR;
    if (isMetalSymbol(element)) return `${molecule.atoms[index]!.element}${index + 1} is a metal: it takes dative bonds and gives none`;
    const limit = editedAtomRefusal(molecule, engine, index, true, true);
    if (limit) return limit;
    const { molecule: grown, newAtomId } = sketchGrowth(molecule, atomId, MODELED_METALS[0]!, 2, true);
    return zincEditProblem(molecule, grown) ?? checkedEdit(molecule, grown, grownDeclared(atomId, newAtomId, MODELED_METALS[0], 2, true));
  } catch (error) {
    return messageOf(error);
  }
}

/**
 * The open place a click on the middle of the atom takes: opposite the chain (the zigzag place) where the atom has
 * one heavy neighbor with a chain beyond it, else the most open one. Undefined without an added hydrogen.
 */
export function defaultGrowPlace(molecule: MoleculeObject, shape: EditShape, atomId: string): number | undefined {
  const index = molecule.atoms.findIndex(atom => atom.id === atomId);
  const places = shape.hydrogenParents.flatMap((parent, h) => parent === index ? [h] : []);
  if (index < 0 || !places.length) return undefined;
  const n = molecule.atoms.length;
  const full = whole(shape);
  const ids = molecule.atoms.map(atom => atom.id);
  const near = (i: number) => molecule.bonds.flatMap(bond =>
    bond.fromAtomId === ids[i] ? [ids.indexOf(bond.toAtomId)] : bond.toAtomId === ids[i] ? [ids.indexOf(bond.fromAtomId)] : []);
  const heavy = near(index);
  const chain = heavy.length === 1 ? near(heavy[0]!).filter(c => c !== index) : [];
  const score = (h: number) => chain.length
    ? Math.min(...chain.map(c => Math.abs(dihedral(full, n + h, index, heavy[0]!, c))))
    : Math.min(Infinity, ...Array.from({ length: full.length / 3 }, (_, j) => j).filter(j => j !== index && j !== n + h).map(j => dist(full, n + h, j)));
  return places.reduce((best, h) => score(h) > score(best) + 1e-9 ? h : best);
}

/** Under this angle from a partner, a direction at a metal is no free place for another. */
const METAL_GAP = Math.PI / 4;
/** In pixels: two places at a metal this close in freedom are equally free. */
const EQUALLY_FREE = 1;

/**
 * The places tried first for a new atom on a metal, before the drawing's own (the zigzag's 120 degrees would put it near
 * the partners it has): straight opposite its one partner; then, of two to four partners, the free places at right angles
 * to the first, the freest first and of two equally free the one further from the rest of the molecule; from the fifth
 * partner on, the middle of the widest gap, and the others by their width. None for any other atom, or a metal alone.
 */
function metalDirections(molecule: MoleculeObject, atom: MoleculeObject["atoms"][number], length: number): PagePoint[] {
  if (!isMetalSymbol(atom.element)) return [];
  const byId = new Map(molecule.atoms.map(a => [a.id, a]));
  const angles = chemicalBonds(molecule.bonds).flatMap(bond => {
    const other = bond.fromAtomId === atom.id ? byId.get(bond.toAtomId) : bond.toAtomId === atom.id ? byId.get(bond.fromAtomId) : undefined;
    return other ? [Math.atan2(other.y - atom.y, other.x - atom.x)] : [];
  });
  if (!angles.length) return [];
  const rest = molecule.atoms.filter(a => a.id !== atom.id);
  const middle = { x: rest.reduce((sum, a) => sum + a.x, 0) / (rest.length || 1), y: rest.reduce((sum, a) => sum + a.y, 0) / (rest.length || 1) };
  const turn = (angle: number): PagePoint => ({ x: Math.cos(angle), y: Math.sin(angle) });
  const apart = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  const spot = (angle: number): PagePoint => ({ x: atom.x + Math.cos(angle) * length, y: atom.y + Math.sin(angle) * length });
  const far = (angle: number) => Math.hypot(spot(angle).x - middle.x, spot(angle).y - middle.y);
  // Freest first, in pixels of room; of two equally free, the one further from the rest of the molecule.
  const byFreedom = (places: { angle: number; freedom: number }[]) => places
    .sort((a, b) => Math.abs(a.freedom - b.freedom) > EQUALLY_FREE ? b.freedom - a.freedom : far(b.angle) - far(a.angle))
    .map(place => turn(place.angle));
  if (angles.length >= 4) {
    const sorted = [...angles].sort((a, b) => a - b);
    return byFreedom(sorted.map((angle, i) => {
      const gap = (sorted[(i + 1) % sorted.length]! - angle + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
      return { angle: angle + gap / 2, freedom: gap * length };
    }));
  }
  // At right angles to the first partner; the opposite one, where it is the only partner, comes first of all.
  const rights = (angles.length === 1 ? [1, 3] : [1, 2, 3]).map(k => angles[0]! + (k * Math.PI) / 2)
    .filter(angle => angles.every(partner => apart(angle, partner) >= METAL_GAP));
  const places = byFreedom(rights.map(angle => ({ angle, freedom: -crowding(molecule, atom, spot(angle), length) })));
  return angles.length === 1 ? [turn(angles[0]! + Math.PI), ...places] : places;
}

const FLAT_MARGIN = 10_000;
/** Every 15 degrees: the other places, when the drawing's own directions are taken. */
const AROUND = Array.from({ length: 24 }, (_, k) => ({ x: Math.cos((k * Math.PI) / 12), y: Math.sin((k * Math.PI) / 12) }));
/** In bonds: the longer places, for a direction where an atom stands or that lies on a bond. */
const LONGER = [1.5, 2, 3];
/** Milliseconds the search may look for a place on the page while one that fits it once moved back is waiting. */
const SEARCH_MS = 50;

type FlatGrowth = { molecule: MoleculeObject; newAtomId: string };
type Page = { width: number; height: number };
export const NO_ROOM_ON_PAGE = "the page has no room left for the drawing";

/**
 * The flat drawing with one new carbon (or `element`) at `atomId`, made by the app's own function (`1` with a growth plan,
 * as a click draws it), in order: the directions the drawing offers whose new atom and bond touch no other atom or bond
 * (planned with free margins all round), then every other direction from the least to the most crowded, then, longer,
 * the directions where the app's function found an atom (it refuses to hide one) or whose atom or bond would lie on
 * another bond or atom. With `page`, a place whose drawing stays on it comes first, then one that fits it once moved
 * back whole; a drawing bigger than the page never comes. A place that lies on another bond or atom comes after all
 * of those: a drawing that looks bonded wrongly is worse than one that moves. A direction that made a drawing is not
 * tried again, longer or later: its side stays the same. A drawing too big at one bond is bigger at two, but its
 * shorter place that lies on a bond is still tried.
 * The wait for a moved-back place counts only the search's own time, not the caller's between two places.
 * `reserved`: the ids the document still names, which the new atom and bond skip.
 */
export function* flatChoices(molecule: MoleculeObject, atomId: string, page?: Page, element = "C", kind: { charge?: number; dative?: boolean } = {},
  reserved?: ReservedPartIds): Generator<FlatGrowth, { reason: string }> {
  // A new atom never makes a drawing smaller, nor brings it back onto the page: nothing to look for, or nothing to wait for.
  if (page && (molecule.width > page.width || molecule.height > page.height)) return { reason: NO_ROOM_ON_PAGE };
  const past = page !== undefined && pastPage(molecule, page);
  const atom = molecule.atoms.find(candidate => candidate.id === atomId)!;
  const shifted = {
    ...molecule, x: molecule.x + FLAT_MARGIN, y: molecule.y + FLAT_MARGIN,
    atoms: molecule.atoms.map(a => ({ ...a, x: a.x + FLAT_MARGIN, y: a.y + FLAT_MARGIN }))
  };
  const size = 4 * FLAT_MARGIN;
  const preview = previewNativeMoleculeBondGrowth(shifted, { x: atom.x + FLAT_MARGIN, y: atom.y + FLAT_MARGIN }, size, size, atomId);
  const length = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx;
  const theirs = preview?.candidateDirections ?? [];
  const metal = metalDirections(molecule, atom, length);
  const own = metal.length ? [...metal, ...theirs] : theirs;
  const place = (d: PagePoint, k: number) => ({ x: atom.x + d.x * length * k, y: atom.y + d.y * length * k });
  const free = own.filter(d => flatFree(molecule, atom, place(d, 1), length));
  const crowdFirst = (directions: PagePoint[], k: number) => directions
    .map(d => ({ d, crowd: crowding(molecule, atom, place(d, k), length) })).sort((a, b) => a.crowd - b.crowd).map(({ d }) => d);
  const document = createPhase4Document();
  const page0 = { ...document.pages[0]!, objects: [molecule] };
  const target = { kind: "atom", atomId, distanceToPointer: 0, objectId: molecule.id } as NativeMoleculeDeleteTarget;
  const grow = (direction: PagePoint, k: number): FlatGrowth | undefined => {
    const done = nativeSingleBondHotkeyAtAtomTarget({ ...document, pages: [page0] }, target, { newAtomPoint: place(direction, k), direction });
    const made = done.document.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject | undefined;
    const carbon = made && withNewPartIds(molecule, made, reserved);
    const added = carbon?.atoms.filter(a => !molecule.atoms.some(old => old.id === a.id)) ?? [];
    if (done.refusal || !carbon || added.length !== 1) return undefined;
    const newAtomId = added[0]!.id;
    const plain = element === "C" && kind.charge === undefined ? carbon : drawnElement(carbon, newAtomId, element, kind.charge === undefined ? {} : { charge: kind.charge });
    // The Dative tool's arrow, drawn on the new bond from the clicked atom.
    const bondId = carbon.bonds.find(bond => !molecule.bonds.some(old => old.id === bond.id))?.id;
    const grown = plain && kind.dative ? bondId && drawnDative(plain, bondId, atomId) : plain;
    return grown ? { molecule: grown, newAtomId } : undefined;
  };
  // The same direction from the drawing's own list and from the round one is one direction.
  const key = (d: PagePoint) => Math.round(Math.atan2(d.y, d.x) * 1e4);
  const made = new Set<number>();
  const moved: FlatGrowth[] = [];
  const lyingMoved: FlatGrowth[] = [];
  const lying: { direction: PagePoint; k: number }[] = [];
  let tooBig = false;
  let offered = false;
  // A place made, in `direction`: true when its drawing stays on the page; kept in `later` when it fits once moved back.
  // Only a drawing that fits marks its direction done: a shorter place of one too big, lying on a bond, is still tried.
  const onPage = (direction: PagePoint, growth: FlatGrowth, later: FlatGrowth[]): boolean => {
    if (page && (growth.molecule.width > page.width || growth.molecule.height > page.height)) {
      tooBig = true;
      return false;
    }
    made.add(key(direction));
    if (!page || !pastPage(growth.molecule, page) || past) return offered = true;
    later.push(growth);
    return false;
  };
  // Too big for the page with its new atom alone: no drawing need be made to say so, and longer is bigger.
  const tooBigAt = ({ x, y }: PagePoint) => page !== undefined &&
    (Math.max(molecule.x + molecule.width, x) - Math.min(molecule.x, x) > page.width ||
      Math.max(molecule.y + molecule.height, y) - Math.min(molecule.y, y) > page.height);
  // Past this much search time, a place that fits the page once moved back is offered at once; the search goes on after it.
  let spent = 0;
  let since = performance.now();
  const give = function* (growths: FlatGrowth[]) {
    for (const growth of growths) {
      spent += performance.now() - since;
      yield growth;
      since = performance.now();
    }
  };
  let longer: PagePoint[] = [];
  for (const k of [1, ...LONGER]) {
    const now = k === 1 ? [...free, ...crowdFirst([...own, ...AROUND].filter(d => !free.includes(d)), 1)] : crowdFirst(longer, k);
    const tried = new Set<number>();
    longer = [];
    for (const direction of now) {
      if (moved.length && spent + performance.now() - since > SEARCH_MS) {
        offered = true;
        yield* give(moved.splice(0));
      }
      if (made.has(key(direction)) || tried.has(key(direction))) continue;
      tried.add(key(direction));
      // Its shorter place, lying on a bond, is still tried last.
      if (tooBigAt(place(direction, k))) {
        tooBig = true;
        continue;
      }
      if (lies(molecule, atom, place(direction, k), length)) {
        lying.push({ direction, k });
        longer.push(direction);
        continue;
      }
      const growth = grow(direction, k);
      if (!growth) longer.push(direction);
      else if (onPage(direction, growth, moved)) yield* give([growth]);
    }
  }
  if (moved.length) offered = true;
  yield* moved;
  const last = lying.map(({ direction, k }) => ({ direction, k, crowd: crowding(molecule, atom, place(direction, k), length) }))
    .sort((a, b) => a.crowd - b.crowd);
  for (const { direction, k } of last) {
    if (made.has(key(direction))) continue;
    const growth = grow(direction, k);
    if (growth && onPage(direction, growth, lyingMoved)) yield growth;
  }
  if (lyingMoved.length) offered = true;
  yield* lyingMoved;
  return { reason: !offered && tooBig ? NO_ROOM_ON_PAGE : "the drawing refused a new atom in every direction" };
}

export function pastPage(molecule: MoleculeObject, page: Page): boolean {
  const { x, y, width, height } = molecule;
  return x < 0 || y < 0 || x + width > page.width || y + height > page.height;
}

/** Nothing within half a bond of the new atom, nor within a third of one of the new bond, and no bond crossed. */
export function flatFree(molecule: MoleculeObject, source: PagePoint & { id: string }, point: PagePoint, length: number): boolean {
  const others = molecule.atoms.filter(a => a.id !== source.id);
  if (others.some(a => Math.hypot(a.x - point.x, a.y - point.y) < length / 2 || segmentDistance(a, source, point) < length / 3)) return false;
  const byId = new Map(molecule.atoms.map(a => [a.id, a]));
  return !molecule.bonds.some(bond => segmentDistance(point, byId.get(bond.fromAtomId)!, byId.get(bond.toAtomId)!) < length / 3 ||
    (bond.fromAtomId !== source.id && bond.toAtomId !== source.id && crosses(source, point, byId.get(bond.fromAtomId)!, byId.get(bond.toAtomId)!)));
}

/** The new atom on another bond, or another atom on the new bond: it would look bonded to what it is not. */
export function lies(molecule: MoleculeObject, source: PagePoint & { id: string }, point: PagePoint, length: number): boolean {
  const byId = new Map(molecule.atoms.map(a => [a.id, a]));
  return molecule.atoms.some(a => a.id !== source.id && segmentDistance(a, source, point) < length / 4) ||
    molecule.bonds.some(bond => bond.fromAtomId !== source.id && bond.toAtomId !== source.id &&
      segmentDistance(point, byId.get(bond.fromAtomId)!, byId.get(bond.toAtomId)!) < length / 4);
}

/**
 * How much the new atom and bond would crowd the drawing: atoms nearer than a bond, atoms near the new bond and the
 * new atom near other bonds (as much as an atom beside it when on one), and bonds crossed (half that).
 */
export function crowding(molecule: MoleculeObject, source: PagePoint & { id: string }, point: PagePoint, length: number): number {
  const byId = new Map(molecule.atoms.map(a => [a.id, a]));
  let crowd = 0;
  for (const a of molecule.atoms) {
    if (a.id !== source.id) crowd += Math.max(0, length - Math.hypot(a.x - point.x, a.y - point.y)) + Math.max(0, length - 2 * segmentDistance(a, source, point));
  }
  for (const bond of molecule.bonds) {
    if (bond.fromAtomId === source.id || bond.toAtomId === source.id) continue;
    const [from, to] = [byId.get(bond.fromAtomId)!, byId.get(bond.toAtomId)!];
    crowd += Math.max(0, length - 2 * segmentDistance(point, from, to)) + (crosses(source, point, from, to) ? length / 2 : 0);
  }
  return crowd;
}

export function segmentDistance(p: PagePoint, a: PagePoint, b: PagePoint): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
}

export function crosses(a: PagePoint, b: PagePoint, c: PagePoint, d: PagePoint): boolean {
  const side = (p: PagePoint, q: PagePoint, r: PagePoint) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

/** Coordinates past this many Å are nonsense (and the record could not hold them); bonded atoms nearer than this, too. */
const SANE_SIZE = 1e4;
const BOND_FLOOR = 0.5;
/** A settle that ended wrong keeps one of its last frames, looked for briefly. */
const LAST_FRAMES = 16;
const LOOK_BACK_MS = 30;
const SEARCH_TOO_LONG = "finding a place for the new atom took too long";

/**
 * Grows once; if every place failed for the model's side at a double bond the new carbon makes E/Z, and two equal groups
 * at its end make that a matter of where each is drawn, once more from the drawing with the two exchanged in their flat
 * places (`exchange.ts`), every check again. The model, the atom and the hydrogen clicked are the same.
 */
export async function growCarbon(input: GrowCarbonInput): Promise<GrowCarbonResult> {
  const first = await growOnce(input, true);
  if (first.status === "grown" || !first.exchanged) return first.status === "grown" ? first : refused(first.reason);
  const second = await growOnce({ ...input, molecule: first.exchanged }, false);
  if (second.status === "grown") return { ...second, from: first.exchanged };
  // The model did not match the exchanged drawing: the first reason is the true one.
  return refused(second.reason.startsWith("the model doesn't match the drawing") ? first.reason : second.reason);
}

async function growOnce(input: GrowCarbonInput, mayExchange: boolean): Promise<Extract<GrowCarbonResult, { status: "grown" }> | Refusal & { exchanged?: MoleculeObject }> {
  const { molecule, shape, atomId, tools, element = "C" } = input;
  // RDKit's first load (begun when the editor was made) is not the click's time.
  await tools.loaded?.(input.signal);
  let time = budget(input.timeLimitMs, input.signal);
  const timer = editTimer();
  const { times, lap } = timer;
  // Past the gate the bond is taken: what throws there is a defect, not a reason.
  let taken = false;
  try {
    checkTime(time);
    const before = openingEngine(molecule, shape, true);
    const index = molecule.atoms.findIndex(atom => atom.id === atomId);
    if (index < 0) return refused("the atom is not in this molecule");
    const original = await drawingCheck(tools, molecule, time, shape);
    const dative = input.dative === true;
    const onZinc = before.graph.elements[index] === "Zn";
    const charge = input.charge ?? (dative ? 2 : undefined);
    const limit = dative ? (MODELED_METALS.includes(element) ? dativeGrowthRefusal(molecule, shape, atomId) : "only a metal can take a dative bond")
      : modelElementRefusal(element) ?? editedAtomRefusal(molecule, before, index, input.element !== undefined || onZinc) ??
      // What a zinc may hold, of the drawing after: asked only where there is or comes a zinc.
      (hasZinc(molecule) || element === "Zn" ? zincEditProblem(molecule, sketchGrowth(molecule, atomId, element, charge).molecule) : undefined);
    if (limit) return refused(limit);
    const name = `${molecule.atoms[index]!.element}${index + 1}`;
    // A zinc gives no hydrogen for a partner, nor a donor for a dative bond.
    const free = dative || onZinc;
    const place = free ? undefined : input.place ?? defaultGrowPlace(molecule, shape, atomId);
    if (!free && place === undefined) return refused(`${name} already has all its bonds`);
    if (place !== undefined && shape.hydrogenParents[place] !== index) return refused(`the hydrogen clicked is not on ${name}`);
    const n = molecule.atoms.length;
    const from = at(shape.drawn, index);
    const length = editBondLength(before.graph.elements[index]!, element, "single");
    if (length === undefined) return refused(`${name} has no normal bond length to ${element === "C" ? "carbon" : element}`);
    // The new atom goes where the hydrogen clicked points: on a CH2 the two hydrogens are two stereoisomers. A zinc's new
    // partner goes to its freest place, a donor's zinc where its lone pair points.
    const opened = whole(shape);
    const direction = place !== undefined ? unit(sub(at(shape.hydrogens, place), from))
      : dative ? lonePairDirection(opened, index, before.graph.neighbors[index]!) : zincPlace(opened, index, before.graph.neighbors[index]!);
    const drawn = new Float64Array(3 * n + 3);
    drawn.set(shape.drawn);
    drawn.set(add(from, direction, length), 3 * n);
    let reason: string | undefined;
    // A place the model did not match: a truer reason than a new double bond's side the drawing would not show.
    let mismatch: string | undefined;
    let choice;
    // Out of time while looking, the search gets its own time once: the clock is never a reason of meaning.
    let extended = false;
    const outOfTime = (error: unknown) => !time.canceled && (error instanceof DeadlinePassed || time.left() <= 0);
    // Which double bonds could be E or Z before and can after (RDKit's perception, the same for every place): read once,
    // and not at all when none may have a side: each ends in a lone O or S (a carbonyl) or lies in a ring of fewer than
    // eight. Unread, no side may come or go.
    const ids = new Map(molecule.atoms.map((atom, i) => [atom.id, i]));
    const read = withoutDativeToZinc(before.graph);
    const lone = (i: number) => ["O", "S"].includes(read.elements[i]!) && read.neighbors[i]!.length === 1;
    const doubles = molecule.bonds.some(bond => {
      if (bond.order !== "double") return false;
      const [a, b] = [ids.get(bond.fromAtomId)!, ids.get(bond.toAtomId)!];
      const ring = ringThrough(read, a, b).length;
      return !lone(a) && !lone(b) && (ring === 0 || ring >= 8);
    });
    let grownDoubles: { could: ReadonlySet<string>; can: ReadonlySet<string> } | undefined;
    const choices = flatChoices(molecule, atomId, input.page, element, { ...(charge === undefined ? {} : { charge }), dative }, input.reserved);
    let next = choices.next();
    // Every place the drawing offers, until one keeps the drawing's meaning and matches the model.
    while (!choice) {
      if (next.done) {
        const why = (reason === NEW_SIDE_UNSEEN ? mismatch : undefined) ?? reason ?? next.value.reason;
        // A place refused for the model's side at a double bond the new carbon makes E/Z: perhaps only where each is drawn.
        const exchanged = mayExchange && mismatch && grownDoubles ? exchangedFor(molecule, atomId, mismatch, grownDoubles, input.referred) : undefined;
        return { ...refused(why), ...(exchanged ? { exchanged } : {}) };
      }
      const { molecule: grown, newAtomId } = next.value;
      const wrong = checkedEdit(molecule, grown, grownDeclared(atomId, newAtomId, element, charge, dative)) ??
        (grown.atoms[n]?.id !== newAtomId ? "the drawing reordered its atoms" : undefined);
      if (wrong) {
        reason = wrong;
        next = choices.next();
        continue;
      }
      let reading;
      try {
        reading = await drawingCheck(tools, grown, time);
      } catch (error) {
        if (!outOfTime(error)) throw error;
        if (extended) return refused(SEARCH_TOO_LONG);
        // The same place again, on the search's own time.
        extended = true;
        time.end();
        time = budget(input.timeLimitMs, input.signal);
        continue;
      }
      const problem = reading.check(drawn);
      if (doubles) {
        grownDoubles ??= { could: original.possibleDoubles?.() ?? original.doubles, can: reading.possibleDoubles?.() ?? reading.doubles };
      }
      if (problem) mismatch = `the model doesn't match the new drawing: ${problem}`;
      const fault = drawingChange(original, reading, grownDoubles) ?? (problem ? mismatch : undefined);
      if (fault) {
        reason = fault;
        next = choices.next();
      } else choice = { ...next.value, strict: reading.check };
    }
    // A place is found: the 3D shape has its full time, whatever the search took, and the clock only shortens the
    // settle (a methyl of its own, the start kept).
    time.end();
    time = budget(input.timeLimitMs, input.signal);
    const { molecule: grown, newAtomId, strict } = choice;
    lap("flat");
    const standIn = atomPullStandIns(grown, serializeEngine3dMolfile(grown, []));
    const outcome = await bounded((tools.placeHydrogens ?? workerHydrogens)(standIn.molfile, drawn.slice(), time.signal), time.signal, time.left())
      .catch((error: unknown) => {
        if (time.canceled) throw error;
      });
    const kept = shape.hydrogenParents.flatMap((_, h) => h === place ? [] : [h]);
    const fresh = outcome?.status === "placed" ? outcome.placement.parents.flatMap((parent, h) => parent === n ? [at(outcome.placement.coords, h)] : []) : [];
    // Without RDKit's (an error, or the clock), a staggered methyl, or as many of its hydrogens as the new atom has.
    const count = drawnHydrogenCounts(grown)[n] ?? 0;
    const own = fresh.length === count ? fresh : methylHydrogens(drawn, index, n, before.graph.neighbors[index]!, hydrogenLength(element)).slice(0, count);
    const hydrogens = Float64Array.from([...kept.flatMap(h => at(shape.hydrogens, h)), ...own.flat()]);
    const parents = [...kept.map(h => shape.hydrogenParents[h]!), ...own.map(() => n)];
    assertDrawnHydrogenCounts(grown, { coords: hydrogens, parents }, standIn.atoms);
    const start: EditShape = { drawn, hydrogens, hydrogenParents: parents };
    lap("shape");

    const after = engineMolecule(grown, parents);
    const axis = newAxis(before.graph, after.graph);
    if (axis) return refused(axis);
    // The new shape in the old structure's atoms: the new atom stands in the place of the hydrogen it took.
    const asBefore = (full: Float64Array) => Float64Array.from([
      ...full.slice(0, 3 * n),
      ...shape.hydrogenParents.flatMap((_, h) => h === place ? at(full, n) : at(full, n + 1 + kept.indexOf(h)))
    ]);
    const opening = opened;
    const plain = whole(start);
    const sides = (full: Float64Array) => stereoChange(before, opening, asBefore(full));
    const startProblem = sides(plain);
    if (startProblem) return refused(startProblem);
    lap("checks");

    // The gate is passed: the bond is taken. Chemistry is checked on every shape kept; room and strain are not.
    taken = true;
    const zinc = (full: Float64Array) => zincChange(after.graph, full, opening, n, before.graph);
    const right = (full: Float64Array) => usableShape(after.graph, full) &&
      !(strict(full.slice(0, drawn.length)) ?? sides(full) ?? zinc(full) ?? bondThroughRing(after.graph, full));
    const methylAtoms = new Set([n, ...parents.flatMap((parent, h) => parent === n ? [n + 1 + h] : [])]);
    let relieved: Float64Array | undefined;
    const kept3 = await settleAndKeep({
      tools, after, plain, time, settle: input.settle === true, timer, right,
      onStart: begin => input.onStart?.({ molecule: grown, shape: split(begin, n + 1, parents), newAtomId }),
      threaded: full => (zinc(full) ?? bondThroughRing(after.graph, full, new Set([index, ...methylAtoms]))) !== undefined,
      relief: () => relieved ??= relievedStart(after.graph, plain, index, n, methylAtoms, performance.now() + Math.min(100, time.left() / 4)),
      piece: index
    });
    if (!kept3) return refused("the edit was canceled");
    // Never stored, not even as the start that is kept when the engine fails: an atom as near the zinc as a partner.
    const changed = zinc(kept3.keep);
    if (changed) return refused(changed);
    return {
      status: "grown", molecule: grown, shape: split(kept3.shown ?? plain, n + 1, parents), newAtomId, resting: kept3.resting,
      settleOn: kept3.clean && !kept3.resting && piecesOf(grown).length === 1, times, declared: grownDeclared(atomId, newAtomId, element, charge, dative),
      ...(kept3.note ? { note: kept3.note } : {}), ...(input.settle ? { settled: split(kept3.keep, n + 1, parents) } : {})
    };
  } catch (error) {
    if (taken && !time.canceled) throw error;
    return refused(failure(time, error));
  } finally {
    time.end();
  }
}

/** The times of one edit, in laps: each lap counts from the end of the one before (or from `reset`). */
export function editTimer() {
  const times: EditTimes = {};
  let mark = performance.now();
  return {
    times,
    lap: (key: keyof EditTimes) => { const now = performance.now(); times[key] = (times[key] ?? 0) + now - mark; mark = now; },
    reset: () => { mark = performance.now(); }
  };
}

/** A shape can be kept: coordinates of a sane size, and no bonded atoms on top of each other. */
export const usableShape = (graph: EditGraph, full: Float64Array) => full.every(value => Math.abs(value) < SANE_SIZE) &&
  graph.bonds.every(({ a, b }) => dist(full, a, b) > BOND_FLOOR);

export interface KeepInput {
  tools: EditTools;
  after: EngineMolecule;
  /** The start: shown first once the engine accepts it, and kept when nothing the engine gave is right. */
  plain: Float64Array;
  time: Budget;
  settle: boolean;
  timer: ReturnType<typeof editTimer>;
  /** The chemistry of a shape: only right shapes are kept. */
  right: (full: Float64Array) => boolean;
  /** The engine's shape with what its force field can't hold put right; kept when it is right, before the shape itself. */
  mend?: (full: Float64Array) => Float64Array;
  /** The engine accepted the start: the page shows it. What this throws is a defect, never a reason. */
  onStart: (begin: Float64Array) => void;
  /** A start that may not be settled as it is (the new bond through a ring, an atom too near the zinc), and the one tried first then. */
  threaded?: (full: Float64Array) => boolean;
  relief?: () => Float64Array;
  /** The kept shape is strained in a way `soundShape` can't see: it is noted as tight. */
  strained?: (full: Float64Array) => boolean;
  /** The drawn atom whose piece alone settles when the model holds several. */
  piece?: number;
}

export interface Kept {
  /** The start the engine accepted and the page showed; none when the engine took none. */
  shown?: Float64Array;
  keep: Float64Array;
  resting: boolean;
  /** The engine came to rest, or only the clock ended a settle it answered, on a right shape. */
  clean: boolean;
  note?: GrowNote;
}

/**
 * Past the gate: settles and keeps, the edit always stands. The engine opens on the start (or a relieved one), the page
 * shows what it accepted, and of the settle only a right shape is kept: the settled one, or one of its last frames, or
 * the start when nothing the engine gave was right. Undefined: canceled.
 */
export async function settleAndKeep(input: KeepInput): Promise<Kept | undefined> {
  const { tools, after, plain, time, timer, right } = input;
  const { times } = timer;
  const threaded = input.threaded ?? (() => false);
  const relief = input.relief ?? (() => plain);
  let shown: Float64Array | undefined;
  let defect: { error: unknown } | undefined;
  const rightOf = (shape: Float64Array) => {
    const mended = input.mend?.(shape) ?? shape;
    return right(mended) ? mended : mended !== shape && right(shape) ? shape : undefined;
  };
  /**
   * Settles from `begin`. `clean`: the engine came to rest, or only the clock ended a settle it answered, on a right
   * shape. Anything else (an engine error, a wrong or unusable shape, no step answered) keeps the last right frame.
   */
  const settleFrom = async (begin: Float64Array): Promise<{ shape: Float64Array; resting: boolean; clean: boolean } | undefined> => {
    const frames: Float64Array[] = [];
    let engine;
    try {
      engine = await engineShape(tools, after, begin, time, input.settle, () => {
        if (shown) return;
        shown = begin;
        try {
          input.onStart(begin);
        } catch (error) {
          defect = { error };
          throw error;
        }
      }, frame => {
        if (frames.push(frame) > LAST_FRAMES) frames.shift();
      }, input.piece);
    } catch (error) {
      // Only the engine's own failures and the clock are kept from: a cancel or a defect goes on.
      if (defect) throw defect.error;
      if (time.canceled) throw error;
    }
    if (engine) {
      times.engineOpen = (times.engineOpen ?? 0) + engine.openMs;
      times.settle = (times.settle ?? 0) + engine.settleMs;
      timer.reset();
      if (!input.settle) return { shape: engine.shape, resting: engine.resting, clean: true };
      const shape = engine.resting || engine.steps > 0 ? rightOf(engine.shape) : undefined;
      if (shape) return { shape, resting: engine.resting, clean: true };
    }
    const until = performance.now() + LOOK_BACK_MS;
    for (let k = frames.length - 1; k >= 0 && performance.now() < until; k--) {
      const shape = rightOf(frames[k]!);
      if (shape) return { shape, resting: false, clean: false };
    }
    return undefined;
  };
  let kept3 = threaded(plain) ? undefined : await settleFrom(plain);
  if (!kept3 && relief() !== plain) kept3 = await settleFrom(relief());
  // Nothing turns it clear: the engine may still pull the bond out of the ring.
  if (!kept3 && relief() === plain && threaded(plain)) kept3 = await settleFrom(plain);
  timer.lap("settledChecks");
  if (time.canceled) return undefined;
  // Nothing the engine gave was right: the relieved start, or the plain one, whose sides are the drawing's.
  const keep = kept3?.shape ?? (relief() !== plain && right(relief()) ? relief() : plain);
  const clean = kept3?.clean === true;
  const note: GrowNote | undefined = bondThroughRing(after.graph, keep) ? "threaded" : !clean ? "engine"
    : soundShape(after.graph, keep) || input.strained?.(keep) ? "tight" : undefined;
  return { shown, keep, resting: kept3?.resting ?? false, clean, ...(note ? { note } : {}) };
}

/**
 * The drawing that serves a growth refused for `why`, the model's side at a double bond that can be E/Z only through
 * the new carbon: the bond it names, with two equal groups at the end that holds the clicked atom exchanged.
 */
function exchangedFor(molecule: MoleculeObject, atomId: string, why: string, doubles: { could: ReadonlySet<string>; can: ReadonlySet<string> },
  referred?: GrowCarbonInput["referred"]): MoleculeObject | undefined {
  const named = /the (\S+)=(\S+) double bond would change/.exec(why);
  const name = (id: string) => { const i = molecule.atoms.findIndex(atom => atom.id === id); return `${molecule.atoms[i]!.element}${i + 1}`; };
  const bond = named && molecule.bonds.find(each => each.order === "double" && doubles.can.has(each.id) && !doubles.could.has(each.id) &&
    [name(each.fromAtomId), name(each.toAtomId)].sort().join() === [named[1], named[2]].sort().join());
  return bond ? equalGroupsExchanged(molecule, bond.id, atomId, referred) : undefined;
}

/** Three hydrogens on the new atom `c`, staggered against a neighbor of the atom `x` it is bonded to. */
function methylHydrogens(drawn: Float64Array, x: number, c: number, near: readonly number[], length: number): number[][] {
  const axis = unit(sub(at(drawn, c), at(drawn, x)));
  const other = near.find(i => i < c && i !== x);
  const hint: Vec3 = other !== undefined ? sub(at(drawn, other), at(drawn, x)) : Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const v = unit(cross(axis, hint));
  const w = cross(axis, v);
  return [0, 1, 2].map(k => {
    const turn = Math.PI / 3 + (2 * Math.PI * k) / 3;
    const side: Vec3 = [0, 1, 2].map(i => Math.cos(turn) * v[i]! + Math.sin(turn) * w[i]!) as Vec3;
    // 109.5 degrees from the bond to `x`.
    return add(at(drawn, c), unit(add(axis, side, 2 * Math.SQRT2)), length);
  });
}

/** Single bonds near the clicked atom, the new methyl's included, each turned where it most clears the new atoms. */
function relievedStart(graph: EditGraph, full: Float64Array, atom: number, carbon: number, fresh: ReadonlySet<number>, deadline: number): Float64Array {
  const away = bondsAway(graph, atom);
  const near = new Map<number, Set<number>>();
  const crowd = (shape: Float64Array) => {
    let sum = bondThroughRing(graph, shape, new Set([atom, ...fresh])) ? 100 : 0;
    for (const i of fresh) {
      if (!near.has(i)) near.set(i, bondsAwayWithin(graph, i, 2));
      for (let j = 0; j < graph.elements.length; j++) {
        if (fresh.has(j) || near.get(i)!.has(j)) continue;
        const gap = 0.8 * (VDW[graph.elements[i]!]! + VDW[graph.elements[j]!]!) - dist(shape, i, j);
        if (gap > 0) sum += gap * gap;
      }
    }
    return sum;
  };
  const methyl: TurnableBond = { axis: [atom, carbon], moving: [...fresh], angles: [1, 2, 3, 4, 5, 6, 7].map(k => (k * Math.PI) / 12) };
  const bonds = turnableBonds(graph).filter(bond => Math.min(away[bond.axis[0]]!, away[bond.axis[1]]!) <= 3);
  return turnSearch(graph, full, [methyl, ...bonds], crowd, fresh, deadline);
}
