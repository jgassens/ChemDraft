/**
 * The Bond tool on a bond of the model: its next order (single, double, triple, single), made by the flat drawing's own
 * function, the hidden drawing and the model changing together. Only chemistry refuses, and only before the engine
 * starts; after that the order is taken and the engine makes of the shape what it can, as with a new carbon
 * (`growCarbon.ts`). A new double bond is drawn with the side the model shows, or marked as open where the model shows
 * none; where the drawing has it the other way round, the drawing's smaller side is mirrored first (`mirror.ts`).
 */
import { isDativeBond, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import type { DeclaredChange } from "./declaredChange";
import { drawnOrder, editedDrawing, flatShape, neighborsOf } from "./editDrawing";
import { messageOf, refused, whole, type EditShape, type EditTools, type EngineMolecule, type Refusal } from "./editEngine";
import { axisProblem, openingEngine } from "./editInput";
import { editedShape, givenHydrogens, timedEdit, type TimedEdit } from "./editShape";
import { at, editGraph, orderOf, ringThrough, sub, unit, withoutDativeToZinc, type EditGraph, type Vec3 } from "./geometry";
import type { EditTimes, GrowNote } from "./growCarbon";
import { rowsEnded } from "./ledger";
import type { Referred } from "./mirror";
import { bondSided, classedGraph, handedRun, statesSide } from "./setBondOrderGroups";
import {
  inLine, loweredHeavy, loweredShape, openPlaces, planeBeyond, raisedShape, ringBent, ringTwisted, shownSide, staggered, STRAIGHT_RING, TRANS_RING,
  type BondOrderValue, type OrderShapeInput, type SideSign
} from "./setBondOrderShape";
import { ZINC_HYDROGEN, zincBondRefusal } from "./zincEdit";

export { READING_LIMIT_MS } from "./editShape";
export { mirrorProblem } from "./mirror";
export type { BondOrderValue } from "./setBondOrderShape";

export type BondSide = "cis" | "trans" | "either";

export type NextBondOrder =
  /**
   * What a click makes of the bond. `skipped`: an order in between that does not fit, and why. `side`: what the model
   * shows for a new double bond that can be cis or trans; left out where it can't be, or where that isn't certain.
   */
  | { status: "next"; from: BondOrderValue; order: BondOrderValue; skipped?: { order: BondOrderValue; reason: string }; side?: BondSide }
  | Refusal;

export interface SetBondOrderInput {
  molecule: MoleculeObject;
  shape: EditShape;
  bondId: string;
  /** The next one that fits, by default. */
  order?: BondOrderValue;
  tools: EditTools;
  signal?: AbortSignal;
  timeLimitMs?: number;
  /** As in growCarbon. */
  settle?: boolean;
  onStart?: (start: { molecule: MoleculeObject; shape: EditShape }) => void;
  /** Something else in the document refers to one of these atoms or bonds: they are not mirrored. */
  referred?: Referred;
}

export type SetBondOrderResult =
  | {
    status: "set"; molecule: MoleculeObject; order: BondOrderValue; side?: BondSide;
    /** The start shown first, and what is kept once settled, as in growCarbon. In both: the hydrogens that stay in their old order, then the new ones. */
    shape: EditShape; settled?: EditShape; resting: boolean; settleOn: boolean; note?: GrowNote; times: EditTimes;
    /** A mark elsewhere was taken out: it came to state a side the model doesn't show. */
    markDropped?: boolean;
    /** The added hydrogens of the input's shape that the edit took, by index. */
    gone: readonly number[];
    /** What changed, for the final check (`declaredChange`), against the input's drawing or, when mirrored, against `mirrored.molecule`. */
    declared: DeclaredChange;
    /** The drawing with the smaller side mirrored over these bonds first, when the model shows a double bond the other way round. */
    mirrored?: { molecule: MoleculeObject; over: readonly string[] };
  }
  | Refusal;

const ORDERS: readonly BondOrderValue[] = ["single", "double", "triple"];
const linesOf = (order: string) => ORDERS.indexOf(order as BondOrderValue) + 1;

const RING_SIDE = "the model shows the new double bond the other way round from the drawing, and in a ring the drawing can't be turned to match";
const RING_TRANS = "the ring is bent so that the new double bond would be trans, and it is too small for that";

/** The bond, its ends and what the gate read; `left` and `right`: the drawn neighbors of each end, the bigger branch first. */
interface Bond { bond: MoleculeBond; a: number; b: number; left: number[]; right: number[]; engine: EngineMolecule; from: BondOrderValue }

/** The bond to change, or why this molecule or bond can't be edited, whatever the order. Throws for what `openingEngine` refuses. */
function openBond(molecule: MoleculeObject, shape: EditShape, bondId: string): Bond | Refusal {
  const bond = molecule.bonds.find(each => each.id === bondId);
  if (!bond) return refused("the bond is not in this molecule");
  if (bond.order === "hydrogen") return refused("a hydrogen bond has no order to change");
  const engine = openingEngine(molecule, shape, true);
  if (molecule.rotation) return refused("a tilted drawing can't be edited in 3D yet");
  if (isDativeBond(bond)) return refused("a dative bond can't change its order in 3D");
  if (!linesOf(bond.order)) return refused(`a bond stored as ${bond.order} can't change its order in 3D`);
  const [a, b] = [bond.fromAtomId, bond.toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
  const zinc = zincBondRefusal(engine.graph, a, b);
  if (zinc) return refused(zinc);
  for (const i of [a, b]) {
    const atom = molecule.atoms[i]!;
    const name = `${atom.element}${i + 1}`;
    if (engine.standIns.includes(i) || atom.labelLiteral || atom.labelAsGroup) return refused(`${name} is a typed label`);
    if (atom.hydrogenCount !== undefined) return refused(`${name} has a stated hydrogen count`);
    if (atom.markRadicals) return refused(`${name} has an unpaired electron`);
    if (["S", "P", "Se", "As"].includes(atom.element) &&
      molecule.bonds.some(each => each.fromAtomId === atom.id && ["wedge", "hashed", "wavy"].includes(each.display?.bondStyle ?? ""))) {
      return refused(`${name} carries a wedge or hashed bond`);
    }
  }
  const { left, right } = neighborsOf(engine.graph, molecule.atoms.length, a, b);
  return { bond, a, b, left, right, engine, from: bond.order as BondOrderValue };
}

/** The drawing with `order`, or why that order does not fit: too few hydrogens at an end, or a straight atom in a small ring. */
function fitting(molecule: MoleculeObject, shape: EditShape, { bond, a, b, engine, from }: Bond, order: BondOrderValue): MoleculeObject | Refusal {
  if (order === from) return refused(`the bond is ${order} already`);
  const lines = linesOf(order) - linesOf(from);
  const name = (i: number) => `${molecule.atoms[i]!.element}${i + 1}`;
  for (const i of [a, b]) {
    const free = shape.hydrogenParents.filter(parent => parent === i).length;
    if (free < lines) return refused(free ? `${name(i)} has only one free place for a bond` : `${name(i)} already has all its bonds`);
  }
  const ring = ringThrough(engine.graph, a, b).length;
  if (ring > 0 && ring < STRAIGHT_RING) {
    if (order === "triple") return refused("the ring is too small for a triple bond");
    const straight = (end: number, other: number) => ["C", "N", "Si"].includes(engine.graph.elements[end]!) &&
      engine.graph.neighbors[end]!.some(i => i !== other && orderOf(engine.graph, end, i) === "double");
    if (order === "double" && (straight(a, b) || straight(b, a))) return refused("the ring is too small for two double bonds on one atom");
  }
  const drawn = drawnOrder(molecule, bond.id, order);
  if ("status" in drawn) return drawn;
  const [was, now] = [drawnHydrogenCounts(molecule), drawnHydrogenCounts(drawn)];
  const wrong = [a, b].find(i => now[i] === undefined || now[i] !== was[i]! - lines);
  // A nitrogen on the zinc that comes to stand between two double bonds is drawn without its hydrogen.
  if (engine.graph.zincs && wrong === undefined && now.some((count, i) => i !== a && i !== b && count !== was[i])) return refused(ZINC_HYDROGEN);
  return wrong === undefined ? drawn : refused(`${name(wrong)} would not have the right number of hydrogens`);
}

/** The model's graph after the change, but for the numbers of the hydrogens. */
function orderedGraph(graph: EditGraph, drawnCount: number, a: number, b: number, order: BondOrderValue): EditGraph {
  const lines = linesOf(order) - linesOf(orderOf(graph, a, b)!);
  const gone = new Set([a, b].flatMap(end => graph.neighbors[end]!.filter(i => i >= drawnCount).slice(0, Math.max(0, lines))));
  const added = [a, b].flatMap(end => Array<number>(Math.max(0, -lines)).fill(end));
  return editGraph([...graph.elements, ...added.map(() => "H")], [
    ...graph.bonds.filter(bond => !gone.has(bond.a) && !gone.has(bond.b))
      .map(bond => [a, b].includes(bond.a) && [a, b].includes(bond.b) ? { ...bond, order } : bond),
    ...added.map((end, k) => ({ a: end, b: graph.elements.length + k, order: "single" }))
  ]);
}

/** The order asked for, or the next one that fits, with its drawing. */
function plannedOrder(molecule: MoleculeObject, shape: EditShape, open: Bond, asked?: BondOrderValue) {
  const at = linesOf(open.from);
  let skipped: { order: BondOrderValue; reason: string } | undefined;
  for (const order of asked ? [asked] : [ORDERS[at % 3]!, ORDERS[(at + 1) % 3]!]) {
    const drawn = fitting(molecule, shape, open, order);
    if (!("status" in drawn)) {
      const { engine: { graph }, a, b } = open;
      const problem = handedRun(molecule, drawn, [a, b]) ?? axisProblem(graph, orderedGraph(graph, molecule.atoms.length, a, b, order));
      return problem ? refused(problem) : { order, drawn, skipped };
    }
    // The first order's reason is the one that says why nothing fits.
    skipped ??= { order, reason: drawn.reason };
  }
  return refused(skipped!.reason);
}

/**
 * What a new double bond that can be cis or trans is drawn as: the side the model shows (none from a triple bond, whose
 * ends are straight), or either. `mirror`: the drawing has it the other way round. Refused where a ring can't be drawn so.
 */
function newSide(molecule: MoleculeObject, shape: EditShape, { bond, a, b, left, right, engine, from }: Bond): { side?: SideSign; mirror: boolean } | Refusal {
  const model = from === "triple" ? undefined : shownSide(shape.drawn, a, b, left, right);
  // A wavy bond that stays at an end reads as open: the drawing can't state the side, whatever the model shows. The marks at
  // the ends' own narrow ends go with the change.
  const goes = molecule.bonds.filter(each => [bond.fromAtomId, bond.toAtomId].includes(each.fromAtomId)).map(each => each.id);
  const drawing = statesSide(molecule, bond, goes) ? shownSide(flatShape(molecule), a, b, left, right) : undefined;
  const ring = ringThrough(engine.graph, a, b);
  if (!ring.length) return model && drawing ? { side: model, mirror: model !== drawing } : { mirror: false };
  // What counts for a small ring is how its own atoms stand, whatever bigger branch hangs on an end.
  // One that only a dative bond to zinc closes is as small as it is by its shape alone.
  const closed = ringThrough(withoutDativeToZinc(engine.graph), a, b);
  const own = [left, right].filter(([first]) => !closed.includes(first!)).length % 2 ? -1 : 1;
  if (model && model * own === -1 && closed.length && closed.length <= TRANS_RING) return refused(RING_TRANS);
  if (model && model !== drawing) return refused(RING_SIDE);
  return { ...(model ? { side: model } : {}), mirror: false };
}

const sideName = (side: SideSign | undefined): BondSide => side === 1 ? "cis" : side === -1 ? "trans" : "either";

/** Whether the new double bond of `drawn` can be cis or trans for certain, without RDKit: each end has two different groups. */
const certainlySided = (drawn: MoleculeObject, { a, b, left, right }: Bond) =>
  left.length > 0 && right.length > 0 && bondSided(drawn, classedGraph(drawn), a, b);

/** Synchronous and without RDKit or the engine: the page asks it when a bond lights up. */
export function nextBondOrder(molecule: MoleculeObject, shape: EditShape, bondId: string): NextBondOrder {
  try {
    const open = openBond(molecule, shape, bondId);
    if ("status" in open) return open;
    const plan = plannedOrder(molecule, shape, open);
    if ("status" in plan) return plan;
    const { order, skipped, drawn } = plan;
    const sided = order === "double" && certainlySided(drawn, open) ? newSide(molecule, shape, open) : undefined;
    if (sided && "status" in sided) return sided;
    return { status: "next", from: open.from, order, ...(skipped ? { skipped } : {}), ...(sided ? { side: sideName(sided.side) } : {}) };
  } catch (error) {
    return refused(messageOf(error));
  }
}

/** Changes the order of one bond of the model; see the head of this file. */
export async function setBondOrder(input: SetBondOrderInput): Promise<SetBondOrderResult> {
  const { molecule, shape, bondId, tools } = input;
  return timedEdit<Extract<SetBondOrderResult, { status: "set" }>>(input, async run => {
    const open = openBond(molecule, shape, bondId);
    if ("status" in open) return open;
    const plan = plannedOrder(molecule, shape, open, input.order);
    if ("status" in plan) return plan;
    const { order } = plan;
    const { engine: before, a, b, left, right } = open;
    const inRing = ringThrough(before.graph, a, b).length > 0;
    const drawing = await editedDrawing({
      molecule, shape, graph: before.graph, referred: input.referred, drawn: plan.drawn, make: (each, either) => drawnOrder(each, bondId, order, either),
      declared: marks => ({ addedCarbons: [], addedBonds: [], changedBond: { id: bondId, order, ...marks } }),
      bond: { id: bondId, ends: [open.bond.fromAtomId, open.bond.toAtomId],
        inRing: ringThrough(withoutDativeToZinc(before.graph), a, b).length > 0, ...(order === "double" ? { side: () => newSide(molecule, shape, open) } : {}) }
    }, run.read);
    if ("status" in drawing) return drawing;
    const { molecule: changed, reading, declared, side, mirrored } = drawing;
    run.timer.lap("flat");

    run.shapeTime();
    const lines = linesOf(order) - linesOf(open.from);
    const shaped: OrderShapeInput = { graph: before.graph, drawnCount: molecule.atoms.length, full: whole(shape), a, b, order, left, right };
    const start = lines > 0 ? raisedShape(shaped, lines, side) : await lowered(shaped, changed, -lines, run, tools);
    let unturned: Float64Array | undefined;
    const kept = await editedShape(run, {
      tools, settle: input.settle === true, molecule, shape, before, changed, reading, start, onStart: input.onStart, piece: a,
      ended: after => rowsEnded(before.graph, after, a, b, start.gone.map(h => molecule.atoms.length + h)),
      cisRings: order === "double",
      // A new double bond in a ring is kept cis or not at all: its start, which stands, may be bent, and says so (the note).
      fits: (full, after) => !(order === "double" && ringBent(after, full, a, b)),
      strained: (full, after) => order === "double" && ringTwisted(after, full, a, b),
      // Turned flat, the smaller side can run through a ring: then the engine flattens the bond itself.
      relief: threaded => {
        // A bond in a ring has no smaller side to turn: what is left to relieve is the fold, which is the better start.
        if (lines < 0 || order !== "double" || (inRing && !threaded)) return undefined;
        const other = raisedShape(shaped, lines, side, start.gone);
        return unturned ??= Float64Array.from([...other.drawn, ...other.hydrogens.flat()]);
      }
    });
    if ("status" in kept) return kept;
    return {
      status: "set", molecule: changed, order, ...(drawing.sided ? { side: sideName(side) } : {}), ...kept, declared,
      ...(mirrored ? { mirrored } : {}), ...(drawing.markDropped ? { markDropped: true } : {})
    };
  });
}

/** The start of a bond that loses lines: each end gets its hydrogens where RDKit has them, or, without its answer, by plain geometry. */
async function lowered(input: OrderShapeInput, changed: MoleculeObject, lines: number, run: TimedEdit, tools: EditTools) {
  const { graph, drawnCount: n, a, b, left, right, order } = input;
  const full = loweredHeavy(input);
  const given = await givenHydrogens(run, tools, changed, graph, full, n, [a, b]);
  const places = (end: number, heavy: readonly number[], other: number): Vec3[] => {
    const count = graph.neighbors[end]!.filter(i => i >= n).length + lines;
    const own = given.flatMap(({ parent, place }) => parent === end ? [place] : []);
    const flat = order === "double" || heavy.some(i => orderOf(graph, end, i) === "double");
    // Beside a double bond that stays, in its plane: RDKit's would follow the way the straight atom happens to be bent.
    const beyond = heavy.find(i => orderOf(graph, end, i) === "double");
    const plane = beyond === undefined ? undefined : planeBeyond(graph, full, end, beyond, unit(sub(at(full, beyond), at(full, end))));
    // A flat atom whose neighbors are in line (a triple bond's end) gives RDKit no direction to put a hydrogen in.
    if (own.length === count && !plane && !(flat && heavy.some(i => inLine(full, i, end, other)))) return own;
    return openPlaces(full, end, [other, ...heavy], count, flat, plane);
  };
  const [atA, atB] = [places(a, left, b), places(b, right, a)];
  // Between two tetrahedral ends, one with hydrogens only: staggered.
  const flat = [...left.map(i => [a, i] as const), ...right.map(i => [b, i] as const)].some(([end, i]) => orderOf(graph, end, i) !== "single");
  if (order !== "single" || flat || (left.length && right.length)) return loweredShape(input, full, [atA, atB]);
  return loweredShape(input, full, left.length ? [atA, staggered(full, b, a, atB, [...left.map(i => at(full, i)), ...atA])]
    : [staggered(full, a, b, atA, [...right.map(i => at(full, i)), ...atB]), atB]);
}
