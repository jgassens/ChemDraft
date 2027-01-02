// The 3D editing try-out's editor on a real live model, with the live model's fake engine session, a clock and frames
// run by hand, the edit functions on the fake engine, and a small window: a document that a commit or Undo changes at
// once, and a sync the test runs, as the page draws again later. What reaches the document, what is refused, and that
// nothing waits for good or is left running.
import {
  createEmptyDocument, readModel3d, withModel3d, withoutModel3d, type ChemDraftDocument, type DocumentObject, type ElectronMarkObject,
  type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import type { NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dEditHost, type LiveModel3dPointer } from "../liveModel";
import { fakeOpenPull, manualTime, recordingSurface, settle, type FakeSession } from "../liveModelTestKit";
import { model3dDrawingView } from "../view";
import { withoutZincDativeBonds } from "../zinc";
import type { ChangeElementResult, ElementPlan } from "./changeElement";
import type { closeRing as CloseRing } from "./closeRing";
import type { AtomChange, ChangeElementInput, elementPlan as ElementPlanOf } from "./changeElement";
import { withoutMark, type DeclaredChange } from "./declaredChange";
import type { EditShape } from "./editEngine";
import type { growCarbon as GrowCarbon } from "./growCarbon";
import type { BondOrderValue, NextBondOrder, SetBondOrderInput, SetBondOrderResult } from "./setBondOrder";
import { changedNote } from "./editWords";
import { fakeEngineTransport, relabel, sameSide } from "../../atomPull/atomPullTestKit";
import { drawnDative } from "./editDrawing";
import { coneShape, fakeTools } from "./editTestKit";
import { add, at } from "./geometry";
import { defaultGrowPlace, grownDeclared, sketchGrowth } from "./growCarbon";
import { GROWN_NOTE, MARK_GONE, NOT_ON_MODEL, SHAPE_NOTE } from "./editWords";
import { atomElementCommandId } from "../../commands";
import { defaultHoverShortcuts } from "../../keybindingScheme";
import { LiveEdit3d, type EditToolKind } from "./liveEdit";
import { ZINC_CHANGED } from "./zincEdit";
import type { moveAtom as MoveAtom } from "./moveAtom";

const stub = vi.hoisted(() => ({
  closeRing: undefined as undefined | ((input: Parameters<typeof CloseRing>[0]) => ReturnType<typeof CloseRing>),
  moveAtom: undefined as undefined | ((input: Parameters<typeof MoveAtom>[0]) => ReturnType<typeof MoveAtom>),
  /** In place of growCarbon, given the real one. */
  growCarbon: undefined as undefined | ((input: Parameters<typeof GrowCarbon>[0], actual: typeof GrowCarbon) => ReturnType<typeof GrowCarbon>),
  closeCalls: [] as Parameters<typeof CloseRing>[0][],
  growCalls: [] as Parameters<typeof GrowCarbon>[0][],
  moveCalls: [] as Parameters<typeof MoveAtom>[0][],
  /** In place of the other half's setBondOrder, nextBondOrder and mirrorProblem: `raise` by default, as the contract says. */
  setBondOrder: undefined as undefined | ((input: SetBondOrderInput) => Promise<SetBondOrderResult>),
  nextBondOrder: undefined as undefined | ((molecule: MoleculeObject, shape: EditShape, bondId: string) => NextBondOrder),
  mirrorProblem: undefined as undefined | (() => string | undefined),
  orderCalls: [] as SetBondOrderInput[],
  nextCalls: [] as string[],
  mirrorCalls: [] as [MoleculeObject, { molecule: MoleculeObject; over: readonly string[] }][],
  declaredSeen: [] as DeclaredChange[],
  dativeCalls: [] as string[],
  /** In place of ringPartnerRefusal, which is asked with the Dative Bond tool's flag. */
  partner: undefined as undefined | ((from: string, to: string, dative: boolean | undefined) => string | undefined),
  partnerCalls: [] as { from: string; to: string; dative: boolean | undefined }[],
  /** In place of the other half's elementPlan and changeElement: `plan` and `change` by default, as the contract says. */
  elementPlan: undefined as undefined | ((...args: Parameters<typeof ElementPlanOf>) => ElementPlan),
  changeElement: undefined as undefined | ((input: ChangeElementInput) => Promise<ChangeElementResult>),
  planCalls: [] as { atomId: string; element: string; onHydrogen: boolean; was: string }[],
  changeCalls: [] as ChangeElementInput[],
  /** A plan by the drawing alone: the same element, a halogen added to a chain carbon, or the atom changed. */
  plan(...[molecule, , atomId, change, onHydrogen]: Parameters<typeof ElementPlanOf>): ElementPlan {
    const atom = molecule.atoms.find(each => each.id === atomId)!;
    const element = typeof change === "string" ? change : change.element;
    // A typed name that is the atom's element and charge is no change; another charge is one.
    if (typeof change !== "string" && change.typed && !onHydrogen) {
      return atom.element === element && (atom.formalCharge ?? 0) === (change.charge ?? 0) ? { status: "same" } : { status: "changes" };
    }
    const bonds = molecule.bonds.filter(bond => bond.fromAtomId === atomId || bond.toAtomId === atomId).length;
    if (onHydrogen) return { status: "adds" };
    if (atom.element === element) return { status: "same" };
    if (["F", "Cl", "Br", "I"].includes(element) && bonds > 1) {
      return atom.element === "C" ? { status: "adds" } : { status: "refused", reason: "it has too many bonds" };
    }
    return { status: "changes" };
  },
  /**
   * The atom becomes the element, with the hydrogens that element has there: the last of its own go, or new ones come
   * after the others. `moved`: drawn atoms the start shape moves by `by` Å.
   */
  change(input: ChangeElementInput, options: { moved?: readonly number[]; by?: readonly number[]; marksGone?: string[]; note?: "tight" } = {}): ChangeElementResult {
    const index = input.molecule.atoms.findIndex(atom => atom.id === input.atomId);
    // A typed name is an AtomChange: its charge (even none) is the atom's.
    const change: AtomChange = typeof input.element === "string" ? { element: input.element } : input.element;
    const charge = change.typed ? change.charge ?? 0 : undefined;
    const molecule = {
      ...input.molecule,
      // As the flat drawing relabels: a carbon shows its letter, and the atom's own label fields go.
      atoms: input.molecule.atoms.map((atom, i) => {
        if (i !== index) return atom;
        const { labelVisible: _letter, warningSuppressed: _dismissed, labelLiteral: _typed, ...rest } = atom;
        return { ...rest, element: change.element, ...(charge === undefined ? {} : { formalCharge: charge }), ...(change.element === "C" ? { labelVisible: true } : {}) };
      }),
      // The marks that go, as the declared change says.
      bonds: input.molecule.bonds.map(bond => options.marksGone?.includes(bond.id) ? withoutMark(bond) : bond)
    };
    const { drawn, hydrogens, hydrogenParents } = input.shape;
    const want = valence(molecule, index);
    const own = hydrogenParents.flatMap((parent, h) => parent === index ? [h] : []);
    const gone = own.slice(want);
    const kept = hydrogenParents.flatMap((_, h) => gone.includes(h) ? [] : [h]);
    const added = Math.max(0, want - own.length);
    const by = (parent: number, axis: number) => options.moved?.includes(parent) ? options.by![axis]! : 0;
    const shifted = drawn.map((value, i) => value + by(Math.floor(i / 3), i % 3));
    const parents = [...kept.map(h => hydrogenParents[h]!), ...Array<number>(added).fill(index)];
    const places = [
      ...kept.map(h => [0, 1, 2].map(axis => hydrogens[3 * h + axis]! + by(hydrogenParents[h]!, axis))),
      ...Array.from({ length: added }, () => [0, 0, 0])
    ];
    const mine = parents.flatMap((parent, h) => parent === index ? [h] : []);
    hydrogenPlaces(molecule, shifted, index, mine.length).forEach((place, k) => { places[mine[k]!] = place; });
    const shape: EditShape = { drawn: shifted, hydrogens: Float64Array.from(places.flat()), hydrogenParents: parents };
    input.onStart?.({ molecule, shape });
    const declared = {
      addedCarbons: [], addedBonds: [], changedElement: { id: input.atomId, element: change.element, marksGone: options.marksGone ?? [], ...(charge === undefined ? {} : { charge }) }
    } as DeclaredChange;
    return { status: "changed", molecule, shape, resting: true, settleOn: false, times: {}, gone, declared, ...(options.note ? { note: options.note } : {}) };
  },
  /**
   * The next order of the bond (single, double, triple, single), or the one asked, its two ends' hydrogens with it: one
   * less at each for a line more (the last of each), one more at each, after the others, for a line less. `moved`: drawn
   * atoms (and their hydrogens) the start shape moves by `by` Å. The declared change names the order for the mocked check.
   */
  raise(input: SetBondOrderInput, options: { settleOn?: boolean; moved?: readonly number[]; by?: readonly number[] } = {}): SetBondOrderResult {
    const NEXT = { single: "double", double: "triple", triple: "single" } as const;
    const bond = input.molecule.bonds.find(each => each.id === input.bondId)!;
    const dative = (input.order as string | undefined) === "dative";
    const order: BondOrderValue = dative ? "single" : input.order as BondOrderValue ?? NEXT[bond.order as BondOrderValue];
    // A dative bond is drawn as the flat drawing's Dative tool draws it: an arrow from the donor, the end that is no metal.
    const donor = [bond.fromAtomId, bond.toAtomId].find(id => input.molecule.atoms.find(atom => atom.id === id)!.element !== "Zn")!;
    const molecule = dative ? drawnDative(input.molecule, bond.id, donor)! : {
      ...input.molecule,
      bonds: input.molecule.bonds.map(each => each.id !== bond.id ? each : { ...each, order })
    };
    const ends = [bond.fromAtomId, bond.toAtomId].map(id => input.molecule.atoms.findIndex(atom => atom.id === id));
    const { drawn, hydrogens, hydrogenParents } = input.shape;
    const LINES: Record<string, number> = { single: 1, double: 2, triple: 3 };
    const more = LINES[order]! - LINES[bond.order]!;
    const donorEnd = ends[[bond.fromAtomId, bond.toAtomId].indexOf(donor)]!;
    // A dative bond has no lines: its donor gets back the hydrogen the ordinary bond took, the metal has none.
    const gone = dative ? [] : ends.flatMap(end => hydrogenParents.flatMap((parent, h) => parent === end ? [h] : []).slice(more > 0 ? -more : Infinity));
    const kept = hydrogenParents.flatMap((_, h) => gone.includes(h) ? [] : [h]);
    const by = (parent: number, axis: number) => options.moved?.includes(parent) ? options.by![axis]! : 0;
    const shifted = drawn.map((value, i) => value + by(Math.floor(i / 3), i % 3));
    const added = dative ? [donorEnd] : ends.flatMap(end => Array<number>(Math.max(0, -more)).fill(end));
    const parents = [...kept.map(h => hydrogenParents[h]!), ...added];
    const places = [
      ...kept.map(h => [0, 1, 2].map(axis => hydrogens[3 * h + axis]! + by(hydrogenParents[h]!, axis))),
      ...added.map(() => [0, 0, 0])
    ];
    // The two ends take their new order's form: a flat double bond, a straight triple bond, else a tetrahedron.
    for (const end of ends) {
      const own = parents.flatMap((parent, h) => parent === end ? [h] : []);
      hydrogenPlaces(molecule, shifted, end, own.length).forEach((place, k) => { places[own[k]!] = place; });
    }
    const shape: EditShape = { drawn: shifted, hydrogens: Float64Array.from(places.flat()), hydrogenParents: parents };
    input.onStart?.({ molecule, shape });
    const declared = { addedCarbons: [], addedBonds: [], ...(dative ? { changedBond: { id: bond.id, order: "dative", either: false, marksGone: [] } } : { testOrders: [[bond.id, order]] }) } as DeclaredChange;
    return { status: "set", molecule, order, shape, resting: true, settleOn: options.settleOn ?? false, times: {}, gone, declared };
  }
}));
/** The hydrogens the drawn atom `index` has room for, by its element and bonds. */
function valence(molecule: MoleculeObject, index: number): number {
  const { id, element } = molecule.atoms[index]!;
  const used = molecule.bonds.filter(bond => bond.fromAtomId === id || bond.toAtomId === id)
    .reduce((sum, bond) => sum + ({ single: 1, double: 2, triple: 3 } as Record<string, number>)[bond.order]!, 0);
  return Math.max(0, ({ C: 4, N: 3, O: 2, S: 2, F: 1, Cl: 1, Br: 1, Zn: 0 } as Record<string, number>)[element]! - used);
}

/**
 * What the real growth of a dative zinc makes (its drawing, its declared change), with the engine's part by hand: the new
 * atom 2 Å above the donor. The fake engine can't settle a zinc; the real one does (`zincBuild.real.test.ts`).
 */
async function grownZinc(input: Parameters<typeof GrowCarbon>[0]): ReturnType<typeof GrowCarbon> {
  const { molecule, newAtomId } = sketchGrowth(input.molecule, input.atomId, "Zn", 2, true);
  const donor = input.molecule.atoms.findIndex(each => each.id === input.atomId);
  const shape: EditShape = { ...input.shape, drawn: Float64Array.from([...input.shape.drawn, ...add(at(input.shape.drawn, donor), [0, 0, 1], 2)]) };
  input.onStart?.({ molecule, shape, newAtomId });
  return { status: "grown", molecule, newAtomId, resting: true, times: {}, settleOn: false, shape, declared: grownDeclared(input.atomId, newAtomId, "Zn", 2, true) };
}

/**
 * Where `count` hydrogens of the drawn atom `end` stand, for a drawing that lies in the xy plane: on the engine's
 * fake, a shape whose sides can be read as a sound one's can.
 */
function hydrogenPlaces(molecule: MoleculeObject, drawn: Float64Array, end: number, count: number): number[][] {
  const id = molecule.atoms[end]!.id;
  const bonds = molecule.bonds.filter(bond => bond.fromAtomId === id || bond.toAtomId === id);
  const here = [0, 1, 2].map(axis => drawn[3 * end + axis]!);
  const unit = (v: number[]) => v.map(value => value / Math.hypot(...v));
  const mix = (...terms: [number, number[]][]) => [0, 1, 2].map(axis => terms.reduce((sum, [k, v]) => sum + k * v[axis]!, 0));
  const near = bonds.map(bond => {
    const other = molecule.atoms.findIndex(atom => atom.id === (bond.fromAtomId === id ? bond.toAtomId : bond.fromAtomId));
    return unit([0, 1, 2].map(axis => drawn[3 * other + axis]! - here[axis]!));
  });
  const back = unit(mix(...near.map(v => [-1, v] as [number, number[]])));
  const side = unit([-near[0]![1]!, near[0]![0]!, 0]);
  const up = [0, 0, 1];
  let ways: number[][];
  if (bonds.some(bond => bond.order === "triple")) ways = [back];
  else if (bonds.some(bond => bond.order === "double")) {
    ways = near.length > 1 ? [back] : [1, -1].map(k => mix([0.5, back], [k * Math.sqrt(3) / 2, side]));
  } else if (near.length > 1) ways = [1, -1].map(k => mix([Math.sqrt(1 / 3), back], [k * Math.sqrt(2 / 3), up]));
  else ways = [0, 1, 2].map(k => mix([1 / 3, back], [Math.sqrt(8) / 3 * Math.cos(2 * Math.PI * k / 3), side],
    [Math.sqrt(8) / 3 * Math.sin(2 * Math.PI * k / 3), up]));
  return Array.from({ length: count }, (_, k) => mix([1, here], [1.09, ways[k]!]));
}
vi.mock("./closeRing", async original => {
  const actual = await original<typeof import("./closeRing")>();
  return { ...actual, closeRing: (input: Parameters<typeof actual.closeRing>[0]) => {
    stub.closeCalls.push(input);
    return (stub.closeRing ?? actual.closeRing)(input);
  }, ringPartnerRefusal: (molecule: MoleculeObject, shape: EditShape, from: string, to: string, dative?: true) => {
    stub.partnerCalls.push({ from, to, dative });
    return stub.partner ? stub.partner(from, to, dative) : (actual.ringPartnerRefusal as (...args: unknown[]) => string | undefined)(molecule, shape, from, to);
  } };
});
vi.mock("./growCarbon", async original => {
  const actual = await original<typeof import("./growCarbon")>();
  return { ...actual, growCarbon: (input: Parameters<typeof actual.growCarbon>[0]) => {
    stub.growCalls.push(input);
    return stub.growCarbon ? stub.growCarbon(input, actual.growCarbon) : actual.growCarbon(input);
  } };
});
vi.mock("./changeElement", () => ({
  elementPlan: (...args: Parameters<typeof ElementPlanOf>): ElementPlan => {
    const [molecule, , atomId, element, onHydrogen] = args;
    stub.planCalls.push({ atomId, element: typeof element === "string" ? element : element.element, onHydrogen, was: molecule.atoms.find(atom => atom.id === atomId)!.element });
    return (stub.elementPlan ?? stub.plan)(...args);
  },
  changeElement: async (input: ChangeElementInput) => {
    stub.changeCalls.push(input);
    return stub.changeElement ? stub.changeElement(input) : stub.change(input);
  }
}));
vi.mock("./setBondOrder", async original => {
  const actualOrder = await original<typeof import("./setBondOrder")>();
  return {
  setBondOrder: async (input: SetBondOrderInput) => {
    stub.orderCalls.push(input);
    return stub.setBondOrder ? stub.setBondOrder(input) : stub.raise(input);
  },
  nextBondOrder: (molecule: MoleculeObject, shape: EditShape, bondId: string): NextBondOrder => {
    stub.nextCalls.push(bondId);
    if (stub.nextBondOrder) return stub.nextBondOrder(molecule, shape, bondId);
    const from = molecule.bonds.find(bond => bond.id === bondId)!.order as BondOrderValue;
    return { status: "next", from, order: ({ single: "double", double: "triple", triple: "single" } as const)[from] };
  },
  mirrorProblem: (before: MoleculeObject, mirrored: { molecule: MoleculeObject; over: readonly string[] }) => {
    stub.mirrorCalls.push([before, mirrored]);
    return stub.mirrorProblem?.();
  },
  // The real plan, counted.
  dativePlan: (molecule: MoleculeObject, shape: EditShape, bondId: string) => {
    stub.dativeCalls.push(bondId);
    return actualOrder.dativePlan(molecule, shape, bondId);
  }
  };
});
// The other half widens the declared change for an order; here a declared `testOrders` is applied to the drawing
// before, and the real check runs on what is left.
vi.mock("./declaredChange", async original => {
  const actual = await original<typeof import("./declaredChange")>();
  return { ...actual, declaredChange: (before: MoleculeObject, after: MoleculeObject, declared: DeclaredChange) => {
    const { addedElement, changedElement, addedCharge, addedDative } = declared;
    if (addedElement !== undefined || changedElement || addedCharge || addedDative || declared.changedBond) stub.declaredSeen.push(declared);
    const orders = (declared as { testOrders?: [string, BondOrderValue][] }).testOrders;
    if (!orders) return actual.declaredChange(before, after, declared);
    stub.declaredSeen.push(declared);
    const meant = { ...before, bonds: before.bonds.map(bond => {
      const order = orders.find(([id]) => id === bond.id)?.[1];
      return order ? { ...bond, order } : bond;
    }) };
    return actual.declaredChange(meant, after, declared);
  } };
});
vi.mock("./moveAtom", async original => {
  const actual = await original<typeof import("./moveAtom")>();
  return { ...actual, moveAtom: (input: Parameters<typeof actual.moveAtom>[0]) => {
    stub.moveCalls.push(input);
    return (stub.moveAtom ?? actual.moveAtom)(input);
  } };
});

const UNITS = 20;
const ADD = "Add atom in 3D";
/** Screen pixels per page unit, as the window says; 1 again at each setup. */
let zoom = 1;

/**
 * A zigzag chain of `count` carbons (ids a, b, c, ...), 26 page units apart, its left end at `x`; its keys in the
 * schema's order, as a parsed document has them.
 */
function chain(count: number, x = 100, id = "m"): MoleculeObject {
  const ids = "abcdefgh".slice(0, count).split("");
  return {
    id, x, y: 85, width: 26 * (count - 1), height: 15, rotation: 0, style: {}, type: "molecule",
    structureFormat: "molfile-v2000", structure: "",
    atoms: ids.map((atomId, i) => ({ id: atomId, element: "C", x: x + 26 * i, y: i % 2 ? 85 : 100, formalCharge: 0 })),
    bonds: ids.slice(1).map((atomId, i) => ({ id: `${ids[i]}${atomId}`, fromAtomId: ids[i]!, toAtomId: atomId, order: "single" as const })),
    superatoms: [], rGroups: []
  };
}

/** The drawing flat in the screen plane at 1.5 Å bonds, turned a little, with hydrogens in a cone at each atom. */
async function coneFirstShape(asked: { molecule: MoleculeObject }) {
  const coords = Float64Array.from(asked.molecule.atoms.flatMap(atom => [atom.x / UNITS, -atom.y / UNITS, 0]));
  const cone = await coneShape(asked.molecule, [...coords]);
  return {
    status: "ready" as const,
    shape: {
      source: "embedded" as const, coords, givenHydrogens: { coords: cone.hydrogens, parents: [...cone.hydrogenParents] },
      view: model3dDrawingView({ rotation: quatFromAxisAngle([1, 0.2, 0], 0.3), unitsPerAngstrom: UNITS, offset: { x: 0, y: 0 } })
    }
  };
}

/** `document` with the first object of `object`'s id replaced by it. */
function replaced(document: ChemDraftDocument, object: DocumentObject): ChemDraftDocument {
  let done = false;
  const swap = (each: DocumentObject) => {
    if (done || each.id !== object.id) return each;
    done = true;
    return object;
  };
  return { ...document, pages: document.pages.map(page => ({ ...page, objects: page.objects.map(swap) })) };
}

/** The window as the editor sees it: its document changes at once on a commit or Undo; the page draws later (`sync`). */
class FakeWindow {
  past: ChemDraftDocument[] = [];
  future: ChemDraftDocument[] = [];
  labels: string[] = [];
  live!: LiveModel3d;
  refuse = false;
  throwWith?: string;
  /** What the window's own steps make of the final document before the edit's check sees it. */
  tweak?: (final: ChemDraftDocument) => ChemDraftDocument;
  /** While set, the model's own records wait, as the Workshop puts them off while a gesture is held. */
  putOff?: { record: Model3dRecordV1; label: string }[];
  constructor(public doc: ChemDraftDocument) {}
  object(id = "m") {
    return this.doc.pages[0]!.objects.find(object => object.id === id)!;
  }
  molecule() {
    return this.object() as MoleculeObject;
  }
  /** The live model's own record, stored as the Workshop stores it. */
  store(record: Model3dRecordV1, label: string) {
    if (this.putOff) return void this.putOff.push({ record, label });
    this.write(replaced(this.doc, withModel3d(this.molecule(), record)), label);
  }
  /** What was put off is stored now. */
  flush() {
    const waiting = this.putOff!;
    this.putOff = undefined;
    for (const { record, label } of waiting) this.store(record, label);
  }
  commit(update: (current: ChemDraftDocument) => ChemDraftDocument, label: string, _edited: string | readonly string[] | undefined,
    check: (final: ChemDraftDocument) => void): boolean {
    if (this.throwWith) throw new Error(this.throwWith);
    if (this.refuse) return false;
    const next = update(this.doc);
    if (next === this.doc) return false;
    const final = this.tweak?.(next) ?? next;
    check(final);
    this.write(final, label);
    return true;
  }
  write(next: ChemDraftDocument, label: string) {
    this.past.push(this.doc);
    this.doc = next;
    this.labels.push(label);
  }
  undo() {
    this.future.push(this.doc);
    this.doc = this.past.pop()!;
  }
  redo() {
    this.past.push(this.doc);
    this.doc = this.future.pop()!;
  }
  /** The page draws the document: the Workshop's sync, the document first. */
  sync() {
    this.live.documentChanged();
    this.live.update(this.molecule());
  }
}

interface Setup {
  molecule?: MoleculeObject;
  others?: DocumentObject[];
  page?: { width: number; height: number };
  /** Each opening of an engine session waits for what this gives. */
  openWait?: () => Promise<void> | undefined;
  show?: "3d" | "both";
  /** The model's first shape; the drawing lifted flat by default. */
  firstShape?: typeof coneFirstShape;
  /** The tool the editor works with; the Bond tool by default. */
  tool?: EditToolKind;
}

async function setup(options: Setup = {}) {
  const molecule = options.molecule ?? chain(3);
  const empty = createEmptyDocument({ title: "Edit in 3D", now: "2026-12-27T08:00:00.000Z", pageId: "p" });
  const first = empty.pages[0]!;
  // A page of another size, with a layout that says so (the schema checks the two agree).
  const size = options.page && {
    ...options.page, margin: { top: 0, right: 0, bottom: 0, left: 0 },
    layout: { presetId: first.layout.presetId, orientation: first.layout.orientation, widthPx: options.page.width,
      heightPx: options.page.height, marginTopPx: 0, marginRightPx: 0, marginBottomPx: 0, marginLeftPx: 0 }
  };
  const page = { ...first, ...size, objects: [molecule, ...options.others ?? []] };
  const w = new FakeWindow({ ...empty, pages: [page], selection: { pageId: "p", objectIds: ["m"] } });
  const time = manualTime();
  const drawing = recordingSurface();
  const sessions: FakeSession[] = [];
  const statuses: string[] = [];
  const live = new LiveModel3d({
    molecule, owner: {
      record: (record, label) => w.store(record, label), status: message => { statuses.push(message); }, clicked: () => {},
      statusSerial: () => statuses.length
    },
    surface: drawing.surface, clock: time.clock, scheduleFrame: time.schedule, reducedMotion: () => false, pxPerUnit: () => zoom,
    firstShape: options.firstShape ?? coneFirstShape, openPull: fakeOpenPull(sessions, { wait: () => options.openWait?.() }), stereoCheck: async () => () => undefined
  });
  w.live = live;
  live.setShow(options.show ?? "3d");
  await settle();
  time.frame(0);
  time.frame(LIVE_OPEN_MS + 10);
  sessions.at(-1)?.converge();
  time.frame();
  w.sync();
  time.frame();
  expect(readModel3d(w.molecule()).status).toBe("current");
  const { tools, fakes } = fakeTools();
  let host!: LiveModel3dEditHost;
  const editor = (given: LiveModel3dEditHost) => {
    host = given;
    return new LiveEdit3d(given, { tool: options.tool ?? "bond", tools, document: () => w.doc, commit: (...args) => w.commit(...args), putOff: () => (w.putOff?.length ?? 0) > 0 });
  };
  live.setEditor(editor);
  time.frame();
  stub.closeCalls.length = stub.moveCalls.length = stub.growCalls.length = 0;
  stub.closeRing = stub.moveAtom = stub.growCarbon = undefined;
  stub.orderCalls.length = stub.nextCalls.length = stub.mirrorCalls.length = stub.declaredSeen.length = 0;
  stub.setBondOrder = stub.nextBondOrder = stub.mirrorProblem = undefined;
  stub.planCalls.length = stub.changeCalls.length = stub.partnerCalls.length = stub.dativeCalls.length = 0;
  stub.elementPlan = stub.changeElement = stub.partner = undefined;
  zoom = 1;
  return { w, live, time, drawing, sessions, statuses, tools, fakes, host, editor };
}
type T = Awaited<ReturnType<typeof setup>>;

const pointer = (x: number, y: number): LiveModel3dPointer => ({ pointerId: 1, x, y, pointerType: "mouse", button: 0 });

function atom(t: T, index: number) {
  const found = t.drawing.last()!.atoms.find(candidate => candidate.id === String(index));
  if (!found) throw new Error(`atom ${index} is not drawn`);
  return { x: found.x, y: found.y };
}

function click(t: T, index: number) {
  const at = atom(t, index);
  t.live.hoverAt(pointer(at.x, at.y));
  expect(t.live.press(pointer(at.x, at.y))).toBe("held");
  t.live.release(1, false, pointer(at.x + 1, at.y + 1));
}

/** Lets promises run and frames draw until `done`, or fails with the last status. */
async function until(t: T, done: () => boolean, rounds = 300) {
  for (let round = 0; round < rounds && !done(); round += 1) {
    await settle();
    t.time.frame();
  }
  expect(done(), `status: ${t.statuses.at(-1)}`).toBe(true);
}

/** Rounds enough for an edit to finish if it were going to. */
async function idle(t: T, rounds = 40) {
  for (let round = 0; round < rounds; round += 1) {
    await settle();
    t.time.frame(50);
  }
}

const adds = (t: T) => t.w.labels.filter(label => label === ADD).length;

/** Lets promises run, with no frame drawn, until `done`. */
async function undrawn(done: () => boolean) {
  for (let round = 0; round < 300 && !done(); round += 1) await settle();
  expect(done()).toBe(true);
}

/** A click at a point on the page, with no frame drawn before it. */
function clickAt(t: T, at: { x: number; y: number }) {
  t.live.hoverAt(pointer(at.x, at.y));
  expect(t.live.press(pointer(at.x, at.y))).toBe("held");
  t.live.release(1, false, pointer(at.x, at.y));
}

/** A gate on the hydrogens the edit places for its new carbon: the job waits there until `open`. */
function gateHydrogens(t: T) {
  const place = t.tools.placeHydrogens!;
  const gate: { open: () => void; signals: AbortSignal[]; shut: boolean } = { open: () => {}, signals: [], shut: true };
  const opened = new Promise<void>(resolve => { gate.open = () => { gate.shut = false; resolve(); }; });
  t.tools.placeHydrogens = async (molfile, shape, signal) => {
    gate.signals.push(signal);
    if (gate.shut) await opened;
    return place(molfile, shape, signal);
  };
  return gate;
}

/** A record of the molecule the window stores as from elsewhere: the same, its first atom 0.05 Å along x. */
function foreignRecord(t: T): Model3dRecordV1 {
  const read = readModel3d(t.w.molecule());
  if (read.status !== "current") throw new Error("no record");
  const record = structuredClone(read.model) as Model3dRecordV1;
  record.coords3d[0] = Math.round((record.coords3d[0]! + 0.05) * 1e4) / 1e4;
  record.updatedAt = "2026-12-27T09:00:00.000Z";
  return record;
}

/** The ring the fake engine can't close: the flat drawing's own bond, the shape kept less the two hydrogens. */
async function standInClose(input: Parameters<typeof CloseRing>[0]): ReturnType<typeof CloseRing> {
  const { createPhase4Document, nativeSingleBondHotkeyAtAtomTarget } = await import("../../documentWorkflow");
  const base = createPhase4Document();
  const [from, to] = [input.fromAtomId, input.toAtomId].map(id => input.molecule.atoms.find(each => each.id === id)!);
  const done = nativeSingleBondHotkeyAtAtomTarget({ ...base, pages: [{ ...base.pages[0]!, objects: [input.molecule] }] },
    { kind: "atom", atomId: from!.id, distanceToPointer: 0, objectId: input.molecule.id } as NativeMoleculeDeleteTarget,
    { newAtomPoint: { x: to!.x, y: to!.y }, targetAtomId: to!.id, direction: { x: 1, y: 0 } });
  const single = done.document.pages[0]!.objects.find(candidate => candidate.id === input.molecule.id) as MoleculeObject;
  // A dative bond is an arrow from the donor, as the Dative tool draws it.
  const added = single.bonds.find(bond => !input.molecule.bonds.some(old => old.id === bond.id))!;
  const molecule = input.dative ? drawnDative(single, added.id, from!.element === "Zn" ? to!.id : from!.id)! : single;
  const kept = input.shape.hydrogenParents.flatMap((_, h) => input.hydrogens.includes(h) ? [] : [h]);
  return {
    status: "closed", molecule, energy: 0, resting: true, tried: 1, sound: 1, ringSize: 4, gone: input.hydrogens,
    declared: {
      addedCarbons: [], addedBonds: [input.dative && from!.element === "Zn" ? [to!.id, from!.id] : [from!.id, to!.id]],
      ...(input.dative ? { addedDative: true as const } : {})
    },
    shape: {
      drawn: input.shape.drawn, hydrogens: Float64Array.from(kept.flatMap(h => [...input.shape.hydrogens.slice(3 * h, 3 * h + 3)])),
      hydrogenParents: kept.map(h => input.shape.hydrogenParents[h]!)
    }
  };
}

/** Where `picture` drew record atom `index`. */
function drawnIn(picture: ReturnType<T["drawing"]["last"]>, index: number) {
  const found = picture!.atoms.find(candidate => candidate.id === String(index));
  if (!found) throw new Error(`atom ${index} is not drawn`);
  return { x: found.x, y: found.y };
}

/** The window stores a record from elsewhere, and the live model is told to land it and settle on, as after an edit. */
async function landForeign(t: T) {
  t.w.write(replaced(t.w.doc, withModel3d(t.w.molecule(), foreignRecord(t))), "Edit");
  const read = readModel3d(t.w.molecule());
  if (read.status !== "current") throw new Error("not current");
  t.host.land({ record: read.model as Model3dRecordV1, from: new Float64Array(0), settleOn: true });
  t.w.sync();
}

/** The window stores the molecule's record from elsewhere, its first two atoms exchanged and every index with them. */
function storeSwapped(t: T) {
  const read = readModel3d(t.w.molecule());
  if (read.status !== "current") throw new Error("no record");
  const record = structuredClone(read.model) as Model3dRecordV1;
  const swap = (i: number) => i === 0 ? 1 : i === 1 ? 0 : i;
  [record.atoms[0], record.atoms[1]] = [record.atoms[1]!, record.atoms[0]!];
  record.atoms = record.atoms.map(each => each.parent === undefined ? each : { ...each, parent: swap(each.parent) });
  record.bonds = record.bonds.map(([a, b, order]) => [swap(a), swap(b), order]);
  record.coords3d = record.atoms.flatMap((_, i) => read.model.coords3d.slice(3 * swap(i), 3 * swap(i) + 3));
  record.updatedAt = "2026-12-27T09:00:00.000Z";
  t.w.write(replaced(t.w.doc, withModel3d(t.w.molecule(), record)), "Elsewhere");
  expect(readModel3d(t.w.molecule()).status).toBe("current");
}

/** The atoms at the two ends of the document's bond to `atomId` (the last atom by default), that one first. */
function bondTo(t: T, atomId = t.w.molecule().atoms.at(-1)!.id): string[] {
  const bonds = t.w.molecule().bonds.filter(bond => bond.fromAtomId === atomId || bond.toAtomId === atomId);
  expect(bonds).toHaveLength(1);
  return [atomId, bonds[0]!.fromAtomId === atomId ? bonds[0]!.toAtomId : bonds[0]!.fromAtomId];
}

const goesBack: (typeof stub)["moveAtom"] = async () => ({ status: "back", reason: "test", startDistance: 1, candidates: [] });

describe("the 3D editing try-out's editor", () => {
  it("stores two quick clicks, the second queued while the first is held open, each from the one before", async () => {
    const t = await setup();
    const gate = gateHydrogens(t);
    click(t, 0);
    await settle();
    expect(gate.signals).toHaveLength(1);
    click(t, 2);
    await settle();
    gate.open();
    await until(t, () => adds(t) === 1);
    // The second waits for the first one's record to come back in the molecule.
    await idle(t, 5);
    expect(adds(t)).toBe(1);
    t.w.sync();
    await until(t, () => adds(t) === 2);
    t.w.sync();
    const atoms = t.w.molecule().atoms;
    expect(atoms).toHaveLength(5);
    const bonded = (a: string, b: string) => t.w.molecule().bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === [a, b].sort().join());
    expect(bonded("a", atoms[3]!.id) && bonded("c", atoms[4]!.id)).toBe(true);
  }, 60_000);

  it("drops a running edit, the clicks queued behind it and a held press at any other change of the document (finding 5)", async () => {
    const other = chain(2, 300, "n");
    const t = await setup({ others: [other] });
    const gate = gateHydrogens(t);
    click(t, 0);
    await settle();
    click(t, 2);
    // Another object moves while the first edit runs; the molecule stays the very same object.
    t.w.write(replaced(t.w.doc, { ...other, x: 310, atoms: other.atoms.map(each => ({ ...each, x: each.x + 10 })) }), "Move");
    t.w.sync();
    gate.open();
    await idle(t);
    expect(adds(t)).toBe(0);
    expect(gate.signals[0]!.aborted).toBe(true);
    // A press held across a change does nothing at its release.
    const at = atom(t, 0);
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    t.w.write(replaced(t.w.doc, other), "Move back");
    t.w.sync();
    t.live.release(1, false, pointer(at.x, at.y));
    await idle(t);
    expect(adds(t)).toBe(0);
    expect(t.w.molecule().atoms).toHaveLength(3);
    // And the editor is ready again: the next click is stored.
    click(t, 0);
    await until(t, () => adds(t) === 1);
  }, 60_000);

  it("is ready again when its commit is undone before the record came back in the molecule (finding 6)", async () => {
    const t = await setup();
    click(t, 0);
    await until(t, () => adds(t) === 1);
    // Undo before the page drew the commit: the molecule the live model gets is the one it has, and it says nothing.
    t.w.undo();
    t.w.sync();
    t.time.frame();
    expect(t.w.molecule().atoms).toHaveLength(3);
    click(t, 2);
    await until(t, () => adds(t) === 2);
    t.w.sync();
    // Built on the undone document, not on the first edit.
    expect(t.w.molecule().atoms).toHaveLength(4);
    expect(t.w.molecule().bonds.some(bond => bond.fromAtomId === "c" || bond.toAtomId === "c")).toBe(true);
  }, 60_000);

  it("gives up a commit that stored nothing the molecule holds, refuses a refused commit and one that throws, then edits again", async () => {
    const t = await setup();
    t.w.refuse = true;
    click(t, 0);
    await idle(t);
    expect(adds(t)).toBe(0);
    t.w.refuse = false;
    t.w.throwWith = "the window said no";
    click(t, 0);
    await until(t, () => t.statuses.some(status => status.includes("the window said no")));
    expect(adds(t)).toBe(0);
    t.w.throwWith = undefined;
    // A commit the window takes but stores without the record: nothing ever comes back to wait for.
    const commit = t.w.commit.bind(t.w);
    t.w.commit = (update, label, structure, check) => commit(current => {
      const next = update(current);
      const molecule = next.pages[0]!.objects.find(object => object.id === "m") as MoleculeObject;
      return replaced(next, withoutModel3d(molecule));
    }, label, structure, () => undefined);
    click(t, 0);
    await until(t, () => adds(t) === 1);
    t.w.commit = commit;
    t.w.undo();
    t.w.sync();
    click(t, 0);
    await until(t, () => adds(t) === 2);
  }, 60_000);

  it("asks for a spare when a commit is not kept without a reason, as at the other ends of an edit", async () => {
    const t = await setup();
    const quiets: (() => boolean)[] = [];
    t.tools.spare = { want: quiet => { quiets.push(quiet); }, end: () => {} };
    let atCommit: number | undefined;
    const commit = t.w.commit.bind(t.w);
    t.w.commit = (...args) => { atCommit = quiets.length; return commit(...args); };
    t.w.refuse = true;
    click(t, 0);
    await until(t, () => atCommit !== undefined);
    await idle(t);
    expect(adds(t)).toBe(0);
    expect(quiets.length).toBeGreaterThan(atCommit!);
    expect(quiets.at(-1)!()).toBe(true);
  }, 60_000);

  it("stores a drawing moved back onto the page with every other object its very self (finding 1)", async () => {
    const other = chain(2, 300, "n");
    const t = await setup({ molecule: chain(3, 4), others: [other] });
    const was = t.w.molecule().atoms[0]!.x;
    click(t, 0);
    await until(t, () => adds(t) === 1);
    const molecule = t.w.molecule();
    expect(molecule.atoms).toHaveLength(4);
    expect(molecule.x).toBeGreaterThanOrEqual(0);
    // The growth went past the edge and the drawing moved back: the old atoms moved with it.
    expect(molecule.atoms[0]!.x).toBeGreaterThan(was);
    expect(t.w.object("n")).toBe(other);
  }, 60_000);

  it("refuses a move back onto the page that takes a mark along, and a final document that changes another object (finding 1)", async () => {
    const lonePair: ElectronMarkObject = {
      id: "lp", type: "electron-mark", markKind: "lone-pair", anchor: { kind: "atom", objectId: "m", atomId: "a" },
      atomAssociation: "explicit", x: 0, y: 104, width: 12, height: 12, rotation: 0, style: {}
    };
    const t = await setup({ molecule: chain(3, 4), others: [lonePair] });
    const before = JSON.stringify(t.w.doc);
    click(t, 0);
    await until(t, () => t.statuses.some(status => status.includes("would move other objects too")));
    expect(JSON.stringify(t.w.doc)).toBe(before);

    const other = chain(2, 300, "n");
    const u = await setup({ molecule: chain(3, 4), others: [other] });
    u.w.tweak = final => replaced(final, { ...other, style: { color: "#ff0000" } } as MoleculeObject);
    click(u, 0);
    await until(u, () => u.statuses.some(status => status.includes("change another object")));
    expect(adds(u)).toBe(0);
    expect(u.w.object("n")).toBe(other);
  }, 60_000);

  it("takes a place that keeps the drawing on the page, then one that fits it moved back, in 3D only too (6)", async () => {
    // Beside the edge, the drawing's own first place (to the left) would make it wider than the page: up or down fits.
    const molecule = chain(6, 10);
    const t = await setup({ molecule, page: { width: 156, height: 400 } });
    click(t, 0);
    await until(t, () => adds(t) === 1);
    const grown = t.w.molecule();
    expect(grown.atoms).toHaveLength(7);
    expect(grown.atoms[0]!.x).toBe(10);
    expect(grown.x).toBeGreaterThanOrEqual(0);
    expect(grown.x + grown.width).toBeLessThanOrEqual(156);
    // Its margin (8 units) takes every place past the left edge: one that fits the page once moved back whole.
    const wide = chain(6, 4);
    const u = await setup({ molecule: wide, page: { width: wide.width + 30, height: 400 } });
    click(u, 0);
    await until(u, () => adds(u) === 1);
    const moved = u.w.molecule();
    expect(moved.atoms).toHaveLength(7);
    expect(moved.x).toBeGreaterThanOrEqual(0);
    expect(moved.x + moved.width).toBeLessThanOrEqual(wide.width + 30);
  }, 60_000);

  it("refuses in words about the page a drawing that is bigger than the page in every direction (6)", async () => {
    const molecule = chain(6, 4);
    const t = await setup({ molecule, page: { width: molecule.width - 10, height: 400 } });
    const before = JSON.stringify(t.w.doc);
    click(t, 0);
    await until(t, () => t.statuses.includes("Can't add a carbon: the page has no room left for the drawing."));
    expect(JSON.stringify(t.w.doc)).toBe(before);
  }, 60_000);

  it("refuses to edit when another object has the molecule's id, and a final document that adds one (finding 2)", async () => {
    const twin = { ...chain(2, 300), id: "m" };
    const t = await setup({ others: [twin] });
    const before = JSON.stringify(t.w.doc);
    click(t, 0);
    await until(t, () => t.statuses.some(status => status.includes("same id")));
    expect(JSON.stringify(t.w.doc)).toBe(before);

    const u = await setup();
    u.w.tweak = final => ({ ...final, pages: [{ ...final.pages[0]!, objects: [...final.pages[0]!.objects, twin] }] });
    click(u, 0);
    await until(u, () => u.statuses.some(status => status.includes("same id")));
    expect(adds(u)).toBe(0);
  }, 60_000);

  it("refuses, in words, a stored record whose atoms are in another order than the drawing's (findings 7 and 9)", async () => {
    const t = await setup();
    storeSwapped(t);
    t.w.sync();
    t.time.frame();
    const before = JSON.stringify(t.w.doc);
    click(t, 1);
    await idle(t);
    expect(JSON.stringify(t.w.doc)).toBe(before);
    expect(t.statuses.at(-1)).toContain("atoms in another order");
  }, 60_000);

  it("takes a click while the last edit still settles on the screen: the settle stops at the press (finding 9)", async () => {
    const t = await setup();
    // A record from an edit that was not at rest when stored: it settles on in the live model.
    await landForeign(t);
    await settle();
    t.time.frame();
    const session = t.sessions.at(-1)!;
    expect(session.calls).toContain("optimize");
    expect(t.host.atRest()).toBeUndefined();
    click(t, 0);
    expect(session.calls.at(-1)).toBe("cancel");
    await until(t, () => adds(t) === 1);
  }, 60_000);

  it("takes a click on an atom hovered while the shape settles on the screen: the hover's miss is not the press's (review 2)", async () => {
    const t = await setup();
    await landForeign(t);
    await settle();
    t.time.frame();
    expect(t.host.atRest()).toBeUndefined();
    // Hovered for a frame while the model can't be read, then clicked.
    const at = atom(t, 0);
    t.live.hoverAt(pointer(at.x, at.y));
    t.time.frame();
    clickAt(t, at);
    await until(t, () => adds(t) === 1);
    expect(stub.growCalls[0]!.atomId).toBe("a");
  }, 60_000);

  it("reads a press during a settle in the frame on the screen: an engine step since moves nothing first (press as seen)", async () => {
    const t = await setup();
    await landForeign(t);
    await settle();
    t.time.frame();
    const session = t.sessions.at(-1)!;
    expect(session.calls).toContain("optimize");
    const at = atom(t, 0);
    // A step of the settle comes in, 0.65 Å along x, and waits for the next frame.
    expect(session.chunk(0.65)).toBe(true);
    const shown = t.drawing.pictures.length;
    clickAt(t, at);
    const drawn = t.drawing.pictures.length;
    await until(t, () => adds(t) === 1);
    expect(stub.growCalls[0]!.atomId).toBe("a");
    // The press drew no frame.
    expect(drawn).toBe(shown);
  }, 60_000);

  // The move from 3D to Both takes 400 ms and stores its show record when it ends; the page brings that record back
  // into the molecule (the document first) before the pointer is let go.
  it.each([["200 ms into it", 200, 200], ["drawn at 398 ms and pressed at 403 ms", 398, 403], ["after its end", 410, 420]] as const)(
    "adds the carbon for a click on an atom %s of the move to Both: the model's own record coming back keeps the press (press as seen 3)",
    async (_, drawnAt, pressedAt) => {
      const t = await setup();
      t.live.setShow("both");
      t.time.frame(0);
      const start = t.host.clock();
      t.time.frame(drawnAt);
      const at = atom(t, 1);
      t.live.hoverAt(pointer(at.x, at.y));
      t.time.set(start + pressedAt);
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      const read = readModel3d(t.w.molecule());
      expect(read.status === "current" && read.model.show).toBe("both");
      t.w.sync();
      t.live.release(1, false, pointer(at.x + 1, at.y + 1));
      await until(t, () => adds(t) === 1);
      expect(stub.growCalls[0]!.atomId).toBe("b");
    }, 60_000);

  it("drops a press held at the end of the move to Both when the show record is undone before the release (press as seen 3)", async () => {
    const t = await setup();
    t.live.setShow("both");
    t.time.frame(0);
    t.time.frame(410);
    const at = atom(t, 1);
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    t.w.undo();
    t.w.sync();
    t.live.release(1, false, pointer(at.x + 1, at.y + 1));
    await idle(t);
    expect(adds(t)).toBe(0);
    expect(stub.growCalls).toHaveLength(0);
  }, 60_000);

  describe("a click that waits while the model stores its own record", () => {
    /** An atom pulled with the Select tool and let go; the released model settles. */
    function pull(t: T): FakeSession {
      t.live.setEditor(undefined);
      const at = atom(t, 0);
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      t.live.move(pointer(at.x + 15, at.y));
      const session = t.sessions.at(-1)!;
      expect(session.frame(0.15)).toBe(true);
      expect(t.live.release(1)).toBe(true);
      expect(session.state.phase).toBe("settling");
      return session;
    }

    /** The same, and the Bond tool is chosen while the model settles. */
    async function pullThenBond(t: T): Promise<FakeSession> {
      const session = pull(t);
      t.live.setEditor(t.editor);
      t.time.frame();
      return session;
    }

    /** The one carbon the click on atom `id` adds, grown from the pull as stored (`pulled`), which Undo gives back. */
    async function addsOnPulled(t: T, pulled: ChemDraftDocument, id: string) {
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await idle(t);
      expect(stub.growCalls).toHaveLength(1);
      const stored = pulled.pages[0]!.objects.find(object => object.id === "m") as MoleculeObject;
      const read = readModel3d(stored);
      if (read.status !== "current") throw new Error("no record");
      expect(stub.growCalls[0]!.molecule).toBe(stored);
      stub.growCalls[0]!.shape.drawn.forEach((value, i) => expect(value).toBeCloseTo(read.model.coords3d[i]!, 3));
      expect(bondTo(t)).toEqual([t.w.molecule().atoms.at(-1)!.id, id]);
      t.w.undo();
      expect(t.w.doc).toBe(pulled);
    }

    it.each(["let go before the pull is stored", "still down when the pull is stored"] as const)(
      "runs once, on the stored shape: the button %s", async when => {
        const t = await setup();
        const session = await pullThenBond(t);
        const at = atom(t, 2);
        expect(t.live.press(pointer(at.x, at.y))).toBe("held");
        if (when === "let go before the pull is stored") t.live.release(1, false, pointer(at.x, at.y));
        expect(session.answer()).toBe(true);
        expect(t.w.labels.at(-1)).toBe("Pull atom in 3D");
        const pulled = t.w.doc;
        // The page has not drawn the stored pull yet: nothing starts from the molecule without it.
        await idle(t, 5);
        expect(stub.growCalls).toHaveLength(0);
        t.w.sync();
        if (when === "still down when the pull is stored") t.live.release(1, false, pointer(at.x, at.y));
        await addsOnPulled(t, pulled, "c");
      }, 60_000);

    it.each(["let go before the pull is handed out", "let go after it, before it is stored"] as const)(
      "runs once when the window puts the store off: the button %s", async when => {
        const t = await setup();
        const session = await pullThenBond(t);
        const at = atom(t, 2);
        expect(t.live.press(pointer(at.x, at.y))).toBe("held");
        if (when === "let go before the pull is handed out") t.live.release(1, false, pointer(at.x, at.y));
        const before = t.w.doc;
        t.w.putOff = [];
        expect(session.answer()).toBe(true);
        expect(t.w.doc).toBe(before);
        if (when === "let go after it, before it is stored") t.live.release(1, false, pointer(at.x, at.y));
        await idle(t, 5);
        expect(stub.growCalls).toHaveLength(0);
        t.w.flush();
        const pulled = t.w.doc;
        t.w.sync();
        await addsOnPulled(t, pulled, "c");
      }, 60_000);

    it("keeps two clicks, each run in turn", async () => {
      const t = await setup();
      const session = await pullThenBond(t);
      click(t, 0);
      click(t, 2);
      expect(session.answer()).toBe(true);
      t.w.sync();
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await until(t, () => adds(t) === 2);
      t.w.sync();
      await idle(t);
      expect(adds(t)).toBe(2);
      expect(stub.growCalls.map(call => call.atomId)).toEqual(["a", "c"]);
      expect(t.w.molecule().atoms).toHaveLength(5);
    }, 60_000);

    it("keeps the click when a drag, refused while the pull settles, is still held at the store", async () => {
      const t = await setup();
      const session = await pullThenBond(t);
      click(t, 2);
      const at = atom(t, 1);
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      t.live.move(pointer(at.x + 10, at.y));
      expect(session.answer()).toBe(true);
      t.w.sync();
      t.live.release(1, false, pointer(at.x + 10, at.y));
      await until(t, () => adds(t) === 1);
      expect(stub.growCalls[0]!.atomId).toBe("c");
      expect(stub.moveCalls).toHaveLength(0);
    }, 60_000);

    it("drops a drag under way when the put off pull is stored, as at any change of its shape", async () => {
      const t = await setup();
      const session = await pullThenBond(t);
      t.w.putOff = [];
      expect(session.answer()).toBe(true);
      t.time.frame(300);
      const at = atom(t, 1);
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      t.live.move(pointer(at.x + 30, at.y));
      t.time.frame();
      expect(atom(t, 1).x).toBeCloseTo(at.x + 30, 3);
      t.w.flush();
      t.w.sync();
      t.time.frame();
      // The atom is back where the stored shape has it, before the pointer is let go.
      expect(Math.abs(atom(t, 1).x - at.x)).toBeLessThan(10);
      t.live.release(1, false, pointer(at.x + 30, at.y));
      await idle(t);
      expect(stub.moveCalls).toHaveLength(0);
    }, 60_000);

    it("keeps a click whose own press stores a turn made while an edit's shape settled", async () => {
      const t = await setup();
      await landForeign(t);
      await settle();
      t.time.frame();
      t.time.frame(300);
      expect(t.sessions.at(-1)!.calls).toContain("optimize");
      // A turn during the settle: its record waits for the shape to come to rest, which the next press brings.
      const from = atom(t, 1);
      expect(t.live.press({ ...pointer(from.x, from.y), altKey: true })).toBe("held");
      t.live.move({ ...pointer(from.x + 25, from.y + 10), altKey: true });
      t.live.release(1);
      t.time.frame();
      expect(t.w.labels).not.toContain("Turn 3D model");
      click(t, 0);
      expect(t.w.labels.at(-1)).toBe("Turn 3D model");
      t.w.sync();
      await until(t, () => adds(t) === 1);
      expect(stub.growCalls[0]!.atomId).toBe("a");
    }, 60_000);

    it("drops a click whose own press stored a turn, when an Undo comes before the page draws (point 2)", async () => {
      const t = await setup();
      await landForeign(t);
      await settle();
      t.time.frame();
      t.time.frame(300);
      expect(t.sessions.at(-1)!.calls).toContain("optimize");
      const from = atom(t, 1);
      expect(t.live.press({ ...pointer(from.x, from.y), altKey: true })).toBe("held");
      t.live.move({ ...pointer(from.x + 25, from.y + 10), altKey: true });
      t.live.release(1);
      t.time.frame();
      expect(t.w.labels).not.toContain("Turn 3D model");
      const at = atom(t, 0);
      t.live.hoverAt(pointer(at.x, at.y));
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      // The press stopped the settle and stored the turn at once; the Undo comes before the page draws it.
      expect(t.w.labels.at(-1)).toBe("Turn 3D model");
      t.w.undo();
      t.w.sync();
      t.live.release(1, false, pointer(at.x, at.y));
      await idle(t);
      expect(stub.growCalls).toHaveLength(0);
      expect(adds(t)).toBe(0);
    }, 60_000);

    it("waits for a record the window still holds back from before the Bond tool was chosen, and then adds the carbon (point 3)", async () => {
      const t = await setup();
      t.live.setEditor(undefined);
      t.w.putOff = [];
      // A turn let go: a drawing's handle is held, so its record waits.
      const from = atom(t, 1);
      expect(t.live.press({ ...pointer(from.x, from.y), altKey: true })).toBe("held");
      t.live.move({ ...pointer(from.x + 25, from.y + 10), altKey: true });
      t.live.release(1);
      expect(t.w.putOff).toHaveLength(1);
      const turn = t.w.putOff![0]!.record;
      t.live.setEditor(t.editor);
      t.time.frame();
      click(t, 0);
      await idle(t, 5);
      expect(stub.growCalls).toHaveLength(0);
      t.w.flush();
      t.w.sync();
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await idle(t, 5);
      // The turn is stored first, and the carbon was grown from the turned model.
      expect(t.w.labels.filter(label => label === "Turn 3D model" || label === ADD)).toEqual(["Turn 3D model", ADD]);
      expect(t.statuses.filter(status => status.includes("was not kept"))).toEqual([]);
      const final = readModel3d(t.w.molecule());
      expect(final.status === "current" && final.model.view.rotation).toEqual(turn.view.rotation);
    }, 60_000);

    it.each([
      "Undo after the page drew the pull", "Undo before the page drew the pull", "another object's change after the pull",
      "another object's change stored with the put off pull", "another object's change before the pull",
      "this molecule's restyle stored with the put off pull", "Esc", "another tool"
    ] as const)("is dropped by %s", async end => {
      const other = chain(2, 300, "n");
      const t = await setup({ others: [other] });
      const session = await pullThenBond(t);
      click(t, 2);
      const move = () => t.w.write(replaced(t.w.doc, { ...other, x: 310 }), "Move");
      if (end === "another object's change before the pull") {
        move();
        t.w.sync();
      } else if (end === "Esc") {
        expect(t.live.escape()).toBe(true);
      } else if (end === "another tool") {
        t.live.setEditor(undefined);
      } else if (end.endsWith("stored with the put off pull")) {
        t.w.putOff = [];
      }
      expect(session.answer()).toBe(true);
      if (end === "Undo after the page drew the pull") {
        t.w.sync();
        t.w.undo();
      } else if (end === "Undo before the page drew the pull") {
        t.w.undo();
      } else if (end === "another object's change after the pull") {
        t.w.sync();
        move();
      } else if (end.endsWith("stored with the put off pull")) {
        // The gesture's own change lands first, then the record that waited for it; the page draws both at once.
        const waiting = t.w.putOff!;
        t.w.putOff = undefined;
        if (end.startsWith("another object")) move();
        else t.w.write(replaced(t.w.doc, { ...t.w.molecule(), style: { color: "#cc0000" } }), "Style");
        for (const { record, label } of waiting) t.w.store(record, label);
      }
      t.w.sync();
      await idle(t);
      expect(stub.growCalls).toHaveLength(0);
      expect(adds(t)).toBe(0);
      // Nothing is left waiting: the next click is stored.
      if (end === "another tool") t.live.setEditor(t.editor);
      t.time.frame();
      click(t, 0);
      await until(t, () => adds(t) === 1);
    }, 60_000);

    it.each(["chosen after the Undo", "switched off and on after it"] as const)(
      "waits for no pull undone before the page drew it: the tool %s", async when => {
        const t = await setup();
        const session = when === "chosen after the Undo" ? pull(t) : await pullThenBond(t);
        expect(session.answer()).toBe(true);
        t.w.undo();
        t.w.sync();
        t.live.setEditor(undefined);
        t.live.setEditor(t.editor);
        t.time.frame();
        click(t, 2);
        await until(t, () => adds(t) === 1);
      }, 60_000);

    it.each(["is not drawn yet", "was undone and redone before the page drew it"] as const)(
      "waits, with the tool chosen then, for a stored pull that %s", async state => {
        const t = await setup();
        const session = pull(t);
        expect(session.answer()).toBe(true);
        const pulled = t.w.doc;
        if (state === "was undone and redone before the page drew it") {
          t.w.undo();
          t.w.redo();
        }
        t.live.setEditor(t.editor);
        t.time.frame();
        click(t, 2);
        await idle(t, 5);
        expect(stub.growCalls).toHaveLength(0);
        t.w.sync();
        await addsOnPulled(t, pulled, "c");
      }, 60_000);

    /** A copy of `object` that counts each reading of its `x`: whatever compares it reads it. */
    function counted(object: MoleculeObject) {
      const count = { reads: 0, object: { ...object } };
      Object.defineProperty(count.object, "x", { enumerable: true, get: () => { count.reads += 1; return object.x; } });
      return count;
    }

    it("compares nothing at its own save while nothing waits", async () => {
      const other = chain(2, 300, "n");
      const t = await setup({ others: [other] });
      click(t, 0);
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await idle(t);
      // Another copy of the other object than the one the edit started with: comparing the two documents reads it.
      const copy = counted(other);
      t.w.doc = replaced(t.w.doc, copy.object);
      t.live.setSize(t.live.size()! * 1.2);
      expect(t.w.labels.at(-1)).toBe("Resize 3D model");
      expect(copy.reads).toBe(0);
    }, 60_000);

    it("does not read an object that is the same as before when it compares", async () => {
      const other = counted(chain(2, 300, "n"));
      const t = await setup({ others: [other.object] });
      const session = await pullThenBond(t);
      click(t, 2);
      other.reads = 0;
      expect(session.answer()).toBe(true);
      expect(other.reads).toBe(0);
      t.w.sync();
      await until(t, () => adds(t) === 1);
    }, 60_000);
  });

  it("settles on only in the opening a landing asked for, never in a later one (finding 8)", async () => {
    let gate: Promise<void> | undefined;
    const t = await setup({ openWait: () => gate });
    let open!: () => void;
    gate = new Promise(resolve => { open = resolve; });
    await landForeign(t);
    // Undo before the session that was to settle on opens; then the Select tool, and a quick click on an atom.
    t.w.undo();
    t.w.sync();
    t.live.setEditor(undefined);
    t.time.frame();
    const at = atom(t, 0);
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    t.live.release(1);
    const count = t.sessions.length;
    open();
    gate = undefined;
    await settle();
    t.time.frame();
    expect(t.sessions.length).toBeGreaterThan(count);
    for (const session of t.sessions.slice(count)) expect(session.calls).not.toContain("optimize");
  }, 60_000);

  it("ends at a press a settle asked of a session still opening: it never optimizes under the edit (re-review 1)", async () => {
    let gate: Promise<void> | undefined;
    const t = await setup({ openWait: () => gate });
    let open!: () => void;
    gate = new Promise(resolve => { open = resolve; });
    // A landing that asks to settle on, whose session opens late.
    await landForeign(t);
    t.time.frame();
    const count = t.sessions.length;
    const read = t.host.atRest()!.shape;
    // The press comes first, and holds while the session opens.
    const at = atom(t, 0);
    t.live.hoverAt(pointer(at.x, at.y));
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    open();
    gate = undefined;
    await settle();
    t.time.frame();
    expect(t.sessions.length).toBeGreaterThan(count);
    const opened = t.sessions.slice(count);
    for (const session of opened) expect(session.calls).not.toContain("optimize");
    // An optimization chunk would move the shape; none is out.
    for (const session of opened) expect(session.sendChunk()).toBe(false);
    t.live.release(1, false, pointer(at.x + 1, at.y + 1));
    await until(t, () => adds(t) === 1);
    expect(stub.growCalls).toHaveLength(1);
    expect([...stub.growCalls[0]!.shape.drawn]).toEqual([...read.drawn]);
    expect([...stub.growCalls[0]!.shape.hydrogens]).toEqual([...read.hydrogens]);
    for (const session of opened) expect(session.calls).not.toContain("optimize");
  }, 60_000);

  describe("a click always adds the carbon", () => {
    it("adds it when the engine fails, says so, stores a record the model opens again without settling on, and Undo restores all (d, 3)", async () => {
      const t = await setup();
      const before = JSON.stringify(t.w.doc);
      t.tools.transport = () => fakeEngineTransport({ startThrows: true }).transport;
      const sessions = t.sessions.length;
      click(t, 0);
      await until(t, () => adds(t) === 1);
      expect(t.w.molecule().atoms).toHaveLength(4);
      expect(t.statuses.at(-1)).toBe(GROWN_NOTE.engine);
      t.w.sync();
      t.time.frame();
      // Taken up by the live model, which does not settle on from it: that could walk into a shape the edit's checks
      // would refuse. The next click starts from it.
      expect(t.host.atRest()?.molecule.atoms).toHaveLength(4);
      await idle(t);
      expect(t.sessions.slice(sessions).filter(session => session.calls.includes("optimize"))).toEqual([]);
      t.w.undo();
      t.w.sync();
      expect(JSON.stringify(t.w.doc)).toBe(before);
    }, 60_000);

    it("drops a click at Esc while its shape settles, and stores nothing (g)", async () => {
      const t = await setup();
      const before = JSON.stringify(t.w.doc);
      const labels = t.w.labels.length;
      let open!: () => void;
      const gate = new Promise<void>(resolve => { open = resolve; });
      let settling = false;
      const make = t.tools.transport!;
      t.tools.transport = () => {
        const inner = make();
        return { ...inner, send: async (handle, lines) => {
          settling = true;
          await gate;
          return inner.send(handle, lines);
        } };
      };
      click(t, 0);
      await until(t, () => settling);
      expect(t.live.escape()).toBe(true);
      open();
      await idle(t);
      expect(JSON.stringify(t.w.doc)).toBe(before);
      expect(t.w.labels).toHaveLength(labels);
      expect(t.statuses.filter(status => status.startsWith("Added") || status.startsWith("Can't"))).toEqual([]);
    }, 60_000);

    it("in Both, takes a place on the page at its edge, and moves a drawing past the edge back whole (h)", async () => {
      // The drawing's own first place, to the left, would reach past the edge (a drawing keeps a margin round its atoms).
      const t = await setup({ molecule: chain(3, 12), show: "both" });
      click(t, 0);
      await until(t, () => adds(t) === 1);
      const molecule = t.w.molecule();
      expect(molecule.atoms).toHaveLength(4);
      // No move: the old atoms stay where they were, and the new one is on the page.
      expect(molecule.atoms[0]!.x).toBe(12);
      expect(molecule.x).toBeGreaterThanOrEqual(0);

      const u = await setup({ molecule: chain(3, -6), show: "both" });
      click(u, 1);
      await until(u, () => adds(u) === 1);
      expect(u.w.molecule().atoms).toHaveLength(4);
      expect(u.w.molecule().x).toBeGreaterThanOrEqual(0);
    }, 60_000);

    /** The model with every hydrogen drawn, so that a click can take one. */
    async function withHydrogens(molecule?: MoleculeObject) {
      const t = await setup({ molecule });
      t.live.setSetting("hydrogens", "all");
      t.time.frame();
      t.w.sync();
      t.time.frame();
      return t;
    }

    it("adds twice to the first atom when the same hydrogen is pressed again before the growth picture is painted", async () => {
      const t = await withHydrogens();
      const there = atom(t, 3);
      expect(t.host.hit(pointer(there.x, there.y))).toMatchObject({ atomId: "a", hydrogen: 0 });
      let prepared = false;
      let finish!: () => void;
      const wait = new Promise<void>(resolve => { finish = resolve; });
      stub.growCarbon = async (input, actual) => {
        const result = await actual({ ...input, onStart: start => { input.onStart?.(start); prepared = true; } });
        await wait;
        return result;
      };
      clickAt(t, there);
      await undrawn(() => prepared);
      clickAt(t, there);
      finish();
      await until(t, () => adds(t) === 1);
      const first = t.w.molecule().atoms[3]!.id;
      expect(bondTo(t)).toEqual([first, "a"]);
      t.w.sync();
      await until(t, () => adds(t) === 2);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[4]!.id, "a"]);
      expect(bondTo(t, first)).toEqual([first, "a"]);
    }, 60_000);

    it("adds at the end when a full carbon refuses the click ahead of it", async () => {
      const molecule = chain(4);
      molecule.atoms[3] = { ...molecule.atoms[3]!, element: "O", x: 126, y: 60 };
      molecule.bonds[2] = { id: "bd", fromAtomId: "b", toAtomId: "d", order: "double" };
      const t = await setup({ molecule });
      click(t, 1);
      click(t, 0);
      expect(stub.growCalls).toHaveLength(1);
      await idle(t);
      expect(t.statuses).toContain("Can't add a carbon: this atom already has all its bonds.");
      expect(adds(t), t.statuses.at(-1)).toBe(1);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[4]!.id, "a"]);
      expect(t.statuses.at(-1)).toBe("");
    }, 60_000);

    it("refuses a record with two hydrogen parents exchanged while their bonds stayed put", async () => {
      const t = await withHydrogens();
      const record = foreignRecord(t);
      const a = record.atoms.findIndex(atom => atom.parent === 0);
      const b = record.atoms.findIndex(atom => atom.parent === 1);
      [record.atoms[a], record.atoms[b]] = [record.atoms[b]!, record.atoms[a]!];
      expect(record.bonds).toContainEqual([0, a, "single"]);
      expect(record.bonds).toContainEqual([1, b, "single"]);
      t.w.store(record, "Elsewhere");
      t.w.sync();
      t.time.frame();
      expect(readModel3d(t.w.molecule()).status).toBe("current");
      const before = structuredClone(t.w.doc);
      click(t, a);
      await idle(t);
      expect(adds(t)).toBe(0);
      expect(t.w.doc).toEqual(before);
      expect(t.statuses.at(-1)).toBe("Can't add a carbon: the stored model disagrees about which atom a hydrogen is bonded to.");
    }, 60_000);

    it("shows no growth arrow over a visible hydrogen on a model with a typed group", async () => {
      const t = await withHydrogens(relabel(chain(3), { 0: "OMe" }));
      expect(t.host.atRest()!.shape.hiddenHydrogens.length).toBeGreaterThan(0);
      const there = atom(t, 3);
      const hover = pointer(there.x, there.y);
      expect(t.host.hit(hover)).toMatchObject({ atomId: "b", hydrogen: 0 });
      t.live.hoverAt(hover);
      t.time.frame();
      expect(t.drawing.last()!.edit?.arrow).toBeUndefined();
    }, 60_000);

    it("grows a queued click on the very hydrogen it was made on, after the edit ahead turned the model (1)", async () => {
      const t = await withHydrogens();
      const n = 3;
      // The edit ahead keeps what it grew turned half round x: the middle atom's two hydrogens change places.
      let ahead: Extract<Awaited<ReturnType<typeof GrowCarbon>>, { status: "grown" }> | undefined;
      stub.growCarbon = async (input, actual) => {
        const result = await actual(input);
        if (result.status !== "grown" || ahead) return result;
        const turn = (values: Float64Array) => values.map((value, i) => i % 3 === 0 ? value : -value);
        const settled = result.settled!;
        ahead = { ...result, settled: { ...settled, drawn: turn(settled.drawn), hydrogens: turn(settled.hydrogens) } };
        return ahead;
      };
      const gate = gateHydrogens(t);
      click(t, 0);
      await settle();
      const rest = t.host.atRest()!.shape;
      const middle = rest.hydrogenParents.flatMap((parent, h) => parent === 1 ? [h] : []);
      expect(middle).toHaveLength(2);
      const chosen = middle[1]!;
      click(t, n + chosen);
      gate.open();
      await until(t, () => adds(t) === 1);
      t.w.sync();
      t.time.frame();
      // The record read back keeps the hydrogens in the order the edit gave them.
      const back = t.host.atRest()!.shape;
      expect(back.hydrogenParents).toEqual(ahead!.settled!.hydrogenParents);
      Array.from(back.hydrogens).forEach((value, i) => expect(value).toBeCloseTo(ahead!.settled!.hydrogens[i]!, 3));
      await until(t, () => adds(t) === 2);
      // The edit ahead took one of the first atom's hydrogens, all before the middle atom's.
      const second = stub.growCalls[1]!;
      expect(second.place).toBe(chosen - 1);
      expect(second.shape.hydrogenParents[second.place!]).toBe(1);
      // In the place the edit ahead left it, turned, as the record holds it.
      Array.from(second.shape.hydrogens.slice(3 * (chosen - 1), 3 * chosen))
        .forEach((value, i) => expect(value).toBeCloseTo(ahead!.settled!.hydrogens[3 * (chosen - 1) + i]!, 3));
    }, 60_000);

    it("takes the atom's default place for a queued click whose hydrogen the edit ahead used up (1)", async () => {
      const t = await withHydrogens();
      const gate = gateHydrogens(t);
      const rest = t.host.atRest()!.shape;
      const first = rest.hydrogenParents.indexOf(0);
      click(t, 3 + first);
      await settle();
      click(t, 3 + first);
      gate.open();
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await until(t, () => adds(t) === 2);
      expect(stub.growCalls[0]!.place).toBe(first);
      const second = stub.growCalls[1]!;
      expect(second.atomId).toBe("a");
      expect(second.place).toBe(defaultGrowPlace(second.molecule, second.shape, "a"));
    }, 60_000);

    it("grows a press held across the landing of the edit ahead on the very hydrogen it was made on (A)", async () => {
      const t = await withHydrogens();
      const gate = gateHydrogens(t);
      click(t, 0);
      await settle();
      const middle = t.host.atRest()!.shape.hydrogenParents.flatMap((parent, h) => parent === 1 ? [h] : []);
      const at = atom(t, 3 + middle[0]!);
      t.live.hoverAt(pointer(at.x, at.y));
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      gate.open();
      await until(t, () => adds(t) === 1);
      // Let go after the edit ahead stored its carbon, which took one of the first atom's hydrogens.
      t.live.release(1, false, pointer(at.x, at.y));
      t.w.sync();
      await until(t, () => adds(t) === 2);
      expect(stub.growCalls[0]!.shape.hydrogenParents[stub.growCalls[0]!.place!]).toBe(0);
      const second = stub.growCalls[1]!;
      expect(second.place).toBe(middle[0]! - 1);
      expect(second.shape.hydrogenParents[second.place!]).toBe(1);
    }, 60_000);

    /** The added hydrogens of drawn atom `index` in the model at rest. */
    const ownAtRest = (t: T, index: number) => t.host.atRest()!.shape.hydrogenParents.flatMap((parent, h) => parent === index ? [h] : []);

    // A hydrogen of another atom, and another hydrogen of the atom whose hydrogen it would be read as in the picture.
    it.each([["of another atom", 1, 0], ["of the same atom", 0, 1]] as const)(
      "reads a press on a hydrogen %s made after the new carbon's picture is put in place, before it is painted, in the picture drawn at the press (press 1)",
      async (_, index, nth) => {
        const t = await withHydrogens();
        const n = 3;
        const pressed = ownAtRest(t, index)[nth]!;
        // The edit ahead takes a hydrogen of the last atom, after the one pressed: in the picture the new carbon comes
        // before the hydrogens and that one is gone, so the record atom pressed is another there.
        const first = ownAtRest(t, 2)[0]!;
        expect(first).toBeGreaterThan(pressed);
        stub.growCarbon = async (input, actual) => stub.growCalls.length > 1 ? actual(input) : actual({ ...input, onStart: start => {
          input.onStart?.(start);
          // The picture is in place; the page still shows the model before it.
          click(t, n + pressed);
        } });
        click(t, n + first);
        await until(t, () => adds(t) === 1);
        t.w.sync();
        await until(t, () => adds(t) === 2);
        expect(stub.growCalls[0]!.place).toBe(first);
        const second = stub.growCalls[1]!;
        expect(second.atomId).toBe("abc"[index]);
        expect(second.place).toBe(pressed);
        expect(second.shape.hydrogenParents[second.place!]).toBe(index);
      }, 60_000);

    it("reads a press made after the commit came back, with no frame since the edit started, in the model drawn at the press (press 1)", async () => {
      const t = await withHydrogens();
      const n = 3;
      const pressed = ownAtRest(t, 0)[1]!;
      const first = ownAtRest(t, 2)[0]!;
      let started = false;
      stub.growCarbon = async (input, actual) => stub.growCalls.length > 1 ? actual(input)
        : actual({ ...input, onStart: start => { input.onStart?.(start); started = true; } });
      click(t, n + first);
      // No frame from here on: the page shows the model before the edit.
      for (let round = 0; round < 300 && adds(t) === 0; round += 1) await settle();
      expect(started).toBe(true);
      expect(adds(t)).toBe(1);
      t.w.sync();
      expect(t.host.molecule().atoms).toHaveLength(4);
      click(t, n + pressed);
      await until(t, () => adds(t) === 2);
      const second = stub.growCalls[1]!;
      expect(second.atomId).toBe("a");
      expect(second.place).toBe(pressed);
      expect(second.shape.hydrogenParents[second.place!]).toBe(0);
    }, 60_000);

    it("refuses to drag a hydrogen pressed and held while the edit ahead lands, whose number is then the new carbon's (press 2)", async () => {
      const t = await withHydrogens();
      stub.moveAtom = goesBack;
      const gate = gateHydrogens(t);
      click(t, 2);
      await settle();
      // The first hydrogen: once the new carbon has landed, record atom 3 is that carbon.
      const at = atom(t, 3);
      t.live.hoverAt(pointer(at.x, at.y));
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      gate.open();
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await until(t, () => t.host.atRest()?.molecule.atoms.length === 4);
      t.live.move(pointer(at.x + 40, at.y));
      t.live.release(1, false, pointer(at.x + 40, at.y));
      await idle(t);
      expect(stub.moveCalls).toHaveLength(0);
      expect(t.statuses.at(-1)).toBe("Drag the atom itself, not one of its hydrogens.");
      expect(adds(t)).toBe(1);
    }, 60_000);

    // The visible atom can still be pressed when the editor has a different record. Aim off center toward
    // the nondefault hydrogen in the editor's view, measuring the offset from the center still on screen.
    function pressTowardHydrogen(t: T) {
      const rest = t.host.atRest()!;
      const h = ownAtRest(t, 1).find(each => each !== defaultGrowPlace(rest.molecule, rest.shape, "b"))!;
      const shown = t.drawing.last()!.atoms.find(atom => atom.id === "1")!;
      const middle = rest.layout.atoms.find(atom => atom.id === "1")!;
      const hydrogen = rest.layout.atoms.find(atom => rest.topology.engineAtom[Number(atom.id)] === rest.topology.drawnCount + h)!;
      const dx = hydrogen.x - middle.x, dy = hydrogen.y - middle.y;
      const scale = 0.5 * shown.radius / Math.hypot(dx, dy);
      const at = pointer(shown.x + dx * scale, shown.y + dy * scale);
      const hit = t.host.hit(at)!;
      expect([hit.atomId, hit.hydrogen]).toEqual(["b", undefined]);
      expect(hit.frame.atoms.length).not.toBe(rest.topology.atoms.length);
      clickAt(t, at);
      return h;
    }

    it.each(["Esc", "a refusal"] as const)("takes the direction pressed on the still-visible carbon right after %s (review 1)", async ending => {
      const t = await withHydrogens();
      let started = false;
      let go!: () => void;
      const held = new Promise<void>(resolve => { go = resolve; });
      stub.growCarbon = async (input, actual) => {
        if (stub.growCalls.length > 1) return actual(input);
        const result = await actual({ ...input, onStart: start => { input.onStart?.(start); started = true; } });
        await held;
        return ending === "Esc" ? result : { status: "refused", reason: "refused for this test" };
      };
      const before = t.drawing.last()!.atoms.length;
      click(t, 2);
      await until(t, () => started);
      t.time.frame();
      // The picture of the growth is on the screen: a carbon and its three hydrogens for the one it took.
      expect(t.drawing.last()!.atoms).toHaveLength(before + 3);
      if (ending === "Esc") {
        expect(t.live.escape()).toBe(true);
      } else {
        go();
        await undrawn(() => t.statuses.some(status => status.includes("refused for this test")));
      }
      const pressed = pressTowardHydrogen(t);
      go();
      await until(t, () => adds(t) === 1);
      const call = stub.growCalls[1]!;
      expect(call.atomId).toBe("b");
      expect(call.place).toBe(pressed);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[3]!.id, "b"]);
    }, 60_000);

    it("takes the direction pressed on the still-visible carbon after two unpainted landings (review 1)", async () => {
      const t = await withHydrogens();
      click(t, 0);
      click(t, 2);
      await undrawn(() => adds(t) === 1);
      t.w.sync();
      await undrawn(() => adds(t) === 2);
      t.w.sync();
      t.time.set(t.host.clock() + 10_000);
      expect(t.host.atRest()!.molecule.atoms).toHaveLength(5);
      const pressed = pressTowardHydrogen(t);
      await until(t, () => adds(t) === 3);
      const call = stub.growCalls[2]!;
      expect(call.atomId).toBe("b");
      expect(call.place).toBe(pressed);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[5]!.id, "b"]);
    }, 60_000);

    // The growth ahead keeps its shape turned half round x: easing in, the model is drawn far from where it goes.
    it.each([0, 1])("takes, for a click beside the middle atom while the model eases in, its hydrogen drawn that way (#%i) (review 3)", async nth => {
      const t = await withHydrogens();
      const turn = (values: Float64Array) => values.map((value, i) => i % 3 === 0 ? value : -value);
      stub.growCarbon = async (input, actual) => {
        const result = await actual(input);
        if (result.status !== "grown" || stub.growCalls.length > 1) return result;
        const settled = result.settled ?? result.shape;
        return { ...result, settleOn: false, settled: { ...settled, drawn: turn(settled.drawn), hydrogens: turn(settled.hydrogens) } };
      };
      click(t, 0);
      await until(t, () => adds(t) === 1);
      t.w.sync();
      // The first frame of the ease.
      t.time.frame(0);
      const rest = t.host.atRest()!;
      const n = rest.topology.drawnCount;
      const record = (engine: number) => rest.topology.engineAtom.indexOf(engine);
      const drawn = (engine: number) => t.drawing.last()!.atoms.find(each => each.id === String(record(engine)))!;
      const pressed = rest.shape.hydrogenParents.flatMap((parent, h) => parent === 1 ? [h] : [])[nth]!;
      const [middle, hydrogen] = [drawn(1), drawn(n + pressed)];
      const away = Math.hypot(hydrogen.x - middle.x, hydrogen.y - middle.y);
      // Beside the middle (past 40 % of its radius) toward the hydrogen, and on the carbon, not the hydrogen.
      const at = [0.42, 0.5, 0.6, 0.7, 0.8, 0.9].map(k => ({ x: middle.x + (hydrogen.x - middle.x) / away * k * middle.radius,
        y: middle.y + (hydrogen.y - middle.y) / away * k * middle.radius })).find(each => {
          const hit = t.host.hit(pointer(each.x, each.y));
          return hit?.atomId === "b" && hit.hydrogen === undefined;
        });
      expect(at).toBeDefined();
      clickAt(t, at!);
      await until(t, () => adds(t) === 2);
      const call = stub.growCalls[1]!;
      expect(call.atomId).toBe("b");
      expect(call.place).toBe(pressed);
    }, 60_000);

    it("reads a press while the model eases in in the frame on the screen, however late it comes (press as seen)", async () => {
      const t = await withHydrogens();
      const turn = (values: Float64Array) => values.map((value, i) => i % 3 === 0 ? value : -value);
      stub.growCarbon = async (input, actual) => {
        const result = await actual(input);
        if (result.status !== "grown" || stub.growCalls.length > 1) return result;
        const settled = result.settled ?? result.shape;
        return { ...result, settleOn: false, settled: { ...settled, drawn: turn(settled.drawn), hydrogens: turn(settled.hydrogens) } };
      };
      click(t, 0);
      await until(t, () => adds(t) === 1);
      t.w.sync();
      t.time.frame(40);
      const rest = t.host.atRest()!;
      const n = rest.topology.drawnCount;
      const final = (id: string) => rest.layout.atoms.find(each => each.id === id)!;
      // The hydrogen drawn farthest from where the ease takes it.
      const shown = t.drawing.last()!.atoms.filter(each => rest.topology.engineAtom[Number(each.id)]! >= n)
        .map(each => ({ each, away: Math.hypot(each.x - final(each.id).x, each.y - final(each.id).y) }))
        .sort((a, b) => b.away - a.away)[0]!;
      expect(shown.away).toBeGreaterThan(20);
      const h = rest.topology.engineAtom[Number(shown.each.id)]! - n;
      expect(t.host.hit(pointer(shown.each.x, shown.each.y))).toMatchObject({ atomId: rest.molecule.atoms[rest.shape.hydrogenParents[h]!]!.id,
        hydrogen: rest.shape.hydrogenParents.slice(0, h).filter(parent => parent === rest.shape.hydrogenParents[h]).length });
      // The window's frames stop for a while; the ease would be over by the next one.
      t.time.set(t.host.clock() + 5_000);
      const pictures = t.drawing.pictures.length;
      clickAt(t, shown.each);
      const drawn = t.drawing.pictures.length;
      await until(t, () => adds(t) === 2);
      const call = stub.growCalls[1]!;
      expect(call.atomId).toBe(rest.molecule.atoms[rest.shape.hydrogenParents[h]!]!.id);
      expect(call.place).toBe(h);
      expect(drawn).toBe(pictures);
    }, 60_000);

    it.each([
      ["a hydrogen that was there before it, taken back into the numbering from before", 2],
      ["a hydrogen of its new carbon, dropped: it never came to be", 3]
    ] as const)("holds on the picture of an edit that is then refused %s (A)", async (_, parent) => {
      const t = await withHydrogens();
      const before = t.host.atRest()!.shape.hydrogenParents;
      let refuse!: () => void;
      const held = new Promise<void>(resolve => { refuse = resolve; });
      let parents: readonly number[] | undefined;
      stub.growCarbon = async (input, actual) => {
        if (stub.growCalls.length > 1) return actual(input);
        await actual({ ...input, onStart: start => { input.onStart?.(start); parents = start.shape.hydrogenParents; } });
        await held;
        return { status: "refused", reason: "the edit was refused for this test" };
      };
      click(t, 0);
      await until(t, () => parents !== undefined);
      t.time.frame();
      // A hydrogen as the picture numbers them: of the last old atom, or of the new carbon.
      const at = atom(t, 4 + parents!.indexOf(parent));
      t.live.hoverAt(pointer(at.x, at.y));
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      refuse();
      await idle(t);
      t.live.release(1, false, pointer(at.x, at.y));
      await idle(t);
      if (parent === 2) {
        const call = stub.growCalls[1]!;
        expect(call.atomId).toBe("c");
        expect(call.place).toBe(before.indexOf(2));
      } else {
        expect(stub.growCalls).toHaveLength(1);
        expect(adds(t)).toBe(0);
        expect(t.statuses.at(-1)).toBe("Can't add a carbon: the edit was refused for this test.");
      }
    }, 60_000);

    it("clears an old refusal only while the status line still shows it (F)", async () => {
      const wedged = chain(3);
      const t = await setup({ molecule: { ...wedged, bonds: [{ ...wedged.bonds[0]!, display: { bondStyle: "wedge" } }, wedged.bonds[1]!] } });
      click(t, 0);
      await until(t, () => t.statuses.at(-1) === "Can't add a carbon: this atom has a wedge or hashed bond.");
      // Someone else writes the status line meanwhile: those words stay.
      t.statuses.push("Saved.");
      click(t, 2);
      await until(t, () => adds(t) === 1);
      expect(t.statuses.at(-1)).toBe("Saved.");
    }, 60_000);

    it("clears a refusal it said when the next click adds its carbon with nothing to say (13)", async () => {
      // A wedge at the first atom: a carbon is not added there yet.
      const wedged = chain(3);
      const t = await setup({ molecule: { ...wedged, bonds: [{ ...wedged.bonds[0]!, display: { bondStyle: "wedge" } }, wedged.bonds[1]!] } });
      click(t, 0);
      await until(t, () => t.statuses.at(-1) === "Can't add a carbon: this atom has a wedge or hashed bond.");
      click(t, 2);
      await until(t, () => adds(t) === 1);
      expect(t.statuses.at(-1)).toBe("");
      // No words for a click when nothing was said before it.
      const said = t.statuses.length;
      t.w.sync();
      t.time.frame();
      click(t, 3);
      await until(t, () => adds(t) === 2);
      expect(t.statuses.slice(said)).toEqual([]);
    }, 60_000);

    it("waits with a click while the model moves instead of refusing it; Esc drops a waiting click", async () => {
      const t = await setup();
      const atRest = t.host.atRest;
      t.host.atRest = () => undefined;
      click(t, 0);
      await idle(t, 5);
      expect(stub.growCalls).toHaveLength(0);
      expect(t.statuses.some(status => status.includes("moving"))).toBe(false);
      t.host.atRest = atRest;
      t.live.hoverAt(pointer(0, 0));
      await until(t, () => adds(t) === 1);
      t.w.sync();
      t.time.frame();
      t.host.atRest = () => undefined;
      click(t, 2);
      expect(t.live.escape()).toBe(true);
      t.host.atRest = atRest;
      t.live.hoverAt(pointer(1, 1));
      await idle(t);
      expect(adds(t)).toBe(1);
    }, 60_000);

    it("grows on the atom whose hydrogen was pressed in the move back to 3D while a growth runs, not on that number in its picture (names 1)", async () => {
      const t = await withHydrogens();
      const n = t.host.atRest()!.topology.drawnCount;
      // Record atom n is the first atom's first hydrogen; in the growth's picture it is the new carbon.
      expect(t.host.atRest()!.shape.hydrogenParents[0]).toBe(0);
      let go!: () => void;
      const held = new Promise<void>(resolve => { go = resolve; });
      let started = false;
      stub.growCarbon = async (input, actual) => {
        if (stub.growCalls.length > 1) return actual(input);
        const result = await actual({ ...input, onStart: start => { input.onStart?.(start); started = true; } });
        await held;
        return result;
      };
      click(t, 2);
      await until(t, () => started);
      t.time.frame();
      // Both, and 3D again before that move ends: the press comes in a frame of the move back.
      t.live.setShow("both");
      t.time.frame(0);
      t.time.frame(200);
      t.live.setShow("3d");
      t.time.frame(0);
      t.time.frame(100);
      const at = atom(t, n);
      t.live.hoverAt(pointer(at.x, at.y));
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      t.live.release(1, false, pointer(at.x, at.y));
      go();
      await until(t, () => adds(t) === 1);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[3]!.id, "c"]);
      t.w.sync();
      await until(t, () => adds(t) === 2);
      const second = stub.growCalls[1]!;
      expect(second.atomId).toBe("a");
      expect(second.shape.hydrogenParents[second.place!]).toBe(0);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[4]!.id, "a"]);
    }, 60_000);

    it("ends a drag begun before the model's own record came back and let go after it, and the next click lands (names 4)", async () => {
      const t = await setup();
      t.live.setShow("both");
      t.time.frame(0);
      t.time.frame(200);
      const at = atom(t, 1);
      t.live.hoverAt(pointer(at.x, at.y));
      // Pressed in the move to Both and moved 10 units before the show record is back in the molecule.
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      t.live.move(pointer(at.x + 10, at.y));
      t.w.sync();
      t.live.release(1, false, pointer(at.x + 10, at.y));
      await idle(t);
      expect(t.w.labels).not.toContain("Move atom in 3D");
      t.time.frame();
      click(t, 0);
      await until(t, () => adds(t) === 1);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[3]!.id, "a"]);
    }, 60_000);
  });

  describe("drags", () => {
    /** Holds atom `from` and brings it at atom `to` from `side`, snapping 10 px away; where the pointer is then. */
    async function snapOnto(t: T, from: number, to: number, side: { x: number; y: number }) {
      const [held, target] = [atom(t, from), atom(t, to)];
      expect(t.live.press(pointer(held.x, held.y))).toBe("held");
      t.live.move(pointer(target.x + side.x * 40, target.y + side.y * 40));
      t.time.frame();
      expect(t.drawing.last()!.edit?.bond).toBeUndefined();
      const at = { x: target.x + side.x * 10, y: target.y + side.y * 10 };
      t.live.move(pointer(at.x, at.y));
      t.time.frame();
      t.time.frame(200);
      expect(t.drawing.last()!.edit?.bond).toBeDefined();
      return { target, at };
    }

    it("acts where the pointer is let go: a far release with no move between is a drag, not a click (finding 3)", async () => {
      const t = await setup();
      stub.moveAtom = goesBack;
      const at = atom(t, 0);
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      t.live.release(1, false, pointer(at.x - 40, at.y));
      await idle(t);
      expect(stub.moveCalls).toHaveLength(1);
      expect(adds(t)).toBe(0);
    }, 60_000);

    it("closes no ring for a release outside the snap, and closes one for a release on an atom though no frame showed the snap", async () => {
      const t = await setup({ molecule: chain(5) });
      stub.moveAtom = goesBack;
      stub.closeRing = standInClose;
      const { target } = await snapOnto(t, 0, 3, { x: 0, y: 1 });
      // Let go far away without a move between: no ring.
      t.live.release(1, false, pointer(target.x, target.y + 60));
      await idle(t);
      expect(stub.closeCalls).toHaveLength(0);
      expect(stub.moveCalls).toHaveLength(1);

      // Near, not snapped, then let go on the atom: where the pointer is let go decides, not whether a frame showed the snap.
      const held = atom(t, 0);
      expect(t.live.press(pointer(held.x, held.y))).toBe("held");
      t.live.move(pointer(target.x, target.y + 40));
      t.time.frame();
      t.live.release(1, false, pointer(target.x, target.y));
      await until(t, () => stub.closeCalls.length === 1);
      expect(stub.moveCalls).toHaveLength(1);
      expect(t.statuses.join("\n")).not.toContain("until it snaps");
      expect(stub.closeCalls[0]).toMatchObject({ fromAtomId: "a", toAtomId: "d" });
    }, 60_000);

    it("takes, for a press during a refused ring closing's way back, the atom under the pointer in the last frame (press as seen)", async () => {
      const t = await setup({ molecule: chain(8) });
      stub.moveAtom = goesBack;
      stub.closeRing = async () => ({ status: "refused", reason: "no sound ring came out" });
      // C1 brought past C8, then let go right on it with no frame showing the snap: the ring is asked for, refused, and the atom eases back.
      const [held, target] = [atom(t, 0), atom(t, 7)];
      expect(t.live.press(pointer(held.x, held.y))).toBe("held");
      t.live.move(pointer(target.x + 24, target.y + 5));
      t.time.frame();
      t.live.release(1, false, pointer(target.x, target.y));
      for (let round = 0; round < 40 && !t.statuses.at(-1)?.startsWith("Can't close the ring"); round += 1) await settle();
      expect(t.statuses.at(-1)).toContain("Can't close the ring");
      // 106 ms into the way back, C1 is drawn on its way; the pointer is on it, and presses 15 ms later, before a frame.
      t.time.frame(106);
      const c1 = atom(t, 0);
      t.live.hoverAt(pointer(c1.x, c1.y));
      expect([t.host.hit(pointer(c1.x, c1.y))?.atomId, t.host.hit(pointer(c1.x, c1.y))?.hydrogen]).toEqual(["a", undefined]);
      t.time.set(t.host.clock() + 15);
      const pictures = t.drawing.pictures.length;
      clickAt(t, c1);
      const drawn = t.drawing.pictures.length;
      await until(t, () => adds(t) === 1);
      expect(stub.growCalls[0]!.atomId).toBe("a");
      expect(stub.moveCalls).toHaveLength(0);
      expect(drawn).toBe(pictures);
    }, 60_000);

    it("snaps on the side the atom came from, and the two hydrogens lit are the two that leave (finding 12)", async () => {
      const t = await setup({ molecule: chain(5) });
      stub.closeRing = standInClose;
      const model = (t.live as unknown as { model: { settings: Record<string, unknown> } }).model;
      model.settings = { ...model.settings, hydrogens: "all" };
      t.time.frame();
      const start = atom(t, 0);
      const { target, at } = await snapOnto(t, 0, 3, { x: 1, y: 0 });
      // The held atom started left of its target and came at it from the right: it stands on the right.
      expect(start.x).toBeLessThan(target.x);
      expect(atom(t, 0).x).toBeGreaterThan(target.x + 5);
      const picture = t.drawing.last()!;
      const lit = (picture.edit?.rings ?? []).filter(ring => !ring.held).map(ring => ({ x: ring.x, y: ring.y }));
      expect(lit).toHaveLength(2);
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => stub.closeCalls.length === 1);
      const { hydrogens, molecule } = stub.closeCalls[0]!;
      const n = molecule.atoms.length;
      const leaving = hydrogens.map(h => drawnIn(picture, n + h));
      expect(leaving.map(({ x, y }) => `${x.toFixed(6)} ${y.toFixed(6)}`).sort())
        .toEqual(lit.map(({ x, y }) => `${x.toFixed(6)} ${y.toFixed(6)}`).sort());
    }, 60_000);

    it("grows a click queued and a press held behind a ring closing on the very hydrogens they were made on (A)", async () => {
      const t = await setup({ molecule: chain(5) });
      let open!: () => void;
      const closing = new Promise<void>(resolve => { open = resolve; });
      stub.closeRing = async input => { await closing; return standInClose(input); };
      const model = (t.live as unknown as { model: { settings: Record<string, unknown> } }).model;
      model.settings = { ...model.settings, hydrogens: "all" };
      t.time.frame();
      const n = 5;
      const { at } = await snapOnto(t, 0, 3, { x: 1, y: 0 });
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => stub.closeCalls.length === 1);
      const { hydrogens: pair, shape } = stub.closeCalls[0]!;
      const on = (atomIndex: number) => shape.hydrogenParents.flatMap((parent, h) => parent === atomIndex ? [h] : []);
      // The first hydrogen of each CH2 between the two ends: the one after it is the other side of the same atom.
      const [queued, pressed] = [on(2)[0]!, on(1)[0]!];
      // Only the place each click is given matters here: the stand-in ring is not closed in 3D, so nothing is grown on it.
      stub.growCarbon = async () => ({ status: "refused", reason: "not grown in this test" });
      click(t, n + queued);
      const there = atom(t, n + pressed);
      t.live.hoverAt(pointer(there.x, there.y));
      expect(t.live.press(pointer(there.x, there.y))).toBe("held");
      open();
      await until(t, () => t.w.labels.includes("Close ring in 3D"));
      t.w.sync();
      await until(t, () => stub.growCalls.length === 1);
      await idle(t, 5);
      // Let go after the ring was stored and the queued click ran.
      t.live.release(1, false, pointer(there.x, there.y));
      await until(t, () => stub.growCalls.length === 2);
      // Without the pair the ring took.
      expect(stub.growCalls.map(call => call.place)).toEqual([queued, pressed].map(h => h - pair.filter(gone => gone < h).length));
      expect(stub.growCalls.map(call => call.shape.hydrogenParents[call.place!])).toEqual([2, 1]);
    }, 60_000);

    /** A ring closing held at its stand-in until `open`, with every hydrogen drawn; `pair`: the two the ring takes. */
    async function closingHeld(t: T) {
      let open!: () => void;
      const closing = new Promise<void>(resolve => { open = resolve; });
      stub.closeRing = async input => { await closing; return standInClose(input); };
      const model = (t.live as unknown as { model: { settings: Record<string, unknown> } }).model;
      model.settings = { ...model.settings, hydrogens: "all" };
      t.time.frame();
      const { at } = await snapOnto(t, 0, 3, { x: 1, y: 0 });
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => stub.closeCalls.length === 1);
      const { hydrogens: pair, shape } = stub.closeCalls[0]!;
      const on = (atomIndex: number) => shape.hydrogenParents.flatMap((parent, h) => parent === atomIndex ? [h] : []);
      stub.growCarbon = async () => ({ status: "refused", reason: "not grown in this test" });
      return { open, pair, on };
    }

    it("grows a press made while a ring closing's commit comes back on the very hydrogen it was made on (fix3 3)", async () => {
      const t = await setup({ molecule: chain(5) });
      const n = 5;
      const { open, pair, on } = await closingHeld(t);
      open();
      await until(t, () => t.w.labels.includes("Close ring in 3D"));
      // Stored, and not yet back in the molecule: the page still shows the picture of before.
      t.time.frame();
      const pressed = on(1)[1]!;
      const there = atom(t, n + pressed);
      t.live.hoverAt(pointer(there.x, there.y));
      expect(t.live.press(pointer(there.x, there.y))).toBe("held");
      t.w.sync();
      t.live.release(1, false, pointer(there.x, there.y));
      await until(t, () => stub.growCalls.length === 1);
      const call = stub.growCalls[0]!;
      expect(call.place).toBe(pressed - pair.filter(gone => gone < pressed).length);
      expect(call.shape.hydrogenParents[call.place!]).toBe(1);
    }, 60_000);

    it("leaves a press held behind a ring closing whose commit is not kept as it was, and grows it there (fix3 3)", async () => {
      const t = await setup({ molecule: chain(5) });
      const n = 5;
      const { open, on } = await closingHeld(t);
      const pressed = on(1)[1]!;
      const there = atom(t, n + pressed);
      t.live.hoverAt(pointer(there.x, there.y));
      expect(t.live.press(pointer(there.x, there.y))).toBe("held");
      t.w.refuse = true;
      open();
      await idle(t);
      expect(t.w.labels).not.toContain("Close ring in 3D");
      t.live.release(1, false, pointer(there.x, there.y));
      await until(t, () => stub.growCalls.length === 1);
      const call = stub.growCalls[0]!;
      expect(call.molecule.bonds).toHaveLength(4);
      expect(call.place).toBe(pressed);
    }, 60_000);

    /** A carbon growing on the last atom, held until its hydrogens are placed while atom `index` is pressed; where. */
    async function holdThroughLanding(t: T, index: number) {
      const gate = gateHydrogens(t);
      click(t, 4);
      await settle();
      const held = atom(t, index);
      t.live.hoverAt(pointer(held.x, held.y));
      expect(t.live.press(pointer(held.x, held.y))).toBe("held");
      gate.open();
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await until(t, () => t.host.atRest()?.molecule.atoms.length === 6);
      return held;
    }

    it("moves the atom pressed and held while the edit ahead lands (press 2)", async () => {
      const t = await setup({ molecule: chain(5) });
      stub.moveAtom = goesBack;
      const held = await holdThroughLanding(t, 1);
      t.live.move(pointer(held.x, held.y - 40));
      t.time.frame();
      t.live.release(1, false, pointer(held.x, held.y - 40));
      await until(t, () => stub.moveCalls.length === 1);
      expect(stub.moveCalls[0]!.atomId).toBe("b");
      expect(stub.moveCalls[0]!.molecule.atoms).toHaveLength(6);
    }, 60_000);

    it("closes a ring from the atom pressed and held while the edit ahead lands (press 2)", async () => {
      const t = await setup({ molecule: chain(5) });
      stub.closeRing = standInClose;
      await holdThroughLanding(t, 0);
      const target = atom(t, 3);
      t.live.move(pointer(target.x + 40, target.y));
      t.time.frame();
      const at = { x: target.x + 10, y: target.y };
      t.live.move(pointer(at.x, at.y));
      t.time.frame();
      t.time.frame(200);
      expect(t.drawing.last()!.edit?.bond).toBeDefined();
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => stub.closeCalls.length === 1);
      expect([stub.closeCalls[0]!.fromAtomId, stub.closeCalls[0]!.toAtomId]).toEqual(["a", "d"]);
    }, 60_000);

    it("closes the ring from the atom pressed in a record stored in another order before the move to Both drew a frame (names 2)", async () => {
      const t = await setup({ molecule: chain(5) });
      stub.closeRing = standInClose;
      storeSwapped(t);
      t.w.sync();
      t.time.frame();
      // Record atom 0 of the record on the screen is the second atom.
      const pressed = atom(t, 0);
      t.live.setShow("both");
      t.live.hoverAt(pointer(pressed.x, pressed.y));
      expect(t.live.press(pointer(pressed.x, pressed.y))).toBe("held");
      // The show record comes back in the molecule, in the drawing's order; then the drag onto the fifth atom.
      t.w.sync();
      t.time.frame();
      const target = atom(t, 4);
      t.live.move(pointer(target.x + 40, target.y));
      t.time.frame();
      const at = { x: target.x + 10, y: target.y };
      t.live.move(pointer(at.x, at.y));
      t.time.frame();
      t.time.frame(200);
      expect(t.drawing.last()!.edit?.bond).toBeDefined();
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => t.w.labels.includes("Close ring in 3D"));
      expect([stub.closeCalls[0]!.fromAtomId, stub.closeCalls[0]!.toAtomId]).toEqual(["b", "e"]);
      expect(t.w.molecule().bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === "b,e")).toBe(true);
      expect(t.w.molecule().bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === "a,e")).toBe(false);
    }, 60_000);

    it("lets go of the second target's lit pair when the snap goes from one target to another in one drag", async () => {
      const t = await setup({ molecule: chain(5) });
      stub.closeRing = standInClose;
      const model = (t.live as unknown as { model: { settings: Record<string, unknown> } }).model;
      model.settings = { ...model.settings, hydrogens: "all" };
      t.time.frame();
      const n = t.w.molecule().atoms.length;
      const litIn = (picture: ReturnType<T["drawing"]["last"]>) => (picture!.edit?.rings ?? []).filter(ring => !ring.held)
        .map(ring => Number(picture!.atoms.find(each => each.x === ring.x && each.y === ring.y)!.id) - n).sort((a, b) => a - b);
      await snapOnto(t, 0, 3, { x: 1, y: 0 });
      const firstLit = litIn(t.drawing.last());
      expect(firstLit).toHaveLength(2);
      // On to the next atom without letting go: away from the first snap, then into the second.
      const second = atom(t, 4);
      t.live.move(pointer(second.x + 40, second.y));
      t.time.frame();
      expect(t.drawing.last()!.edit?.bond).toBeUndefined();
      const at = { x: second.x + 10, y: second.y };
      t.live.move(pointer(at.x, at.y));
      t.time.frame();
      t.time.frame(200);
      expect(t.drawing.last()!.edit?.bond).toBeDefined();
      const lit = litIn(t.drawing.last());
      expect(lit).toHaveLength(2);
      expect(lit).not.toEqual(firstLit);
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => stub.closeCalls.length === 1);
      const call = stub.closeCalls[0]!;
      expect(call.toAtomId).toBe("e");
      expect([...call.hydrogens].sort((a, b) => a - b)).toEqual(lit);
    }, 60_000);
  });

  it("lets go of the pair the snap lit, in the first frame of the ease onto it or after, from either side (re-review 2)", async () => {
    /** The hydrogens lit in `picture`, by index, read back from where they are drawn. */
    const litIn = (picture: ReturnType<T["drawing"]["last"]>, n: number) => (picture!.edit?.rings ?? []).filter(ring => !ring.held)
      .map(ring => Number(picture!.atoms.find(each => each.x === ring.x && each.y === ring.y)!.id) - n).sort((a, b) => a - b);
    const pairs: Record<string, number[]> = {};
    for (const side of [{ x: 1, y: 0 }, { x: -1, y: 0 }]) {
      for (const when of ["first frame", "after the ease"] as const) {
        const t = await setup({ molecule: chain(5) });
        stub.closeRing = standInClose;
        const model = (t.live as unknown as { model: { settings: Record<string, unknown> } }).model;
        model.settings = { ...model.settings, hydrogens: "all" };
        t.time.frame();
        const n = t.w.molecule().atoms.length;
        const [held, target] = [atom(t, 0), atom(t, 3)];
        expect(t.live.press(pointer(held.x, held.y))).toBe("held");
        // From below, then into the snap from the side: the ease onto it crosses from one side to the other.
        t.live.move(pointer(target.x, target.y + 40));
        t.time.frame();
        expect(t.drawing.last()!.edit?.bond).toBeUndefined();
        const at = { x: target.x + side.x * 10, y: target.y + side.y * 10 };
        t.live.move(pointer(at.x, at.y));
        t.time.frame();
        const first = litIn(t.drawing.last(), n);
        if (when === "after the ease") t.time.frame(200);
        const lit = litIn(t.drawing.last(), n);
        expect(lit).toHaveLength(2);
        expect(lit).toEqual(first);
        t.live.release(1, false, pointer(at.x, at.y));
        await until(t, () => stub.closeCalls.length === 1);
        const leaving = [...stub.closeCalls[0]!.hydrogens].sort((a, b) => a - b);
        expect(leaving).toEqual(lit);
        pairs[`${side.x} ${when}`] = leaving;
      }
      expect(pairs[`${side.x} first frame`]).toEqual(pairs[`${side.x} after the ease`]);
    }
    // Each side has its own pair: the ring closes cis from one side and trans from the other.
    expect(pairs["1 first frame"]).not.toEqual(pairs["-1 first frame"]);
  }, 60_000);

  describe("two equal groups the other way round from the drawing", () => {
    type End = { bond: string; end: string; roots: readonly [string, string]; other: string; next: string };
    /** A molecule "m" of carbons by id, its bonds named by their ends, those in `doubles` double. */
    const molecule = (points: Record<string, readonly [number, number]>, bonds: string[], doubles: string[]): MoleculeObject => {
      const [xs, ys] = [0, 1].map(k => Object.values(points).map(point => point[k]!));
      return {
        id: "m", x: Math.min(...xs!), y: Math.min(...ys!), width: Math.max(...xs!) - Math.min(...xs!), height: Math.max(...ys!) - Math.min(...ys!),
        rotation: 0, style: {}, type: "molecule", structureFormat: "molfile-v2000", structure: "",
        atoms: Object.entries(points).map(([id, [x, y]]) => ({ id, element: "C", x, y, formalCharge: 0 })),
        bonds: bonds.map(pair => ({ id: pair, fromAtomId: pair[0]!, toAtomId: pair[1]!, order: doubles.includes(pair) ? "double" as const : "single" as const })),
        superatoms: [], rGroups: []
      };
    };
    /** 2-Methylbut-2-ene, `CC(C)=CC`: two methyls, a and c, on b, which is double bonded to d. */
    const methylButene = () => molecule({ a: [104, 70], b: [130, 85], c: [104, 100], d: [156, 85], e: [182, 70] }, ["ab", "bc", "bd", "de"], ["bd"]);
    const BUTENE: End[] = [{ bond: "bd", end: "b", roots: ["a", "c"], other: "d", next: "e" }];
    /** 2,5-Dimethylhexa-2,4-diene, `CC(C)=CC=C(C)C`: such an end at b (a and c) and one at g (h and i). */
    const diene = () => molecule({ a: [104, 100], b: [130, 85], c: [130, 55], d: [156, 100], f: [182, 85], g: [208, 100], h: [234, 85], i: [208, 130] },
      ["ab", "bc", "bd", "df", "fg", "gh", "gi"], ["bd", "fg"]);
    const DIENE: End[] = [...BUTENE.map(end => ({ ...end, next: "f" })), { bond: "fg", end: "g", roots: ["h", "i"], other: "f", next: "d" }];

    /**
     * The model with each end's two groups the other way round from the drawing (or not), every hydrogen drawn, and a
     * stereo reading as RDKit's would be: an end whose two groups differ states its double bond's side, the drawing's.
     */
    async function reversed(make: () => MoleculeObject, ends: End[], options: { reverse?: boolean; others?: DocumentObject[] } = {}) {
      const swapped = new Map(options.reverse === false ? [] : ends.flatMap(({ roots: [p, q] }) => [[p, q], [q, p]] as const));
      const t = await setup({
        molecule: make(), ...(options.others ? { others: options.others } : {}),
        firstShape: asked => {
          const atoms = asked.molecule.atoms;
          return coneFirstShape({ molecule: { ...asked.molecule, atoms: atoms.map(each => {
            const from = atoms.find(other => other.id === (swapped.get(each.id) ?? each.id))!;
            return { ...each, x: from.x, y: from.y };
          }) } });
        }
      });
      t.tools.checkStereo = async drawing => {
        const ids = drawing.atoms.map(each => each.id);
        const degree = (id: string) => drawing.bonds.filter(bond => bond.fromAtomId === id || bond.toAtomId === id).length;
        const flat = drawing.atoms.flatMap(each => [each.x, -each.y, 0]);
        const sided = ends.flatMap(({ bond, end, roots: [p, q], other, next }) => degree(p) === degree(q) ? [] : [{
          bond, ligands: [degree(p) > degree(q) ? p : q, end, other, next].map(id => ids.indexOf(id)), name: `C${ids.indexOf(end) + 1}=C${ids.indexOf(other) + 1}`
        }]);
        const stated = new Set(sided.map(each => each.bond));
        return {
          centers: new Set(), doubles: stated, possibleDoubles: () => stated,
          check: drawn => {
            const wrong = sided.find(each => sameSide(drawn, each.ligands) !== sameSide(flat, each.ligands));
            return wrong && `the ${wrong.name} double bond would change its E/Z geometry`;
          }
        };
      };
      t.live.setSetting("hydrogens", "all");
      t.time.frame();
      t.w.sync();
      t.time.frame();
      const results: Awaited<ReturnType<typeof GrowCarbon>>[] = [];
      stub.growCarbon = async (input, actual) => {
        const result = await actual(input);
        results.push(result);
        return result;
      };
      const rest = t.host.atRest()!.shape;
      const own = (atom: number) => rest.hydrogenParents.flatMap((parent, h) => parent === atom ? [h] : []);
      return { t, rest, own, results };
    }
    const bondedTo = (drawing: MoleculeObject, id: string) => drawing.bonds.flatMap(bond =>
      bond.fromAtomId === id ? [bond.toAtomId] : bond.toAtomId === id ? [bond.fromAtomId] : []);
    const screen = (t: T, count: number) => Array.from({ length: count }, (_, i) => atom(t, i));
    /** The picture of a drawing: each line between two places, with its order. */
    const lines = (drawing: MoleculeObject) => drawing.bonds.map(bond => {
      const [p, q] = [bond.fromAtomId, bond.toAtomId].map(id => drawing.atoms.find(each => each.id === id)!).map(each => `${each.x},${each.y}`);
      return `${[p, q].sort().join(" ")} ${bond.order}`;
    }).sort();
    /** The drawing `before` with the atoms of each pair in `pairs` in each other's flat place. */
    const traded = (before: MoleculeObject, pairs: [string, string][]) => {
      const other = new Map(pairs.flatMap(([p, q]) => [[p, q], [q, p]]));
      return before.atoms.map(each => {
        const from = before.atoms.find(candidate => candidate.id === (other.get(each.id) ?? each.id))!;
        return [each.id, from.x, from.y];
      });
    };

    it("grows the atom clicked, the drawing showing the model's side; only the new bond appears, and the model does not move", async () => {
      const { t, rest, own, results } = await reversed(methylButene, BUTENE);
      const before = JSON.stringify(t.w.doc);
      const drawing = t.w.molecule();
      const shown = screen(t, 5);
      const h = own(0)[1]!;
      // The engine never takes a shape: the start is kept, and the model at rest is the picture until it lands.
      t.tools.transport = () => fakeEngineTransport({ startThrows: true }).transport;
      click(t, 5 + h);
      await until(t, () => adds(t) === 1);
      const result = results[0]!;
      if (result.status !== "grown") throw new Error(result.reason);
      expect(result.from?.atoms.map(each => [each.id, each.x, each.y])).toEqual(traded(drawing, [["a", "c"]]));
      const grown = t.w.molecule();
      expect(bondedTo(grown, grown.atoms[5]!.id)).toEqual(["a"]);
      // The model's numbering is its own: every old atom where it was, the new carbon where the clicked hydrogen stood.
      expect(Array.from(result.shape.drawn.slice(0, 15))).toEqual(Array.from(rest.drawn));
      const toward = [0, 1, 2].map(k => rest.hydrogens[3 * h + k]! - rest.drawn[k]!);
      const length = Math.hypot(...toward);
      [0, 1, 2].forEach(k => expect(result.shape.drawn[15 + k]!).toBeCloseTo(rest.drawn[k]! + toward[k]! * 1.5 / length, 9));
      // On the page a and c traded places, and the picture is the old one with one bond more.
      expect(grown.atoms.slice(0, 5).map(each => [each.id, each.x, each.y])).toEqual(traded(drawing, [["a", "c"]]));
      expect(lines({ ...grown, bonds: grown.bonds.slice(0, 4) })).toEqual(lines(drawing));
      t.w.sync();
      await idle(t, 5);
      // Within half a pixel, as after any growth (the model's middle and depth move with the new atom).
      screen(t, 5).forEach((now, i) => expect(Math.hypot(now.x - shown[i]!.x, now.y - shown[i]!.y)).toBeLessThan(0.5));
      const stored = JSON.stringify(t.w.doc);
      t.w.undo();
      expect(JSON.stringify(t.w.doc)).toBe(before);
      t.w.redo();
      expect(JSON.stringify(t.w.doc)).toBe(stored);
    }, 60_000);

    it("draws the first picture of the growth with every old atom in its place, and a click on it takes the atom it was made on", async () => {
      const { t, own } = await reversed(methylButene, BUTENE);
      const shown = screen(t, 5);
      let open!: () => void;
      const gate = new Promise<void>(resolve => { open = resolve; });
      let settling = false;
      const make = t.tools.transport!;
      t.tools.transport = () => {
        const inner = make();
        let sends = 0;
        return { ...inner, send: async (handle, lines) => {
          // The first send opens the session; the next ones settle.
          if (++sends > 1) {
            settling = true;
            await gate;
          }
          return inner.send(handle, lines);
        } };
      };
      click(t, 5 + own(2)[0]!);
      await until(t, () => settling);
      // A click on a, the moment the picture is set and before it is painted.
      click(t, 0);
      t.time.frame();
      const first = screen(t, 5);
      first.forEach((now, i) => {
        // The model at rest is drawn from its record, rounded to 4 decimals; the picture from the shape itself.
        expect(now.x).toBeCloseTo(shown[i]!.x, 2);
        expect(now.y).toBeCloseTo(shown[i]!.y, 2);
      });
      open();
      await until(t, () => adds(t) === 1);
      expect(bondedTo(t.w.molecule(), t.w.molecule().atoms[5]!.id)).toEqual(["c"]);
      t.w.sync();
      await until(t, () => adds(t) === 2);
      expect(stub.growCalls[1]!.atomId).toBe("a");
    }, 60_000);

    it("grows a click queued and a press held around it on the very places they were made on", async () => {
      for (const kind of ["queued", "held"] as const) {
        const { t, rest, own, results } = await reversed(methylButene, BUTENE);
        const gate = gateHydrogens(t);
        click(t, 5 + own(0)[0]!);
        await settle();
        // Made on a hydrogen of c, the other methyl, before the drawing traded a and c.
        const later = own(2)[1]!;
        const there = atom(t, 5 + later);
        if (kind === "queued") click(t, 5 + later);
        else {
          t.live.hoverAt(pointer(there.x, there.y));
          expect(t.live.press(pointer(there.x, there.y))).toBe("held");
        }
        gate.open();
        await until(t, () => adds(t) === 1);
        if (kind === "held") t.live.release(1, false, pointer(there.x, there.y));
        t.w.sync();
        await until(t, () => adds(t) === 2);
        const first = results[0]!;
        if (first.status !== "grown") throw new Error(first.reason);
        expect(first.from).toBeDefined();
        const second = stub.growCalls[1]!;
        expect(second.atomId).toBe("c");
        expect(second.shape.hydrogenParents[second.place!]).toBe(2);
        // The very place: in the shape the first growth started from, that hydrogen stood where the click was made.
        expect(Array.from(first.shape.hydrogens.slice(3 * second.place!, 3 * second.place! + 3)))
          .toEqual(Array.from(rest.hydrogens.slice(3 * later, 3 * later + 3)));
      }
    }, 60_000);

    it("drags the atom pressed: the other group's, held around the growth or pressed after it", async () => {
      for (const kind of ["held", "after"] as const) {
        const { t, own } = await reversed(methylButene, BUTENE);
        stub.moveAtom = goesBack;
        const gate = gateHydrogens(t);
        click(t, 5 + own(0)[0]!);
        await settle();
        const there = atom(t, 2);
        if (kind === "held") expect(t.live.press(pointer(there.x, there.y))).toBe("held");
        gate.open();
        await until(t, () => adds(t) === 1);
        t.w.sync();
        await idle(t, 5);
        if (kind === "after") {
          const now = atom(t, 2);
          expect(t.live.press(pointer(now.x, now.y))).toBe("held");
        }
        t.live.move(pointer(there.x - 40, there.y));
        t.time.frame();
        t.live.release(1, false, pointer(there.x - 40, there.y));
        await until(t, () => stub.moveCalls.length === 1);
        expect(stub.moveCalls[0]!.atomId, kind).toBe("c");
      }
    }, 60_000);

    it("grows two such clicks in a row, one at each end, each on the atom clicked", async () => {
      const { t, own, results } = await reversed(diene, DIENE);
      const drawing = t.w.molecule();
      click(t, 9 + own(0)[0]!);
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await idle(t, 5);
      const next = t.host.atRest()!.shape;
      click(t, 9 + next.hydrogenParents.findIndex(parent => parent === 6));
      await until(t, () => adds(t) === 2);
      expect(results.map(result => result.status === "grown" && result.from !== undefined)).toEqual([true, true]);
      const grown = t.w.molecule();
      expect([8, 9].map(i => bondedTo(grown, grown.atoms[i]!.id))).toEqual([["a"], ["h"]]);
      expect(grown.atoms.slice(0, 8).map(each => [each.id, each.x, each.y])).toEqual(traded(drawing, [["a", "c"], ["h", "i"]]));
      expect(lines({ ...grown, bonds: grown.bonds.slice(0, 7) })).toEqual(lines(drawing));
    }, 60_000);

    it("grows an ordinary click as before, and does not exchange where a mark is on one of the two", async () => {
      const plain = await reversed(methylButene, BUTENE, { reverse: false });
      click(plain.t, 5 + plain.own(0)[0]!);
      await until(plain.t, () => adds(plain.t) === 1);
      expect(plain.results[0]).toMatchObject({ status: "grown" });
      expect(plain.results[0]).not.toHaveProperty("from");
      expect(bondedTo(plain.t.w.molecule(), plain.t.w.molecule().atoms[5]!.id)).toEqual(["a"]);

      const mark: ElectronMarkObject = {
        id: "lp", type: "electron-mark", markKind: "lone-pair", anchor: { kind: "atom", objectId: "m", atomId: "c" },
        atomAssociation: "explicit", x: 92, y: 104, width: 12, height: 12, rotation: 0, style: {}
      };
      const { t, own } = await reversed(methylButene, BUTENE, { others: [mark] });
      click(t, 5 + own(0)[0]!);
      await until(t, () => t.statuses.some(status => status.startsWith("Can't add a carbon")));
      expect(t.statuses.at(-1)).toBe("Can't add a carbon: the drawing would show a double bond the other way round from the 3D model.");
      expect(adds(t)).toBe(0);
    }, 60_000);
  });

  describe("going away while an edit is under way", () => {
    const nothingLeft = async (t: T) => {
      await idle(t, 60);
      expect(t.time.waiting()).toBe(0);
      expect(t.fakes.every(fake => fake.stopped)).toBe(true);
    };

    it("with a job running: another tool, or the model closed (tab, panel, unmount)", async () => {
      for (const end of ["tool", "dispose"] as const) {
        const t = await setup();
        const gate = gateHydrogens(t);
        click(t, 0);
        await settle();
        if (end === "tool") t.live.setEditor(undefined);
        else t.live.dispose();
        expect(gate.signals[0]!.aborted).toBe(true);
        gate.open();
        await nothingLeft(t);
        expect(adds(t)).toBe(0);
        if (end === "dispose") expect(t.sessions.every(session => session.closed)).toBe(true);
      }
    }, 60_000);

    it("with a landing waiting for its record, and with a settle under way", async () => {
      for (const end of ["tool", "dispose"] as const) {
        const t = await setup();
        click(t, 0);
        await until(t, () => adds(t) === 1);
        if (end === "tool") t.live.setEditor(undefined);
        else t.live.dispose();
        t.w.sync();
        await nothingLeft(t);
        if (end === "dispose") expect(t.sessions.every(session => session.closed)).toBe(true);
      }
      const t = await setup();
      await landForeign(t);
      await settle();
      t.time.frame();
      expect(t.sessions.at(-1)!.calls).toContain("optimize");
      t.live.dispose();
      await nothingLeft(t);
      expect(t.sessions.every(session => session.closed)).toBe(true);
    }, 60_000);
  });
});

describe("a click on a bond of the model raises its order", () => {
  const ORDER = "Change bond order in 3D";
  const orders = (t: T) => t.w.labels.filter(label => label === ORDER).length;
  const orderOf = (t: T, id = "ab") => t.w.molecule().bonds.find(bond => bond.id === id)!.order;
  /** The added hydrogens' parents in the stored record, in its order. */
  const storedHydrogens = (t: T) => {
    const read = readModel3d(t.w.molecule());
    if (read.status !== "current") throw new Error("no current record");
    return read.model.atoms.flatMap(each => each.parent === undefined ? [] : [each.parent]);
  };
  /** A point on the middle part of the bond between drawn atoms `a` and `b` that the frame on the screen gives the bond. */
  function bondSpot(t: T, a = 0, b = 1) {
    const [p, q] = [atom(t, a), atom(t, b)];
    for (const k of [0.5, 0.45, 0.55, 0.4, 0.6]) {
      const spot = { x: p.x + k * (q.x - p.x), y: p.y + k * (q.y - p.y) };
      if (t.host.hit(pointer(spot.x, spot.y))?.bondId !== undefined) return spot;
    }
    throw new Error("the bond can't be hit");
  }
  /** setBondOrder waits for `open` before it starts. */
  function gateOrders(t: T, options?: Parameters<typeof stub.raise>[1]) {
    let open!: () => void;
    const opened = new Promise<void>(resolve => { open = resolve; });
    stub.setBondOrder = async input => { await opened; return stub.raise(input, options); };
    return open;
  }
  /** The record atom the live model's own rule would take at `at`, bonds aside. */
  const atomUnder = (t: T, at: { x: number; y: number }) =>
    (t.live as unknown as { atomAt(pointer: LiveModel3dPointer): number | undefined }).atomAt(pointer(at.x, at.y));
  const editorOf = (t: T) => (t.live as unknown as { editor: { target?: { bondId: string } } }).editor;

  it("stores the next order in one Undo step and never adds a carbon; Undo brings the order before back; the atom still grows", async () => {
    const t = await setup();
    const spot = bondSpot(t);
    // Within an atom's reach: before bonds were targets, this click added a carbon to that atom.
    expect(atomUnder(t, spot)).toBeDefined();
    let declared: DeclaredChange | undefined;
    stub.setBondOrder = async input => {
      const result = stub.raise(input);
      if (result.status === "set") declared = result.declared;
      return result;
    };
    const steps = t.w.past.length;
    clickAt(t, spot);
    await until(t, () => orders(t) === 1);
    expect(t.w.past).toHaveLength(steps + 1);
    expect(stub.growCalls).toHaveLength(0);
    expect(orderOf(t)).toBe("double");
    expect(t.w.molecule().atoms).toHaveLength(3);
    expect(stub.orderCalls[0]).toMatchObject({ bondId: "ab", settle: true });
    expect(stub.orderCalls[0]!.referred).toBeTypeOf("function");
    // The declared change is handed on to the final check as it came.
    expect(stub.declaredSeen[0]).toBe(declared);
    t.w.sync();
    expect(storedHydrogens(t)).toHaveLength(6);
    t.w.undo();
    t.w.sync();
    t.time.frame();
    expect(t.w.past).toHaveLength(steps);
    expect(orderOf(t)).toBe("single");
    expect(storedHydrogens(t)).toHaveLength(8);
    click(t, 2);
    await until(t, () => adds(t) === 1);
    expect(stub.growCalls).toHaveLength(1);
    expect(stub.orderCalls).toHaveLength(1);
    t.w.sync();
    expect(t.w.molecule().atoms).toHaveLength(4);
  }, 60_000);

  it("opens the order's own engine session after Undo: a pull works on the hydrogens of the order before", async () => {
    const t = await setup();
    stub.setBondOrder = async input => stub.raise(input, { settleOn: true });
    clickAt(t, bondSpot(t));
    await until(t, () => orders(t) === 1);
    t.w.sync();
    // The settle on runs in a session on the double bond's six hydrogens.
    await until(t, () => t.sessions.at(-1)!.state.hydrogenParents.length === 6 && !t.sessions.at(-1)!.closed);
    const settling = t.sessions.at(-1)!;
    t.w.undo();
    t.w.sync();
    t.time.frame();
    expect(settling.closed).toBe(true);
    t.live.setEditor(undefined);
    const at = atom(t, 2);
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    t.live.move(pointer(at.x + 20, at.y));
    await settle();
    t.time.frame();
    const pulled = t.sessions.at(-1)!;
    expect(pulled).not.toBe(settling);
    expect(pulled.state.hydrogenParents).toEqual([0, 0, 0, 1, 1, 2, 2, 2]);
    expect(pulled.calls).toContain("grab 2");
    t.live.release(1);
  }, 60_000);

  it("goes single, double, triple, single with three clicks faster than the edits, each from what the one before stored", async () => {
    const t = await setup();
    const open = gateOrders(t);
    const spot = bondSpot(t);
    clickAt(t, spot);
    await settle();
    clickAt(t, spot);
    clickAt(t, spot);
    await settle();
    expect(stub.orderCalls).toHaveLength(1);
    open();
    for (const k of [1, 2, 3]) {
      await until(t, () => orders(t) === k);
      t.w.sync();
    }
    expect(stub.orderCalls.map(call => call.molecule.bonds.find(bond => bond.id === "ab")!.order)).toEqual(["single", "double", "triple"]);
    expect(stub.orderCalls.every(call => call.bondId === "ab")).toBe(true);
    expect(orderOf(t)).toBe("single");
    expect(stub.growCalls).toHaveLength(0);
    expect(storedHydrogens(t)).toHaveLength(8);
  }, 60_000);

  it("keeps the bond a click took while the pointer stays, though its shape moved away; gives it up when the pointer moves on or the model turns", async () => {
    const t = await setup();
    // The start shape moves both ends 1.5 Å: the bond leaves the pointer, the third atom holds the model still.
    // With no first picture (one the page could not draw), the landing is held against the model on the screen.
    stub.setBondOrder = async input => stub.raise({ ...input, onStart: undefined }, { moved: [0, 1], by: [0, 1.5, 0] });
    const spot = bondSpot(t);
    const still = atom(t, 2);
    clickAt(t, spot);
    await until(t, () => orders(t) === 1);
    t.w.sync();
    await idle(t, 5);
    // The atom the edit did not move is held where it was.
    expect(Math.hypot(atom(t, 2).x - still.x, atom(t, 2).y - still.y)).toBeLessThan(0.5);
    const [a, b] = [atom(t, 0), atom(t, 1)];
    expect(Math.hypot((a.x + b.x) / 2 - spot.x, (a.y + b.y) / 2 - spot.y)).toBeGreaterThan(20);
    // A second click a few pixels off: the same bond, by name.
    clickAt(t, { x: spot.x + 3, y: spot.y - 2 });
    await until(t, () => orders(t) === 2);
    expect(stub.orderCalls.map(call => call.bondId)).toEqual(["ab", "ab"]);
    expect(stub.growCalls).toHaveLength(0);
    t.w.sync();
    await idle(t, 5);
    expect(editorOf(t).target?.bondId).toBe("ab");
    // Moved on and back: the point is read anew, and the bond is no longer there.
    t.live.hoverAt(pointer(spot.x + 10, spot.y));
    t.live.hoverAt(pointer(spot.x, spot.y));
    expect(editorOf(t).target).toBeUndefined();
    expect(t.host.hit(pointer(spot.x, spot.y))?.bondId).toBeUndefined();
    // A click, then a turn of the model with Option from the same place: given up too.
    const there = bondSpot(t);
    clickAt(t, there);
    await until(t, () => orders(t) === 3);
    t.w.sync();
    await idle(t, 5);
    expect(t.live.press({ ...pointer(there.x, there.y), altKey: true })).toBe("held");
    t.live.move({ ...pointer(there.x + 30, there.y + 10), altKey: true });
    t.live.release(1);
    t.time.frame();
    t.live.hoverAt(pointer(there.x, there.y));
    expect(editorOf(t).target).toBeUndefined();
  }, 60_000);

  it("turns the model on a drag that starts on a bond and stores no structure, also when let go far away without a move", async () => {
    const t = await setup();
    const bonds = t.w.molecule().bonds;
    const spot = bondSpot(t);
    // The bond's middle lies within an atom's reach: the drag turns all the same, and pulls nothing.
    expect(atomUnder(t, spot)).toBeDefined();
    expect(t.live.press(pointer(spot.x, spot.y))).toBe("held");
    for (let k = 1; k <= 4; k += 1) {
      t.live.move(pointer(spot.x + 8 * k, spot.y + 3 * k));
      t.time.frame();
    }
    expect(t.live.cursorAt()).toBe("turn");
    await settle();
    expect(t.sessions.flatMap(session => session.calls).filter(call => call.startsWith("grab"))).toEqual([]);
    t.live.release(1, false, pointer(spot.x + 32, spot.y + 12));
    await idle(t);
    expect(t.w.labels.at(-1)).toBe("Turn 3D model");
    expect(t.live.state().held).toBe(false);
    t.w.sync();
    t.time.frame();
    const next = bondSpot(t);
    expect(t.live.press(pointer(next.x, next.y))).toBe("held");
    t.live.release(1, false, pointer(next.x + 30, next.y));
    await idle(t);
    expect(t.w.labels.filter(label => label === "Turn 3D model")).toHaveLength(2);
    expect(t.live.state().held).toBe(false);
    expect(stub.orderCalls).toHaveLength(0);
    expect(orders(t)).toBe(0);
    expect(t.w.molecule().bonds).toEqual(bonds);
  }, 60_000);

  /** The model with every hydrogen drawn; where `atomIndex`'s last hydrogen is drawn, and its shape index. */
  async function hydrogenClick(molecule?: MoleculeObject, atomIndex = 2) {
    const t = await setup({ molecule });
    t.live.setSetting("hydrogens", "all");
    t.time.frame();
    t.w.sync();
    t.time.frame();
    const rest = t.host.atRest()!;
    const h = rest.shape.hydrogenParents.lastIndexOf(atomIndex);
    const there = atom(t, rest.topology.engineAtom.indexOf(rest.topology.drawnCount + h));
    expect(t.host.hit(pointer(there.x, there.y))).toMatchObject({ atomId: molecule?.atoms[atomIndex]!.id ?? "c" });
    return { t, h, at: [...rest.shape.hydrogens.slice(3 * h, 3 * h + 3)], there };
  }

  it("finds again the hydrogen of a click queued behind an order edit, in the numbering after the hydrogens it took", async () => {
    const { t, h, at, there } = await hydrogenClick();
    const open = gateOrders(t);
    clickAt(t, bondSpot(t));
    await settle();
    clickAt(t, there);
    open();
    await until(t, () => orders(t) === 1);
    t.w.sync();
    await until(t, () => adds(t) === 1);
    const grow = stub.growCalls[0]!;
    expect(grow.atomId).toBe("c");
    // The last hydrogens of a and b went, both before c's.
    expect(grow.place).toBe(h - 2);
    [0, 1, 2].forEach(axis => expect(grow.shape.hydrogens[3 * grow.place! + axis]!).toBeCloseTo(at[axis]!, 3));
  }, 60_000);

  it("drops a queued click and a held press on a hydrogen that the order edit ahead took", async () => {
    const { t, there } = await hydrogenClick(chain(3), 0);
    const open = gateOrders(t);
    clickAt(t, bondSpot(t));
    await settle();
    // One queued, one held across the landing: a's last hydrogen is one of the two the double bond takes.
    clickAt(t, there);
    expect(t.live.press(pointer(there.x, there.y))).toBe("held");
    open();
    await until(t, () => orders(t) === 1);
    t.live.release(1, false, pointer(there.x, there.y));
    t.w.sync();
    await idle(t, 5);
    expect(stub.growCalls).toHaveLength(0);
    expect(adds(t)).toBe(0);
    expect(t.live.state().held).toBe(false);
  }, 60_000);

  /** A point on drawn atom `index` in direction `k` of eight, off its middle; `k` of -1: the middle. */
  function beside(t: T, index: number, k: number) {
    const { x, y, radius } = t.drawing.last()!.atoms.find(each => each.id === String(index))!;
    for (const part of k < 0 ? [0] : [0.8, 0.65, 0.5, 0.45]) {
      const spot = { x: x + part * radius * Math.cos(k * Math.PI / 4), y: y + part * radius * Math.sin(k * Math.PI / 4) };
      const hit = t.host.hit(pointer(spot.x, spot.y));
      if (hit?.atomId !== undefined && hit.bondId === undefined && hit.hydrogen === undefined) return spot;
    }
    throw new Error(`atom ${index} can't be hit in direction ${k}`);
  }
  /** The way hydrogen `h` lies from its atom in `shape`. */
  function way({ drawn, hydrogens, hydrogenParents }: EditShape, h: number) {
    const v = [0, 1, 2].map(axis => hydrogens[3 * h + axis]! - drawn[3 * hydrogenParents[h]! + axis]!);
    return v.map(value => value / Math.hypot(...v));
  }

  it.each(["dragged", "let go", "queued"] as const)("never loses a press on the atom itself across an order edit: %s", async how => {
    let lost = 0;
    for (const k of [-1, 0, 1, 2, 3, 4, 5, 6, 7]) {
      const t = await setup();
      const open = gateOrders(t);
      const old = t.host.atRest()!.shape;
      const spot = beside(t, 0, k);
      clickAt(t, bondSpot(t));
      await settle();
      // The hydrogen a click there takes, as the growth arrow points at it: a's and b's last ones go.
      const click = (t.live as unknown as { editor: { clickOf(hit: unknown, at: unknown): { hydrogen?: number } } }).editor
        .clickOf(t.host.hit(pointer(spot.x, spot.y)), pointer(spot.x, spot.y));
      const chosen = click.hydrogen ?? defaultGrowPlace(t.host.atRest()!.molecule, old, "a")!;
      const gone = [0, 1].map(end => old.hydrogenParents.lastIndexOf(end));
      if (gone.includes(chosen)) lost += 1;
      if (how === "queued") clickAt(t, spot);
      else expect(t.live.press(pointer(spot.x, spot.y))).toBe("held");
      open();
      await until(t, () => orders(t) === 1);
      t.w.sync();
      t.time.frame();
      if (how === "dragged") {
        stub.moveAtom = goesBack;
        t.live.move(pointer(spot.x + 40, spot.y + 30));
        t.live.release(1, false, pointer(spot.x + 40, spot.y + 30));
        await idle(t, 5);
        expect(stub.moveCalls.map(call => call.atomId), `direction ${k}`).toEqual(["a"]);
        continue;
      }
      if (how === "let go") t.live.release(1, false, pointer(spot.x, spot.y));
      await until(t, () => adds(t) === 1);
      const grow = stub.growCalls[0]!;
      expect(grow.atomId).toBe("a");
      const own = grow.shape.hydrogenParents.flatMap((parent, h) => parent === 0 ? [h] : []);
      const near = (h: number) => way(grow.shape, h).reduce((sum, value, axis) => sum + value * way(old, chosen)[axis]!, 0);
      // Where its hydrogen went: the one of a's that now lies nearest that way. Else the very same one; in the middle,
      // the default one of the new shape.
      expect(grow.place, `direction ${k}`).toBe(click.hydrogen === undefined ? defaultGrowPlace(grow.molecule, grow.shape, "a")
        : gone.includes(chosen) ? [...own].sort((p, q) => near(q) - near(p))[0] : chosen - gone.filter(h => h < chosen).length);
    }
    expect(lost).toBeGreaterThan(0);
  }, 60_000);

  it("says that an atom is full for a click on it that waited for the order which took its last hydrogen", async () => {
    const molecule = chain(3);
    molecule.bonds[0] = { ...molecule.bonds[0]!, order: "double" };
    const t = await setup({ molecule });
    const open = gateOrders(t);
    const spot = beside(t, 1, 2);
    clickAt(t, bondSpot(t));
    await settle();
    clickAt(t, spot);
    open();
    await until(t, () => orders(t) === 1);
    t.w.sync();
    await until(t, () => t.statuses.at(-1) === "Can't add a carbon: this atom already has all its bonds.");
    expect(adds(t)).toBe(0);
  }, 60_000);

  it("says under the model that a wedge elsewhere was taken out, with the shape's own note where there is one", async () => {
    for (const note of [undefined, "tight"] as const) {
      const t = await setup();
      stub.setBondOrder = async input => ({ ...stub.raise(input) as Extract<SetBondOrderResult, { status: "set" }>, markDropped: true, ...(note ? { note } : {}) });
      clickAt(t, bondSpot(t));
      await until(t, () => orders(t) === 1);
      expect(t.statuses.at(-1)).toBe(changedNote(note, true));
      expect(t.statuses.at(-1)).toMatch(note ? /^Changed\. It is very tight there.* Wedges or hashed bonds elsewhere/ : /^Changed\. Wedges or hashed bonds elsewhere/);
    }
  }, 60_000);

  it("gives a triple bond made single two hydrogens at each end, after the others, and a queued hydrogen keeps its own", async () => {
    const molecule = chain(3);
    molecule.bonds[0] = { ...molecule.bonds[0]!, order: "triple" };
    const { t, h, at, there } = await hydrogenClick(molecule);
    expect(storedHydrogens(t)).toEqual([0, 2, 2, 2]);
    const open = gateOrders(t);
    clickAt(t, bondSpot(t));
    await settle();
    clickAt(t, there);
    open();
    await until(t, () => orders(t) === 1);
    t.w.sync();
    expect(orderOf(t)).toBe("single");
    expect(storedHydrogens(t)).toEqual([0, 2, 2, 2, 0, 0, 1, 1]);
    await until(t, () => adds(t) === 1);
    const grow = stub.growCalls[0]!;
    expect(grow.place).toBe(h);
    [0, 1, 2].forEach(axis => expect(grow.shape.hydrogens[3 * grow.place! + axis]!).toBeCloseTo(at[axis]!, 3));
  }, 60_000);

  it("leaves everything as it was on a refusal, says why without atom numbers, and goes on with the clicks behind it", async () => {
    const t = await setup();
    let open!: () => void;
    const opened = new Promise<void>(resolve => { open = resolve; });
    stub.setBondOrder = async () => { await opened; return { status: "refused", reason: "C2 would have five bonds" }; };
    const before = t.w.doc;
    // The atom click behind it starts at once after the refusal: it is held back to look at what the refusal left.
    const atomClick = gateHydrogens(t);
    clickAt(t, bondSpot(t));
    await settle();
    click(t, 2);
    clickAt(t, bondSpot(t, 1, 2));
    open();
    await until(t, () => t.statuses.includes("Can't raise this bond: an atom would have five bonds."));
    expect(t.w.doc).toBe(before);
    atomClick.open();
    await until(t, () => adds(t) === 1);
    t.w.sync();
    await until(t, () => stub.orderCalls.length === 2);
    await idle(t);
    expect(stub.orderCalls.map(call => call.bondId)).toEqual(["ab", "bc"]);
    expect(orders(t)).toBe(0);
    expect(t.w.molecule().bonds.map(bond => bond.order)).toEqual(["single", "single", "single"]);
  }, 60_000);

  /** setBondOrder's result on a drawing whose atom d was mirrored over the bond bc first. */
  function mirroring(t: T) {
    stub.setBondOrder = async input => {
      const mirrored = { ...input.molecule, atoms: input.molecule.atoms.map(each => each.id === "d" ? { ...each, y: 124 } : each) };
      const result = stub.raise({ ...input, molecule: mirrored });
      return result.status === "set" ? { ...result, mirrored: { molecule: mirrored, over: ["bc"] } } : result;
    };
  }

  it("stores a drawing mirrored first when the mirror is made right, and refuses it when not", async () => {
    const t = await setup({ molecule: chain(4) });
    mirroring(t);
    stub.mirrorProblem = () => "the side mirrored is not the drawing's own";
    const before = t.w.molecule();
    clickAt(t, bondSpot(t));
    await until(t, () => t.statuses.some(status => status.startsWith("Can't raise this bond: the edit would change more than it should")));
    expect(t.statuses.at(-1)).toBe("Can't raise this bond: the edit would change more than it should: the side mirrored is not the drawing's own.");
    expect(stub.mirrorCalls[0]![0]).toBe(before);
    expect(stub.mirrorCalls[0]![1].over).toEqual(["bc"]);
    expect(orders(t)).toBe(0);
    stub.mirrorProblem = undefined;
    t.live.hoverAt(pointer(0, 0));
    clickAt(t, bondSpot(t));
    await until(t, () => orders(t) === 1);
    const stored = t.w.molecule();
    expect(stored.atoms.find(each => each.id === "d")!.y - stored.atoms.find(each => each.id === "c")!.y).toBeCloseTo(124 - 100, 6);
    expect(orderOf(t)).toBe("double");
    // Mirrored, but not said so: the moved atom is one change more than declared.
    t.w.sync();
    await idle(t, 5);
    stub.setBondOrder = async input => {
      const result = stub.raise({ ...input, molecule: { ...input.molecule, atoms: input.molecule.atoms.map(each => each.id === "d" ? { ...each, y: 60 } : each) } });
      return result;
    };
    t.live.hoverAt(pointer(0, 0));
    clickAt(t, bondSpot(t, 2, 3));
    await until(t, () => t.statuses.at(-1)!.startsWith("Can't raise this bond: the edit would change more than it should"));
    expect(orders(t)).toBe(1);
  }, 60_000);

  it("moves a mirrored drawing that would pass the page's edge back whole, in Both too", async () => {
    const t = await setup({ molecule: chain(4), page: { width: 400, height: 130 }, show: "both" });
    stub.setBondOrder = async input => {
      // With its bounds, which say whether it passes the edge.
      const mirrored = { ...input.molecule, height: 65, atoms: input.molecule.atoms.map(each => each.id === "d" ? { ...each, y: 150 } : each) };
      const result = stub.raise({ ...input, molecule: mirrored });
      return result.status === "set" ? { ...result, mirrored: { molecule: mirrored, over: ["bc"] } } : result;
    };
    clickAt(t, bondSpot(t));
    await until(t, () => orders(t) === 1);
    const ys = t.w.molecule().atoms.map(each => each.y);
    expect(Math.max(...ys)).toBeLessThanOrEqual(130);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(150 - 85, 6);
  }, 60_000);

  it("refuses a commit that changes one thing more than the order, and stores nothing", async () => {
    const t = await setup();
    // An atom moved on the page: nothing the stored model's own reading would notice.
    t.w.tweak = final => replaced(final, { ...(final.pages[0]!.objects[0] as MoleculeObject),
      atoms: (final.pages[0]!.objects[0] as MoleculeObject).atoms.map(each => each.id === "c" ? { ...each, x: each.x + 1 } : each) });
    clickAt(t, bondSpot(t));
    await until(t, () => t.statuses.some(status => status.startsWith("Can't raise this bond: the edit would change more than it should")));
    expect(orders(t)).toBe(0);
    expect(orderOf(t)).toBe("single");
    t.w.tweak = undefined;
    clickAt(t, bondSpot(t));
    await until(t, () => orders(t) === 1);
  }, 60_000);

  it("drops a running order edit and the clicks queued behind it at Esc and at Undo", async () => {
    const t = await setup();
    let open = gateOrders(t);
    clickAt(t, bondSpot(t));
    await settle();
    clickAt(t, bondSpot(t));
    expect(t.live.escape()).toBe(true);
    open();
    await idle(t);
    expect(stub.orderCalls).toHaveLength(1);
    expect(stub.orderCalls[0]!.signal!.aborted).toBe(true);
    expect(orders(t)).toBe(0);
    click(t, 2);
    await until(t, () => adds(t) === 1);
    t.w.sync();
    await idle(t, 5);
    open = gateOrders(t);
    clickAt(t, bondSpot(t));
    await settle();
    t.w.undo();
    t.w.sync();
    open();
    await idle(t);
    expect(stub.orderCalls).toHaveLength(2);
    expect(stub.orderCalls[1]!.signal!.aborted).toBe(true);
    expect(orders(t)).toBe(0);
    expect(t.w.molecule().atoms).toHaveLength(3);
    // Another tool.
    t.w.redo();
    t.w.sync();
    await idle(t, 5);
    open = gateOrders(t);
    clickAt(t, bondSpot(t));
    await settle();
    t.live.setEditor(undefined);
    open();
    await idle(t);
    expect(stub.orderCalls).toHaveLength(3);
    expect(stub.orderCalls[2]!.signal!.aborted).toBe(true);
    expect(orders(t)).toBe(0);
  }, 60_000);

  it("keeps a refusal's words until the pointer goes to another target or something else is said", async () => {
    const t = await setup();
    const spot = bondSpot(t);
    const words = "Click for a double bond.";
    const refusal = "Can't raise this bond: an atom has a charge.";
    const hover = async (at: { x: number; y: number }) => {
      t.live.hoverAt(pointer(at.x, at.y));
      await idle(t, 5);
    };
    stub.setBondOrder = async () => ({ status: "refused", reason: "C1 has a charge" });
    // With no frame between the hover and the press, so nothing was said of the bond before the refusal.
    clickAt(t, spot);
    await idle(t);
    expect(t.statuses.at(-1)).toBe(refusal);
    // A move along the same bond: the same target.
    await hover({ x: spot.x + 1, y: spot.y });
    expect(t.statuses.at(-1)).toBe(refusal);
    await hover({ x: spot.x, y: spot.y - 80 });
    expect(t.statuses.at(-1)).toBe(refusal);
    await hover(spot);
    expect(t.statuses.at(-1)).toBe(words);
    // The window refuses the commit, in words of its own: they stay too.
    stub.setBondOrder = undefined;
    t.w.commit = () => {
      t.host.status("The window says no.");
      return false;
    };
    clickAt(t, spot);
    await idle(t);
    expect(t.statuses.at(-1)).toBe("The window says no.");
  }, 60_000);

  it("lights the whole bond and says once what a click does; the words go with the light, only while they are its own", async () => {
    const t = await setup();
    stub.nextBondOrder = (_molecule, _shape, bondId) => bondId === "bc" ? { status: "refused", reason: "C3 has a charge" }
      : { status: "next", from: "single", order: "double", side: "trans" };
    const [ab, bc] = [bondSpot(t), bondSpot(t, 1, 2)];
    const hover = async (at: { x: number; y: number }) => {
      t.live.hoverAt(pointer(at.x, at.y));
      t.time.frame();
      await settle();
    };
    const said = () => t.statuses.filter(status => status.startsWith("Click") || status.startsWith("Can't raise"));
    await hover(ab);
    expect(t.statuses.at(-1)).toBe("Click for a double bond (trans, as the model shows it).");
    const shown = t.drawing.last()!;
    expect(shown.edit).toEqual({ bond: { from: atom(t, 0), to: atom(t, 1), lit: true }, rings: [] });
    expect(shown.lit).toBeUndefined();
    for (let k = 1; k <= 4; k += 1) await hover({ x: ab.x + 0.5 * k, y: ab.y });
    expect(said()).toHaveLength(1);
    expect(stub.nextCalls).toEqual(["ab"]);
    await hover(bc);
    expect(t.statuses.at(-1)).toBe("Can't raise this bond: an atom has a charge.");
    expect(said()).toHaveLength(2);
    // Off the bonds: the words go.
    await hover({ x: ab.x, y: ab.y - 80 });
    expect(t.statuses.at(-1)).toBe("");
    expect(t.drawing.last()!.edit?.bond).toBeUndefined();
    // Lit again, then someone else writes: leaving leaves their words.
    await hover(ab);
    expect(t.statuses.at(-1)).toBe("Click for a double bond (trans, as the model shows it).");
    t.host.status("Saved.");
    await hover({ x: ab.x, y: ab.y - 80 });
    expect(t.statuses.at(-1)).toBe("Saved.");
    // An atom still lights as before, with its growth arrow.
    const c = atom(t, 2);
    await hover(c);
    expect(t.drawing.last()!.edit?.arrow).toBeDefined();
    expect(t.drawing.last()!.edit?.bond).toBeUndefined();
    // Another tool: the words of a lit bond go with its light.
    await hover(ab);
    expect(t.statuses.at(-1)).toBe("Click for a double bond (trans, as the model shows it).");
    t.live.setEditor(undefined);
    expect(t.statuses.at(-1)).toBe("");
  }, 60_000);

  it("says on the hover what a click does on the zinc: the rule's own words, with no arrow, the click says the same; a free atom is lit with its arrow", async () => {
    // Zn with six waters (a zinc with six partners takes no more) and a carbon on the first: C8 is free.
    const angle = (i: number) => (Math.PI / 3) * i;
    const at = [[200, 100], ...Array.from({ length: 6 }, (_, i) => [200 + 36 * Math.cos(angle(i)), 100 + 36 * Math.sin(angle(i))]), [250, 60]] as const;
    const molecule: MoleculeObject = {
      ...chain(1), x: 164, y: 60, width: 122, height: 76,
      atoms: at.map(([x, y], i) => ({ id: "zabcdefg"[i]!, element: ["Zn", "O", "O", "O", "O", "O", "O", "C"][i]!, x: x!, y: y!, formalCharge: i === 0 ? 2 : 0 })),
      bonds: [
        ...["a", "b", "c", "d", "e", "f"].map(id => ({ id: `${id}z`, fromAtomId: id, toAtomId: "z", order: "single" as const, display: { bondStyle: "dashed" as const, dativeArrow: true as const } })),
        { id: "ag", fromAtomId: "a", toAtomId: "g", order: "single" }
      ]
    };
    const t = await setup({ molecule, firstShape: asked => coneFirstShape({ molecule: withoutZincDativeBonds(asked.molecule) }) });
    const hover = async (spot: { x: number; y: number }) => {
      t.live.hoverAt(pointer(spot.x, spot.y));
      t.time.frame();
      await settle();
    };
    await hover(atom(t, 0));
    const said = t.statuses.at(-1)!;
    expect(said).toMatch(/^Can't add a carbon: .+\.$/);
    // Not a sentence of the page's own: the rule's (what the click will say).
    expect(said).not.toMatch(/this atom is the zinc|holds the zinc/);
    expect(t.drawing.last()!.edit?.arrow).toBeUndefined();
    const count = t.statuses.length;
    await hover({ x: atom(t, 0).x + 0.5, y: atom(t, 0).y });
    expect(t.statuses).toHaveLength(count);
    // A free atom: the words go, and its arrow shows where the carbon would come.
    await hover(atom(t, 7));
    expect(t.statuses.at(-1)).toBe("");
    expect(t.drawing.last()!.edit?.arrow).toBeDefined();
    // The click says the same as the hover did, and nothing is made.
    click(t, 0);
    await idle(t);
    expect(t.statuses.at(-1)).toBe(said);
    expect(adds(t)).toBe(0);
  }, 60_000);

  it("lights a bond for a finger only at its press, and after the click the light and the words follow to the next order", async () => {
    const t = await setup();
    const spot = bondSpot(t);
    const finger = { ...pointer(spot.x, spot.y), pointerType: "touch" };
    t.live.hoverAt(finger);
    t.time.frame();
    expect(t.drawing.last()!.edit?.bond).toBeUndefined();
    expect(t.live.press(finger)).toBe("held");
    t.time.frame();
    expect(t.drawing.last()!.edit?.bond).toMatchObject({ from: atom(t, 0), to: atom(t, 1) });
    t.live.release(1, false, finger);
    await until(t, () => orders(t) === 1);
    t.w.sync();
    await idle(t, 5);
    expect(t.drawing.last()!.edit?.bond?.lit).toBe(true);
    expect(t.statuses.at(-1)).toBe("Click for a triple bond.");
    // A note of a strained shape stays in front of them.
    stub.setBondOrder = async input => {
      const result = stub.raise(input);
      return result.status === "set" ? { ...result, note: "engine" } : result;
    };
    expect(t.live.press(finger)).toBe("held");
    t.live.release(1, false, finger);
    await until(t, () => orders(t) === 2);
    t.w.sync();
    await idle(t, 5);
    expect(t.statuses.at(-1)).toBe("Changed. The 3D engine could not settle it there: the shape may be strained. Click for a single bond.");
  }, 60_000);
});

describe("a click means only what was on the screen", () => {
  const ORDER = "Change bond order in 3D";
  const orders = (t: T) => t.w.labels.filter(label => label === ORDER).length;
  const turns = (t: T) => t.w.labels.filter(label => label === "Turn 3D model").length;
  /** A point on the middle part of the bond between record atoms `a` and `b` that the frame on the screen gives it. */
  function bondSpot(t: T, a = 0, b = 1, parts = [0.5, 0.45, 0.55, 0.4, 0.6]) {
    const [p, q] = [atom(t, a), atom(t, b)];
    for (const k of parts) {
      const spot = { x: p.x + k * (q.x - p.x), y: p.y + k * (q.y - p.y) };
      if (t.host.hit(pointer(spot.x, spot.y))?.bondId !== undefined) return spot;
    }
    throw new Error("the bond can't be hit");
  }
  /** A point inside the box where a press turns. */
  function emptySpot(t: T) {
    const box = t.live.box()!;
    for (let i = 1; i < 20; i += 1) {
      for (const at of [{ x: box.x + i, y: box.y + i }, { x: box.x + box.width - i, y: box.y + box.height - i }]) {
        if (t.live.hitTest(pointer(at.x, at.y)) === "space") return at;
      }
    }
    throw new Error("no empty spot in the box");
  }
  async function withHydrogens(molecule?: MoleculeObject) {
    const t = await setup({ molecule });
    t.live.setSetting("hydrogens", "all");
    t.time.frame();
    t.w.sync();
    t.time.frame();
    return t;
  }
  /** Shape hydrogen `h` of `atomId` as drawn on a frame with `n` drawn atoms: the point to click it. */
  function hydrogenAt(t: T, n: number, h: number, atomId: string) {
    const at = atom(t, n + h);
    const hit = t.host.hit(pointer(at.x, at.y));
    expect([hit?.atomId, hit?.hydrogen === undefined]).toEqual([atomId, false]);
    return at;
  }
  const finger = (at: { x: number; y: number }): LiveModel3dPointer => ({ ...pointer(at.x, at.y), pointerType: "touch" });
  /** setBondOrder shows its picture at once and answers when `open` is called, with what `result` gives. */
  function pictureOrders(result?: SetBondOrderResult) {
    let open!: () => void;
    const opened = new Promise<void>(resolve => { open = resolve; });
    stub.setBondOrder = async input => {
      const raised = stub.raise(input);
      await opened;
      stub.setBondOrder = undefined;
      return result ?? raised;
    };
    return open;
  }
  const refused: SetBondOrderResult = { status: "refused", reason: "refused for this test" };
  /** The hydrogen of atom `c` that a click in the middle of `c` would not take: a wrong place would show. */
  function notDefault(t: T) {
    const { molecule, shape } = t.host.atRest()!;
    const usual = defaultGrowPlace(molecule, shape, "c")!;
    return shape.hydrogenParents.findIndex((parent, h) => parent === 2 && h !== usual);
  }

  it("takes a queued hydrogen click on the picture of a refused order back to its number before, at the final check too", async () => {
    const t = await withHydrogens();
    const old = t.host.atRest()!.shape;
    const chosen = notDefault(t);
    const open = pictureOrders();
    // The first commit is one change too many; the next is as asked.
    t.w.tweak = final => {
      t.w.tweak = undefined;
      return replaced(final, { ...(final.pages[0]!.objects[0] as MoleculeObject),
        atoms: (final.pages[0]!.objects[0] as MoleculeObject).atoms.map(each => each.id === "a" ? { ...each, x: each.x + 1 } : each) });
    };
    clickAt(t, bondSpot(t));
    await settle();
    t.time.frame();
    // The picture: a and b lost a hydrogen each, both before c's.
    clickAt(t, hydrogenAt(t, 3, chosen - 2, "c"));
    open();
    await until(t, () => adds(t) === 1);
    expect(orders(t)).toBe(0);
    const grow = stub.growCalls[0]!;
    expect(grow.atomId).toBe("c");
    expect(grow.place).toBe(chosen);
    expect([...grow.shape.hydrogens.slice(3 * chosen, 3 * chosen + 3)]).toEqual([...old.hydrogens.slice(3 * chosen, 3 * chosen + 3)]);
  }, 60_000);

  it("drops a queued hydrogen click that a refused order's picture can't name, and keeps one of an untouched atom", async () => {
    const t = await withHydrogens();
    const chosen = notDefault(t);
    const open = pictureOrders(refused);
    clickAt(t, bondSpot(t));
    await settle();
    t.time.frame();
    // b has one hydrogen left of two: nobody says which. c has its three.
    clickAt(t, hydrogenAt(t, 3, 2, "b"));
    clickAt(t, hydrogenAt(t, 3, chosen - 2, "c"));
    open();
    await until(t, () => adds(t) === 1);
    t.w.sync();
    await idle(t);
    expect(stub.growCalls.map(call => [call.atomId, call.place])).toEqual([["c", chosen]]);
  }, 60_000);

  it("drops a queued click on a hydrogen that a refused order would have added, and keeps the ones that were there", async () => {
    const molecule = chain(3);
    molecule.bonds[0] = { ...molecule.bonds[0]!, order: "triple" };
    const t = await withHydrogens(molecule);
    // [a, c, c, c] before; [a, c, c, c, a, a, b, b] in the picture of the single bond.
    expect(t.host.atRest()!.shape.hydrogenParents).toEqual([0, 2, 2, 2]);
    const open = pictureOrders(refused);
    clickAt(t, bondSpot(t));
    await settle();
    t.time.frame();
    clickAt(t, hydrogenAt(t, 3, 6, "b"));
    clickAt(t, hydrogenAt(t, 3, 4, "a"));
    clickAt(t, hydrogenAt(t, 3, 0, "a"));
    open();
    await until(t, () => adds(t) === 1);
    t.w.sync();
    await idle(t);
    expect(stub.growCalls.map(call => [call.atomId, call.place])).toEqual([["a", 0]]);
  }, 60_000);

  it.each(["queued", "held"] as const)("keeps a click %s on an atom that a refused order's picture gave a new hydrogen", async how => {
    const molecule = chain(3);
    molecule.bonds[0] = { ...molecule.bonds[0]!, order: "triple" };
    // a has one hydrogen before and three in the picture of the single bond, b none and two.
    for (const [index, atomId] of [[0, "a"], [1, "b"]] as const) {
      const t = await setup({ molecule });
      const open = pictureOrders(refused);
      clickAt(t, bondSpot(t));
      await settle();
      t.time.frame();
      // A press on the atom itself, off its middle, the way a hydrogen that only the picture has lies.
      const { x, y, radius } = t.drawing.last()!.atoms.find(each => each.id === String(index))!;
      const at = Array.from({ length: 16 }, (_, k) => ({ x: x + 0.6 * radius * Math.cos(k * Math.PI / 8), y: y + 0.6 * radius * Math.sin(k * Math.PI / 8) }))
        .find(spot => {
          const hit = t.host.hit(pointer(spot.x, spot.y));
          if (hit?.atomId !== atomId || hit.hydrogen !== undefined || hit.bondId !== undefined) return false;
          const click = (t.live as unknown as { editor: { clickOf(hit: unknown, at: unknown): { hydrogen?: number } } }).editor.clickOf(hit, spot);
          return (click.hydrogen ?? 0) >= 4;
        })!;
      expect(at).toBeDefined();
      if (how === "queued") clickAt(t, at);
      else expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      open();
      await until(t, () => t.statuses.some(status => status.includes("refused for this test")));
      if (how === "held") t.live.release(1, false, pointer(at.x, at.y));
      if (atomId === "a") {
        await until(t, () => adds(t) === 1);
        expect(stub.growCalls.map(call => [call.atomId, call.place])).toEqual([["a", 0]]);
      } else await until(t, () => t.statuses.at(-1) === "Can't add a carbon: this atom already has all its bonds.");
    }
  }, 60_000);

  /** After a growth took `last[0]` of c's three: which of the two left in its picture is not the plain click's own. */
  function telling(t: T, last: readonly number[]) {
    const { molecule, shape } = t.host.atRest()!;
    return last[1] === defaultGrowPlace(molecule, shape, "c") ? 1 : 0;
  }

  it("takes queued hydrogen clicks on the picture of a refused growth back the same way", async () => {
    const t = await withHydrogens();
    const old = t.host.atRest()!.shape;
    const last = old.hydrogenParents.flatMap((parent, h) => parent === 2 ? [h] : []);
    const k = telling(t, last);
    let open!: () => void;
    const opened = new Promise<void>(resolve => { open = resolve; });
    let grown: { hydrogenParents: readonly number[] } | undefined;
    stub.growCarbon = async (input, actual) => {
      if (stub.growCalls.length > 1) return actual(input);
      await actual({ ...input, onStart: start => { input.onStart?.(start); grown = start.shape; } });
      await opened;
      return { status: "refused", reason: "refused for this test" };
    };
    // The growth takes c's first hydrogen: the others move down one in its picture.
    clickAt(t, hydrogenAt(t, 3, last[0]!, "c"));
    await until(t, () => grown !== undefined);
    t.time.frame();
    const own = grown!.hydrogenParents.flatMap((parent, h) => parent === 2 ? [h] : []);
    expect(own).toHaveLength(2);
    // Of the new carbon: dropped.
    const added = grown!.hydrogenParents.indexOf(3);
    const there = atom(t, 4 + added);
    t.live.press(pointer(there.x, there.y));
    t.live.release(1);
    clickAt(t, hydrogenAt(t, 4, own[k]!, "c"));
    open();
    await until(t, () => adds(t) === 1);
    t.w.sync();
    await idle(t);
    expect(stub.growCalls.slice(1).map(call => [call.atomId, call.place])).toEqual([["c", last[k + 1]]]);
  }, 60_000);

  it.each(["Esc", "a late refusal"] as const)("reads a hydrogen pressed on the frame still shown after %s in the numbering from before", async ending => {
    const t = await withHydrogens();
    const last = t.host.atRest()!.shape.hydrogenParents.flatMap((parent, h) => parent === 2 ? [h] : []);
    const k = telling(t, last);
    let open!: () => void;
    const opened = new Promise<void>(resolve => { open = resolve; });
    let grown: { hydrogenParents: readonly number[] } | undefined;
    stub.growCarbon = async (input, actual) => {
      if (stub.growCalls.length > 1) return actual(input);
      await actual({ ...input, onStart: start => { input.onStart?.(start); grown = start.shape; } });
      await opened;
      return { status: "refused", reason: "refused for this test" };
    };
    clickAt(t, hydrogenAt(t, 3, last[0]!, "c"));
    await until(t, () => grown !== undefined);
    t.time.frame();
    const own = grown!.hydrogenParents.flatMap((parent, h) => parent === 2 ? [h] : []);
    const [added, kept] = [atom(t, 4 + grown!.hydrogenParents.indexOf(3)), hydrogenAt(t, 4, own[k]!, "c")];
    if (ending === "Esc") t.live.escape();
    else {
      open();
      await undrawn(() => t.statuses.some(status => status.includes("refused for this test")));
    }
    // Both still on the screen: the new carbon's hydrogen never was, the other is one of c's.
    for (const there of [added, kept]) {
      expect(t.live.press(pointer(there.x, there.y))).toBe("held");
      t.live.release(1);
    }
    open();
    await until(t, () => adds(t) === 1);
    t.w.sync();
    await idle(t);
    expect(stub.growCalls.slice(1).map(call => [call.atomId, call.place])).toEqual([["c", last[k + 1]]]);
    // Nothing was made of the other press, not even words.
    expect(t.statuses.filter(status => status.includes("gone"))).toEqual([]);
  }, 60_000);

  it.each(["Esc", "a late refusal"] as const)("does nothing with a press on a bond that only the frame still shows, after %s", async ending => {
    const t = await setup();
    let open!: () => void;
    const opened = new Promise<void>(resolve => { open = resolve; });
    let started = false;
    stub.growCarbon = async (input, actual) => {
      await actual({ ...input, onStart: start => { input.onStart?.(start); started = true; } });
      await opened;
      return { status: "refused", reason: "refused for this test" };
    };
    click(t, 2);
    await until(t, () => started);
    t.time.frame();
    // The new carbon is record atom 3 of the picture, and its bond to c is on the screen only.
    const spot = bondSpot(t, 2, 3);
    if (ending === "Esc") t.live.escape();
    else {
      open();
      await undrawn(() => t.statuses.some(status => status.includes("refused for this test")));
    }
    // Taken, so that no atom gets it, and no turn from a drag.
    expect(t.live.press(pointer(spot.x, spot.y))).toBe("held");
    t.live.move(pointer(spot.x + 30, spot.y + 12));
    expect(t.live.cursorAt()).toBe("grabbing");
    t.live.release(1, false, pointer(spot.x + 30, spot.y + 12));
    open();
    await idle(t);
    expect(stub.growCalls).toHaveLength(1);
    expect(stub.orderCalls).toHaveLength(0);
    expect(turns(t)).toBe(0);
    expect(adds(t)).toBe(0);
  }, 60_000);

  it("does nothing with a press on a bond the frame shows in another order than the molecule has, after Esc", async () => {
    const t = await setup();
    const open = pictureOrders();
    const spot = bondSpot(t);
    clickAt(t, spot);
    await settle();
    t.time.frame();
    const shown = bondSpot(t);
    t.live.escape();
    // The double bond is still on the screen: a click on it must not be what makes it double again.
    clickAt(t, shown);
    open();
    await idle(t);
    expect(stub.orderCalls).toHaveLength(1);
    expect(stub.growCalls).toHaveLength(0);
    expect(orders(t)).toBe(0);
    // Once the model is painted again, the same spot is read as ever.
    clickAt(t, bondSpot(t));
    await until(t, () => orders(t) === 1);
  }, 60_000);

  it("lights a bond by its atoms' names when the record holds them in another order than the drawing", async () => {
    const t = await setup();
    storeSwapped(t);
    t.w.sync();
    await idle(t, 5);
    // The record is b, a, c: its atoms 0 and 2 are the bond b-c.
    const spot = bondSpot(t, 0, 2);
    expect(t.host.hit(pointer(spot.x, spot.y))?.bondId).toBe("bc");
    t.live.hoverAt(pointer(spot.x, spot.y));
    t.time.frame();
    expect(t.drawing.last()!.edit?.bond).toEqual({ from: atom(t, 0), to: atom(t, 2), lit: true });
  }, 60_000);

  it.each(["from another bond", "beside the model"] as const)("lets a drag %s do nothing while an edit's picture is on the screen", async from => {
    const t = await setup();
    const open = pictureOrders();
    clickAt(t, bondSpot(t));
    await settle();
    t.time.frame();
    const at = from === "from another bond" ? bondSpot(t, 1, 2) : emptySpot(t);
    const rotation = () => (t.live as unknown as { model: { place: { rotation: unknown } } }).model.place.rotation;
    const before = rotation();
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    t.live.move(pointer(at.x + 30, at.y + 12));
    t.live.move(pointer(at.x + 40, at.y + 20));
    expect(rotation()).toEqual(before);
    t.live.release(1, false, pointer(at.x + 40, at.y + 20));
    open();
    await until(t, () => orders(t) === 1);
    t.w.sync();
    await idle(t);
    expect(turns(t)).toBe(0);
    // With the model back, the same drag turns it.
    const again = emptySpot(t);
    expect(t.live.press(pointer(again.x, again.y))).toBe("held");
    t.live.move(pointer(again.x + 30, again.y + 12));
    t.live.release(1);
    expect(turns(t)).toBe(1);
  }, 60_000);

  it("grows a hydrogen pressed on the frame before a landing, which the page has not drawn yet, on that very hydrogen (point 1)", async () => {
    const t = await withHydrogens();
    const chosen = notDefault(t);
    clickAt(t, bondSpot(t));
    await undrawn(() => orders(t) === 1);
    t.w.sync();
    // The page still shows the model before the order: a and b lost a hydrogen each, both before c's.
    clickAt(t, hydrogenAt(t, 3, chosen, "c"));
    await until(t, () => adds(t) === 1);
    const grow = stub.growCalls[0]!;
    expect(grow.atomId).toBe("c");
    expect(grow.place).toBe(chosen - 2);
    expect(grow.shape.hydrogenParents[grow.place!]).toBe(2);
  }, 60_000);

  it("does nothing for a hydrogen pressed on a frame two landings old, whose number can't be followed (point 1)", async () => {
    const t = await withHydrogens();
    const first = t.host.atRest()!.shape.hydrogenParents.indexOf(1);
    const [ab, bc] = [bondSpot(t), bondSpot(t, 1, 2)];
    const press = hydrogenAt(t, 3, first, "b");
    clickAt(t, ab);
    clickAt(t, bc);
    await undrawn(() => orders(t) === 1);
    t.w.sync();
    await undrawn(() => orders(t) === 2);
    t.w.sync();
    clickAt(t, press);
    await idle(t);
    // Not put in the atom's default place, nor anywhere else.
    expect(stub.growCalls).toHaveLength(0);
    expect(adds(t)).toBe(0);
  }, 60_000);

  it("says nothing of a bond lit while an edit of another bond runs, then its own words (point 4)", async () => {
    const t = await setup();
    stub.nextBondOrder = (_molecule, _shape, bondId) =>
      bondId === "ab" ? { status: "next", from: "single", order: "triple" } : { status: "next", from: "single", order: "double", side: "cis" };
    const open = pictureOrders();
    const hover = async (at: { x: number; y: number }) => {
      t.live.hoverAt(pointer(at.x, at.y));
      await idle(t, 5);
    };
    const ab = bondSpot(t);
    const bc = bondSpot(t, 1, 2);
    await hover(ab);
    expect(t.statuses.at(-1)).toBe("Click for a triple bond.");
    clickAt(t, ab);
    await settle();
    t.time.frame();
    await hover(bc);
    // The line is not left with the triple bond's words for another bond.
    expect(t.statuses.at(-1)).toBe("");
    open();
    await until(t, () => orders(t) === 1);
    t.w.sync();
    await idle(t, 5);
    expect(t.statuses.at(-1)).toBe("Click for a double bond (cis, as the model shows it).");
  }, 60_000);

  /** A point where a press takes the box's outline, or one of its corner handles. */
  function boxSpot(t: T, part: "outline" | "corner") {
    const box = t.live.box()!;
    const spots = part === "outline"
      ? [{ x: box.x, y: box.y + box.height / 2 }, { x: box.x + box.width, y: box.y + box.height / 2 }]
      : [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y + box.height }, { x: box.x + box.width, y: box.y }];
    const found = spots.find(at => (part === "outline" ? ["outline"] : ["nw", "ne", "sw", "se"]).includes(t.live.hitTest(pointer(at.x, at.y)) ?? ""));
    if (!found) throw new Error(`no ${part} to press`);
    return found;
  }

  it.each([
    ["moved by its outline", "with the edit's picture shown", "outline"],
    ["moved by its outline", "before the edit's picture is shown", "outline"],
    ["resized by a corner", "with the edit's picture shown", "corner"],
    ["resized by a corner", "before the edit's picture is shown", "corner"]
  ] as const)("keeps the edit and lets a box %s do nothing, %s (point 6)", async (_, when, part) => {
    const t = await setup();
    t.live.setSelected(true);
    t.time.frame();
    let open: () => void;
    if (when === "with the edit's picture shown") open = pictureOrders();
    else {
      const opened = new Promise<void>(resolve => { open = resolve; });
      stub.setBondOrder = async input => { await opened; return stub.raise(input); };
    }
    const spot = boxSpot(t, part);
    const size = t.live.size()!;
    clickAt(t, bondSpot(t));
    await settle();
    t.time.frame();
    expect(t.live.press(pointer(spot.x, spot.y))).toBe("held");
    t.live.move(pointer(spot.x + 20, spot.y + 20));
    t.live.move(pointer(spot.x + 30, spot.y + 25));
    t.live.release(1, false, pointer(spot.x + 30, spot.y + 25));
    open!();
    await until(t, () => orders(t) === 1);
    t.w.sync();
    await idle(t);
    // The edit is stored once, on the size it was made at, and the box was not moved or resized behind it.
    expect(t.w.labels.filter(label => /^(Move|Resize) 3D model$/.test(label))).toEqual([]);
    expect(t.live.size()).toBeCloseTo(size, 9);
    // With the model back, the same press works.
    t.time.frame();
    const again = boxSpot(t, part);
    expect(t.live.press(pointer(again.x, again.y))).toBe("held");
    t.live.move(pointer(again.x + 20, again.y + 20));
    t.live.release(1);
    expect(t.w.labels.at(-1)).toBe(part === "outline" ? "Move 3D model" : "Resize 3D model");
  }, 60_000);

  it("lets a double click on a corner do nothing while an edit's picture is on the screen (point 6)", async () => {
    const t = await setup();
    t.live.setSelected(true);
    t.live.setSize(1.3);
    t.w.sync();
    t.time.frame();
    const resizes = () => t.w.labels.filter(label => label === "Resize 3D model").length;
    const open = pictureOrders();
    clickAt(t, bondSpot(t));
    await settle();
    t.time.frame();
    const corner = boxSpot(t, "corner");
    expect(t.live.doubleClick(pointer(corner.x, corner.y))).toBe(true);
    expect(t.live.size()).toBeCloseTo(1.3, 9);
    open();
    await until(t, () => orders(t) === 1);
    t.w.sync();
    await idle(t);
    expect(resizes()).toBe(1);
    t.time.frame();
    const again = boxSpot(t, "corner");
    expect(t.live.doubleClick(pointer(again.x, again.y))).toBe(true);
    expect(resizes()).toBe(2);
  }, 60_000);

  it("reaches the edit with the Bond tool where the model's own pulls can't work", async () => {
    const t = await setup();
    (t.live as unknown as { pullRefused: string }).pullRefused = "the engine can't take this molecule";
    clickAt(t, bondSpot(t));
    await until(t, () => orders(t) === 1);
    t.w.sync();
    await idle(t, 5);
    (t.live as unknown as { pullRefused: string }).pullRefused = "the engine can't take this molecule";
    click(t, 2);
    await until(t, () => adds(t) === 1);
  }, 60_000);

  /** The bond ab raised by a finger, its ends moved 1.5 Å away from where they were tapped; where. */
  async function tapped() {
    const t = await setup();
    stub.setBondOrder = async input => stub.raise({ ...input, onStart: undefined }, { moved: [0, 1], by: [0, 1.5, 0], settleOn: true });
    const spot = bondSpot(t);
    const tap = async () => {
      expect(t.live.press(finger(spot))).toBe("held");
      t.live.release(1, false, finger(spot));
    };
    await tap();
    await until(t, () => orders(t) === 1);
    t.w.sync();
    await idle(t, 5);
    return { t, spot, tap, hit: () => t.host.hit(finger(spot))?.bondId };
  }

  it("goes single, double, triple, single for taps that wait for each edit, the shape settled away each time", async () => {
    const { t, tap } = await tapped();
    for (const k of [2, 3]) {
      await tap();
      await until(t, () => orders(t) === k);
      t.w.sync();
      await idle(t, 5);
    }
    expect(stub.orderCalls.map(call => call.bondId)).toEqual(["ab", "ab", "ab"]);
    expect(t.w.molecule().bonds[0]!.order).toBe("single");
    expect(stub.growCalls).toHaveLength(0);
  }, 60_000);

  it.each([
    ["the model is moved by a finger on its box", (t: T) => {
      t.live.setSelected(true);
      t.time.frame();
      const box = t.live.box()!;
      const edge = finger({ x: box.x, y: box.y + box.height / 2 });
      expect(t.live.hitTest(edge)).toBe("outline");
      t.live.press(edge);
      t.live.move({ ...edge, x: edge.x + 9, y: edge.y + 9 });
      t.live.release(1);
    }],
    ["the model is scaled", (t: T) => t.live.setSize(1.3)],
    ["the model is drawn with other hydrogens", (t: T) => t.live.setSetting("hydrogens", "all")],
    ["the zoom changes", () => { zoom = 1.1; }],
    ["the perspective slider moves", (t: T) => t.live.preview("perspective", 0.8)],
    ["Esc is pressed", (t: T) => { t.live.escape(); }],
    // Redo brings the same shape back: only the changes themselves can have ended it.
    ["Undo and Redo change the document", (t: T) => { t.w.undo(); t.w.sync(); t.time.frame(); t.w.redo(); t.w.sync(); }],
    ["the drawing is moved on the page", (t: T) => {
      const molecule = t.w.molecule();
      t.w.write(replaced(t.w.doc, { ...molecule, x: molecule.x + 40, atoms: molecule.atoms.map(each => ({ ...each, x: each.x + 40 })) }), "Move");
      t.w.sync();
    }]
  ] as const)("ends the bond a tap took when %s, with no hover to say so", async (_, change) => {
    const { t, hit } = await tapped();
    // The bond has left the spot, and is still what a tap there means.
    expect(hit()).toBe("ab");
    change(t);
    t.time.frame();
    expect(hit()).toBeUndefined();
  }, 60_000);

  it("says a refusal of the bond clicked, not of the one lit by then, and that one's words once the pointer moves", async () => {
    const t = await setup();
    stub.nextBondOrder = (_molecule, _shape, bondId) =>
      ({ status: "next", from: "single", order: "double", ...(bondId === "bc" ? { side: "cis" as const } : {}) });
    const open = pictureOrders(refused);
    const ab = bondSpot(t);
    const hover = async (at: { x: number; y: number }) => {
      t.live.hoverAt(pointer(at.x, at.y));
      await idle(t, 5);
    };
    await hover(ab);
    clickAt(t, ab);
    await settle();
    t.time.frame();
    const [near, far] = [bondSpot(t, 1, 2, [0.33]), bondSpot(t, 1, 2, [0.67])];
    await hover(near);
    open();
    await idle(t);
    const refusal = "Can't raise this bond: refused for this test.";
    expect(t.statuses.at(-1)).toBe(refusal);
    // A tremble is no move; along the same bond past a click is.
    await hover({ x: near.x + 0.5, y: near.y });
    expect(t.statuses.at(-1)).toBe(refusal);
    expect(Math.hypot(far.x - near.x, far.y - near.y)).toBeGreaterThan(6);
    await hover(far);
    expect(t.statuses.at(-1)).toBe("Click for a double bond (cis, as the model shows it).");
  }, 60_000);

  it("tells a finger at its press what the click will do", async () => {
    const t = await setup();
    const spot = bondSpot(t);
    expect(t.live.press(finger(spot))).toBe("held");
    t.time.frame();
    await settle();
    expect(t.statuses.at(-1)).toBe("Click for a double bond.");
    expect(stub.orderCalls).toHaveLength(0);
    t.live.release(1, true);
  }, 60_000);

  it("orders a bond of a drawing bigger than the page, keeping its center, mirrored or not", async () => {
    // Wider than the page as it is: stored where it is.
    const small = await setup({ molecule: chain(4), page: { width: 60, height: 400 }, show: "both" });
    const places = small.w.molecule().atoms.map(each => [each.x, each.y]);
    clickAt(small, bondSpot(small));
    await until(small, () => orders(small) === 1);
    expect(small.w.molecule().atoms.map(each => [each.x, each.y])).toEqual(places);
    // Mirrored, it grows taller than the page: its center stays.
    const t = await setup({ molecule: chain(4), page: { width: 400, height: 130 }, show: "both" });
    stub.setBondOrder = async input => {
      const mirrored = { ...input.molecule, height: 165, atoms: input.molecule.atoms.map(each => each.id === "d" ? { ...each, y: 250 } : each) };
      const result = stub.raise({ ...input, molecule: mirrored });
      return result.status === "set" ? { ...result, mirrored: { molecule: mirrored, over: ["bc"] } } : result;
    };
    const middle = (molecule: MoleculeObject) => [molecule.x + molecule.width / 2, molecule.y + molecule.height / 2];
    const before = middle(t.w.molecule());
    clickAt(t, bondSpot(t));
    await until(t, () => orders(t) === 1);
    const stored = t.w.molecule();
    expect(middle(stored)).toEqual(before);
    const ys = stored.atoms.map(each => each.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(250 - 85, 6);
    expect(Math.max(...ys)).toBeGreaterThan(130);
  }, 60_000);
});

describe("element and number keys on the model", () => {
  const CHANGE = "Change element";
  const NEW = "Add an atom";
  const element = (symbol: string) => atomElementCommandId(symbol as "N");
  const ONE = "atom.addSingleBondToHoveredAtom";
  const orderKey = (order: BondOrderValue) => `bond.setHoveredBondOrder.${order}`;
  const elements = (t: T) => t.w.molecule().atoms.map(each => each.element).join("");
  /** The Undo steps after the one that showed the model. */
  const steps = (t: T) => t.w.labels.slice(1);

  /** The pointer onto drawn record atom `index`, and a key's command there. */
  function key(t: T, index: number, commandId: string) {
    const at = atom(t, index);
    t.live.hoverAt(pointer(at.x, at.y));
    t.live.editCommand(commandId);
  }
  /** The pointer onto the middle of the bond between drawn atoms `a` and `b`. */
  function onBondOf(t: T, a = 0, b = 1) {
    const [p, q] = [atom(t, a), atom(t, b)];
    for (const k of [0.5, 0.45, 0.55, 0.4, 0.6]) {
      const at = { x: p.x + k * (q.x - p.x), y: p.y + k * (q.y - p.y) };
      t.live.hoverAt(pointer(at.x, at.y));
      if (t.live.editTarget()?.kind === "bond") return at;
    }
    throw new Error("the bond can't be hit");
  }
  /** The edit is stored, and the page has drawn it. */
  async function stored(t: T, count: number) {
    await until(t, () => steps(t).length >= count);
    t.w.sync();
    await idle(t, 5);
  }
  /** A growth that waits to be stored until `open`, its new carbon already in the picture. */
  function gateLanding() {
    const gate = { open: () => {}, shown: false };
    const opened = new Promise<void>(resolve => { gate.open = resolve; });
    stub.growCarbon = async (input, actual) => {
      const result = await actual(input);
      gate.shown = true;
      await opened;
      return result;
    };
    return gate;
  }
  const lit = (t: T) => t.drawing.last()!.edit?.rings;

  it("makes the atom the element in one Undo step, settled, with the key's words", async () => {
    const t = await setup();
    const before = t.w.doc;
    key(t, 2, element("N"));
    await stored(t, 1);
    expect(steps(t)).toEqual([CHANGE]);
    expect(elements(t)).toBe("CCN");
    expect(t.statuses.at(-1)).toBe("C3 is nitrogen now");
    expect(stub.changeCalls).toHaveLength(1);
    expect(stub.changeCalls[0]).toMatchObject({ atomId: "c", element: "N", settle: true });
    expect(stub.changeCalls[0]!.referred).toBeTypeOf("function");
    // The final check ran with what the function declared.
    expect(stub.declaredSeen.at(-1)).toMatchObject({ changedElement: { id: "c", element: "N" } });
    expect(stub.growCalls).toHaveLength(0);
    expect(readModel3d(t.w.molecule()).status).toBe("current");
    t.w.undo();
    t.w.sync();
    expect(t.w.doc).toBe(before);
  }, 60_000);

  it("says what a mark that went and a shape that lacks something mean, after what it did", async () => {
    const marked = chain(3);
    const t = await setup({ molecule: { ...marked, bonds: marked.bonds.map(bond => bond.id === "ab" ? { ...bond, display: { bondStyle: "hashed" as const } } : bond) } });
    stub.changeElement = async input => stub.change(input, { marksGone: ["ab"], note: "tight" });
    key(t, 0, element("O"));
    await stored(t, 1);
    expect(t.statuses.at(-1)).toBe(`C1 is oxygen now. ${SHAPE_NOTE.tight} ${MARK_GONE}`);
  }, 60_000);

  it("stores nothing for the element the atom is, or for one that is refused, and says which", async () => {
    const t = await setup();
    key(t, 0, element("C"));
    expect(t.statuses.at(-1)).toBe("C1 is carbon already");
    stub.elementPlan = () => ({ status: "refused", reason: "C2 has too many bonds (2 of them)" });
    key(t, 1, element("F"));
    expect(t.statuses.at(-1)).toBe("Can't change C2 to fluorine: this atom has too many bonds.");
    // What the function itself refuses reads the same.
    stub.elementPlan = undefined;
    stub.changeElement = async () => ({ status: "refused", reason: "refused for this test" });
    key(t, 1, element("N"));
    await idle(t);
    expect(t.statuses.at(-1)).toBe("Can't change C2 to nitrogen: refused for this test.");
    expect(steps(t)).toEqual([]);
    expect(stub.changeCalls).toHaveLength(1);
    // And the editor is ready again.
    stub.changeElement = undefined;
    key(t, 1, element("N"));
    await stored(t, 1);
    expect(elements(t)).toBe("CNC");
  }, 60_000);

  it("adds the element on the atom where the plan says so, as one step, in the place a click takes", async () => {
    const clicked = await setup();
    click(clicked, 1);
    await until(clicked, () => steps(clicked).length === 1);
    const place = stub.growCalls[0]!.place;
    const t = await setup();
    key(t, 1, element("F"));
    await stored(t, 1);
    expect(steps(t)).toEqual([NEW]);
    expect(elements(t)).toBe("CCCF");
    expect(bondTo(t)).toEqual([t.w.molecule().atoms[3]!.id, "b"]);
    expect(stub.growCalls[0]).toMatchObject({ atomId: "b", element: "F", place });
    expect(stub.changeCalls).toHaveLength(0);
    expect(stub.declaredSeen.at(-1)).toMatchObject({ addedElement: "F", addedCarbons: [t.w.molecule().atoms[3]!.id] });
    expect(t.statuses.at(-1)).toBe("Fluorine added to C2");
    // A refusal of the growth speaks of what the key meant to add.
    stub.growCarbon = async () => ({ status: "refused", reason: "C2 already has all its bonds" });
    key(t, 1, element("Cl"));
    await idle(t);
    expect(t.statuses.at(-1)).toBe("Can't add chlorine to C2: this atom already has all its bonds.");
  }, 60_000);

  it("adds the element in the place of the pointed hydrogen, and the atom it was on stays the target, not the new one", async () => {
    const t = await setup();
    t.live.setSetting("hydrogens", "all");
    t.w.sync();
    await idle(t, 5);
    const rest = t.host.atRest()!;
    const shown = t.drawing.last()!.atoms.flatMap(drawnAtom => {
      const hit = t.host.hit(pointer(drawnAtom.x, drawnAtom.y));
      return hit?.atomId === "c" && hit.hydrogen !== undefined ? [{ x: drawnAtom.x, y: drawnAtom.y, nth: hit.hydrogen }] : [];
    })[0]!;
    const place = rest.shape.hydrogenParents.flatMap((parent, h) => parent === 2 ? [h] : [])[shown.nth]!;
    t.live.hoverAt(pointer(shown.x, shown.y));
    expect(t.live.editTarget()).toEqual({ kind: "atom", atomId: "c", hydrogen: true });
    t.live.editCommand(element("O"));
    // Showing the hydrogens was the first step.
    await stored(t, 2);
    expect(stub.planCalls[0]).toMatchObject({ atomId: "c", element: "O", onHydrogen: true });
    expect(stub.growCalls[0]).toMatchObject({ atomId: "c", element: "O", place });
    expect(t.statuses.at(-1)).toBe("Oxygen added to C3");
    const added = t.w.molecule().atoms[3]!;
    expect(added.element).toBe("O");
    // The new oxygen stands where the pointer is; the next key still means the carbon.
    expect(t.live.editTarget()).toEqual({ kind: "atom", atomId: "c" });
    t.live.editCommand(element("N"));
    await stored(t, 3);
    expect(stub.changeCalls.map(call => call.atomId)).toEqual(["c"]);
    expect(elements(t)).toBe("CCNO");
    // Moved away and back: the pointer is read anew.
    t.live.hoverAt(pointer(shown.x + 40, shown.y + 40));
    t.live.hoverAt(pointer(shown.x, shown.y));
    expect(t.live.editTarget()).not.toEqual({ kind: "atom", atomId: "c" });
  }, 60_000);

  it("does on 1 exactly what a click there does, and twice does it twice", async () => {
    const clicked = await setup();
    click(clicked, 0);
    await until(clicked, () => steps(clicked).length === 1);
    const t = await setup();
    const at = atom(t, 0);
    t.live.hoverAt(pointer(at.x + 1, at.y));
    t.live.editCommand(ONE);
    t.live.editCommand(ONE);
    await until(t, () => adds(t) === 1);
    t.w.sync();
    const [mine, theirs] = [stub.growCalls[0]!, clicked.w.molecule()];
    expect(mine.atomId).toBe("a");
    expect("element" in mine).toBe(false);
    expect(t.w.molecule().atoms).toEqual(theirs.atoms);
    expect(t.w.molecule().bonds).toEqual(theirs.bonds);
    await until(t, () => adds(t) === 2);
    t.w.sync();
    expect(steps(t)).toEqual([ADD, ADD]);
    expect(t.w.molecule().atoms).toHaveLength(5);
    expect(t.w.molecule().bonds.filter(bond => bond.fromAtomId === "a" || bond.toAtomId === "a")).toHaveLength(3);
  }, 60_000);

  it("sets that very order with 1, 2 and 3 on a bond, says when it is that already, and why when it does not fit", async () => {
    const t = await setup();
    onBondOf(t);
    t.live.editCommand(orderKey("double"));
    await stored(t, 1);
    expect(stub.orderCalls[0]).toMatchObject({ bondId: "ab", order: "double" });
    expect(t.w.molecule().bonds[0]!.order).toBe("double");
    // The bond stays the target without a move: the same key only says so.
    t.live.editCommand(orderKey("double"));
    await idle(t, 5);
    expect(t.statuses.at(-1)).toBe("C1-C2 is a double bond already");
    expect(stub.orderCalls).toHaveLength(1);
    stub.setBondOrder = async () => ({ status: "refused", reason: "C2 has only one free place for a bond" });
    t.live.editCommand(orderKey("triple"));
    await idle(t, 5);
    expect(t.statuses.at(-1)).toBe("Can't make C1-C2 a triple bond: an atom has only one free place for a bond.");
    expect(stub.orderCalls[1]!.order).toBe("triple");
    stub.setBondOrder = undefined;
    t.live.editCommand(orderKey("single"));
    await stored(t, 2);
    expect(stub.orderCalls[2]!.order).toBe("single");
    expect(t.w.molecule().bonds[0]!.order).toBe("single");
    expect(stub.growCalls).toHaveLength(0);
  }, 60_000);

  it("only says so for every other command of the key tables, on an atom and on a bond", async () => {
    const t = await setup();
    const before = t.w.doc;
    // Delete and Backspace erase (liveEdit.erase.test.ts).
    const done = new RegExp("^(atom\\.setHoveredElement\\.|atom\\.addSingleBondToHoveredAtom$|bond\\.setHoveredBondOrder\\.|edit\\.(forward)?[dD]eleteHoveredNativeTarget$)");
    const others = (kind: "atom" | "bond") => [...new Set(Object.values(defaultHoverShortcuts(kind)))].filter(id => !done.test(id));
    expect(others("atom").length).toBeGreaterThan(20);
    const at = atom(t, 1);
    for (const id of others("atom")) {
      t.live.hoverAt(pointer(at.x, at.y));
      t.host.status("");
      t.live.editCommand(id);
      expect([id, t.statuses.at(-1)]).toEqual([id, NOT_ON_MODEL]);
    }
    onBondOf(t);
    for (const id of others("bond")) {
      t.host.status("");
      t.live.editCommand(id);
      expect([id, t.statuses.at(-1)]).toEqual([id, NOT_ON_MODEL]);
    }
    await idle(t, 5);
    expect(t.w.doc).toBe(before);
    expect([stub.growCalls, stub.changeCalls, stub.orderCalls].map(calls => calls.length)).toEqual([0, 0, 0]);
  }, 60_000);

  it("is the model's only while something of it is lit, and does nothing while an atom is held or dragged", async () => {
    const t = await setup();
    expect(t.live.editTarget()).toBeUndefined();
    t.live.hoverAt(pointer(5, 5));
    expect(t.live.editTarget()).toBeUndefined();
    const at = atom(t, 0);
    t.live.hoverAt(pointer(at.x, at.y));
    expect(t.live.editTarget()).toEqual({ kind: "atom", atomId: "a" });
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    expect(t.live.editTarget()).toEqual({ kind: "held" });
    t.live.editCommand(element("N"));
    t.live.move(pointer(at.x - 30, at.y));
    expect(t.live.editTarget()).toEqual({ kind: "held" });
    t.live.editCommand(element("N"));
    expect(t.live.escape()).toBe(true);
    t.live.release(1);
    await idle(t, 5);
    expect(stub.planCalls).toHaveLength(0);
    expect(steps(t)).toEqual([]);
    // Another tool: nothing of the model takes keys.
    t.live.hoverAt(pointer(at.x, at.y));
    t.live.setEditor(undefined);
    expect(t.live.editTarget()).toBeUndefined();
    // And the tool taken up again under a resting pointer: its atom is the key's at once.
    t.live.setEditor(t.editor);
    t.time.frame();
    expect(t.live.editTarget()).toEqual({ kind: "atom", atomId: "a" });
  }, 60_000);

  it("puts the oxygen on the new carbon that is shown though not stored yet, and keeps it there once it is", async () => {
    const t = await setup();
    const gate = gateLanding();
    click(t, 2);
    await until(t, () => gate.shown);
    t.time.frame();
    key(t, 3, element("O"));
    await idle(t, 5);
    expect(steps(t)).toEqual([]);
    expect(stub.planCalls).toHaveLength(0);
    gate.open();
    await until(t, () => adds(t) === 1);
    const carbon = t.w.molecule().atoms[3]!.id;
    t.w.sync();
    await until(t, () => steps(t).length === 2);
    t.w.sync();
    expect(stub.changeCalls[0]!.atomId).toBe(carbon);
    expect(steps(t)).toEqual([ADD, CHANGE]);
    expect(elements(t)).toBe("CCCO");
    expect(t.statuses.at(-1)).toBe("C4 is oxygen now");
  }, 60_000);

  it("takes keys in the order pressed, each asked about the atom as it is at its turn", async () => {
    const t = await setup();
    let open!: () => void;
    const opened = new Promise<void>(resolve => { open = resolve; });
    stub.changeElement = async input => { await opened; return stub.change(input); };
    key(t, 0, element("N"));
    // Asked now, "carbon" would be what the atom is already.
    t.live.editCommand(element("C"));
    t.live.editCommand(element("C"));
    await idle(t, 5);
    expect(stub.planCalls).toHaveLength(1);
    open();
    await stored(t, 1);
    await stored(t, 2);
    await idle(t);
    expect(stub.planCalls.map(call => [call.element, call.was])).toEqual([["N", "C"], ["C", "N"], ["C", "C"]]);
    expect(steps(t)).toEqual([CHANGE, CHANGE]);
    expect(elements(t)).toBe("CCC");
    expect(t.statuses.at(-1)).toBe("C1 is carbon already");
  }, 60_000);

  it.each(["Esc", "Undo", "another tool"] as const)("drops a key that waits at %s", async ending => {
    const t = await setup({ others: [chain(2, 300, "n")] });
    const gate = gateHydrogens(t);
    click(t, 0);
    await settle();
    key(t, 2, element("N"));
    if (ending === "Esc") {
      expect(t.live.escape()).toBe(true);
    } else if (ending === "another tool") {
      t.live.setEditor(undefined);
    } else {
      t.w.write(replaced(t.w.doc, chain(2, 320, "n")), "Elsewhere");
      t.w.undo();
      t.w.doc = { ...t.w.doc };
      t.w.sync();
    }
    gate.open();
    await idle(t);
    expect(stub.planCalls).toHaveLength(0);
    expect(t.w.molecule().atoms.map(each => each.element).join("")).toBe("CCC");
  }, 60_000);

  it("goes on with what waits behind a refused key, and drops keys on a carbon that never came to be", async () => {
    const t = await setup();
    const gate = gateLanding();
    const refused = stub.growCarbon!;
    stub.growCarbon = async (input, actual) => {
      await refused(input, actual);
      return { status: "refused", reason: "refused for this test" };
    };
    click(t, 2);
    await until(t, () => gate.shown);
    t.time.frame();
    key(t, 3, element("O"));
    key(t, 0, element("N"));
    gate.open();
    await stored(t, 1);
    await idle(t);
    expect(stub.changeCalls.map(call => call.atomId)).toEqual(["a"]);
    expect(steps(t)).toEqual([CHANGE]);
    expect(elements(t)).toBe("NCC");
  }, 60_000);

  it("keeps the atom a key took as the target, lit, though the model moved it away; a move of the pointer ends that", async () => {
    const t = await setup();
    stub.changeElement = async input => stub.change({ ...input, onStart: undefined }, { moved: [2], by: [0, 2, 0] });
    const at = atom(t, 2);
    key(t, 2, element("N"));
    await stored(t, 1);
    const now = atom(t, 2);
    expect(Math.hypot(now.x - at.x, now.y - at.y)).toBeGreaterThan(20);
    expect(t.live.editTarget()).toEqual({ kind: "atom", atomId: "c" });
    expect(lit(t)).toHaveLength(1);
    expect(lit(t)![0]!.x).toBeCloseTo(now.x, 3);
    expect(t.live.hitTest(pointer(at.x, at.y))).toBe("atom");
    stub.changeElement = undefined;
    // A pointer that only trembles keeps it.
    t.live.hoverAt(pointer(at.x + 3, at.y));
    t.live.editCommand(element("O"));
    await stored(t, 2);
    expect(stub.changeCalls.map(call => call.atomId)).toEqual(["c", "c"]);
    // A click there means it too.
    clickAt(t, { x: at.x + 3, y: at.y });
    await until(t, () => adds(t) === 1);
    expect(stub.growCalls[0]!.atomId).toBe("c");
    t.w.sync();
    await idle(t, 5);
    t.live.hoverAt(pointer(at.x + 30, at.y));
    t.live.hoverAt(pointer(at.x, at.y));
    expect(t.live.editTarget()).toBeUndefined();
  }, 60_000);

  it("follows a key's hydrogen through the element change ahead of it: gone, it goes; on the atom, it stays", async () => {
    const t = await setup();
    t.live.setSetting("hydrogens", "all");
    t.w.sync();
    await idle(t, 5);
    let open!: () => void;
    const opened = new Promise<void>(resolve => { open = resolve; });
    stub.changeElement = async input => { await opened; return stub.change(input); };
    const hydrogens = t.drawing.last()!.atoms.flatMap(drawnAtom => {
      const hit = t.host.hit(pointer(drawnAtom.x, drawnAtom.y));
      return hit?.atomId === "a" && hit.hydrogen !== undefined ? [{ x: drawnAtom.x, y: drawnAtom.y, nth: hit.hydrogen }] : [];
    });
    const last = hydrogens.find(each => each.nth === 2)!;
    key(t, 0, element("O"));
    // The last of the three hydrogens goes with the change to oxygen.
    t.live.hoverAt(pointer(atom(t, 2).x, atom(t, 2).y));
    t.live.hoverAt(pointer(last.x, last.y));
    t.live.editCommand(element("N"));
    // And one on the atom itself, toward that hydrogen: the atom is what it named.
    const a = t.drawing.last()!.atoms.find(each => each.id === "0")!;
    const far = Math.hypot(last.x - a.x, last.y - a.y);
    const toward = pointer(a.x + 0.8 * a.radius * (last.x - a.x) / far, a.y + 0.8 * a.radius * (last.y - a.y) / far);
    t.live.hoverAt(pointer(atom(t, 2).x, atom(t, 2).y));
    t.live.hoverAt(toward);
    expect(t.host.hit(toward)).toMatchObject({ atomId: "a" });
    expect(t.host.hit(toward)!.hydrogen).toBeUndefined();
    t.live.editCommand(element("S"));
    open();
    await stored(t, 2);
    await stored(t, 3);
    await idle(t);
    expect(stub.planCalls.map(call => call.element)).toEqual(["O", "S"]);
    // Showing the hydrogens was a step of its own.
    expect(steps(t)).toEqual(["Change 3D hydrogens", CHANGE, CHANGE]);
    expect(elements(t)).toBe("SCC");
  }, 60_000);
});

describe("a settle that goes on after a click", () => {
  const ORDER = "Change bond order in 3D";
  /** Zn with four waters, one of them ethanol: the bond between its carbons, C6-C7, is free of the zinc. */
  const complex = (): MoleculeObject => {
    const at = [[200, 100], [230, 100], [170, 100], [200, 130], [200, 70], [256, 85], [282, 100]] as const;
    return {
      ...chain(1), x: 170, y: 70, width: 112, height: 60,
      atoms: at.map(([x, y], i) => ({ id: "zabcdef"[i]!, element: ["Zn", "O", "O", "O", "O", "C", "C"][i]!, x, y, formalCharge: i ? 0 : 2 })),
      bonds: [
        ...["a", "b", "c", "d"].map(id => ({ id: `${id}z`, fromAtomId: id, toAtomId: "z", order: "single" as const, display: { bondStyle: "dashed" as const } })),
        { id: "ae", fromAtomId: "a", toAtomId: "e", order: "single" }, { id: "ef", fromAtomId: "e", toAtomId: "f", order: "single" }
      ]
    };
  };
  /** The click on the bond between drawn atoms `a` and `b`, and what the editor told the live model to land. */
  async function clicked(molecule: MoleculeObject, a: number, b: number, options: Setup = {}) {
    const t = await setup({ molecule, ...options });
    const lands: NonNullable<Parameters<LiveModel3dEditHost["land"]>[0]>[] = [];
    const land = t.host.land.bind(t.host);
    t.host.land = landing => { if (landing) lands.push(landing); land(landing); };
    let given: Float64Array | undefined;
    stub.setBondOrder = async input => { given = input.shape.drawn; return stub.raise(input, { settleOn: true }); };
    const [p, q] = [atom(t, a), atom(t, b)];
    const spot = [0.5, 0.45, 0.55, 0.4, 0.6].map(k => ({ x: p.x + k * (q.x - p.x), y: p.y + k * (q.y - p.y) }))
      .find(each => t.host.hit(pointer(each.x, each.y))?.bondId !== undefined)!;
    clickAt(t, spot);
    await until(t, () => t.w.labels.filter(label => label === ORDER).length === 1);
    return { t, landing: lands.at(-1)!, given: given! };
  }

  it("is held to the zinc the edit kept, on a zinc complex", async () => {
    const { landing, given } = await clicked(complex(), 5, 6, { firstShape: asked => coneFirstShape({ molecule: withoutZincDativeBonds(asked.molecule) }) });
    expect(landing.settleOn).toBe(true);
    expect(landing.zinc).toBeDefined();
    expect(landing.zinc!(given.slice(0, 21))).toBeUndefined();
    // A water that left the zinc in the settle's frame.
    const away = given.slice(0, 21);
    away[3] += 4;
    expect(landing.zinc!(away)).toBe(ZINC_CHANGED);
  }, 60_000);

  it("asks nothing of one without zinc", async () => {
    const { landing } = await clicked(chain(3), 0, 1);
    expect(landing).toMatchObject({ settleOn: true });
    expect(landing.zinc).toBeUndefined();
  }, 60_000);
});

describe("the Select arrow's keys on the model", () => {
  const element = (symbol: string) => atomElementCommandId(symbol as "N");
  const orderKey = (order: BondOrderValue) => `bond.setHoveredBondOrder.${order}`;
  const steps = (t: T) => t.w.labels.slice(1);
  const onAtom = (t: T, index: number) => {
    const at = atom(t, index);
    t.live.hoverAt(pointer(at.x, at.y));
  };
  function onBondOf(t: T, a = 0, b = 1) {
    const [p, q] = [atom(t, a), atom(t, b)];
    const at = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    t.live.hoverAt(pointer(at.x, at.y));
    return at;
  }
  async function stored(t: T, count: number) {
    await until(t, () => steps(t).length >= count);
    t.w.sync();
    await idle(t, 5);
  }

  it("makes the lit atom the element and the lit bond the order, as the Bond tool does, with the same words and one step each", async () => {
    const keys = await setup({ tool: "keys" });
    onAtom(keys, 2);
    expect(keys.live.editTarget()).toEqual({ kind: "atom", atomId: "c" });
    keys.live.editCommand(element("N"));
    await stored(keys, 1);
    const bond = await setup({ tool: "bond" });
    onAtom(bond, 2);
    bond.live.editCommand(element("N"));
    await stored(bond, 1);
    expect(keys.statuses.at(-1)).toBe("C3 is nitrogen now");
    expect(keys.statuses.at(-1)).toBe(bond.statuses.at(-1));
    expect(steps(keys)).toEqual(["Change element"]);
    expect(keys.w.molecule().atoms.map(each => each.element).join("")).toBe("CCN");
    onBondOf(keys);
    expect(keys.live.editTarget()?.kind).toBe("bond");
    keys.live.editCommand(orderKey("double"));
    await stored(keys, 2);
    expect(steps(keys)).toEqual(["Change element", "Change bond order in 3D"]);
    expect(keys.w.molecule().bonds[0]!.order).toBe("double");
  }, 60_000);

  it("lights quietly: no growth arrow, no sentence that promises a click, and a key on nothing lit is not the model's", async () => {
    const t = await setup({ tool: "keys" });
    onAtom(t, 1);
    t.time.frame();
    expect(t.drawing.last()!.edit?.arrow).toBeUndefined();
    // The atom is lit by the model's own light.
    expect(t.drawing.last()!.lit).toBeDefined();
    onBondOf(t);
    t.time.frame();
    await settle();
    expect(t.drawing.last()!.edit?.bond).toMatchObject({ lit: true });
    expect(t.statuses.filter(status => status.includes("Click"))).toEqual([]);
    t.live.hoverAt(pointer(5, 5));
    expect(t.live.editTarget()).toBeUndefined();
    // The Bond tool, by contrast, shows its arrow and promises the click.
    const bond = await setup({ tool: "bond" });
    onAtom(bond, 1);
    bond.time.frame();
    expect(bond.drawing.last()!.edit?.arrow).toBeDefined();
    onBondOf(bond);
    bond.time.frame();
    await settle();
    expect(bond.statuses.some(status => status.startsWith("Click for"))).toBe(true);
  }, 60_000);

  it("leaves presses, drags and the cursor to the model: a click on an atom or a bond stores nothing", async () => {
    const t = await setup({ tool: "keys" });
    const before = t.w.doc;
    const at = atom(t, 0);
    t.live.hoverAt(pointer(at.x, at.y));
    // The model's own press: a pull on the atom, and a turn on a bond, as with no editor.
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    t.live.release(1, false, pointer(at.x, at.y));
    const middle = onBondOf(t);
    // Where the model has no editor: the same part and cursor, and the same press.
    const bare = await setup({ tool: "keys" });
    bare.live.setEditor(undefined);
    for (const place of [middle, { x: 5, y: 5 }, atom(t, 2)]) {
      expect([t.live.hitTest(pointer(place.x, place.y)), t.live.cursorAt(pointer(place.x, place.y))])
        .toEqual([bare.live.hitTest(pointer(place.x, place.y)), bare.live.cursorAt(pointer(place.x, place.y))]);
    }
    expect(t.live.press(pointer(middle.x, middle.y))).toBe("held");
    t.live.release(1, false, pointer(middle.x, middle.y));
    await idle(t, 10);
    expect(t.w.doc).toBe(before);
    expect([stub.growCalls, stub.orderCalls, stub.changeCalls, stub.moveCalls, stub.closeCalls].map(calls => calls.length)).toEqual([0, 0, 0, 0, 0]);
  }, 60_000);

  it("says why a model that can't be edited can't, in the Bond tool's words", async () => {
    const turned = { ...chain(3), rotation: 30 };
    const words = async (tool: EditToolKind) => {
      const t = await setup({ molecule: turned, tool });
      onAtom(t, 1);
      t.live.editCommand(element("N"));
      await idle(t, 5);
      return t.statuses.at(-1);
    };
    const bond = await words("bond");
    expect(bond).toContain("turned drawing");
    expect(await words("keys")).toBe(bond);
  }, 60_000);

  it("does nothing while the model's own gesture holds the pointer", async () => {
    const t = await setup({ tool: "keys" });
    const at = atom(t, 1);
    t.live.hoverAt(pointer(at.x, at.y));
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    // Held: no key reaches an atom, and none goes on to the page.
    expect(t.live.editTarget()).toEqual({ kind: "held" });
    t.live.release(1, false, pointer(at.x, at.y));
    expect(t.live.editTarget()).toEqual({ kind: "atom", atomId: "b" });
  }, 60_000);
});

/** `chain(count)` with some atoms another element (and charge), and some bonds dative arrows (`dashed`), as the Dative tool draws them. */
function complex(count: number, atoms: Record<string, { element: string; formalCharge?: number }>, dashed: string[] = []): MoleculeObject {
  const base = chain(count);
  return {
    ...base,
    atoms: base.atoms.map(each => atoms[each.id] ? { ...each, ...atoms[each.id] } : each),
    // A dative bond as the Dative tool draws it: an arrow from the donor to the metal.
    bonds: base.bonds.map(bond => dashed.includes(bond.id) ? { ...bond, display: { bondStyle: "dashed" as const, dativeArrow: true } } : bond)
  };
}

describe("the label box of the Atom Label and Text tools", () => {
  const LABEL = "Edit Atom Label";
  const steps = (t: T) => t.w.labels.slice(1);
  const elements = (t: T) => t.w.molecule().atoms.map(each => each.element).join("");
  /** A click on atom `index`, and the box that opens on it, at its turn. */
  async function open(t: T, index: number) {
    click(t, index);
    await until(t, () => t.live.labelBox() !== undefined);
    return t.live.labelBox()!;
  }
  /** The box takes `text` as the page's input would, and ends as Enter does. */
  async function enter(t: T, text: string, stored?: number) {
    t.live.labelDraft(text);
    t.live.finishLabelBox(true);
    if (stored !== undefined) await until(t, () => steps(t).length >= stored);
    await idle(t, 10);
    t.w.sync();
  }
  for (const tool of ["label"] as const) {
    it("lights atoms only: no bond, no growth arrow and no sentence about a click", async () => {
      const t = await setup({ tool });
      const at = atom(t, 1);
      t.live.hoverAt(pointer(at.x, at.y));
      t.time.frame();
      expect(t.drawing.last()!.lit).toBeDefined();
      expect(t.drawing.last()!.edit?.arrow).toBeUndefined();
      const [p, q] = [atom(t, 0), atom(t, 1)];
      t.live.hoverAt(pointer((p.x + q.x) / 2, (p.y + q.y) / 2));
      t.time.frame();
      await settle();
      expect(t.drawing.last()!.edit?.bond).toBeUndefined();
      expect(t.statuses.filter(status => status.includes("Click"))).toEqual([]);
      expect(t.live.labelBox()).toBeUndefined();
    }, 60_000);
  }

  it("opens on a click with the atom's name and charge selected, or empty on a plain carbon, and writes nothing while typing", async () => {
    const plain = await setup({ tool: "label" });
    const box = await open(plain, 1);
    expect(box).toMatchObject({ atomId: "b", text: "" });
    expect(box.at.x).toBeCloseTo(atom(plain, 1).x, 1);
    expect(box.at.y).toBeCloseTo(atom(plain, 1).y, 1);
    const before = plain.w.doc;
    plain.live.labelDraft("N");
    plain.live.labelDraft("NH");
    await idle(plain, 10);
    expect(plain.w.doc).toBe(before);
    expect(plain.live.labelBox()?.text).toBe("");
    expect(stub.changeCalls).toHaveLength(0);
    const zinc = await setup({ tool: "label", molecule: complex(3, { c: { element: "Zn", formalCharge: 2 } }) });
    expect((await open(zinc, 2)).text).toBe("Zn2+");
    const nitrogen = await setup({ tool: "label", molecule: complex(3, { c: { element: "N" } }) });
    expect((await open(nitrogen, 2)).text).toBe("N");
    // The Text tool is the same.
    const text = await setup({ tool: "label" });
    expect((await open(text, 0)).atomId).toBe("a");
  }, 60_000);

  it("takes the name at Enter as one Undo step the flat drawing names, and Undo and Redo bring it and take it back", async () => {
    const t = await setup({ tool: "label" });
    const before = t.w.doc;
    await open(t, 2);
    await enter(t, "N", 1);
    expect(steps(t)).toEqual([LABEL]);
    expect(elements(t)).toBe("CCN");
    expect(stub.changeCalls[0]!.element).toEqual({ element: "N", typed: true });
    expect(t.statuses.at(-1)).toBe("C3 is nitrogen now");
    expect(t.live.labelBox()).toBeUndefined();
    t.w.undo();
    t.w.sync();
    expect(t.w.doc).toBe(before);
  }, 60_000);

  it("reads Zn2+ as zinc with a charge of two, and O- with minus one, through the plan and the change", async () => {
    const t = await setup({ tool: "label" });
    await open(t, 2);
    await enter(t, "Zn2+", 1);
    expect(stub.planCalls.at(-1)).toMatchObject({ atomId: "c", element: "Zn" });
    expect(stub.changeCalls[0]!.element).toEqual({ element: "Zn", typed: true, charge: 2 });
    expect(t.w.molecule().atoms[2]).toMatchObject({ element: "Zn", formalCharge: 2 });
    expect(t.statuses.at(-1)).toBe("C3 is zinc (2+) now");
    const o = await setup({ tool: "label" });
    await open(o, 0);
    await enter(o, "O-", 1);
    expect(o.w.molecule().atoms[0]).toMatchObject({ element: "O", formalCharge: -1 });
    expect(stub.changeCalls[0]!.element).toEqual({ element: "O", typed: true, charge: -1 });
  }, 60_000);

  it("changes nothing for Escape, an untouched box, a blank name, or the name the atom has already; no Undo step", async () => {
    const t = await setup({ tool: "label", molecule: complex(3, { c: { element: "Zn", formalCharge: 2 } }) });
    const before = t.w.doc;
    await open(t, 2);
    t.live.labelDraft("N");
    t.live.finishLabelBox(false);
    expect(t.live.labelBox()).toBeUndefined();
    await open(t, 2);
    t.live.finishLabelBox(true);
    await open(t, 2);
    await enter(t, "   ");
    await open(t, 2);
    await enter(t, "Zn2+");
    expect(t.statuses.at(-1)).toContain("zinc");
    expect(t.w.doc).toBe(before);
    expect(stub.changeCalls).toHaveLength(0);
    expect(stub.growCalls).toHaveLength(0);
    // Another charge on the same element is a change.
    await open(t, 2);
    await enter(t, "Zn", 1);
    expect(steps(t)).toEqual([LABEL]);
    expect(t.w.molecule().atoms[2]).toMatchObject({ element: "Zn", formalCharge: 0 });
  }, 60_000);

  it("takes the first name at a click on another atom and opens the next box there", async () => {
    const t = await setup({ tool: "label" });
    await open(t, 2);
    t.live.labelDraft("N");
    click(t, 0);
    // The page draws what the first name stored, and the click behind it goes on.
    await until(t, () => steps(t).length === 1);
    t.w.sync();
    await until(t, () => t.live.labelBox()?.atomId === "a");
    expect(elements(t)).toBe("CCN");
    expect(t.live.labelBox()?.text).toBe("");
    t.live.finishLabelBox(false);
    expect(steps(t)).toEqual([LABEL]);
  }, 60_000);

  it("closes with no change at an Undo, another change of the document, a model turned off, and a deleted object", async () => {
    const t = await setup({ tool: "label" });
    await open(t, 1);
    t.live.labelDraft("N");
    const moved = { ...t.w.molecule(), x: t.w.molecule().x + 1 };
    t.w.write(replaced(t.w.doc, moved), "Elsewhere");
    t.w.sync();
    expect(t.live.labelBox()).toBeUndefined();
    t.live.finishLabelBox(true);
    await idle(t, 10);
    expect(steps(t)).toEqual(["Elsewhere"]);
    expect(stub.changeCalls).toHaveLength(0);
    // Undo
    await open(t, 1);
    t.w.undo();
    t.w.sync();
    expect(t.live.labelBox()).toBeUndefined();
    // The editor taken away
    await open(t, 1);
    t.live.setEditor(undefined);
    expect(t.live.labelBox()).toBeUndefined();
    // The object deleted
    const gone = await setup({ tool: "label" });
    await open(gone, 1);
    gone.w.write({ ...gone.w.doc, pages: gone.w.doc.pages.map(page => ({ ...page, objects: [] })) }, "Delete");
    gone.w.sync();
    expect(gone.live.labelBox()).toBeUndefined();
  }, 60_000);

  it("types over another element: Zn over an oxygen, N over a zinc (its charge goes with a typed name), Zn2+ over a plain zinc", async () => {
    const t = await setup({ tool: "label", molecule: complex(3, { a: { element: "O" }, c: { element: "Zn", formalCharge: 2 } }) });
    await open(t, 0);
    await enter(t, "Zn", 1);
    expect(t.w.molecule().atoms[0]).toMatchObject({ element: "Zn", formalCharge: 0 });
    expect(t.statuses.at(-1)).toBe("O1 is zinc now");
    await open(t, 2);
    await enter(t, "N", 2);
    expect(t.w.molecule().atoms[2]).toMatchObject({ element: "N", formalCharge: 0 });
    await open(t, 0);
    await enter(t, "Zn2+", 3);
    expect(t.w.molecule().atoms[0]).toMatchObject({ element: "Zn", formalCharge: 2 });
    expect(steps(t)).toEqual([LABEL, LABEL, LABEL]);
  }, 60_000);

  it("keeps the keys for the box while it is open, and takes them again after", async () => {
    const t = await setup({ tool: "label" });
    const at = atom(t, 2);
    t.live.hoverAt(pointer(at.x, at.y));
    expect(t.live.editTarget()).toEqual({ kind: "atom", atomId: "c" });
    await open(t, 2);
    expect(t.live.editTarget()).toBeUndefined();
    t.live.editCommand(atomElementCommandId("O" as "N"));
    await idle(t, 10);
    expect(steps(t)).toEqual([]);
    expect(stub.changeCalls).toHaveLength(0);
    t.live.finishLabelBox(false);
    t.live.hoverAt(pointer(at.x + 1, at.y));
    t.live.editCommand(atomElementCommandId("O" as "N"));
    await until(t, () => steps(t).length === 1);
    expect(elements(t)).toBe("CCO");
  }, 60_000);

  it("refuses another metal in the sentence the reader gives, and leaves the drawing, the model and Undo as they were", async () => {
    const t = await setup({ tool: "label" });
    const before = t.w.doc;
    await open(t, 2);
    await enter(t, "Fe");
    expect(t.statuses.at(-1)).toBe("The 3D model can hold zinc, but not iron yet.");
    await open(t, 2);
    await enter(t, "Cu2+");
    expect(t.statuses.at(-1)).toBe("The 3D model can hold zinc, but not copper yet.");
    expect(t.w.doc).toBe(before);
    expect(steps(t)).toEqual([]);
    expect(stub.planCalls).toHaveLength(0);
    expect(stub.changeCalls).toHaveLength(0);
    expect(t.live.labelBox()).toBeUndefined();
  }, 60_000);

  it("opens a box with no text on an added hydrogen, and the name typed there becomes a new atom in its place", async () => {
    const t = await setup({ tool: "label" });
    t.live.setSetting("hydrogens", "all");
    t.w.sync();
    await idle(t, 5);
    const shown = t.drawing.last()!.atoms.flatMap(drawnAtom => {
      const hit = t.host.hit(pointer(drawnAtom.x, drawnAtom.y));
      return hit?.atomId === "c" && hit.hydrogen !== undefined ? [{ x: drawnAtom.x, y: drawnAtom.y }] : [];
    })[0]!;
    clickAt(t, shown);
    await until(t, () => t.live.labelBox() !== undefined);
    expect(t.live.labelBox()).toMatchObject({ atomId: "c", text: "" });
    await enter(t, "N", 2);
    expect(steps(t).at(-1)).toBe("Add an atom");
    expect(stub.growCalls[0]).toMatchObject({ atomId: "c", element: "N" });
    expect(elements(t)).toBe("CCCN");
  }, 60_000);

  it("does nothing for a press on an atom that becomes a drag, and the model turns on a drag in empty space", async () => {
    const t = await setup({ tool: "label" });
    const before = t.w.doc;
    const at = atom(t, 1);
    t.live.hoverAt(pointer(at.x, at.y));
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    t.live.move(pointer(at.x + 40, at.y + 30));
    t.time.frame();
    t.live.release(1, false, pointer(at.x + 40, at.y + 30));
    await idle(t, 10);
    expect(t.live.labelBox()).toBeUndefined();
    expect(t.w.doc).toBe(before);
    expect([stub.moveCalls, stub.growCalls, stub.closeCalls, stub.changeCalls].map(calls => calls.length)).toEqual([0, 0, 0, 0]);
    // A click on empty space does nothing too.
    const [first, last] = [atom(t, 0), atom(t, 2)];
    clickAt(t, { x: (first.x + last.x) / 2, y: (first.y + last.y) / 2 + 8 });
    await idle(t, 5);
    expect(t.live.labelBox()).toBeUndefined();
    expect(t.w.doc).toBe(before);
  }, 60_000);
});

describe("the Dative Bond tool on the model", () => {
  const steps = (t: T) => t.w.labels.slice(1);
  const DATIVE = "Add dative bond in 3D";
  const hoverAtom = (t: T, index: number) => {
    const at = atom(t, index);
    t.live.hoverAt(pointer(at.x, at.y));
    t.time.frame();
  };
  const bondMiddle = (t: T, a: number, b: number) => {
    const [p, q] = [atom(t, a), atom(t, b)];
    const at = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    t.live.hoverAt(pointer(at.x, at.y));
    t.time.frame();
    return at;
  };

  it("lights an atom that can give with a dashed arrow, and says why on one that can't, with no arrow", async () => {
    const t = await setup({ tool: "dative", molecule: complex(3, { c: { element: "N" } }) });
    hoverAtom(t, 2);
    expect(t.drawing.last()!.edit?.arrow).toMatchObject({ dashed: true });
    expect(stub.dativeCalls).toEqual([]);
    hoverAtom(t, 1);
    expect(t.drawing.last()!.edit?.arrow).toBeUndefined();
    await settle();
    expect(t.statuses.at(-1)).toBe("Can't put a zinc on C2: carbon has no lone pair to give.");
    // The Bond tool's arrow is solid.
    const bond = await setup({ tool: "bond" });
    hoverAtom(bond, 1);
    expect(bond.drawing.last()!.edit?.arrow?.dashed).toBeUndefined();
  }, 60_000);

  it("adds a zinc on the donor with a dative bond in one Undo step, in the place the donor has, and says so", async () => {
    const t = await setup({ tool: "dative", molecule: complex(3, { c: { element: "N" } }) });
    const before = t.w.doc;
    stub.growCarbon = input => grownZinc(input);
    click(t, 2);
    await until(t, () => steps(t).length === 1);
    t.w.sync();
    expect(steps(t)).toEqual([DATIVE]);
    expect(stub.growCalls[0]).toMatchObject({ atomId: "c", element: "Zn", charge: 2, dative: true });
    expect(stub.growCalls[0]!.place).toBeUndefined();
    const molecule = t.w.molecule();
    expect(molecule.atoms.at(-1)).toMatchObject({ element: "Zn", formalCharge: 2 });
    expect(molecule.bonds.at(-1)!.display?.bondStyle).toBe("dashed");
    expect(stub.declaredSeen.at(-1)).toMatchObject({ addedElement: "Zn", addedCharge: 2 });
    expect(t.statuses.at(-1)).toBe("Zinc added to N3 with a dative bond.");
    t.w.undo();
    t.w.sync();
    expect(t.w.doc).toBe(before);
  }, 60_000);

  it("refuses a carbon before anything starts, in the sentence of the rule, and stores nothing", async () => {
    const t = await setup({ tool: "dative" });
    const before = t.w.doc;
    click(t, 1);
    await idle(t, 10);
    expect(t.statuses.at(-1)).toBe("Can't put a zinc on C2: carbon has no lone pair to give.");
    expect(stub.growCalls).toHaveLength(0);
    expect(t.w.doc).toBe(before);
  }, 60_000);

  it("says on a bond what a click does, and a click makes it dative: one step, the donor named", async () => {
    const t = await setup({ tool: "dative", molecule: complex(3, { b: { element: "N" }, c: { element: "Zn", formalCharge: 2 } }) });
    bondMiddle(t, 1, 2);
    await settle();
    expect(t.statuses.at(-1)).toBe("Click to make this a dative bond.");
    expect(t.drawing.last()!.edit?.bond).toMatchObject({ lit: true });
    const at = bondMiddle(t, 1, 2);
    clickAt(t, at);
    await until(t, () => steps(t).length === 1);
    t.w.sync();
    expect(steps(t)).toEqual(["Make bond dative in 3D"]);
    expect(stub.orderCalls[0]).toMatchObject({ bondId: "bc", order: "dative" });
    expect(t.w.molecule().bonds[1]!.display?.bondStyle).toBe("dashed");
    expect(t.statuses.at(-1)).toBe("N2 holds the zinc with a dative bond now.");
  }, 60_000);

  it("says a dative bond is one already, a bond with no metal can't be, and stores nothing for either", async () => {
    // The cones know no coordination bond.
    const dashed = await setup({ tool: "dative", molecule: complex(3, { b: { element: "N" }, c: { element: "Zn", formalCharge: 2 } }, ["bc"]),
      firstShape: asked => coneFirstShape({ molecule: withoutZincDativeBonds(asked.molecule) }) });
    const at = bondMiddle(dashed, 1, 2);
    clickAt(dashed, at);
    await idle(dashed, 10);
    expect(dashed.statuses.at(-1)).toContain("dative bond already");
    expect(steps(dashed)).toEqual([]);
    const carbon = await setup({ tool: "dative" });
    const middle = bondMiddle(carbon, 0, 1);
    clickAt(carbon, middle);
    await idle(carbon, 10);
    expect(carbon.statuses.at(-1)).toContain("neither atom of this one is");
    expect(steps(carbon)).toEqual([]);
    expect(stub.orderCalls).toHaveLength(0);
  }, 60_000);

  describe("drops", () => {
    /** Brings atom `from` to 10 px from atom `to`, snapped, and lets go there. */
    async function drop(t: T, from: number, to: number) {
      const [held, target] = [atom(t, from), atom(t, to)];
      expect(t.live.press(pointer(held.x, held.y))).toBe("held");
      t.live.move(pointer(target.x, target.y + 40));
      t.time.frame();
      const at = { x: target.x, y: target.y + 10 };
      t.live.move(pointer(at.x, at.y));
      t.time.frame();
      t.time.frame(200);
      t.live.release(1, false, pointer(at.x, at.y));
    }
    const two = () => complex(5, { a: { element: "N" }, d: { element: "Zn", formalCharge: 2 } });

    it("makes the dative bond when a donor is dropped on the zinc, or the zinc on the donor, hydrogens of the donor kept", async () => {
      for (const [from, to] of [[0, 3], [3, 0]] as const) {
        const t = await setup({ tool: "dative", molecule: two() });
        stub.closeRing = async input => {
          const done = await standInClose(input);
          // No hydrogen goes: the shape comes back whole.
          return { ...done, shape: input.shape };
        };
        stub.partner = () => undefined;
        await drop(t, from, to);
        await until(t, () => steps(t).length === 1);
        expect(steps(t)).toEqual([DATIVE]);
        expect(stub.closeCalls[0]).toMatchObject({ dative: true, hydrogens: [] });
        // The donor first, whichever way it was dragged.
        expect(stub.declaredSeen.at(-1)).toMatchObject({ addedDative: true, addedBonds: [["a", "d"]] });
        expect(stub.partnerCalls.every(call => call.dative === true)).toBe(true);
        expect(t.statuses.at(-1)).toBe("N1 holds the zinc with a dative bond now.");
        expect(t.w.molecule().bonds).toHaveLength(5);
      }
    }, 60_000);

    it("offers only the partners it can take: a refusal of the rule is said and nothing snaps", async () => {
      const t = await setup({ tool: "dative", molecule: two() });
      stub.partner = (_from, _to, dative) => dative ? "C1 has no lone pair to give" : undefined;
      const [held, target] = [atom(t, 0), atom(t, 3)];
      expect(t.live.press(pointer(held.x, held.y))).toBe("held");
      t.live.move(pointer(target.x, target.y + 10));
      t.time.frame();
      t.time.frame(200);
      expect(t.drawing.last()!.edit?.bond).toBeUndefined();
      t.live.release(1, false, pointer(target.x, target.y + 10));
      await idle(t, 10);
      expect(stub.closeCalls).toHaveLength(0);
      expect(stub.partnerCalls.length).toBeGreaterThan(0);
    }, 60_000);

    it("with the Bond tool makes an ordinary bond, and an atom with no hydrogen and no lone pair left says so, without naming the other tool", async () => {
      const t = await setup({ tool: "bond", molecule: two() });
      stub.partner = (from, _to, dative) => dative ? undefined : from === "a" ? "N1 has no lone pair left for the zinc" : undefined;
      const [held, target] = [atom(t, 0), atom(t, 3)];
      expect(t.live.press(pointer(held.x, held.y))).toBe("held");
      t.live.move(pointer(target.x, target.y + 10));
      t.time.frame();
      t.time.frame(200);
      expect(t.statuses.at(-1)).toBe("N1 has no lone pair left for the zinc.");
      t.live.release(1, false, pointer(target.x, target.y + 10));
      await idle(t, 10);
      expect(stub.closeCalls).toHaveLength(0);
      expect(stub.partnerCalls.every(call => call.dative === undefined)).toBe(true);
    }, 60_000);

    it("with the Bond tool makes the dative bond where the donor has no hydrogen to give but a lone pair left, and says so; an OH makes the ordinary bond", async () => {
      // An alkoxide O- (no hydrogen, three lone pairs) and an alcohol O (a hydrogen to give), each at the end of a chain, the zinc at its other end.
      for (const [donor, dative] of [[{ element: "O", formalCharge: -1 }, true], [{ element: "O" }, false]] as const) {
        for (const [from, to] of [[0, 3], [3, 0]] as const) {
          const t = await setup({ tool: "bond", molecule: complex(5, { a: donor, d: { element: "Zn", formalCharge: 2 } }) });
          stub.closeRing = standInClose;
          stub.partner = () => undefined;
          await drop(t, from, to);
          await until(t, () => steps(t).length === 1);
          // One function decides the bond, the words and the Undo step's name.
          expect(steps(t)).toEqual([dative ? DATIVE : "Close ring in 3D"]);
          expect(stub.closeCalls[0]!.dative).toBe(dative ? true : undefined);
          expect(stub.closeCalls[0]!.hydrogens).toHaveLength(dative ? 0 : 1);
          expect(stub.partnerCalls.every(call => call.dative === undefined)).toBe(true);
          expect(t.statuses.at(-1)).toBe(dative ? "O1 holds the zinc with a dative bond now." : `Closed a ring from ${from === 0 ? "O1 to Zn4" : "Zn4 to O1"}.`);
          if (dative) expect(stub.declaredSeen.at(-1)).toMatchObject({ addedDative: true, addedBonds: [["a", "d"]] });
          // No charge changes.
          expect(t.w.molecule().atoms.map(each => each.formalCharge)).toEqual([donor.formalCharge ?? 0, 0, 0, 2, 0]);
        }
      }
    }, 120_000);
  });
});

describe("a key after the model is turned", () => {
  const element = (symbol: string) => atomElementCommandId(symbol as "N");
  /** The Undo steps of edits: the turn is a step of the model's own. */
  const steps = (t: T) => t.w.labels.slice(1).filter(label => label !== "Turn 3D model");
  /** Where each kind of turn begins on chain(5): the middle of a bond, empty space inside the model's box, an atom with Alt held. */
  function start(t: T, kind: "bond" | "space" | "alt") {
    const [a, b, c] = [atom(t, 0), atom(t, 1), atom(t, 2)];
    if (kind === "bond") return pointer((b.x + c.x) / 2, (b.y + c.y) / 2);
    if (kind === "space") return pointer((a.x + c.x) / 2, (a.y + c.y) / 2 + 8);
    return { ...pointer(c.x, c.y), altKey: true };
  }
  /** The turn: pressed where `kind` says, dragged far, and the pointer still held; the frame drawn. */
  function turning(t: T, kind: "bond" | "space" | "alt") {
    const from = start(t, kind);
    t.live.hoverAt(from);
    expect(t.live.press(from)).toBe("held");
    t.live.move(pointer(from.x + 12, from.y + 10));
    t.live.move(pointer(from.x + 30, from.y + 22));
    t.time.frame();
    return from;
  }
  const KINDS = ["bond", "space", "alt"] as const;

  // With the Select arrow a drag on a bond is the model's own pull of an atom, not a turn.
  const COMBOS = (["bond", "keys"] as const).flatMap(tool => KINDS.map(kind => [tool, kind] as const)).filter(([tool, kind]) => tool === "bond" || kind !== "bond");

  it.each(COMBOS)("acts on what is under the pointer where the turn is let go: %s tool, a turn from a %s", async (tool, kind) => {
    const t = await setup({ molecule: chain(5), tool });
    const from = turning(t, kind);
    // While the model turns, no key goes to a part or on to the page.
    expect(t.live.editTarget()).toEqual({ kind: "held" });
    // Let go on a drawn atom of the turned model: the key is that atom's.
    const there = atom(t, 3);
    // The place the turn began is not that atom: a key through the old place would reach another part.
    expect(Math.hypot(there.x - from.x, there.y - from.y)).toBeGreaterThan(20);
    t.live.release(1, false, pointer(there.x, there.y));
    expect(t.live.editTarget()).toEqual({ kind: "atom", atomId: "d" });
    // The page stores the turn's record and draws it, then the key is taken.
    t.w.sync();
    t.live.editCommand(element("O"));
    await until(t, () => steps(t).length === 1);
    t.w.sync();
    expect(stub.planCalls.map(call => call.atomId)).toEqual(["d"]);
    expect(t.w.molecule().atoms.map(each => each.element).join("")).toBe("CCCOC");
  }, 60_000);

  it.each(COMBOS)("acts on nothing where the turn is let go in empty space: %s tool, a turn from a %s", async (tool, kind) => {
    const t = await setup({ molecule: chain(5), tool });
    // The pointer rested on a part before the turn: that place is old once the model turns.
    turning(t, kind);
    t.live.release(1, false, pointer(400, 300));
    expect(t.live.editTarget()).toBeUndefined();
    t.w.sync();
    t.live.editCommand(element("O"));
    await idle(t, 10);
    expect(stub.planCalls).toHaveLength(0);
    expect(steps(t)).toEqual([]);
    expect(t.statuses.includes(NOT_ON_MODEL)).toBe(false);
  }, 60_000);

  it("takes no place from a turn that was lost, and none before the pointer moves again", async () => {
    const t = await setup({ molecule: chain(5) });
    turning(t, "space");
    // Lost, not let go (a cancel, a lost capture): where the pointer is is not known.
    t.live.release(1, true);
    expect(t.live.editTarget()).toBeUndefined();
    const there = atom(t, 3);
    t.live.hoverAt(pointer(there.x, there.y));
    expect(t.live.editTarget()).toEqual({ kind: "atom", atomId: "d" });
  }, 60_000);

  it("holds every key while a dragged atom eases back, then lets the pointer's atom take them", async () => {
    const t = await setup({ molecule: chain(5) });
    stub.moveAtom = goesBack;
    const a = atom(t, 0);
    expect(t.live.press(pointer(a.x, a.y))).toBe("held");
    t.live.move(pointer(a.x - 40, a.y));
    t.time.frame();
    t.live.release(1, false, pointer(a.x - 40, a.y));
    for (let round = 0; round < 20; round += 1) await settle();
    expect(stub.moveCalls).toHaveLength(1);
    t.time.frame(20);
    // The atom is on its way back: nothing reaches a part, and a command is not taken.
    expect(t.live.editTarget()).toEqual({ kind: "held" });
    t.live.hoverAt(pointer(a.x, a.y));
    expect(t.live.editTarget()).toEqual({ kind: "held" });
    t.live.editCommand(element("O"));
    expect(stub.planCalls).toHaveLength(0);
    t.time.frame(300);
    await idle(t, 5);
    t.live.hoverAt(pointer(a.x, a.y));
    expect(t.live.editTarget()).toEqual({ kind: "atom", atomId: "a" });
  }, 60_000);
});

describe("the words of what was done", () => {
  const element = (symbol: string) => atomElementCommandId(symbol as "N");
  const orderKey = (order: BondOrderValue) => `bond.setHoveredBondOrder.${order}`;
  const steps = (t: T) => t.w.labels.slice(1);
  const hoverAt = async (t: T, spot: { x: number; y: number }) => {
    t.live.hoverAt(pointer(spot.x, spot.y));
    t.time.frame();
    await settle();
  };
  const middle = (t: T, a: number, b: number) => ({ x: (atom(t, a).x + atom(t, b).x) / 2, y: (atom(t, a).y + atom(t, b).y) / 2 });
  /** What the page does after an edit: it draws the new document, and frames follow. */
  async function afterwards(t: T) {
    t.w.sync();
    for (let round = 0; round < 6; round += 1) {
      await settle();
      t.time.frame(50);
    }
  }
  const cones = (asked: { molecule: MoleculeObject }) => coneFirstShape({ molecule: withoutZincDativeBonds(asked.molecule) });

  it("keeps 'holds the zinc' after a dative click on a bond, until the pointer goes to another part and back", async () => {
    const t = await setup({ tool: "dative", molecule: complex(3, { b: { element: "N" }, c: { element: "Zn", formalCharge: 2 } }), firstShape: cones });
    const spot = middle(t, 1, 2);
    await hoverAt(t, spot);
    expect(t.statuses.at(-1)).toBe("Click to make this a dative bond.");
    clickAt(t, spot);
    await until(t, () => steps(t).length === 1);
    expect(t.statuses.at(-1)).toBe("N2 holds the zinc with a dative bond now.");
    await afterwards(t);
    // The pointer rests on the same bond: the editor does not ask again what a second click would do.
    expect(t.statuses.at(-1)).toBe("N2 holds the zinc with a dative bond now.");
    expect(t.statuses.some(status => status.includes("already"))).toBe(false);
    // Within a click's wander: still the same.
    await hoverAt(t, { x: spot.x + 1, y: spot.y });
    expect(t.statuses.at(-1)).toBe("N2 holds the zinc with a dative bond now.");
    // Another part: its words are due, and off it and back, the bond's own.
    await hoverAt(t, atom(t, 0));
    await hoverAt(t, spot);
    expect(t.statuses.at(-1)).toBe("N2-Zn3 is a dative bond already.");
  }, 60_000);

  it("keeps the words of a zinc put on a nitrogen, and says what a second one would do only once the pointer moves", async () => {
    const t = await setup({ tool: "dative", molecule: complex(3, { c: { element: "N" } }), firstShape: cones });
    stub.growCarbon = input => grownZinc(input);
    const spot = atom(t, 2);
    await hoverAt(t, spot);
    clickAt(t, spot);
    await until(t, () => steps(t).length === 1);
    await afterwards(t);
    expect(t.statuses.at(-1)).toBe("Zinc added to N3 with a dative bond.");
    expect(t.statuses.filter(status => status.startsWith("Can't put a zinc"))).toEqual([]);
    // Off the model and back: the next thing is said.
    t.live.hoverAt(undefined);
    await hoverAt(t, spot);
    expect(t.statuses.at(-1)).toMatch(/^Can't put a zinc on N3: /);
  }, 60_000);

  it("says nothing of what a second carbon would do on a zinc a click has just made full, until the pointer moves", async () => {
    // Zn with five waters: a sixth partner is the last it takes.
    const angle = (i: number) => (Math.PI * 2 * i) / 5;
    const places = [[200, 100], ...Array.from({ length: 5 }, (_, i) => [200 + 36 * Math.cos(angle(i)), 100 + 36 * Math.sin(angle(i))])] as const;
    const molecule: MoleculeObject = {
      ...chain(1), x: 164, y: 64, width: 72, height: 72,
      atoms: places.map(([x, y], i) => ({ id: "zabcde"[i]!, element: i ? "O" : "Zn", x: x!, y: y!, formalCharge: i === 0 ? 2 : 0 })),
      bonds: ["a", "b", "c", "d", "e"].map(id => ({ id: `${id}z`, fromAtomId: id, toAtomId: "z", order: "single" as const, display: { bondStyle: "dashed" as const, dativeArrow: true as const } }))
    };
    const t = await setup({ molecule, firstShape: cones });
    // The real drawing and declared change of a carbon, the shape by hand (the fake engine settles no zinc).
    stub.growCarbon = async input => {
      const { molecule: grown, newAtomId } = sketchGrowth(input.molecule, input.atomId, "C");
      const shape = { ...input.shape, drawn: Float64Array.from([...input.shape.drawn, ...add(at(input.shape.drawn, 0), [1, 0, 0], 2.1)]) };
      input.onStart?.({ molecule: grown, shape, newAtomId });
      return { status: "grown", molecule: grown, newAtomId, resting: true, times: {}, settleOn: false, shape, declared: grownDeclared(input.atomId, newAtomId) };
    };
    const spot = atom(t, 0);
    clickAt(t, spot);
    await until(t, () => steps(t).length === 1);
    const said = t.statuses.length;
    await afterwards(t);
    // Six partners now: what a seventh would meet is not said of the click just made.
    expect(t.statuses).toHaveLength(said);
    expect(t.statuses.some(status => status.includes("is the zinc"))).toBe(false);
    // Off the model and back: what a click does now is said, in the rule's own words.
    t.live.hoverAt(undefined);
    await hoverAt(t, spot);
    expect(t.statuses.at(-1)).toMatch(/^Can't add a carbon: /);
    expect(t.statuses.at(-1)).not.toMatch(/this atom is the zinc|holds the zinc/);
  }, 60_000);

  it("says its own sentence for each finished edit: n, then 2 on a bond, with the Select arrow", async () => {
    const t = await setup({ tool: "keys" });
    const [first, second] = [atom(t, 2), middle(t, 0, 1)];
    t.live.hoverAt(pointer(first.x, first.y));
    t.live.editCommand(element("N"));
    await until(t, () => steps(t).length === 1);
    await afterwards(t);
    expect(t.statuses.at(-1)).toBe("C3 is nitrogen now");
    await hoverAt(t, second);
    t.live.editCommand(orderKey("double"));
    await until(t, () => steps(t).length === 2);
    await afterwards(t);
    expect(t.statuses.at(-1)).toBe("C1-C2 is a double bond now");
    // A refusal says its own too.
    stub.setBondOrder = async () => ({ status: "refused", reason: "C1 has a charge" });
    t.live.editCommand(orderKey("triple"));
    await idle(t, 10);
    expect(t.statuses.at(-1)).toBe("Can't make C1-C2 a triple bond: an atom has a charge.");
  }, 60_000);

  it("takes the words off the line when the next edit has none of its own", async () => {
    const t = await setup({ tool: "bond" });
    const spot = atom(t, 2);
    t.live.hoverAt(pointer(spot.x, spot.y));
    t.live.editCommand(element("N"));
    await until(t, () => steps(t).length === 1);
    await afterwards(t);
    expect(t.statuses.at(-1)).toBe("C3 is nitrogen now");
    // A click's carbon: it has nothing to say, and the earlier sentence is not true of it.
    click(t, 0);
    await until(t, () => steps(t).length === 2);
    await afterwards(t);
    expect(t.statuses.at(-1)).toBe("");
  }, 60_000);
});

describe("an ordinary bond to the zinc, with the Bond tool", () => {
  const WORDS = "The bond to the zinc can be ordinary or dative. Use the Dative Bond tool to make it dative.";
  const cones = (asked: { molecule: MoleculeObject }) => coneFirstShape({ molecule: withoutZincDativeBonds(asked.molecule) });

  it("says on the hover and at the click that it can be ordinary or dative, and changes nothing", async () => {
    // N2 holds the zinc C3... by an ordinary bond.
    const t = await setup({ molecule: complex(3, { b: { element: "N" }, c: { element: "Zn", formalCharge: 2 } }), firstShape: cones });
    const spot = { x: (atom(t, 1).x + atom(t, 2).x) / 2, y: (atom(t, 1).y + atom(t, 2).y) / 2 };
    t.live.hoverAt(pointer(spot.x, spot.y));
    t.time.frame();
    await settle();
    expect(t.statuses.at(-1)).toBe(WORDS);
    const before = t.w.doc;
    clickAt(t, spot);
    await idle(t, 10);
    expect(t.statuses.at(-1)).toBe(WORDS);
    expect(t.w.doc).toBe(before);
    expect(stub.orderCalls).toHaveLength(0);
    // An ordinary bond elsewhere is the order's own.
    t.live.hoverAt(pointer(atom(t, 0).x, atom(t, 0).y));
    const other = { x: (atom(t, 0).x + atom(t, 1).x) / 2, y: (atom(t, 0).y + atom(t, 1).y) / 2 };
    t.live.hoverAt(pointer(other.x, other.y));
    t.time.frame();
    await settle();
    expect(t.statuses.at(-1)).toBe("Click for a double bond.");
  }, 60_000);
});

describe("an ordinary bond from the zinc to a carbon, with the Bond tool", () => {
  const WORDS = "The bond from the zinc to carbon stays as it is. Change the carbon to N or O first, then it can be dative.";
  const cones = (asked: { molecule: MoleculeObject }) => coneFirstShape({ molecule: withoutZincDativeBonds(asked.molecule) });

  it("does not name the Dative Bond tool, which would refuse it: it says what helps, at the hover and at the click", async () => {
    // C2 holds the zinc C3 by an ordinary bond: a carbon has no lone pair to give.
    const t = await setup({ molecule: complex(3, { c: { element: "Zn", formalCharge: 2 } }), firstShape: cones });
    const spot = { x: (atom(t, 1).x + atom(t, 2).x) / 2, y: (atom(t, 1).y + atom(t, 2).y) / 2 };
    t.live.hoverAt(pointer(spot.x, spot.y));
    t.time.frame();
    await settle();
    expect(t.statuses.at(-1)).toBe(WORDS);
    const before = t.w.doc;
    clickAt(t, spot);
    await idle(t, 10);
    expect(t.statuses.at(-1)).toBe(WORDS);
    expect(t.w.doc).toBe(before);
    expect(stub.orderCalls).toHaveLength(0);
    // The tool the words would have named does refuse it, in the same words as the question the hint came from.
    const dative = await setup({ tool: "dative", molecule: complex(3, { c: { element: "Zn", formalCharge: 2 } }), firstShape: cones });
    clickAt(dative, spot);
    await idle(dative, 10);
    expect(dative.statuses.at(-1)).toMatch(/^Can't make C2-Zn3 a dative bond: carbon has no lone pair to give/);
  }, 60_000);
});

describe("a drop of an atom with nothing to give the zinc", () => {
  const JOIN = "N1 has no lone pair left for the zinc.";
  const NO_HYDROGEN = "N1 has no lone pair left for the zinc";
  const two = () => complex(5, { a: { element: "N" }, d: { element: "Zn", formalCharge: 2 } });

  it.each([[0, 3], [3, 0]] as const)("says what it lacks before the release and at it, whichever atom is held (%i onto %i)", async (from, to) => {
    const t = await setup({ tool: "bond", molecule: two() });
    stub.partner = (held, target, dative) => dative ? undefined : (held === "a" || target === "a" ? NO_HYDROGEN : undefined);
    const [held, target] = [atom(t, from), atom(t, to)];
    expect(t.live.press(pointer(held.x, held.y))).toBe("held");
    t.live.move(pointer(target.x, target.y + 10));
    t.time.frame();
    t.time.frame(200);
    expect(t.statuses.at(-1)).toBe(JOIN);
    t.live.release(1, false, pointer(target.x, target.y + 10));
    await idle(t, 10);
    expect(stub.closeCalls).toHaveLength(0);
    // Where the function itself refuses at the drop: the same words.
    const u = await setup({ tool: "bond", molecule: two() });
    stub.partner = () => undefined;
    stub.closeRing = async () => ({ status: "refused", reason: NO_HYDROGEN });
    const [pressed, over] = [atom(u, from), atom(u, to)];
    expect(u.live.press(pointer(pressed.x, pressed.y))).toBe("held");
    u.live.move(pointer(over.x, over.y + 40));
    u.time.frame();
    u.live.move(pointer(over.x, over.y + 10));
    u.time.frame();
    u.time.frame(200);
    u.live.release(1, false, pointer(over.x, over.y + 10));
    await until(u, () => stub.closeCalls.length === 1);
    await idle(u, 5);
    expect(u.statuses.at(-1)).toBe(JOIN);
  }, 60_000);
});

describe("the ring closed in a model of several pieces", () => {
  /** Drags atom `from` onto atom `to`, and gives what the editor told the live model to land. */
  async function closed(molecule: MoleculeObject, from: number, to: number) {
    const t = await setup({ molecule });
    const lands: NonNullable<Parameters<LiveModel3dEditHost["land"]>[0]>[] = [];
    const land = t.host.land.bind(t.host);
    t.host.land = landing => { if (landing) lands.push(landing); land(landing); };
    // Not at rest: the ring asks for a settle that goes on.
    stub.closeRing = async input => ({ ...await standInClose(input), resting: false });
    stub.partner = () => undefined;
    const [held, target] = [atom(t, from), atom(t, to)];
    expect(t.live.press(pointer(held.x, held.y))).toBe("held");
    t.live.move(pointer(target.x, target.y + 40));
    t.time.frame();
    const at = { x: target.x, y: target.y + 10 };
    t.live.move(pointer(at.x, at.y));
    t.time.frame();
    t.time.frame(200);
    t.live.release(1, false, pointer(at.x, at.y));
    await until(t, () => lands.length === 1);
    return lands[0]!;
  }

  it("asks the page to settle on for one piece, and not for a model of two", async () => {
    expect((await closed(chain(5), 0, 3)).settleOn).toBe(true);
    // The bond between the third and fourth carbon is gone: the ring closes in the first piece, the second stays apart.
    const salt = chain(5);
    const apart = { ...salt, bonds: salt.bonds.filter(bond => bond.id !== "cd") };
    expect((await closed(apart, 0, 2)).settleOn).toBe(false);
  }, 60_000);
});

describe("another tool chosen while the editor has accepted an edit", () => {
  const LABEL = "Edit Atom Label";
  const FINISHING = "The last edit is still being finished. Try again in a moment.";
  const steps = (t: T) => t.w.labels.slice(1);
  const elements = (t: T) => t.w.molecule().atoms.map(each => each.element).join("");
  /** The editor of another tool, as the window makes it when the tool is chosen. */
  const toolEditor = (t: T, tool: EditToolKind) => (given: LiveModel3dEditHost) => new LiveEdit3d(given, {
    tool, tools: t.tools, document: () => t.w.doc, commit: (...args) => t.w.commit(...args), putOff: () => (t.w.putOff?.length ?? 0) > 0
  });
  /** The engine holds back every change of an atom until `open`. */
  function holdChange() {
    let open!: () => void;
    const shut = new Promise<void>(resolve => { open = resolve; });
    stub.changeElement = async input => { await shut; return stub.change(input); };
    return open;
  }
  /** A name typed on atom `index` and taken at once, its change running at the engine. */
  async function named(t: T, index: number, text: string) {
    click(t, index);
    await until(t, () => t.live.labelBox() !== undefined);
    t.live.labelDraft(text);
    t.live.finishLabelBox(true);
    await until(t, () => stub.changeCalls.length === 1);
  }
  /** The Dative Bond tool's editor is there when a carbon is told it gives no lone pair. */
  async function dativeIsThere(t: T) {
    click(t, 1);
    await idle(t, 5);
    expect(t.statuses.at(-1)).toBe("Can't put a zinc on C2: carbon has no lone pair to give.");
  }

  it("stores a name that was taken, with its own tool, once, after the tool is chosen; the new tool takes over then", async () => {
    const t = await setup({ tool: "label" });
    const open = holdChange();
    await named(t, 2, "N");
    t.live.setEditor(toolEditor(t, "dative"));
    // Not stored by the new tool, and not lost: it runs under the old one.
    await idle(t, 10);
    expect(steps(t)).toEqual([]);
    open();
    await until(t, () => steps(t).length === 1);
    t.w.sync();
    await idle(t, 10);
    expect(steps(t)).toEqual([LABEL]);
    expect(elements(t)).toBe("CCN");
    expect(stub.changeCalls).toHaveLength(1);
    expect(t.live.labelBox()).toBeUndefined();
    await dativeIsThere(t);
    expect(stub.growCalls).toHaveLength(0);
  }, 60_000);

  it("takes the name of a box still open and typed in when the tool is chosen, as leaving the box does", async () => {
    const t = await setup({ tool: "label" });
    click(t, 2);
    await until(t, () => t.live.labelBox() !== undefined);
    t.live.labelDraft("N");
    t.live.setEditor(toolEditor(t, "dative"));
    await until(t, () => steps(t).length === 1);
    t.w.sync();
    expect(elements(t)).toBe("CCN");
    expect(t.live.labelBox()).toBeUndefined();
    await dativeIsThere(t);
  }, 60_000);

  it.each(["a box closed with Escape", "a box nothing was typed in", "a press held", "an atom lit"] as const)(
    "ends what was not accepted, %s, as before: the new tool is there at once and nothing is stored", async what => {
      const t = await setup({ tool: what === "a press held" || what === "an atom lit" ? "bond" : "label" });
      const at = atom(t, 2);
      if (what === "a press held") {
        expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      } else if (what === "an atom lit") {
        t.live.hoverAt(pointer(at.x, at.y));
        t.time.frame();
      } else {
        click(t, 2);
        await until(t, () => t.live.labelBox() !== undefined);
        if (what === "a box closed with Escape") {
          t.live.labelDraft("N");
          t.live.finishLabelBox(false);
        }
      }
      t.live.setEditor(toolEditor(t, "dative"));
      expect(t.live.labelBox()).toBeUndefined();
      if (what === "a press held") t.live.release(1, false, pointer(at.x, at.y));
      await idle(t, 10);
      expect(steps(t)).toEqual([]);
      expect(stub.changeCalls).toHaveLength(0);
      expect(stub.growCalls).toHaveLength(0);
      await dativeIsThere(t);
    }, 60_000);

  it("finishes a click's growth with the tool it was made with, and a key's change of an atom", async () => {
    const t = await setup({ tool: "bond" });
    const gate = gateHydrogens(t);
    click(t, 2);
    await until(t, () => gate.signals.length === 1);
    t.live.setEditor(toolEditor(t, "label"));
    gate.open();
    await until(t, () => adds(t) === 1);
    t.w.sync();
    await idle(t, 10);
    expect(adds(t)).toBe(1);
    expect(stub.growCalls).toHaveLength(1);
    // The Atom Label tool's editor: a click opens its box, no carbon.
    click(t, 0);
    await until(t, () => t.live.labelBox() !== undefined);
    expect(adds(t)).toBe(1);

    const k = await setup({ tool: "bond" });
    const open = holdChange();
    const spot = atom(k, 2);
    k.live.hoverAt(pointer(spot.x, spot.y));
    k.live.editCommand(atomElementCommandId("N"));
    await until(k, () => stub.changeCalls.length === 1);
    k.live.setEditor(toolEditor(k, "dative"));
    open();
    await until(k, () => steps(k).length === 1);
    k.w.sync();
    expect(elements(k)).toBe("CCN");
    expect(stub.changeCalls).toHaveLength(1);
    await dativeIsThere(k);
  }, 60_000);

  it("tells a click or key made meanwhile to wait: it is done with neither tool, and the edit is stored once", async () => {
    const t = await setup({ tool: "label" });
    const open = holdChange();
    await named(t, 2, "N");
    t.live.setEditor(toolEditor(t, "bond"));
    // A press on an atom, as the model takes it, and a key over one.
    click(t, 0);
    expect(t.statuses.at(-1)).toBe(FINISHING);
    const at = atom(t, 1);
    t.live.hoverAt(pointer(at.x, at.y));
    t.live.editCommand(atomElementCommandId("O" as "N"));
    expect(t.statuses.at(-1)).toBe(FINISHING);
    open();
    await until(t, () => steps(t).length === 1);
    t.w.sync();
    await idle(t, 15);
    expect(steps(t)).toEqual([LABEL]);
    expect(elements(t)).toBe("CCN");
    expect(stub.growCalls).toHaveLength(0);
    expect(stub.changeCalls).toHaveLength(1);
    // The Bond tool's own click is taken after.
    click(t, 0);
    await until(t, () => adds(t) === 1);
  }, 60_000);

  it("ends the edit when the document changes under it, as without a tool change, and the new tool is there", async () => {
    const t = await setup({ tool: "label" });
    const open = holdChange();
    await named(t, 2, "N");
    t.live.setEditor(toolEditor(t, "dative"));
    t.w.write(replaced(t.w.doc, { ...t.w.molecule(), style: { color: "#cc0000" } }), "Style");
    t.w.sync();
    open();
    await idle(t, 15);
    t.w.sync();
    expect(steps(t)).toEqual(["Style"]);
    expect(elements(t)).toBe("CCC");
    await dativeIsThere(t);
  }, 60_000);

  it("ends it when the tool is turned off, and takes the last of several tools chosen", async () => {
    const off = await setup({ tool: "label" });
    const release = holdChange();
    await named(off, 2, "N");
    off.live.setEditor(toolEditor(off, "dative"));
    off.live.setEditor(undefined);
    release();
    await idle(off, 15);
    off.w.sync();
    expect(steps(off)).toEqual([]);
    expect(elements(off)).toBe("CCC");

    const t = await setup({ tool: "label" });
    const open = holdChange();
    await named(t, 2, "N");
    t.live.setEditor(toolEditor(t, "dative"));
    t.live.setEditor(toolEditor(t, "label"));
    t.live.setEditor(toolEditor(t, "bond"));
    open();
    await until(t, () => steps(t).length === 1);
    t.w.sync();
    await idle(t, 10);
    // The Bond tool: a click adds a carbon, no zinc, no box.
    click(t, 0);
    await until(t, () => adds(t) === 1);
    expect(stub.growCalls[0]!.dative).toBeUndefined();
    expect(t.live.labelBox()).toBeUndefined();
    expect(stub.changeCalls).toHaveLength(1);
  }, 60_000);
});
