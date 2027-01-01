/**
 * The drawing's part of an edit that changes a bond's order or an atom's element (`setBondOrder.ts`, `changeElement.ts`):
 * the change is made by the flat drawing's own function and read by RDKit. A double bond that can be E or Z only now is
 * drawn as the model shows it, where the drawing has it the other way round by mirroring the drawing's smaller side first
 * (`mirror.ts`), or as open where the model shows no side. A mark that comes to state a side the model does not show goes.
 */
import type { ChemDraftDocument, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import {
  applyNativeBondDativeTarget, applyNativeMoleculeBondOrderValueTarget, commitNativeAtomLabelTarget, createPhase4Document, nativeBondOrderTargetRefusal,
  refreshNativeSingleBondGraph, type NativeBondOrderTarget, type NativeMoleculeDeleteTarget
} from "../../documentWorkflow";
import { chargeText } from "../zinc";
import { checkedEdit, withoutMark, type DeclaredChange } from "./declaredChange";
import { drawingChange, NEW_SIDE_UNSEEN, type DrawingStereo } from "./drawingStereo";
import { refused, type EditShape, type Refusal } from "./editEngine";
import { sideOf, withoutDativeToZinc, type EditGraph } from "./geometry";
import { mirroredOver, type Referred } from "./mirror";
import { shownSide, type BondOrderValue, type SideSign } from "./setBondOrderShape";

/** The drawn neighbors of the two ends but each other, the bigger branch first, then carbon: cis and trans are said of those. */
export function neighborsOf(whole: EditGraph, drawnCount: number, a: number, b: number): { left: number[]; right: number[] } {
  // The ligand's: a dative bond to zinc is no group of a double bond's end, and no way from one branch to the other.
  const graph = withoutDativeToZinc(whole);
  const of = (end: number, other: number) => {
    const size = (i: number) => sideOf(graph, i, end).filter(j => j < drawnCount).length;
    return graph.neighbors[end]!.filter(i => i !== other && i < drawnCount).map(i => ({ i, size: size(i), other: graph.elements[i] === "C" ? 0 : 1 }))
      .sort((p, q) => q.size - p.size || p.other - q.other || p.i - q.i).map(({ i }) => i);
  };
  return { left: of(a, b), right: of(b, a) };
}

export const flatShape = (molecule: MoleculeObject) => Float64Array.from(molecule.atoms.flatMap(atom => [atom.x, atom.y, 0]));

const ownPage = (molecule: MoleculeObject): ChemDraftDocument => {
  const document = createPhase4Document();
  return { ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] };
};
const moleculeIn = (document: ChemDraftDocument, id: string) =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.id === id && object.type === "molecule");

/** The drawing with the bond's new order, made by the app's own function, or its reason. `either`: its side is open. */
export function drawnOrder(molecule: MoleculeObject, bondId: string, order: BondOrderValue, either = false): MoleculeObject | Refusal {
  const drawing = ownPage(molecule);
  const target = { kind: "bond", bondId, distanceToPointer: 0, objectId: molecule.id } as unknown as NativeBondOrderTarget;
  // A double bond that only opens its side has no new order to ask about.
  const opens = either && molecule.bonds.some(each => each.id === bondId && each.order === order);
  const reason = opens ? undefined : nativeBondOrderTargetRefusal(drawing, target, order);
  if (reason) return refused(reason.replace(/^Bond(?: order)? not changed: /, ""));
  const done = moleculeIn(applyNativeMoleculeBondOrderValueTarget(drawing, target, order, either ? "either" : undefined), molecule.id);
  const bond = done?.bonds.find(each => each.id === bondId);
  if (!done || bond?.order !== order || (bond.stereo === "either") !== either) {
    return refused(either ? "the drawing can't leave the side of the new double bond open" : "the drawing refused the new order");
  }
  return done;
}

/**
 * The drawing with `atomId` made `element`, by the function the flat drawing's own keys call; undefined where that makes
 * something else of it. `typed`: as its label box types it, which puts a monovalent element in a ring carbon's place; still
 * an ordinary atom, never a typed label. `charge`: the atom's charge after it, written after the symbol as the label box
 * reads a typed charge ("Zn2+"); its own charge when left out, as a key leaves it.
 */
export function drawnElement(molecule: MoleculeObject, atomId: string, element: string, { typed = false, charge }: { typed?: boolean; charge?: number } = {}): MoleculeObject | undefined {
  const target: NativeMoleculeDeleteTarget = { kind: "atom", atomId, distanceToPointer: 0, objectId: molecule.id };
  const atom = molecule.atoms.find(each => each.id === atomId);
  // No charge typed: a label without one keeps the atom's, so its own charge goes first. What its charge marks hold stays
  // with the marks, as when the flat drawing's label box types the same bare name.
  const share = atom?.markCharge ?? 0;
  const from = charge === 0 && atom && atom.formalCharge !== share
    ? { ...molecule, atoms: molecule.atoms.map(each => each === atom ? { ...each, formalCharge: share } : each) } : molecule;
  const label = charge === undefined || charge === 0 ? element : `${element}${chargeText(charge)}`;
  const flat = moleculeIn(commitNativeAtomLabelTarget(ownPage(from), target, label, typed ? { replaceElement: true } : {}).document, molecule.id);
  // The same element is "nothing changed" to the flat editor, which then keeps the stored text and formula of the old charge.
  const done = flat && flat === from && from !== molecule ? refreshNativeSingleBondGraph(molecule, from.atoms, from.bonds) : flat;
  const made = done?.atoms.find(each => each.id === atomId);
  const now = charge === undefined ? atom?.formalCharge : charge === 0 ? share : charge;
  return done?.atoms.length === molecule.atoms.length && made?.element === element && made.formalCharge === now && !made.labelLiteral ? done : undefined;
}

/** The drawing with the bond made a dative arrow from `donorAtomId`, by the flat drawing's Dative tool; undefined where it makes something else. */
export function drawnDative(molecule: MoleculeObject, bondId: string, donorAtomId: string): MoleculeObject | undefined {
  const target = { kind: "bond", bondId, distanceToPointer: 0, objectId: molecule.id } as unknown as NativeBondOrderTarget;
  const done = moleculeIn(applyNativeBondDativeTarget(ownPage(molecule), target, donorAtomId), molecule.id);
  const bond = done?.bonds.find(each => each.id === bondId);
  return bond?.display?.dativeArrow === true && bond.fromAtomId === donorAtomId ? done : undefined;
}

/** One change of a drawing: a bond's new order, or an atom's new element. */
export interface DrawingEdit {
  molecule: MoleculeObject;
  shape: EditShape;
  /** The model's graph before it. */
  graph: EditGraph;
  referred?: Referred;
  /** Makes the change on a drawing of `molecule`, by the app's own function; `either`: with the side of the new double bond open. */
  make: (drawing: MoleculeObject, either: boolean) => MoleculeObject | Refusal;
  /** What `make` makes of `molecule` itself. */
  drawn: MoleculeObject;
  declared: (marks: { either: boolean; marksGone: readonly string[]; opened?: readonly string[] }) => DeclaredChange;
  /** A new order: its bond, whose ends stop or start being centers, and the side it gets when it can be cis or trans now. */
  bond?: { id: string; ends: readonly string[]; inRing: boolean; side?: () => { side?: SideSign; mirror: boolean } | Refusal };
}

export interface EditedDrawing {
  molecule: MoleculeObject;
  reading: DrawingStereo;
  declared: DeclaredChange;
  /** The changed bond can be cis or trans now, and the model's side of it, for the start shape: none when it is open. */
  sided: boolean;
  side?: SideSign;
  /** A mark that is not the changed bond's went: it came to state a side the model does not show. */
  markDropped: boolean;
  mirrored?: { molecule: MoleculeObject; over: readonly string[] };
}

/** The drawing with the side of these double bonds stated as unknown, or undefined where it can't be. */
export function openedSides(molecule: MoleculeObject, ids: readonly string[]): MoleculeObject | undefined {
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
 * The drawing after the change, read by RDKit: the marks at a changed bond's own ends gone where their atom stops or
 * starts being a center, the new double bond and every other that can be E or Z only now drawn as the model shows them, or
 * as open where it shows no side; all else read as before. Every other mark stays, meaning something or not (an amine's
 * wedge means nothing), but for one that comes to state a side and states another than the model's.
 */
export async function editedDrawing(
  { molecule, shape, graph, referred, make, drawn, declared: declare, bond }: DrawingEdit,
  read: (drawing: MoleculeObject, opening?: EditShape) => Promise<DrawingStereo>
): Promise<EditedDrawing | Refusal> {
  const ends = bond?.ends ?? [];
  const doublesOf = (reading: DrawingStereo) => reading.possibleDoubles?.() ?? reading.doubles;
  const original = await read(molecule, shape);
  // The marks that go. At the two ends: a wavy one says "open" of what the end was, a wedge counts while its end is a center.
  const wedge = ({ display }: MoleculeBond) => ["wedge", "hashed"].includes(display?.bondStyle ?? "");
  const marked = molecule.bonds.filter(each => each.id !== bond?.id && wedge(each));
  const marksGone = molecule.bonds.filter(each => each.id !== bond?.id && ends.includes(each.fromAtomId) &&
    (each.display?.bondStyle === "wavy" || (wedge(each) && original.centers.has(each.fromAtomId)))).map(({ id }) => id);
  const unmarked = (drawing: MoleculeObject) => marksGone.length
    ? { ...drawing, bonds: drawing.bonds.map(each => marksGone.includes(each.id) ? withoutMark(each) : each) } : drawing;
  let reading = await read(unmarked(drawn));
  /** The wedges not gone yet whose atoms are centers only now. */
  const newly = () => marked.filter(({ id, fromAtomId }) => !marksGone.includes(id) && !original.centers.has(fromAtomId) && reading.centers.has(fromAtomId));
  const atEnds = newly().filter(each => ends.includes(each.fromAtomId)).map(({ id }) => id);
  if (atEnds.length) {
    marksGone.push(...atEnds);
    reading = await read(unmarked(drawn));
  }
  let markDropped = false;

  const could = new Set(doublesOf(original));
  const can = new Set(doublesOf(reading));
  const over: string[] = [], opened: string[] = [];
  const sided = bond?.side && can.has(bond.id) ? bond.side() : undefined;
  if (sided && "status" in sided) return sided;
  if (sided?.mirror) over.push(bond!.id);
  const flat = flatShape(molecule);
  const index = (id: string) => molecule.atoms.findIndex(atom => atom.id === id);
  for (const id of can) {
    if (id === bond?.id || could.has(id)) continue;
    // A double bond that can be E or Z only now: the drawing has to say what the model shows.
    const double = molecule.bonds.find(each => each.id === id)!;
    if (double.stereo) continue;
    const [c, d] = [index(double.fromAtomId), index(double.toAtomId)];
    const { left, right } = neighborsOf(graph, molecule.atoms.length, c, d);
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
  const final = async (side: SideSign | undefined): Promise<EditedDrawing | Refusal> => {
    const either = sided !== undefined && side === undefined;
    let after: MoleculeObject = drawn;
    if (over.length || either || opened.length || marksGone.length) {
      // The marks go first: the stored text the app's function writes must not hold them either.
      const made = make(unmarked(base), either);
      if ("status" in made) return made;
      const all = openedSides(made, opened);
      if (!all) return refused(NEW_SIDE_UNSEEN);
      after = all;
      reading = await read(after);
    }
    // RDKit's check names, one at a time, an atom whose center the model shows otherwise.
    const fresh = newly();
    const named = fresh.length ? namedCenter(molecule, reading.check(shape.drawn)) : undefined;
    const wrong = named ? fresh.filter(each => each.fromAtomId === named).map(({ id }) => id) : [];
    if (wrong.length) {
      marksGone.push(...wrong);
      markDropped = true;
      return final(side);
    }
    const stated = bond !== undefined && reading.doubles.has(bond.id);
    if (sided && side && !stated && !bond!.inRing) return final(undefined);
    if (sided && stated !== (side !== undefined)) return refused(NEW_SIDE_UNSEEN);
    const declared = declare({ either, marksGone, ...(opened.length ? { opened } : {}) });
    const seen = new Set([...can].filter(id => could.has(id) || !after.bonds.some(each => each.id === id && each.stereo === "either")));
    const fault = checkedEdit(base, after, declared) ?? othersAsBefore(original, reading, bond?.id, could, seen);
    if (fault) return refused(fault);
    return {
      molecule: after, reading, declared, sided: sided !== undefined, ...(side ? { side } : {}), markDropped,
      ...(over.length ? { mirrored: { molecule: base, over } } : {})
    };
  };
  return final(sided?.side);
}

/** `drawingChange` for all but the edited bond's own side. */
function othersAsBefore(before: DrawingStereo, after: DrawingStereo, bondId: string | undefined, could: ReadonlySet<string>, can: ReadonlySet<string>) {
  const but = (ids: ReadonlySet<string>) => new Set([...ids].filter(id => id !== bondId));
  return drawingChange({ ...before, doubles: but(before.doubles) }, { ...after, doubles: but(after.doubles) }, { could: but(could), can: but(can) });
}

/** The id of the atom RDKit's strict check names as a center the model shows otherwise (`problem`), or undefined. */
export function namedCenter(molecule: MoleculeObject, problem: string | undefined): string | undefined {
  const named = /^the stereocenter at [A-Za-z*]+(\d+) would /.exec(problem ?? "");
  return named ? molecule.atoms[Number(named[1]) - 1]?.id : undefined;
}

const MARKS = ["wedge", "hashed", "wavy"];
const turnedOver = (bond: MoleculeBond): MoleculeBond =>
  ({ ...bond, display: { ...bond.display, bondStyle: bond.display?.bondStyle === "wedge" ? "hashed" : "wedge" } });

/**
 * The marks a drop's bond may leave saying other than the model (`closeRing`, `joinPieces`): every wedge, hashed or wavy
 * bond whose narrow end is one of the atoms `at` (the ends of the new bond, and a ring closure's stated centers on its ring),
 * and every wedge and hashed one whose atom states a side only since it (in `centers` of the drawing after it, not in
 * `wereCenters` of the one before).
 */
export function dropMarkCandidates(molecule: MoleculeObject, at: readonly string[], centers: ReadonlySet<string>, wereCenters: ReadonlySet<string>): string[] {
  return molecule.bonds.filter(bond => {
    const style = bond.display?.bondStyle ?? "";
    if (!MARKS.includes(style)) return false;
    return at.includes(bond.fromAtomId) || (style !== "wavy" && centers.has(bond.fromAtomId) && !wereCenters.has(bond.fromAtomId));
  }).map(({ id }) => id);
}

/** The drawing with the marks of `gone` taken away and those of `turned` turned over, and nothing else changed. */
export const withMarks = (molecule: MoleculeObject, gone: ReadonlySet<string>, turned: ReadonlySet<string>): MoleculeObject => gone.size + turned.size
  ? { ...molecule, bonds: molecule.bonds.map(bond => gone.has(bond.id) ? withoutMark(bond) : turned.has(bond.id) ? turnedOver(bond) : bond) } : molecule;

/**
 * A drop's drawing whose marks say what the model `drawn` shows, as every edit's drawing does (`editedDrawing` takes away
 * a mark that comes to state another side than the model's): of `candidates` (`dropMarkCandidates`), each atom's marks are
 * first chosen by themselves, every other wedge and hashed bond off, so that no other center's mark says anything meanwhile (as
 * they are, else turned over, else taken away; a wavy one is taken away at once), and all chosen are put on together. Where the check
 * still names an atom of `candidates`, its marks are turned over, and where that does not make it right, taken away. `problem`: what
 * the check still says when even that does not. `removed`: marks that go whatever the check says (a center no shape of the drop
 * keeps: it can't state a side the model does not have).
 */
export async function dropMarks(molecule: MoleculeObject, candidates: readonly string[], drawn: Float64Array,
  read: (drawing: MoleculeObject) => Promise<DrawingStereo>, removed: readonly string[] = []): Promise<{ molecule: MoleculeObject; reading: DrawingStereo; gone: string[]; turned: string[]; problem?: string }> {
  const gone = new Set<string>(removed), turned = new Set<string>();
  const bondOf = (id: string) => molecule.bonds.find(bond => bond.id === id)!;
  const style = (id: string) => bondOf(id).display?.bondStyle;
  const marks = molecule.bonds.flatMap(bond => ["wedge", "hashed"].includes(bond.display?.bondStyle ?? "") ? [bond.id] : []);
  const ownOf = (center: string) => candidates.filter(id => !gone.has(id) && bondOf(id).fromAtomId === center);
  for (const center of new Set(candidates.filter(id => !gone.has(id)).map(id => bondOf(id).fromAtomId))) {
    const own = ownOf(center);
    const wavy = own.filter(id => style(id) === "wavy");
    // As they are; else turned over, a wavy one taken away; else all taken away.
    const tries = [{ away: [] as string[], over: [] as string[] }, { away: wavy, over: own.filter(id => !wavy.includes(id)) }];
    let right: typeof tries[number] | undefined;
    for (const { away, over } of tries) {
      const alone = withMarks(molecule, new Set([...marks.filter(id => !own.includes(id)), ...away]), new Set(over));
      if (namedCenter(molecule, (await read(alone)).check(drawn)) === center) continue;
      right = { away, over };
      break;
    }
    for (const id of right?.away ?? own) gone.add(id);
    for (const id of right?.over ?? []) turned.add(id);
  }
  for (;;) {
    const now = withMarks(molecule, gone, turned);
    const reading = await read(now);
    const problem = reading.check(drawn);
    const named = namedCenter(molecule, problem);
    const own = named ? ownOf(named) : [];
    if (!problem || !own.length) return { molecule: now, reading, gone: [...gone], turned: [...turned], ...(problem ? { problem } : {}) };
    if (own.some(id => style(id) !== "wavy" && !turned.has(id))) {
      for (const id of own) {
        if (style(id) === "wavy") gone.add(id);
        else turned.add(id);
      }
    } else {
      for (const id of own) {
        turned.delete(id);
        gone.add(id);
      }
    }
  }
}
