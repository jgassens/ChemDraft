/**
 * The Bond tool on an atom of the model: one carbon and one single bond more, made by the flat drawing's own
 * function, in the place of the added hydrogen clicked. Only chemistry refuses, and only before the engine starts;
 * after that the bond is taken and the engine makes room as it can. Every atom whose bonding is unchanged keeps its
 * start coordinates exactly, hydrogens included; the new carbon's hydrogens are RDKit's, as every other added hydrogen.
 */
import { nativeDrawingStyleFromObjectStyle, type MoleculeObject } from "@chemdraft/chem-core";
import { assertDrawnHydrogenCounts, atomPullStandIns } from "../../atomPull/engineInput";
import { bounded } from "../../atomPull/engineLink";
import {
  createPhase4Document, nativeSingleBondHotkeyAtAtomTarget, previewNativeMoleculeBondGrowth, type NativeMoleculeDeleteTarget, type PagePoint
} from "../../documentWorkflow";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { drawingChange } from "./drawingStereo";
import { newAxis, openingEngine } from "./editInput";
import { declaredChange, type DeclaredChange } from "./declaredChange";
import {
  budget, checkTime, drawingCheck, engineMolecule, engineShape, failure, refused, split, stereoChange, whole, workerHydrogens,
  type EditShape, type EditTools, type EngineMolecule, type Refusal
} from "./editEngine";
import {
  add, at, bondLength, bondsAway, bondsAwayWithin, bondThroughRing, cross, dihedral, dist, soundShape, sub, turnableBonds, turnSearch,
  unit, VDW, type EditGraph, type TurnableBond, type Vec3
} from "./geometry";

/** Milliseconds: the flat place, the 3D place with hydrogens, the start's checks, the engine's acceptance, the settle and its checks. */
export interface EditTimes { flat?: number; shape?: number; checks?: number; engineOpen?: number; settle?: number; settledChecks?: number }

export interface GrowCarbonInput {
  molecule: MoleculeObject;
  shape: EditShape;
  atomId: string;
  /** The open place: one of the atom's added hydrogens, by its index in `shape`; `defaultGrowPlace` by default. */
  place?: number;
  tools: EditTools;
  signal?: AbortSignal;
  timeLimitMs?: number;
  /** Also settle off screen; the page shows the start meanwhile (`onStart`) and eases into the settled shape. */
  settle?: boolean;
  /** The engine accepted the start shape: called before it settles. */
  onStart?: (start: { molecule: MoleculeObject; shape: EditShape; newAtomId: string }) => void;
  /** The page, when the drawing is seen (Both): flat places that stay on it come first. */
  page?: { width: number; height: number };
}

/** What a kept shape still lacks: a bond through a ring, no settle by the engine, or atoms crowded or strained. */
export type GrowNote = "threaded" | "engine" | "tight";

export type GrowCarbonResult =
  | {
    status: "grown"; molecule: MoleculeObject; newAtomId: string; resting: boolean; times: EditTimes; note?: GrowNote;
    /** The start shown first: the new carbon in the clicked hydrogen's place. */
    shape: EditShape;
    /** What is kept, when asked to settle: settled, or the start with the right chemistry the engine could not settle. */
    settled?: EditShape;
  }
  | Refusal;

/** Why an atom can't be edited in this try-out, or undefined. Full stereo, charges and labels come later. */
export function editedAtomRefusal(molecule: MoleculeObject, engine: EngineMolecule, index: number): string | undefined {
  const atom = molecule.atoms[index]!;
  const name = `${atom.element}${index + 1}`;
  if (molecule.rotation) return "a tilted drawing can't be edited in 3D yet";
  if (engine.standIns.includes(index) || atom.labelLiteral || atom.labelAsGroup) return `${name} is a typed label`;
  if (atom.formalCharge) return `${name} has a charge`;
  if (atom.hydrogenCount !== undefined) return `${name} has a stated hydrogen count`;
  const own = molecule.bonds.filter(bond => bond.fromAtomId === atom.id || bond.toAtomId === atom.id);
  if (own.some(bond => ["wedge", "hashed", "wavy"].includes(bond.display?.bondStyle ?? ""))) return `${name} carries a wedge or hashed bond`;
  if (own.some(bond => bond.stereo)) return `${name} carries a stated stereo mark`;
  return undefined;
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

const FLAT_MARGIN = 10_000;
/** Every 15 degrees: the other places, when the drawing's own directions are taken. */
const AROUND = Array.from({ length: 24 }, (_, k) => ({ x: Math.cos((k * Math.PI) / 12), y: Math.sin((k * Math.PI) / 12) }));
/** A bond this much longer reaches past a ring of atoms all round. */
const LONGER = 1.5;

/**
 * The flat drawing with one new carbon at `atomId`, made by the app's own function (`1` with a growth plan, as a
 * click draws it), in order: the directions the drawing offers whose new atom and bond touch no other atom or bond
 * (planned with free margins all round: the caller moves the drawing back onto the page), then every other direction
 * from the least to the most crowded, then the same with a longer bond. A place the app's function refuses (an atom
 * there would hide another) is skipped; overlapping lines are fine. With `page`, places that stay on it come first.
 */
type FlatGrowth = { molecule: MoleculeObject; newAtomId: string };
type FlatResult = FlatGrowth | { reason: string };
type Page = { width: number; height: number };

export function flatGrowth(molecule: MoleculeObject, atomId: string, page?: Page): FlatResult {
  return flatChoices(molecule, atomId, page).next().value;
}

function* flatChoices(molecule: MoleculeObject, atomId: string, page?: Page): Generator<FlatGrowth, { reason: string }> {
  const atom = molecule.atoms.find(candidate => candidate.id === atomId)!;
  const shifted = {
    ...molecule, x: molecule.x + FLAT_MARGIN, y: molecule.y + FLAT_MARGIN,
    atoms: molecule.atoms.map(a => ({ ...a, x: a.x + FLAT_MARGIN, y: a.y + FLAT_MARGIN }))
  };
  const size = 4 * FLAT_MARGIN;
  const preview = previewNativeMoleculeBondGrowth(shifted, { x: atom.x + FLAT_MARGIN, y: atom.y + FLAT_MARGIN }, size, size, atomId);
  const length = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx;
  const own = preview?.candidateDirections ?? [];
  const place = (d: PagePoint, k: number) => ({ x: atom.x + d.x * length * k, y: atom.y + d.y * length * k });
  const free = own.filter(d => flatFree(molecule, atom, place(d, 1), length));
  const others = (k: number) => [...own.filter(d => !free.includes(d)), ...AROUND]
    .map(d => ({ d, crowd: crowding(molecule, atom, place(d, k), length) })).sort((a, b) => a.crowd - b.crowd).map(({ d }) => d);
  const document = createPhase4Document();
  const page0 = { ...document.pages[0]!, objects: [molecule] };
  const target = { kind: "atom", atomId, distanceToPointer: 0, objectId: molecule.id } as NativeMoleculeDeleteTarget;
  const offPage: FlatGrowth[] = [];
  let made = false;
  for (const [k, directions] of [[1, () => free], [1, () => others(1)], [LONGER, () => made ? [] : others(LONGER)]] as const) {
    for (const direction of directions()) {
      const plan = { newAtomPoint: place(direction, k), direction };
      const done = nativeSingleBondHotkeyAtAtomTarget({ ...document, pages: [page0] }, target, plan);
      const grown = done.document.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject | undefined;
      const added = grown?.atoms.filter(a => !molecule.atoms.some(old => old.id === a.id)) ?? [];
      if (done.refusal || !grown || added.length !== 1) continue;
      made = true;
      const growth = { molecule: grown, newAtomId: added[0]!.id };
      if (page && pastPage(grown, page)) offPage.push(growth);
      else yield growth;
    }
  }
  yield* offPage;
  return { reason: "the drawing refused a new atom in every direction" };
}

export function pastPage(molecule: MoleculeObject, page: Page): boolean {
  const { x, y, width, height } = molecule;
  return x < 0 || y < 0 || x + width > page.width || y + height > page.height;
}

/** Nothing within half a bond of the new atom, nor within a third of one of the new bond, and no bond crossed. */
function flatFree(molecule: MoleculeObject, source: PagePoint & { id: string }, point: PagePoint, length: number): boolean {
  const others = molecule.atoms.filter(a => a.id !== source.id);
  if (others.some(a => Math.hypot(a.x - point.x, a.y - point.y) < length / 2 || segmentDistance(a, source, point) < length / 3)) return false;
  const byId = new Map(molecule.atoms.map(a => [a.id, a]));
  return !molecule.bonds.some(bond => segmentDistance(point, byId.get(bond.fromAtomId)!, byId.get(bond.toAtomId)!) < length / 3 ||
    (bond.fromAtomId !== source.id && bond.toAtomId !== source.id && crosses(source, point, byId.get(bond.fromAtomId)!, byId.get(bond.toAtomId)!)));
}

/** How much the new atom and bond would crowd the drawing: atoms nearer than a bond, and bonds crossed. */
function crowding(molecule: MoleculeObject, source: PagePoint & { id: string }, point: PagePoint, length: number): number {
  const byId = new Map(molecule.atoms.map(a => [a.id, a]));
  let crowd = 0;
  for (const a of molecule.atoms) {
    if (a.id !== source.id) crowd += Math.max(0, length - Math.hypot(a.x - point.x, a.y - point.y)) + Math.max(0, length / 2 - segmentDistance(a, source, point));
  }
  for (const bond of molecule.bonds) {
    if (bond.fromAtomId !== source.id && bond.toAtomId !== source.id && crosses(source, point, byId.get(bond.fromAtomId)!, byId.get(bond.toAtomId)!)) crowd += length / 2;
  }
  return crowd;
}

function segmentDistance(p: PagePoint, a: PagePoint, b: PagePoint): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
}

function crosses(a: PagePoint, b: PagePoint, c: PagePoint, d: PagePoint): boolean {
  const side = (p: PagePoint, q: PagePoint, r: PagePoint) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

/** Runs `declaredChange` on an edit's own result; a structure that changed more than meant is refused. */
export function checkedEdit(before: MoleculeObject, after: MoleculeObject, declared: DeclaredChange): string | undefined {
  const reason = declaredChange(before, after, declared);
  return reason && `the edit would change more than it should: ${reason}`;
}

/** Of the time limit, what the search for a flat place leaves to the 3D shape once a place was refused. */
const SHAPE_SHARE = 0.4;

export async function growCarbon(input: GrowCarbonInput): Promise<GrowCarbonResult> {
  const { molecule, shape, atomId, tools } = input;
  const time = budget(input.timeLimitMs, input.signal);
  const times: EditTimes = {};
  let mark = performance.now();
  const lap = (key: keyof EditTimes) => { const now = performance.now(); times[key] = (times[key] ?? 0) + now - mark; mark = now; };
  try {
    checkTime(time);
    const before = openingEngine(molecule, shape, true);
    const index = molecule.atoms.findIndex(atom => atom.id === atomId);
    if (index < 0) return refused("the atom is not in this molecule");
    const original = await drawingCheck(tools, molecule, time, shape);
    const limit = editedAtomRefusal(molecule, before, index);
    if (limit) return refused(limit);
    const name = `${molecule.atoms[index]!.element}${index + 1}`;
    const place = input.place ?? defaultGrowPlace(molecule, shape, atomId);
    if (place === undefined) return refused(`${name} already has all its bonds`);
    if (shape.hydrogenParents[place] !== index) return refused(`the hydrogen clicked is not on ${name}`);
    const n = molecule.atoms.length;
    const from = at(shape.drawn, index);
    const length = bondLength(before.graph.elements[index]!, "C", "single");
    if (length === undefined) return refused(`${name} has no normal bond length to carbon`);
    // The carbon goes where the hydrogen clicked points: on a CH2 the two hydrogens are two stereoisomers.
    const drawn = new Float64Array(3 * n + 3);
    drawn.set(shape.drawn);
    drawn.set(add(from, unit(sub(at(shape.hydrogens, place), from)), length), 3 * n);
    let reason: string | undefined;
    let choice;
    const reserve = time.left() * SHAPE_SHARE;
    const choices = flatChoices(molecule, atomId, input.page);
    // Every place the drawing offers, until one keeps the drawing's meaning and matches the model.
    while (!choice) {
      checkTime(time);
      const next = choices.next();
      if (next.done) return refused(reason ?? next.value.reason);
      if (reason && time.left() < reserve) return refused(reason);
      const { molecule: grown, newAtomId } = next.value;
      const wrong = checkedEdit(molecule, grown, { addedCarbons: [newAtomId], addedBonds: [[atomId, newAtomId]] }) ??
        (grown.atoms[n]?.id !== newAtomId ? "the drawing reordered its atoms" : undefined);
      if (wrong) {
        reason = wrong;
        continue;
      }
      // Out of time after a refused place: that place's reason, not the clock's.
      const reading = await drawingCheck(tools, grown, time).catch((error: unknown) => {
        if (reason === undefined || time.canceled) throw error;
      });
      if (!reading) return refused(reason!);
      const problem = reading.check(drawn);
      const fault = drawingChange(original, reading, grown, [atomId], true) ??
        (problem ? `the model doesn't match the new drawing: ${problem}` : undefined);
      if (fault) reason = fault;
      else choice = { ...next.value, strict: reading.check };
    }
    const { molecule: grown, newAtomId, strict } = choice;
    lap("flat");
    checkTime(time);
    const standIn = atomPullStandIns(grown, serializeEngine3dMolfile(grown, []));
    const outcome = await bounded((tools.placeHydrogens ?? workerHydrogens)(standIn.molfile, drawn.slice(), time.signal), time.signal, time.left())
      .catch((error: unknown) => {
        if (time.canceled) throw error;
      });
    const kept = shape.hydrogenParents.flatMap((_, h) => h === place ? [] : [h]);
    const fresh = outcome?.status === "placed" ? outcome.placement.parents.flatMap((parent, h) => parent === n ? [at(outcome.placement.coords, h)] : []) : [];
    // Without RDKit's (an error, or the clock), a staggered methyl: the carbon has one bond and three hydrogens.
    const methyl = fresh.length === 3 ? fresh : methylHydrogens(drawn, index, n, before.graph.neighbors[index]!);
    const hydrogens = Float64Array.from([...kept.flatMap(h => at(shape.hydrogens, h)), ...methyl.flat()]);
    const parents = [...kept.map(h => shape.hydrogenParents[h]!), n, n, n];
    assertDrawnHydrogenCounts(grown, { coords: hydrogens, parents }, standIn.atoms);
    const start: EditShape = { drawn, hydrogens, hydrogenParents: parents };
    lap("shape");

    const after = engineMolecule(grown, parents);
    const axis = newAxis(before.graph, after.graph);
    if (axis) return refused(axis);
    // The new shape in the old structure's atoms: the new carbon stands in the place of the hydrogen it took.
    const asBefore = (full: Float64Array) => Float64Array.from([
      ...full.slice(0, 3 * n),
      ...shape.hydrogenParents.flatMap((_, h) => h === place ? at(full, n) : at(full, n + 1 + kept.indexOf(h)))
    ]);
    const opening = whole(shape);
    const plain = whole(start);
    const sides = (full: Float64Array) => stereoChange(before, opening, asBefore(full));
    const startProblem = sides(plain);
    if (startProblem) return refused(startProblem);
    lap("checks");

    // The gate is passed: the bond is taken. Chemistry is checked on every shape kept; room and strain are not.
    const right = (full: Float64Array) => !(strict(full.slice(0, drawn.length)) ?? sides(full) ?? bondThroughRing(after.graph, full));
    const methylAtoms = new Set([n, ...parents.flatMap((parent, h) => parent === n ? [n + 1 + h] : [])]);
    const threaded = (full: Float64Array) => bondThroughRing(after.graph, full, new Set([index, ...methylAtoms])) !== undefined;
    let shown: Float64Array | undefined;
    let engineFailed = false;
    const settleFrom = async (begin: Float64Array): Promise<{ shape: Float64Array; resting: boolean } | undefined> => {
      const frames: Float64Array[] = [];
      try {
        const engine = await engineShape(tools, after, begin, time, input.settle === true, () => {
          if (shown) return;
          shown = begin;
          input.onStart?.({ molecule: grown, shape: split(begin, n + 1, parents), newAtomId });
        }, frame => frames.push(frame));
        times.engineOpen = (times.engineOpen ?? 0) + engine.openMs;
        times.settle = (times.settle ?? 0) + engine.settleMs;
        mark = performance.now();
        if (!input.settle || right(engine.shape)) return { shape: engine.shape, resting: engine.resting };
      } catch (error) {
        if (time.canceled) throw error;
        engineFailed = true;
      }
      // A settle that ended wrong, failed or ran out of time: its last right frame.
      const frame = frames.reverse().find(right);
      if (!frame) engineFailed = true;
      return frame && { shape: frame, resting: false };
    };
    let relieved: Float64Array | undefined;
    const relief = () => relieved ??= relievedStart(after.graph, plain, index, n, methylAtoms, performance.now() + Math.min(100, time.left() / 4));
    let kept3 = threaded(plain) ? undefined : await settleFrom(plain);
    if (!kept3 && relief() !== plain) kept3 = await settleFrom(relief());
    // Nothing turns it clear: the engine may still pull the bond out of the ring.
    if (!kept3 && relief() === plain && threaded(plain)) kept3 = await settleFrom(plain);
    lap("settledChecks");
    if (time.canceled) return refused("the edit was canceled");
    // Nothing the engine gave was right: the relieved start, or the plain one, whose sides are the hydrogen's.
    const keep = kept3?.shape ?? (relief() !== plain && right(relief()) ? relief() : plain);
    const note: GrowNote | undefined = bondThroughRing(after.graph, keep) ? "threaded" : engineFailed && !kept3 ? "engine"
      : soundShape(after.graph, keep) ? "tight" : undefined;
    return {
      status: "grown", molecule: grown, shape: split(shown ?? plain, n + 1, parents), newAtomId, resting: kept3?.resting ?? false, times,
      ...(note ? { note } : {}), ...(input.settle ? { settled: split(keep, n + 1, parents) } : {})
    };
  } catch (error) {
    return refused(failure(time, error));
  } finally {
    time.end();
  }
}

/** Three hydrogens on the new carbon `c`, staggered against a neighbor of the atom `x` it is bonded to. */
function methylHydrogens(drawn: Float64Array, x: number, c: number, near: readonly number[]): number[][] {
  const axis = unit(sub(at(drawn, c), at(drawn, x)));
  const other = near.find(i => i < c && i !== x);
  const hint: Vec3 = other !== undefined ? sub(at(drawn, other), at(drawn, x)) : Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const v = unit(cross(axis, hint));
  const w = cross(axis, v);
  return [0, 1, 2].map(k => {
    const turn = Math.PI / 3 + (2 * Math.PI * k) / 3;
    const side: Vec3 = [0, 1, 2].map(i => Math.cos(turn) * v[i]! + Math.sin(turn) * w[i]!) as Vec3;
    // 109.5 degrees from the bond to `x`.
    return add(at(drawn, c), unit(add(axis, side, 2 * Math.SQRT2)), 1.09);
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
