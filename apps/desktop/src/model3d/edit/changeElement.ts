/**
 * An element key on an atom of the model: it does what the same key does in the flat drawing, by the same function. The
 * atom becomes the element (here), or gets a new atom of it (`growCarbon` with `element`): `elementPlan` says which, or
 * why chemistry refuses, when the key is pressed. A charge stays with its atom. The heavy atoms keep their places but for
 * the new bond lengths, and what follows is as with a new bond order: marks, sides and settling (`editDrawing.ts`,
 * `editShape.ts`).
 *
 * A name typed in the label box (`typed`, read by `typedAtom`) does what it does in the flat drawing's label box, but makes
 * an ordinary atom, as the key would: its own charge where one was typed, else none; spelled hydrogens must be the ones
 * the app counts. A zinc typed over an atom takes its place, its bonds at their new lengths.
 */
import { isDativeBond, type MoleculeObject, type ReservedPartIds } from "@chemdraft/chem-core";
import { labelOnBondedAtom } from "@chemdraft/document-workflow-core";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { chargedLabelOnChargeMarkRefusal, nativeMoleculeInvalidAtomStates } from "../../documentWorkflow";
import { elementHeavy, elementStart, type ElementShapeInput } from "./changeElementShape";
import { checkedEdit, type DeclaredChange } from "./declaredChange";
import { drawnElement, editedDrawing } from "./editDrawing";
import { engineMolecule, messageOf, refused, whole, type EditShape, type EditTools, type EngineMolecule, type Refusal } from "./editEngine";
import { axisProblem, newAxis, openingEngine } from "./editInput";
import { editedShape, givenHydrogens, timedEdit } from "./editShape";
import { editBondLength, orderOf } from "./geometry";
import { editedAtomRefusal, grownDeclared, sketchGrowth, typedLabel, type EditTimes, type GrowNote } from "./growCarbon";
import { rowsEndedAt } from "./ledger";
import type { Referred } from "./mirror";
import { handedRun } from "./setBondOrderGroups";
import { modelElementRefusal } from "./typedAtom";
import { chargeText, zincDativeBonds } from "../zinc";
import { zincEditProblem } from "./zincEdit";

/** What an element key makes of an atom. Synchronous, without RDKit or the engine: asked when the key is pressed. */
export type ElementPlan =
  /** The atom becomes the element: call `changeElement`. */
  | { status: "changes" }
  /** A new atom of the element on it: call `growCarbon` with `element`. */
  | { status: "adds" }
  /** It is that element already: nothing to do. */
  | { status: "same" }
  | { status: "refused"; reason: string };

/**
 * What an atom becomes. `typed`: from the label box, not a key. Without `charge` a typed name leaves the atom none; a key
 * keeps the atom's. `hydrogens`: spelled out in the typed name ("NH3+").
 */
export interface AtomChange { element: string; typed?: true; charge?: number; hydrogens?: number }

export interface ChangeElementInput {
  molecule: MoleculeObject;
  shape: EditShape;
  atomId: string;
  element: string | AtomChange;
  tools: EditTools;
  signal?: AbortSignal;
  timeLimitMs?: number;
  /** As in growCarbon. */
  settle?: boolean;
  onStart?: (start: { molecule: MoleculeObject; shape: EditShape }) => void;
  /** Something else in the document refers to one of these atoms or bonds: they are not mirrored. */
  referred?: Referred;
  /** As in growCarbon. A change keeps every atom and bond and makes none, so it reads none: the page hands every stored edit the same. */
  reserved?: ReservedPartIds;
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

const asChange = (change: string | AtomChange): AtomChange => typeof change === "string" ? { element: change } : change;

/** A typed name as it would have to be spelled: "NH2+", "O-", "CH3". */
const spelling = (element: string, hydrogens: number, charge: number) =>
  `${element}${hydrogens ? `H${hydrogens > 1 ? hydrogens : ""}` : ""}${chargeText(charge)}`;

/** Why spelled hydrogens are not those the app counts on the atom, with the spelling that fits; undefined when they are. */
function spelledProblem(change: AtomChange, name: string, count: number, charge: number): string | undefined {
  if (change.hydrogens === undefined || change.hydrogens === count) return undefined;
  return `${spelling(change.element, change.hydrogens, charge)} doesn't fit here: ${name} would have ${count} hydrogen${count === 1 ? "" : "s"} (${spelling(change.element, count, charge)})`;
}

function openAtom(molecule: MoleculeObject, shape: EditShape, atomId: string, change: AtomChange, onHydrogen: boolean): Opened {
  const { element } = change;
  const typed = change.typed === true;
  if (["H", "D", "T"].includes(element)) return refused("hydrogens follow their atom on a model");
  const engine = openingEngine(molecule, shape, true);
  const index = molecule.atoms.findIndex(each => each.id === atomId);
  if (index < 0) return refused("the atom is not in this molecule");
  const unheld = modelElementRefusal(element);
  if (unheld) return refused(unheld);
  const atom = molecule.atoms[index]!;
  const name = `${atom.element}${index + 1}`;
  if (molecule.rotation) return refused("a tilted drawing can't be edited in 3D yet");
  if (engine.standIns.includes(index) || typedLabel(atom)) return refused(`${name} is a typed label`);
  // The charge its marks hold stays with them, as in the flat drawing's label box: a typed charge is refused there, a bare name leaves that share.
  const share = atom.markCharge ?? 0;
  if (typed && change.charge !== undefined && share !== 0) return refused(chargedLabelOnChargeMarkRefusal);
  // A typed name without a charge leaves the atom its marks' share; a key keeps the atom's charge.
  const charge = typed ? change.charge ?? share : atom.formalCharge;
  if (!onHydrogen && atom.element === element && charge === atom.formalCharge) return { status: "same" };
  const own = molecule.bonds.filter(bond => bond.fromAtomId === atomId || bond.toAtomId === atomId);
  if (atom.markRadicals) return refused(`${name} has an unpaired electron`);
  if (atom.hydrogenCount !== undefined) return refused(`${name} has a stated hydrogen count`);

  const flat = labelOnBondedAtom(element, atom, molecule, typed);
  // A typed charge is that atom's own, never a new atom beside it, as in the label box.
  const adds = onHydrogen || (flat.kind === "substituent" && change.charge === undefined);
  // The flat drawing would change a full atom instead, for lack of a place for the bond.
  if ((adds && !shape.hydrogenParents.includes(index)) || (!onHydrogen && flat.reason === "source-valence")) return refused(`${name} already has all its bonds`);
  if (adds) {
    const problem = editedAtomRefusal(molecule, engine, index, true) ?? growthProblem(molecule, shape, engine, index, change);
    return problem ? refused(problem) : { status: "adds" };
  }

  if (atom.isotope !== undefined || ["D", "T"].includes(atom.element)) return refused(`${name} is an isotope`);
  if ([atom.element, element].some(each => LONE_PAIR_CENTERS.includes(each)) &&
    own.some(bond => bond.fromAtomId === atomId && ["wedge", "hashed", "wavy"].includes(bond.display?.bondStyle ?? ""))) {
    return refused(`${name} carries a wedge or hashed bond`);
  }
  const drawn = drawnElement(molecule, atomId, element, typed ? { typed, charge: change.charge ?? 0 } : {});
  if (!drawn) return refused(`the flat drawing can't make ${name} ${element}`);
  const cannot = `${element} can't hold ${COUNTS[flat.external] ?? flat.external} bond${flat.external === 1 ? "" : "s"}${
    charge ? ` with a charge of ${charge > 0 ? "+" : "−"}${Math.abs(charge)}` : ""} (${name})`;
  const count = drawnHydrogenCounts(drawn)[index];
  if (count === undefined || broken(molecule, drawn).includes(atomId) || (ONE_BOND.includes(element) && !charge && flat.external > 1)) return refused(cannot);
  // A dative bond is the donor's to a metal: an atom that stops being either end of one can't keep it.
  const zincBonds = zincDativeBonds(drawn).map(({ donorAtomId, zincAtomId }) => [donorAtomId, zincAtomId].sort().join());
  const stray = own.some(bond => isDativeBond(bond) && !zincBonds.includes([bond.fromAtomId, bond.toAtomId].sort().join()));
  const problem = spelledProblem(change, name, count, charge) ?? structureProblem(molecule, drawn) ?? zincEditProblem(molecule, drawn) ??
    (stray ? `${name} would hold a dative bond without a metal at its end` : undefined) ??
    checkedEdit(molecule, drawn, { addedCarbons: [], addedBonds: [], changedElement: { id: atomId, element, ...(typed ? { charge } : {}), marksGone: [] } }) ??
    handedRun(molecule, drawn, [index]);
  if (problem) return refused(problem);
  // Its hydrogens as the new element has them, all others as they are: what the engine and the record would get.
  const parents = [...shape.hydrogenParents.filter(parent => parent !== index), ...Array<number>(count).fill(index)];
  const { graph } = engineMolecule(drawn, parents);
  // The engine's record has no such bond at all: iodine's triple one.
  const odd = graph.neighbors[index]!.map(j => ({ j, order: orderOf(graph, index, j)! })).find(({ j, order }) => editBondLength(element, graph.elements[j]!, order) === undefined);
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

/** Why a new atom of the change's element can't stand on the atom `index`, as far as it can be told before a flat place is looked for. */
function growthProblem(molecule: MoleculeObject, shape: EditShape, engine: EngineMolecule, index: number, change: AtomChange): string | undefined {
  const { element, charge = 0 } = change;
  const from = molecule.atoms[index]!;
  const { molecule: grown, newAtomId } = sketchGrowth(molecule, from.id, element, charge);
  const n = molecule.atoms.length;
  const problem = structureProblem(molecule, grown) ?? zincEditProblem(molecule, grown) ?? checkedEdit(molecule, grown, grownDeclared(from.id, newAtomId, element, charge)) ??
    spelledProblem(change, `the new ${element}`, drawnHydrogenCounts(grown)[n] ?? 0, charge);
  if (problem) return problem;
  const place = shape.hydrogenParents.indexOf(index);
  const parents = [...shape.hydrogenParents.filter((_, h) => h !== place), ...Array<number>(drawnHydrogenCounts(grown)[n] ?? 0).fill(n)];
  return newAxis(engine.graph, engineMolecule(grown, parents).graph);
}

/**
 * `change`: a symbol as the app's key commands name it ("N", "Cl"), or what the label box typed (`typedAtom`). `onHydrogen`:
 * the key was pressed on one of its added hydrogens: always a new atom in its place, never "same". For "adds", `growCarbon`
 * takes the change's element and charge.
 */
export function elementPlan(molecule: MoleculeObject, shape: EditShape, atomId: string, change: string | AtomChange, onHydrogen: boolean): ElementPlan {
  try {
    const plan = openAtom(molecule, shape, atomId, asChange(change), onHydrogen);
    return plan.status === "refused" ? plan : { status: plan.status };
  } catch (error) {
    return refused(messageOf(error));
  }
}

/** Makes one atom of the model another element; see the head of this file. */
export async function changeElement(input: ChangeElementInput): Promise<ChangeElementResult> {
  const { molecule, shape, atomId, tools } = input;
  const change = asChange(input.element);
  const { element } = change;
  return timedEdit<Extract<ChangeElementResult, { status: "changed" }>>(input, async run => {
    const open = openAtom(molecule, shape, atomId, change, false);
    if (open.status === "refused") return open;
    if (open.status !== "changes") return refused(open.status === "same" ? `the atom is ${element} already` : `${element} would be a new atom on it`);
    const { index, engine: before, count } = open;
    const typed = change.typed ? { typed: true, charge: change.charge ?? 0 } : undefined;
    // What the atom's charge is after it: a bare name leaves the share its charge marks hold.
    const charged = change.charge ?? molecule.atoms[index]!.markCharge ?? 0;
    const drawing = await editedDrawing({
      molecule, shape, graph: before.graph, referred: input.referred, drawn: open.drawn,
      make: each => drawnElement(each, atomId, element, typed ?? {}) ?? refused(`the flat drawing can't make it ${element}`),
      declared: ({ either: _either, ...marks }) => ({ addedCarbons: [], addedBonds: [], changedElement: { id: atomId, element, ...(typed ? { charge: charged } : {}), ...marks } })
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
