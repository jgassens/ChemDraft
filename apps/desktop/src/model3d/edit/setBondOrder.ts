/**
 * The Bond tool on a bond of the model: its next order (single, double, triple, single), made by the flat drawing's own
 * function, the hidden drawing and the model changing together. Only chemistry refuses, and only before the engine
 * starts; after that the order is taken and the engine makes of the shape what it can, as with a new carbon
 * (`growCarbon.ts`). A new double bond is drawn with the side the model shows, or marked as open where the model shows
 * none; where the drawing has it the other way round, the drawing's smaller side is mirrored first (`mirror.ts`).
 */
import { isDativeBond, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { assertDrawnHydrogenCounts, atomPullStandIns, drawnHydrogenCounts } from "../../atomPull/engineInput";
import { bounded } from "../../atomPull/engineLink";
import {
  applyNativeMoleculeBondOrderValueTarget, createPhase4Document, nativeBondOrderTargetRefusal, type NativeBondOrderTarget
} from "../../documentWorkflow";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { stable, withoutMark, type DeclaredChange } from "./declaredChange";
import { drawingChange, NEW_SIDE_UNSEEN, type DrawingStereo } from "./drawingStereo";
import {
  budget, checkTime, drawingCheck, engineMolecule, failure, messageOf, refused, split, whole, workerHydrogens,
  type EditShape, type EditTools, type EngineMolecule, type Refusal
} from "./editEngine";
import { newAxis, openingEngine, transRing } from "./editInput";
import { at, bondThroughRing, editGraph, onOnePoint, orderOf, protectedAxis, ringThrough, sideOf, sub, unit, withoutDativeToZinc, type EditGraph, type Vec3 } from "./geometry";
import { checkedEdit, editTimer, settleAndKeep, usableShape, type EditTimes, type GrowNote } from "./growCarbon";
import { doubleBondRuns, ledgerChange, rowsEnded, runRow, sides } from "./ledger";
import { mirroredOver, type Referred } from "./mirror";
import { bondSided, classedGraph, statesSide, twoGroups } from "./setBondOrderGroups";
import {
  hydrogensApart, inLine, loweredHeavy, loweredShape, openPlaces, planeBeyond, raisedShape, ringBent, ringTwisted, shownSide, squaredRuns, staggered, STRAIGHT_RING, TRANS_RING,
  type BondOrderValue, type OrderShapeInput, type SideSign
} from "./setBondOrderShape";
import { ZINC_HYDROGEN, zincBondRefusal, zincChange } from "./zincEdit";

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
    /** The added hydrogens of the input's shape that the edit took, by index. */
    gone: readonly number[];
    /** What changed, for the final check (`declaredChange`), against the input's drawing or, when mirrored, against `mirrored.molecule`. */
    declared: DeclaredChange;
    /** The drawing with the smaller side mirrored over these bonds first, when the model shows a double bond the other way round. */
    mirrored?: { molecule: MoleculeObject; over: readonly string[] };
  }
  | Refusal;

/**
 * Milliseconds a reading of the drawing may take: a limit of its own, so long that only a reading that never comes meets
 * it. The edit's time limit is for the settle; no clock decides whether the order is taken.
 */
export const READING_LIMIT_MS = 30_000;

const ORDERS: readonly BondOrderValue[] = ["single", "double", "triple"];
const linesOf = (order: string) => ORDERS.indexOf(order as BondOrderValue) + 1;

const HANDED_RUN = "a chain of double bonds whose two ends give it a side can't be edited in 3D";
const RING_SIDE = "the model shows the new double bond the other way round from the drawing, and in a ring the drawing can't be turned to match";
const RING_TRANS = "the ring is bent so that the new double bond would be trans, and it is too small for that";

/** The bond, its ends and what the gate read; `left` and `right`: the drawn neighbors of each end, the bigger branch first. */
interface Bond { bond: MoleculeBond; a: number; b: number; left: number[]; right: number[]; engine: EngineMolecule; from: BondOrderValue }

/** The bond to change, or why this molecule or bond can't be edited, whatever the order. Throws for what `openingEngine` refuses. */
function openBond(molecule: MoleculeObject, shape: EditShape, bondId: string): Bond | Refusal {
  const engine = openingEngine(molecule, shape, true);
  const bond = molecule.bonds.find(each => each.id === bondId);
  if (!bond) return refused("the bond is not in this molecule");
  if (molecule.rotation) return refused("a tilted drawing can't be edited in 3D yet");
  if (bond.order === "hydrogen") return refused("a hydrogen bond has no order to change");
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

/** The drawn neighbors of the two ends but each other, the bigger branch first, then carbon: cis and trans are said of those. */
function neighborsOf(graph: EditGraph, drawnCount: number, a: number, b: number): { left: number[]; right: number[] } {
  const of = (end: number, other: number) => {
    const size = (i: number) => sideOf(graph, i, end).filter(j => j < drawnCount).length;
    return graph.neighbors[end]!.filter(i => i !== other && i < drawnCount).map(i => ({ i, size: size(i), other: graph.elements[i] === "C" ? 0 : 1 }))
      .sort((p, q) => q.size - p.size || p.other - q.other || p.i - q.i).map(({ i }) => i);
  };
  return { left: of(a, b), right: of(b, a) };
}

/** The drawing with the bond's new order, made by the app's own function, or its reason. `either`: its side is open. */
function drawnOrder(molecule: MoleculeObject, bondId: string, order: BondOrderValue, either = false): MoleculeObject | Refusal {
  const document = createPhase4Document();
  const drawing = { ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] };
  const target = { kind: "bond", bondId, distanceToPointer: 0, objectId: molecule.id } as unknown as NativeBondOrderTarget;
  // A double bond that only opens its side has no new order to ask about.
  const opens = either && molecule.bonds.some(each => each.id === bondId && each.order === order);
  const reason = opens ? undefined : nativeBondOrderTargetRefusal(drawing, target, order);
  if (reason) return refused(reason.replace(/^Bond(?: order)? not changed: /, ""));
  const done = applyNativeMoleculeBondOrderValueTarget(drawing, target, order, either ? "either" : undefined)
    .pages[0]!.objects.find((object): object is MoleculeObject => object.id === molecule.id && object.type === "molecule");
  const bond = done?.bonds.find(each => each.id === bondId);
  if (!done || bond?.order !== order || (bond.stereo === "either") !== either) {
    return refused(either ? "the drawing can't leave the side of the new double bond open" : "the drawing refused the new order");
  }
  return done;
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

/** Why the change makes or ends a bond whose two halves can't turn past each other: its side would come from nowhere, or be lost. */
const axisProblem = (before: EditGraph, after: EditGraph) => newAxis(before, after) ??
  (before.bonds.some(({ a, b, order }) => order === "single" && protectedAxis(before, a, b) && !protectedAxis(after, a, b))
    ? "the edit would end a protected axis" : undefined);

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
      const problem = handedRun(molecule, drawn, open) ?? axisProblem(graph, orderedGraph(graph, molecule.atoms.length, a, b, order));
      return problem ? refused(problem) : { order, drawn, skipped };
    }
    // The first order's reason is the one that says why nothing fits.
    skipped ??= { order, reason: drawn.reason };
  }
  return refused(skipped!.reason);
}

/** The runs of two or more double bonds whose two ends give them a side. */
function handedRuns(molecule: MoleculeObject): number[][] {
  // Two groups of the same atoms are different when either holds a stated center or double bond: nothing here reads which.
  const read = classedGraph(molecule, true);
  return doubleBondRuns(read.graph).filter(run => run.length > 2 && twoGroups(read, run[0]!, run[1]!) && twoGroups(read, run.at(-1)!, run.at(-2)!));
}

/**
 * Why a run of two or more double bonds stands in the way, or undefined: nothing here can read which side it has, in the
 * drawing or across a change. One that has a side, before or after, may not hold the bond, nor get or lose it.
 */
function handedRun(before: MoleculeObject, after: MoleculeObject, { a, b }: Bond): string | undefined {
  const [was, now] = [handedRuns(before), handedRuns(after)];
  const same = stable(was) === stable(now);
  return same && !now.some(run => run.includes(a) && run.includes(b)) ? undefined : HANDED_RUN;
}

const flatShape = (molecule: MoleculeObject) => Float64Array.from(molecule.atoms.flatMap(atom => [atom.x, atom.y, 0]));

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

interface OrderDrawing {
  molecule: MoleculeObject;
  reading: DrawingStereo;
  declared: DeclaredChange;
  /** The model's side of a new double bond, for the start shape; `said` also says "either". */
  side?: SideSign;
  said?: BondSide;
  mirrored?: { molecule: MoleculeObject; over: readonly string[] };
}

/** The drawing with the side of these double bonds stated as unknown, or undefined where it can't be. */
function openedSides(molecule: MoleculeObject, ids: readonly string[]): MoleculeObject | undefined {
  let now = molecule;
  for (const id of ids) {
    const made = drawnOrder(now, id, "double", true);
    if ("status" in made) return undefined;
    // Only that: the look of its second line stays.
    now = { ...made, bonds: made.bonds.map(each => each.id === id ? { ...molecule.bonds.find(old => old.id === id)!, stereo: "either" as const } : each) };
  }
  return now;
}

/**
 * The drawing after the change, read by RDKit: the marks of an atom that stops or starts being a center gone, the new
 * double bond and every other that can be E or Z only now drawn as the model shows them, or as open where it shows no
 * side; all else read as before.
 */
async function orderDrawing(
  { molecule, shape, referred }: SetBondOrderInput, open: Bond, { order, drawn }: { order: BondOrderValue; drawn: MoleculeObject },
  read: (drawing: MoleculeObject, opening?: EditShape) => Promise<DrawingStereo>
): Promise<OrderDrawing | Refusal> {
  const { bond, engine } = open;
  const ends = [bond.fromAtomId, bond.toAtomId];
  const doublesOf = (reading: DrawingStereo) => reading.possibleDoubles?.() ?? reading.doubles;
  const original = await read(molecule, shape);
  // The marks that go. At the two ends: a wavy one says "open" of what the end was, a wedge counts while its end is a center.
  const wedge = ({ display }: MoleculeBond) => ["wedge", "hashed"].includes(display?.bondStyle ?? "");
  const marked = molecule.bonds.filter(each => each.id !== bond.id && wedge(each));
  const marksGone = molecule.bonds.filter(each => each.id !== bond.id && ends.includes(each.fromAtomId) &&
    (each.display?.bondStyle === "wavy" || (wedge(each) && original.centers.has(each.fromAtomId)))).map(({ id }) => id);
  const unmarked = (drawing: MoleculeObject) => marksGone.length
    ? { ...drawing, bonds: drawing.bonds.map(each => marksGone.includes(each.id) ? withoutMark(each) : each) } : drawing;
  let reading = await read(unmarked(drawn));
  // Anywhere else, the change can give an atom's groups another meaning: a wedge on what stops being a center, or a meaningless
  // one on what becomes one, goes. A center that stays one keeps its mark, and must read as before.
  const turned = marked.filter(({ id, fromAtomId }) => !marksGone.includes(id) && original.centers.has(fromAtomId) !== reading.centers.has(fromAtomId)).map(({ id }) => id);
  if (turned.length) {
    marksGone.push(...turned);
    reading = await read(unmarked(drawn));
  }

  const could = new Set(doublesOf(original));
  const can = new Set(doublesOf(reading));
  const over: string[] = [], opened: string[] = [];
  const sided = order === "double" && can.has(bond.id) ? newSide(molecule, shape, open) : undefined;
  if (sided && "status" in sided) return sided;
  if (sided?.mirror) over.push(bond.id);
  const flat = flatShape(molecule);
  const index = (id: string) => molecule.atoms.findIndex(atom => atom.id === id);
  for (const id of can) {
    if (id === bond.id || could.has(id)) continue;
    // A double bond that can be E or Z only now: the drawing has to say what the model shows.
    const double = molecule.bonds.find(each => each.id === id)!;
    if (double.stereo) continue;
    const [c, d] = [index(double.fromAtomId), index(double.toAtomId)];
    const { left, right } = neighborsOf(engine.graph, molecule.atoms.length, c, d);
    const [model, drawing] = [shownSide(shape.drawn, c, d, left, right), shownSide(flat, c, d, left, right)];
    // No side: a chain of double bonds that ends here was straight at this one.
    if (!model || !drawing) opened.push(id);
    else if (model !== drawing) over.push(id);
  }

  let base = molecule;
  for (const id of over) {
    const turned = mirroredOver(base, id, referred);
    if ("reason" in turned) return refused(turned.reason);
    base = turned;
  }
  if (over.length) {
    const other = original.differs?.(base);
    if (other) return refused(`the drawing turned to match the model would be another compound: ${other}`);
    await read(base, shape);
  }
  const final = async (side: SideSign | undefined): Promise<OrderDrawing | Refusal> => {
    const either = sided !== undefined && side === undefined;
    let after: MoleculeObject = drawn;
    if (over.length || either || opened.length || marksGone.length) {
      // The marks go first: the stored text the app's function writes must not hold them either.
      const made = drawnOrder(unmarked(base), bond.id, order, either);
      if ("status" in made) return made;
      const all = openedSides(made, opened);
      if (!all) return refused(NEW_SIDE_UNSEEN);
      after = all;
      reading = await read(after);
    }
    const stated = reading.doubles.has(bond.id);
    if (sided && side && !stated && !ringThrough(withoutDativeToZinc(engine.graph), open.a, open.b).length) return final(undefined);
    if (sided && stated !== (side !== undefined)) return refused(NEW_SIDE_UNSEEN);
    const declared: DeclaredChange = { addedCarbons: [], addedBonds: [], changedBond: { id: bond.id, order, either, marksGone, ...(opened.length ? { opened } : {}) } };
    const seen = new Set([...can].filter(id => could.has(id) || !after.bonds.some(each => each.id === id && each.stereo === "either")));
    const goneAtoms = marksGone.map(id => molecule.bonds.find(each => each.id === id)!.fromAtomId);
    const fault = checkedEdit(base, after, declared) ?? othersAsBefore(original, reading, bond.id, [...ends, ...goneAtoms], could, seen);
    if (fault) return refused(fault);
    return {
      molecule: after, reading, declared, ...(side ? { side } : {}), ...(sided ? { said: sideName(side) } : {}),
      ...(over.length ? { mirrored: { molecule: base, over } } : {})
    };
  };
  return final(sided?.side);
}

/** `drawingChange` for all but the edited bond's own side and the centers (`ends`: the bond's own, and those whose marks go) it ended. */
function othersAsBefore(before: DrawingStereo, after: DrawingStereo, bondId: string, ends: string[], could: ReadonlySet<string>, can: ReadonlySet<string>) {
  const but = (ids: ReadonlySet<string>, ...left: string[]) => new Set([...ids].filter(id => !left.includes(id)));
  return drawingChange({ ...before, centers: but(before.centers, ...ends), doubles: but(before.doubles, bondId) },
    { ...after, doubles: but(after.doubles, bondId) }, [], { could: but(could, bondId), can: but(can, bondId) });
}

/** Changes the order of one bond of the model; see the head of this file. */
export async function setBondOrder(input: SetBondOrderInput): Promise<SetBondOrderResult> {
  const { molecule, shape, bondId, tools } = input;
  // RDKit's first load (begun when the editor was made) is not the click's time.
  await tools.loaded?.(input.signal);
  // The settle's time begins once the readings are done; each reading has its own.
  let time = budget(input.timeLimitMs, input.signal);
  let readTime = budget(READING_LIMIT_MS, input.signal);
  const timer = editTimer();
  // Past the gate the order is taken: what throws there is a defect, not a reason.
  let taken = false;
  try {
    checkTime(readTime);
    const open = openBond(molecule, shape, bondId);
    if ("status" in open) return open;
    const plan = plannedOrder(molecule, shape, open, input.order);
    if ("status" in plan) return plan;
    const { order } = plan;
    const drawing = await orderDrawing(input, open, plan, (each, opening) => {
      readTime.end();
      readTime = budget(READING_LIMIT_MS, input.signal);
      return drawingCheck(tools, each, readTime, opening);
    });
    if ("status" in drawing) return drawing;
    const { molecule: changed, reading, declared, side, said, mirrored } = drawing;
    timer.lap("flat");

    // The shape has its full time, whatever the drawing took, and the clock only shortens the settle.
    time.end();
    time = budget(input.timeLimitMs, input.signal);
    const { engine: before, a, b, left, right } = open;
    const n = molecule.atoms.length;
    const opening = whole(shape);
    const lines = linesOf(order) - linesOf(open.from);
    const shaped: OrderShapeInput = { graph: before.graph, drawnCount: n, full: opening, a, b, order, left, right };
    const start = lines > 0 ? raisedShape(shaped, lines, side) : await lowered(shaped, changed, -lines, (molfile, drawn) =>
      bounded((tools.placeHydrogens ?? workerHydrogens)(molfile, drawn, time.signal), time.signal, time.left()), () => time.canceled);
    const { gone, parents } = start;
    const plain = Float64Array.from([...start.drawn, ...start.hydrogens.flat()]);
    const after = engineMolecule(changed, parents);
    assertDrawnHydrogenCounts(changed, { coords: Float64Array.from(start.hydrogens.flat()), parents }, after.standIns);
    timer.lap("shape");

    // Again: a mark that goes can have been what protected one.
    const axis = axisProblem(before.graph, after.graph);
    if (axis) return refused(axis);
    // The rows of the ledger go by the opening's numbers: the hydrogens that stay have theirs, the new ones come after.
    const kept = shape.hydrogenParents.flatMap((_, h) => gone.includes(h) ? [] : [h]);
    const number = (i: number) => i < n ? i : n + (kept[i - n] ?? shape.hydrogenParents.length + i - n - kept.length);
    const was = sides(before.graph, opening);
    const ended = new Set(rowsEnded(before.graph, after.graph, a, b, gone.map(h => n + h)));
    // A double bond left between its sides, by an engine that failed, has none to keep; what the drawing states of it
    // the strict check holds, and a longer run has one only where its ends give it one.
    const unread = doubleBondRuns(before.graph).filter(run => was.get(runRow(before.graph, run)) === "unreadable");
    const handed = unread.some(run => run.length > 2) ? handedRuns(molecule).map(String) : [];
    for (const run of unread) if (!handed.includes(String(run))) ended.add(runRow(before.graph, run));
    // And no settled shape may leave one so that the start has on a side.
    const starting = sides(after.graph, plain, number);
    const clear = doubleBondRuns(after.graph).filter(run => (starting.get(runRow(after.graph, run)) ?? "unreadable") !== "unreadable");
    const long = clear.filter(run => run.length > 2);
    const wrong = (full: Float64Array) => {
      const problem = reading.check(full.slice(0, 3 * n));
      const now = sides(after.graph, full, number);
      return (problem && `the model doesn't match the new drawing: ${problem}`) ?? ledgerChange(was, now, ended) ??
        (clear.some(run => now.get(runRow(after.graph, run)) === "unreadable") ? "a double bond is turned out of its plane" : undefined) ??
        // The opening had none: a small ring must not turn its new double bond trans, where no later edit could take it.
        (order === "double" ? transRing(after.graph, full) : undefined);
    };
    const startProblem = wrong(plain);
    if (startProblem) return refused(startProblem);
    timer.lap("checks");

    taken = true;
    const zinc = (full: Float64Array) => zincChange(after.graph, full, opening, n);
    const already = bondThroughRing(before.graph, opening) !== undefined;
    let unturned: Float64Array | undefined;
    const threaded = (full: Float64Array) => (zinc(full) ?? (already ? undefined : bondThroughRing(after.graph, full))) !== undefined;
    const shown = await settleAndKeep({
      tools, after, plain, time, settle: input.settle === true, timer,
      // A new double bond in a ring is kept cis or not at all: its start, which stands, may be bent, and says so (the note).
      right: full => usableShape(after.graph, full) && !onOnePoint(full) && !(wrong(full) ?? zinc(full) ?? bondThroughRing(after.graph, full)) &&
        !(order === "double" && ringBent(after.graph, full, a, b)),
      ...(long.length ? { mend: full => squaredRuns(after.graph, long, plain, full) } : {}),
      strained: full => order === "double" && ringTwisted(after.graph, full, a, b),
      onStart: begin => input.onStart?.({ molecule: changed, shape: split(begin, n, parents) }),
      // Turned flat, the smaller side can run through a ring: then the engine flattens the bond itself.
      threaded,
      relief: () => {
        // A bond in a ring has no smaller side to turn: what is left to relieve is the fold, which is the better start.
        if (lines < 0 || order !== "double" || (ringThrough(before.graph, a, b).length && !threaded(plain))) return plain;
        const other = raisedShape(shaped, lines, side, gone);
        return unturned ??= Float64Array.from([...other.drawn, ...other.hydrogens.flat()]);
      }
    });
    if (!shown) return refused("the edit was canceled");
    // As with a new carbon: never stored with an atom as near the zinc as a partner.
    const zincProblem = zinc(shown.keep);
    if (zincProblem) return refused(zincProblem);
    return {
      status: "set", molecule: changed, order, ...(said ? { side: said } : {}), shape: split(shown.shown ?? plain, n, parents),
      ...(input.settle ? { settled: split(shown.keep, n, parents) } : {}), resting: shown.resting, settleOn: shown.clean && !shown.resting,
      ...(shown.note ? { note: shown.note } : {}), times: timer.times, gone, declared, ...(mirrored ? { mirrored } : {})
    };
  } catch (error) {
    if (taken && !time.canceled) throw error;
    return refused(failure(readTime, error));
  } finally {
    time.end();
    readTime.end();
  }
}

/** The start of a bond that loses lines: each end gets its hydrogens where RDKit has them, or, without its answer, by plain geometry. */
async function lowered(input: OrderShapeInput, changed: MoleculeObject, lines: number,
  place: (molfile: string, drawn: Float64Array) => Promise<Awaited<ReturnType<NonNullable<EditTools["placeHydrogens"]>>>>, canceled: () => boolean) {
  const { graph, drawnCount: n, a, b, left, right, order } = input;
  const full = loweredHeavy(input);
  const { molfile } = atomPullStandIns(changed, serializeEngine3dMolfile(changed, []));
  const outcome = await place(molfile, full.slice(0, 3 * n)).catch((error: unknown) => {
    if (canceled()) throw error;
  });
  const placed = outcome?.status === "placed" ? outcome.placement : undefined;
  // RDKit's places only where they are sound: for a straight chain it can answer with every hydrogen on one point.
  const placement = placed && hydrogensApart(graph, n, full, [a, b],
    placed.parents.flatMap((parent, h) => [a, b].includes(parent) ? [{ parent, place: at(placed.coords, h) }] : [])) ? placed : undefined;
  const places = (end: number, heavy: readonly number[], other: number): Vec3[] => {
    const count = graph.neighbors[end]!.filter(i => i >= n).length + lines;
    const given = placement?.parents.flatMap((parent, h) => parent === end ? [at(placement.coords, h)] : []) ?? [];
    const flat = order === "double" || heavy.some(i => orderOf(graph, end, i) === "double");
    // Beside a double bond that stays, in its plane: RDKit's would follow the way the straight atom happens to be bent.
    const beyond = heavy.find(i => orderOf(graph, end, i) === "double");
    const plane = beyond === undefined ? undefined : planeBeyond(graph, full, end, beyond, unit(sub(at(full, beyond), at(full, end))));
    // A flat atom whose neighbors are in line (a triple bond's end) gives RDKit no direction to put a hydrogen in.
    if (given.length === count && !plane && !(flat && heavy.some(i => inLine(full, i, end, other)))) return given;
    return openPlaces(full, end, [other, ...heavy], count, flat, plane);
  };
  const [atA, atB] = [places(a, left, b), places(b, right, a)];
  // Between two tetrahedral ends, one with hydrogens only: staggered.
  const flat = [...left.map(i => [a, i] as const), ...right.map(i => [b, i] as const)].some(([end, i]) => orderOf(graph, end, i) !== "single");
  if (order !== "single" || flat || (left.length && right.length)) return loweredShape(input, full, [atA, atB]);
  return loweredShape(input, full, left.length ? [atA, staggered(full, b, a, atB, [...left.map(i => at(full, i)), ...atA])]
    : [staggered(full, a, b, atA, [...right.map(i => at(full, i)), ...atB]), atB]);
}
