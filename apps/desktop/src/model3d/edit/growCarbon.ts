/**
 * The Bond tool on an atom of the model: one carbon and one single bond more, made by the flat drawing's own
 * function, in the place of one of the atom's added hydrogens. Every atom whose bonding is unchanged keeps its
 * coordinates exactly, hydrogens included; the new carbon's hydrogens are RDKit's, as every other added hydrogen.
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
import { add, at, bondLength, dihedral, dist, soundShape, sub, unit } from "./geometry";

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
}

export type GrowCarbonResult =
  | { status: "grown"; molecule: MoleculeObject; shape: EditShape; newAtomId: string; settled?: EditShape; resting: boolean; times: EditTimes }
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

/**
 * The flat drawing with one new carbon at `atomId`, made by the app's own function (`1` with a growth plan, as a
 * click draws it). Takes the first direction the flat drawing offers whose new atom and bond touch no other atom or
 * bond, planned with free margins all round: the caller moves the drawing back onto the page. Never a plan that
 * closes onto an existing atom.
 */
type FlatGrowth = { molecule: MoleculeObject; newAtomId: string };
type FlatResult = FlatGrowth | { reason: string };

export function flatGrowth(molecule: MoleculeObject, atomId: string): FlatResult {
  return flatChoices(molecule, atomId).next().value;
}

function* flatChoices(molecule: MoleculeObject, atomId: string): Generator<FlatGrowth, { reason: string }> {
  const atom = molecule.atoms.find(candidate => candidate.id === atomId)!;
  const shifted = {
    ...molecule, x: molecule.x + FLAT_MARGIN, y: molecule.y + FLAT_MARGIN,
    atoms: molecule.atoms.map(a => ({ ...a, x: a.x + FLAT_MARGIN, y: a.y + FLAT_MARGIN }))
  };
  const size = 4 * FLAT_MARGIN;
  const preview = previewNativeMoleculeBondGrowth(shifted, { x: atom.x + FLAT_MARGIN, y: atom.y + FLAT_MARGIN }, size, size, atomId);
  const length = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx;
  const directions = preview?.candidateDirections.filter(d => flatFree(molecule, atom, { x: atom.x + d.x * length, y: atom.y + d.y * length }, length));
  if (!directions?.length) return { reason: `the flat drawing has no free place beside ${atom.element}${molecule.atoms.indexOf(atom) + 1}` };
  const document = createPhase4Document();
  const page = { ...document.pages[0]!, objects: [molecule] };
  const target = { kind: "atom", atomId, distanceToPointer: 0, objectId: molecule.id } as NativeMoleculeDeleteTarget;
  for (const direction of directions) {
    const plan = { newAtomPoint: { x: atom.x + direction.x * length, y: atom.y + direction.y * length }, direction };
    const done = nativeSingleBondHotkeyAtAtomTarget({ ...document, pages: [page] }, target, plan);
    const grown = done.document.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject | undefined;
    const added = grown?.atoms.filter(a => !molecule.atoms.some(old => old.id === a.id)) ?? [];
    if (done.refusal || !grown || added.length !== 1) continue;
    yield { molecule: grown, newAtomId: added[0]!.id };
  }
  return { reason: "the flat drawing refused the bond" };
}

/** Nothing within half a bond of the new atom, nor within a third of one of the new bond, and no bond crossed. */
function flatFree(molecule: MoleculeObject, source: PagePoint & { id: string }, point: PagePoint, length: number): boolean {
  const others = molecule.atoms.filter(a => a.id !== source.id);
  if (others.some(a => Math.hypot(a.x - point.x, a.y - point.y) < length / 2 || segmentDistance(a, source, point) < length / 3)) return false;
  const byId = new Map(molecule.atoms.map(a => [a.id, a]));
  return !molecule.bonds.some(bond => segmentDistance(point, byId.get(bond.fromAtomId)!, byId.get(bond.toAtomId)!) < length / 3 ||
    (bond.fromAtomId !== source.id && bond.toAtomId !== source.id && crosses(source, point, byId.get(bond.fromAtomId)!, byId.get(bond.toAtomId)!)));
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
    if (place === undefined || shape.hydrogenParents[place] !== index) return refused(`${name} has no free place for a bond`);
    const n = molecule.atoms.length;
    const from = at(shape.drawn, index);
    const length = bondLength(before.graph.elements[index]!, "C", "single");
    if (length === undefined) return refused(`${name} has no normal bond length to carbon`);
    const drawn = new Float64Array(3 * n + 3);
    drawn.set(shape.drawn);
    drawn.set(add(from, unit(sub(at(shape.hydrogens, place), from)), length), 3 * n);
    let reason;
    let choice;
    const choices = flatChoices(molecule, atomId);
    while (!choice) {
      checkTime(time);
      const next = choices.next();
      if (next.done) return refused(reason ?? next.value.reason);
      const flat = next.value;
      const grown = flat.molecule;
      const declared = checkedEdit(molecule, grown, { addedCarbons: [flat.newAtomId], addedBonds: [[atomId, flat.newAtomId]] });
      if (declared) return refused(declared);
      if (grown.atoms[n]?.id !== flat.newAtomId) return refused("the flat drawing reordered its atoms");
      const reading = await drawingCheck(tools, grown, time);
      const change = drawingChange(original, reading, grown, [atomId], true);
      if (change) return refused(change);
      const strict = reading.check;
      const problem = strict(drawn);
      if (!problem) {
        choice = { ...flat, strict };
        break;
      }
      reason = `the model doesn't match the new drawing: ${problem}`;
    }
    const { molecule: grown, newAtomId, strict } = choice;
    lap("flat");
    checkTime(time);
    const standIn = atomPullStandIns(grown, serializeEngine3dMolfile(grown, []));
    const outcome = await bounded((tools.placeHydrogens ?? workerHydrogens)(standIn.molfile, drawn.slice(), time.signal), time.signal, time.left());
    checkTime(time);
    if (outcome.status !== "placed") return refused(`hydrogens could not be placed${outcome.status === "failed" ? `: ${outcome.message}` : ""}`);
    const kept = shape.hydrogenParents.flatMap((_, h) => h === place ? [] : [h]);
    const fresh = outcome.placement.parents.flatMap((parent, h) => parent === n ? [h] : []);
    const hydrogens = Float64Array.from([...kept.flatMap(h => at(shape.hydrogens, h)), ...fresh.flatMap(h => at(outcome.placement.coords, h))]);
    const parents = [...kept.map(h => shape.hydrogenParents[h]!), ...fresh.map(() => n)];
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
    const check = (full: Float64Array) => soundShape(after.graph, full) ?? stereoChange(before, opening, asBefore(full));
    const startProblem = check(whole(start));
    if (startProblem) return refused(startProblem);
    lap("checks");
    const engine = await engineShape(tools, after, whole(start), time, input.settle === true,
      () => input.onStart?.({ molecule: grown, shape: start, newAtomId }));
    times.engineOpen = engine.openMs;
    if (input.settle) {
      times.settle = engine.settleMs;
      mark = performance.now();
      const settledProblem = strict(engine.shape.slice(0, drawn.length)) ?? check(engine.shape);
      lap("settledChecks");
      if (time.canceled) return refused("the edit was canceled");
      if (settledProblem) return refused(`the settled shape is not sound: ${settledProblem}`);
    }
    if (input.signal?.aborted) return refused("the edit was canceled");
    return {
      status: "grown", molecule: grown, shape: start, newAtomId, resting: engine.resting, times,
      ...(input.settle ? { settled: split(engine.shape, n + 1, parents) } : {})
    };
  } catch (error) {
    return refused(failure(time, error));
  } finally {
    time.end();
  }
}
