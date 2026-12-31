/**
 * An element key on an atom of the model: it does what the same key does in the flat drawing, by the same function. The
 * atom becomes the element (here), or gets a new atom of it (`growCarbon` with `element`): `elementPlan` says which, or
 * why chemistry refuses, when the key is pressed. A charge stays with its atom. The heavy atoms keep their places but for
 * the new bond lengths, and what follows is as with a new bond order: marks, sides and settling (`editDrawing.ts`,
 * `editShape.ts`).
 */
import { isDativeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { labelOnBondedAtom } from "@chemdraft/document-workflow-core";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { nativeMoleculeInvalidAtomStates } from "../../documentWorkflow";
import { elementHeavy, elementStart, type ElementShapeInput } from "./changeElementShape";
import { checkedEdit, type DeclaredChange } from "./declaredChange";
import { drawnElement, editedDrawing } from "./editDrawing";
import { engineMolecule, messageOf, refused, whole, type EditShape, type EditTools, type EngineMolecule, type Refusal } from "./editEngine";
import { axisProblem, newAxis, openingEngine } from "./editInput";
import { editedShape, givenHydrogens, timedEdit } from "./editShape";
import { bondLength, orderOf } from "./geometry";
import { editedAtomRefusal, type EditTimes, type GrowNote } from "./growCarbon";
import { rowsEndedAt } from "./ledger";
import type { Referred } from "./mirror";
import { newPartIds } from "./newPartIds";
import { handedRun } from "./setBondOrderGroups";
import { zincAtomRefusal } from "./zincEdit";

/** What an element key makes of an atom. Synchronous, without RDKit or the engine: asked when the key is pressed. */
export type ElementPlan =
  /** The atom becomes the element: call `changeElement`. */
  | { status: "changes" }
  /** A new atom of the element on it: call `growCarbon` with `element`. */
  | { status: "adds" }
  /** It is that element already: nothing to do. */
  | { status: "same" }
  | { status: "refused"; reason: string };

export interface ChangeElementInput {
  molecule: MoleculeObject;
  shape: EditShape;
  atomId: string;
  element: string;
  tools: EditTools;
  signal?: AbortSignal;
  timeLimitMs?: number;
  /** As in growCarbon. */
  settle?: boolean;
  onStart?: (start: { molecule: MoleculeObject; shape: EditShape }) => void;
  /** Something else in the document refers to one of these atoms or bonds: they are not mirrored. */
  referred?: Referred;
}

/** The fields mean what they mean in `SetBondOrderResult`. */
export type ChangeElementResult =
  | {
    status: "changed"; molecule: MoleculeObject; shape: EditShape; settled?: EditShape; resting: boolean; settleOn: boolean; note?: GrowNote; times: EditTimes;
    gone: readonly number[];
    /** Its `marksGone`: marks that came to state a side the model doesn't show. */
    declared: DeclaredChange;
    mirrored?: { molecule: MoleculeObject; over: readonly string[] };
  }
  | Refusal;

/** What a key does to the atom, with what `changeElement` goes on from. */
type Opened = { status: "changes"; index: number; engine: EngineMolecule; drawn: MoleculeObject; count: number } | { status: "adds" } | { status: "same" } | Refusal;

const COUNTS = ["no", "one", "two", "three", "four", "five", "six", "seven"];
/** Elements whose three bonds and a lone pair can be a center, which nothing here compares across a changed element. */
const LONE_PAIR_CENTERS = ["S", "P", "Se", "As"];
/** The app draws these with three bonds and more too, but RDKit, which reads every drawing here, only with one. */
const ONE_BOND = ["Cl", "Br"];

function openAtom(molecule: MoleculeObject, shape: EditShape, atomId: string, element: string, onHydrogen: boolean): Opened {
  if (["H", "D", "T"].includes(element)) return refused("hydrogens follow their atom on a model");
  const engine = openingEngine(molecule, shape, true);
  const index = molecule.atoms.findIndex(each => each.id === atomId);
  if (index < 0) return refused("the atom is not in this molecule");
  if (bondLength(element, "C", "single") === undefined) return refused(`the 3D model can't hold ${element}`);
  const atom = molecule.atoms[index]!;
  const name = `${atom.element}${index + 1}`;
  if (molecule.rotation) return refused("a tilted drawing can't be edited in 3D yet");
  const zinc = zincAtomRefusal(molecule, atomId);
  if (zinc) return refused(zinc);
  if (engine.standIns.includes(index) || atom.labelLiteral || atom.labelAsGroup) return refused(`${name} is a typed label`);
  if (!onHydrogen && atom.element === element) return { status: "same" };
  const own = molecule.bonds.filter(bond => bond.fromAtomId === atomId || bond.toAtomId === atomId);
  if (own.some(isDativeBond)) return refused(`${name} has a dative bond`);
  if (atom.markRadicals) return refused(`${name} has an unpaired electron`);
  if (atom.hydrogenCount !== undefined) return refused(`${name} has a stated hydrogen count`);

  const flat = labelOnBondedAtom(element, atom, molecule);
  const adds = onHydrogen || flat.kind === "substituent";
  // The flat drawing would change a full atom instead, for lack of a place for the bond.
  if ((adds && !shape.hydrogenParents.includes(index)) || (!onHydrogen && flat.reason === "source-valence")) return refused(`${name} already has all its bonds`);
  if (adds) {
    const problem = editedAtomRefusal(molecule, engine, index, true) ?? growthProblem(molecule, shape, engine, index, element);
    return problem ? refused(problem) : { status: "adds" };
  }

  if (atom.isotope !== undefined || ["D", "T"].includes(atom.element)) return refused(`${name} is an isotope`);
  if ([atom.element, element].some(each => LONE_PAIR_CENTERS.includes(each)) &&
    own.some(bond => bond.fromAtomId === atomId && ["wedge", "hashed", "wavy"].includes(bond.display?.bondStyle ?? ""))) {
    return refused(`${name} carries a wedge or hashed bond`);
  }
  const drawn = drawnElement(molecule, atomId, element);
  if (!drawn) return refused(`the flat drawing can't make ${name} ${element}`);
  const cannot = `${element} can't hold ${COUNTS[flat.external] ?? flat.external} bond${flat.external === 1 ? "" : "s"}${
    atom.formalCharge ? ` with a charge of ${atom.formalCharge > 0 ? "+" : "−"}${Math.abs(atom.formalCharge)}` : ""} (${name})`;
  const count = drawnHydrogenCounts(drawn)[index];
  if (count === undefined || broken(molecule, drawn).includes(atomId) || (ONE_BOND.includes(element) && !atom.formalCharge && flat.external > 1)) return refused(cannot);
  const problem = structureProblem(molecule, drawn) ??
    checkedEdit(molecule, drawn, { addedCarbons: [], addedBonds: [], changedElement: { id: atomId, element, marksGone: [] } }) ?? handedRun(molecule, drawn, [index]);
  if (problem) return refused(problem);
  // Its hydrogens as the new element has them, all others as they are: what the engine and the record would get.
  const parents = [...shape.hydrogenParents.filter(parent => parent !== index), ...Array<number>(count).fill(index)];
  const { graph } = engineMolecule(drawn, parents);
  // The engine's record has no such bond at all: iodine's triple one.
  const odd = graph.neighbors[index]!.map(j => ({ j, order: orderOf(graph, index, j)! })).find(({ j, order }) => bondLength(element, graph.elements[j]!, order) === undefined);
  if (odd) return refused(`${element} can't hold a ${odd.order} bond (${name})`);
  const axis = axisProblem(engine.graph, graph);
  return axis ? refused(axis) : { status: "changes", index, engine, drawn, count };
}

/** The atoms the app's own valence check finds wrong in `after`, and not in `before`. */
function broken(before: MoleculeObject, after: MoleculeObject): string[] {
  const was = new Set(nativeMoleculeInvalidAtomStates(before).map(state => state.atomId));
  return nativeMoleculeInvalidAtomStates(after).map(state => state.atomId).filter(id => !was.has(id));
}

function structureProblem(before: MoleculeObject, after: MoleculeObject): string | undefined {
  const orders = nativeBondOrderResolution(after.atoms, after.bonds);
  if (orders.unresolvedAromaticBondCount || orders.nonRingAromaticBondCount) return "the aromatic bonds would have no Kekulé structure";
  const other = after.atoms.findIndex(atom => broken(before, after).includes(atom.id));
  return other < 0 ? undefined : `the bonds of ${after.atoms[other]!.element}${other + 1} would not fit any more`;
}

/** Why a new atom of `element` can't stand on the atom `index`, as far as it can be told before a flat place is looked for. */
function growthProblem(molecule: MoleculeObject, shape: EditShape, engine: EngineMolecule, index: number, element: string): string | undefined {
  const [[id], [bond]] = [newPartIds(molecule, "atom", 1), newPartIds(molecule, "bond", 1)];
  const from = molecule.atoms[index]!;
  const grown: MoleculeObject = {
    ...molecule, atoms: [...molecule.atoms, { id: id!, element, x: from.x, y: from.y, formalCharge: 0 }],
    bonds: [...molecule.bonds, { id: bond!, fromAtomId: from.id, toAtomId: id!, order: "single" }]
  };
  const problem = structureProblem(molecule, grown) ??
    checkedEdit(molecule, grown, { addedCarbons: [id!], addedBonds: [[from.id, id!]], addedElement: element });
  if (problem) return problem;
  const n = molecule.atoms.length, place = shape.hydrogenParents.indexOf(index);
  const parents = [...shape.hydrogenParents.filter((_, h) => h !== place), ...Array<number>(drawnHydrogenCounts(grown)[n] ?? 0).fill(n)];
  return newAxis(engine.graph, engineMolecule(grown, parents).graph);
}

/**
 * `element`: a symbol as the app's key commands name it ("N", "Cl"). `onHydrogen`: the key was pressed on one of its added
 * hydrogens: always a new atom in its place, never "same".
 */
export function elementPlan(molecule: MoleculeObject, shape: EditShape, atomId: string, element: string, onHydrogen: boolean): ElementPlan {
  try {
    const plan = openAtom(molecule, shape, atomId, element, onHydrogen);
    return plan.status === "refused" ? plan : { status: plan.status };
  } catch (error) {
    return refused(messageOf(error));
  }
}

/** Makes one atom of the model another element; see the head of this file. */
export async function changeElement(input: ChangeElementInput): Promise<ChangeElementResult> {
  const { molecule, shape, atomId, element, tools } = input;
  return timedEdit<Extract<ChangeElementResult, { status: "changed" }>>(input, async run => {
    const open = openAtom(molecule, shape, atomId, element, false);
    if (open.status === "refused") return open;
    if (open.status !== "changes") return refused(open.status === "same" ? `the atom is ${element} already` : `${element} would be a new atom on it`);
    const { index, engine: before, count } = open;
    const drawing = await editedDrawing({
      molecule, shape, graph: before.graph, referred: input.referred, drawn: open.drawn,
      make: each => drawnElement(each, atomId, element) ?? refused(`the flat drawing can't make it ${element}`),
      declared: ({ either: _either, ...marks }) => ({ addedCarbons: [], addedBonds: [], changedElement: { id: atomId, element, ...marks } })
    }, run.read);
    if ("status" in drawing) return drawing;
    const { molecule: changed, reading, declared, mirrored } = drawing;
    run.timer.lap("flat");

    run.shapeTime();
    const n = molecule.atoms.length;
    const { graph } = before;
    // A graph of its own: what is cached for one goes by its elements and bonds.
    const shaped: ElementShapeInput = { graph: { ...graph, elements: graph.elements.map((each, i) => i === index ? element : each) }, drawnCount: n, atom: index, count };
    const full = elementHeavy(shaped, whole(shape));
    const more = count > shape.hydrogenParents.filter(parent => parent === index).length;
    const given = more ? await givenHydrogens(run, tools, changed, shaped.graph, full, n, [index]) : [];
    const kept = await editedShape(run, {
      tools, settle: input.settle === true, molecule, shape, before, changed, reading, onStart: input.onStart, piece: index,
      start: elementStart(shaped, full, given.map(({ place }) => place)),
      ended: after => rowsEndedAt(graph, after, index, n), cisRings: true
    });
    if ("status" in kept) return kept;
    return { status: "changed", molecule: changed, ...kept, declared, ...(mirrored ? { mirrored } : {}) };
  });
}
