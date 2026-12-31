// Two models on one page joined, on the fake engine: the pair and where the page shows it, the words, the models a drag
// finds, and the document step with its marks, arrows and groups. The real chemistry is in joinModels.real.test.ts.
import {
  MODEL3D_KEY, model3dDrawingCenter, nativeDrawingStyleFromObjectStyle, withModel3d,
  type AnnotationObject, type ChemDraftDocument, type DocumentObject, type ElectronMarkObject, type MechanismArrowObject, type MoleculeObject,
  type ReactionObject
} from "@chemdraft/chem-core";
import { committedElectronMarkAssignments, normalizeNativeMoleculeGeometry } from "@chemdraft/document-workflow-core";
import { layoutStoredModel3d, transformPointForObject } from "@chemdraft/layout-engine";
import { model3DFrame } from "@chemdraft/layout-engine/model3d";
import { describe, expect, it } from "vitest";
import { createPhase4Document } from "../../documentWorkflow";
import { buildModel3dRecordFromSession } from "../record";
import { model3dDrawingView } from "../view";
import { whole, type EditShape } from "./editEngine";
import { coneShape, drawn, fakeTools } from "./editTestKit";
import { dist } from "./geometry";
import {
  documentWithModelsJoined, joinModels, MODEL_OUT_OF_DATE, modelJoinRefusal, modelPair, modelsJoinedProblem, otherModels,
  type ModelPair, type ModelSide, type OtherModel
} from "./joinModels";
import { frozenLayout } from "./liveEditView";

const paper = { color: "#ffffff", dark: false };
const turnAbout = (axis: [number, number, number], degrees: number) => {
  const n = Math.hypot(...axis), s = Math.sin(degrees * Math.PI / 360);
  return { w: Math.cos(degrees * Math.PI / 360), x: axis[0] / n * s, y: axis[1] / n * s, z: axis[2] / n * s };
};

/** A model of the drawing, its atoms a little out of the page's plane, with cone hydrogens. */
async function side(molecule: MoleculeObject, place: ModelSide["place"]): Promise<ModelSide> {
  const middle = model3dDrawingCenter(molecule);
  const coords = molecule.atoms.flatMap((atom, i) => [(atom.x - middle.x) / 20, (middle.y - atom.y) / 20, i % 2 ? 0.35 : -0.35]);
  return { molecule, shape: await coneShape(molecule, coords), place };
}

const recordOf = ({ molecule, shape, place }: Pick<ModelSide, "molecule" | "shape" | "place">) => buildModel3dRecordFromSession({
  molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: shape, view: model3dDrawingView(place)
});
const stored = (model: ModelSide) => withModel3d(model.molecule, recordOf(model));

/** The drawing turned on the paper after its model was stored, as the drawing's own rotate tool leaves it. */
function turnedDrawing(molecule: MoleculeObject, degrees: number): MoleculeObject {
  const middle = model3dDrawingCenter(molecule);
  const [c, s] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
  return normalizeNativeMoleculeGeometry({ ...molecule, atoms: molecule.atoms.map(atom => ({
    ...atom, x: middle.x + c * (atom.x - middle.x) - s * (atom.y - middle.y), y: middle.y + s * (atom.x - middle.x) + c * (atom.y - middle.y)
  })) });
}

const pageWith = (objects: DocumentObject[]) => ({ ...createPhase4Document().pages[0]!, objects });
const documentWith = (objects: DocumentObject[]): ChemDraftDocument => ({ ...createPhase4Document(), pages: [pageWith(objects)] });

/** The held model, the other stored on the page, and the other as a drag finds it. */
async function twoModels(heldDrawing: MoleculeObject, otherDrawing: MoleculeObject, options: { turnDrawing?: number; frame?: number } = {}) {
  const held = await side({ ...heldDrawing, id: "held" }, { rotation: turnAbout([1, 1, 0], 50), unitsPerAngstrom: 20, offset: { x: 12, y: -7 } });
  const before = await side({ ...otherDrawing, id: "other" }, { rotation: turnAbout([0, 1, 1], -70), unitsPerAngstrom: 50, offset: { x: -20, y: 9 } });
  let molecule = stored(before);
  if (options.turnDrawing) molecule = turnedDrawing(molecule, options.turnDrawing);
  if (options.frame) molecule = { ...molecule, rotation: options.frame };
  const page = pageWith([held.molecule, molecule]);
  const other = otherModels(page, held.molecule.id, paper)[0]!;
  return { held, other, page };
}

/** The camera the page holds for the other model: its pivot and reach as it laid the model out at rest. */
function otherCamera(other: OtherModel, pair: ModelPair) {
  const { pivot, reach } = model3DFrame(other.record.atoms.map((atom, i) => ({
    id: String(i), element: atom.element, position: { x: other.record.coords3d[3 * i]!, y: other.record.coords3d[3 * i + 1]!, z: other.record.coords3d[3 * i + 2]! }
  })));
  const middle = model3dDrawingCenter(pair.molecule);
  return { placement: { center: { x: middle.x + pair.place.offset.x, y: middle.y + pair.place.offset.y }, rotation: pair.place.rotation,
    unitsPerAngstrom: pair.place.unitsPerAngstrom }, pivot, reach };
}

/** Each atom of `shape` (drawn, then added hydrogens) where the page shows the pair through the other's camera, by its index there. */
function pairOnPage(other: OtherModel, pair: ModelPair, shape: EditShape) {
  const record = buildModel3dRecordFromSession({ molecule: pair.molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: shape,
    view: model3dDrawingView(pair.place), settings: other.record.settings });
  return new Map(frozenLayout(pair.molecule, record, otherCamera(other, pair), paper).atoms.map(atom => [Number(atom.id), atom]));
}

describe("modelPair", () => {
  it("holds both in the other's frame: its atoms where the page showed them, the held ones carried at true length, and as they were shown", async () => {
    const heldDrawing = { ...drawn([["C", 0, 0], ["C", 26, 15], ["O", 52, 0], ["N", 26, 45]], [[1, 2], [2, 3], [2, 4]]), style: { bondLengthPx: 40 } };
    const otherDrawing = drawn([["C", 0, 0], ["C", 26, 15], ["C", 52, 0], ["C", 78, 15], ["O", 104, 0]], [[1, 2], [2, 3], [3, 4], [4, 5]]);
    const { held, other } = await twoModels(heldDrawing, otherDrawing, { turnDrawing: 40, frame: 25 });
    expect(other.refused).toBeUndefined();
    const pair = modelPair({ ...held, settings: other.record.settings }, other);
    if ("status" in pair) throw new Error(pair.reason);
    const nh = held.molecule.atoms.length, no = other.molecule.atoms.length, hh = held.shape.hydrogenParents.length;
    // The held object goes on; the other's atoms come after it under new ids, without either stored model.
    expect(pair.molecule.id).toBe("held");
    expect(pair.molecule.atoms.slice(0, nh).map(atom => atom.id)).toEqual(held.molecule.atoms.map(atom => atom.id));
    expect(pair.molecule.atoms.slice(nh).map(atom => atom.id)).toEqual(other.molecule.atoms.map(atom => pair.atomIdMap.get(atom.id)));
    expect(pair.molecule.compatibility?.unknown?.[MODEL3D_KEY]).toBeUndefined();
    // The flat drawing: the other's atoms where the page draws them, turned frame and all; the held one at the other's bond length.
    other.molecule.atoms.forEach((atom, i) => {
      const shown = transformPointForObject(other.molecule, atom);
      expect(pair.molecule.atoms[nh + i]!.x).toBeCloseTo(shown.x, 6);
      expect(pair.molecule.atoms[nh + i]!.y).toBeCloseTo(shown.y, 6);
    });
    const length = nativeDrawingStyleFromObjectStyle(other.molecule.style).bondLengthPx;
    expect(nativeDrawingStyleFromObjectStyle(pair.molecule.style).bondLengthPx).toBe(length);
    expect(length).not.toBe(40);
    const [c1, c2] = [pair.molecule.atoms[0]!, pair.molecule.atoms[1]!];
    const [h1, h2] = [held.molecule.atoms[0]!, held.molecule.atoms[1]!];
    expect(Math.hypot(c1.x - c2.x, c1.y - c2.y) / Math.hypot(h1.x - h2.x, h1.y - h2.y)).toBeCloseTo(length / 40, 9);
    // The shape: the other's coordinates as they were, the held ones one rigid copy of the held model.
    expect(pair.shape.drawn.slice(3 * nh)).toEqual(other.shape.drawn);
    expect(pair.shape.hydrogens.slice(3 * hh)).toEqual(other.shape.hydrogens);
    const heldAtoms = (shape: EditShape) => Float64Array.from([...shape.drawn.slice(0, 3 * nh), ...shape.hydrogens.slice(0, 3 * hh)]);
    const [was, now] = [whole(held.shape), heldAtoms(pair.shape)];
    for (let i = 0; i < nh + hh; i++) for (let j = 0; j < i; j++) expect(dist(now, i, j)).toBeCloseTo(dist(was, i, j), 9);
    // On the page: the other's atoms exactly where its own layout put them, and the picture to ease from shows the held atoms as before.
    const otherShown = other.layout.atoms;
    const pairShown = pairOnPage(other, pair, pair.shape);
    const index = (i: number) => i < no ? nh + i : nh + no + hh + (i - no);
    expect(otherShown.length).toBeGreaterThan(no);
    for (const atom of otherShown) {
      const there = pairShown.get(index(Number(atom.id)))!;
      expect(Math.abs(there.x - atom.x)).toBeLessThan(0.01);
      expect(Math.abs(there.y - atom.y)).toBeLessThan(0.01);
    }
    const heldShown = layoutStoredModel3d(held.molecule, { ...recordOf(held), settings: other.record.settings }, paper)!.atoms;
    const fromShown = pairOnPage(other, pair, pair.from);
    expect(heldShown.length).toBeGreaterThan(nh);
    for (const atom of heldShown) {
      const k = Number(atom.id);
      const there = fromShown.get(k < nh ? k : nh + no + (k - nh))!;
      expect(Math.abs(there.x - atom.x)).toBeLessThan(0.01);
      expect(Math.abs(there.y - atom.y)).toBeLessThan(0.01);
    }
    // The other atoms of the picture to ease from are the shape's.
    expect(pair.from.drawn.slice(3 * nh)).toEqual(other.shape.drawn);
  });

  it("bonds to a full carbon, a tertiary amine's nitrogen or a fluorine of the other molecule, and names it overfull on the joined molecule", async () => {
    const ethane = drawn([["C", 0, 0], ["C", 26, 15]], [[1, 2]]);
    const cases: [MoleculeObject, number][] = [
      [drawn([["C", 0, 0], ["C", 26, 15], ["C", 52, 0], ["C", 26, 45], ["C", 0, 30]], [[1, 2], [2, 3], [2, 4], [2, 5]]), 1],
      // (Pyridine's nitrogen is in joinModels.real.test.ts: the fake engine's puckered ring has no readable side.)
      [drawn([["N", 0, 0], ["C", 26, 15], ["C", -26, 15], ["C", 0, -30]], [[1, 2], [1, 3], [1, 4]]), 0],
      [drawn([["C", 0, 0], ["F", 26, 15]], [[1, 2]]), 1]
    ];
    for (const [target, atom] of cases) {
      const { held, other } = await twoModels(ethane, target);
      const pair = modelPair(held, other);
      if ("status" in pair) throw new Error(pair.reason);
      const toAtomId = other.molecule.atoms[atom]!.id;
      expect(modelJoinRefusal(pair, held.molecule.atoms[1]!.id, toAtomId)).toBeUndefined();
      const result = await joinModels({ held, other, fromAtomId: held.molecule.atoms[1]!.id, toAtomId, tools: fakeTools().tools, timeLimitMs: 2000 });
      if (result.status !== "joined") throw new Error(result.reason);
      expect(result.molecule.bonds).toHaveLength(held.molecule.bonds.length + target.bonds.length + 1);
      // The held carbon gives one hydrogen; the full atom gives none and is named.
      expect(result.gone).toHaveLength(1);
      expect(result.note?.overfull).toEqual([pair.atomIdMap.get(toAtomId)]);
      expect(result.declared.dropped?.full).toEqual([pair.atomIdMap.get(toAtomId)]);
    }
  });
});

describe("otherModels", () => {
  it("finds each other model the page shows, the one in front first, and says why one can't be bonded to", async () => {
    const chain = drawn([["C", 0, 0], ["C", 26, 15], ["O", 52, 0]], [[1, 2], [2, 3]]);
    const place = { rotation: turnAbout([0, 1, 0], 30), unitsPerAngstrom: 30, offset: { x: 0, y: 0 } };
    const held = await side({ ...chain, id: "held" }, place);
    const back = stored(await side({ ...chain, id: "back" }, place));
    const front = stored(await side({ ...chain, id: "front" }, place));
    const flatOnly = withModel3d({ ...chain, id: "flat" }, { ...recordOf(await side({ ...chain, id: "flat" }, place)), show: "2d" });
    const old = await side({ ...chain, id: "old" }, place);
    // The drawing changed after its model was made: an oxygen became a nitrogen.
    const outdated = { ...stored(old), atoms: old.molecule.atoms.map((atom, i) => i === 2 ? { ...atom, element: "N" } : atom) };
    const found = otherModels(pageWith([back, held.molecule, outdated, flatOnly, front, chain]), "held", paper);
    expect(found.map(model => model.molecule.id)).toEqual(["front", "old", "back"]);
    expect(found.map(model => model.refused)).toEqual([undefined, MODEL_OUT_OF_DATE, undefined]);
    // The drawn atoms where the page shows them: the layout's own points.
    const ids = new Set(front.atoms.map(atom => atom.id));
    expect(found[0]!.atoms.map(atom => atom.id).sort()).toEqual([...ids].sort());
    for (const atom of found[0]!.atoms) {
      const shown = found[0]!.layout.atoms.find(each => found[0]!.record.atoms[Number(each.id)]!.id === atom.id)!;
      expect([atom.x, atom.y, atom.radius]).toEqual([shown.x, shown.y, shown.radius]);
      expect(found[0]!.molecule.atoms[atom.index]!.id).toBe(atom.id);
    }
  });

  it("refuses a model with a typed label, or with atom maps a join would lose, in words", async () => {
    const place = { rotation: turnAbout([0, 1, 0], 30), unitsPerAngstrom: 30, offset: { x: 0, y: 0 } };
    const chain = drawn([["C", 0, 0], ["C", 26, 15], ["O", 52, 0]], [[1, 2], [2, 3]]);
    const mapped = stored(await side({ ...chain, id: "mapped", structureFormat: "smiles", structure: "[CH3:1][CH2:2][OH:3]" }, place));
    const found = otherModels(pageWith([mapped]), "held", paper);
    expect(found[0]!.refused).toBe("It has atom maps, which a join would lose.");
  });
});

describe("documentWithModelsJoined and modelsJoinedProblem", () => {
  const pair = (mark: (molecule: MoleculeObject, atom: number, id: string) => ElectronMarkObject) => async () => {
    const heldDrawing = drawn([["C", 0, 0], ["C", 26, 15], ["O", 52, 0]], [[1, 2], [2, 3]]);
    const otherDrawing = drawn([["C", 0, 0], ["C", 26, 15], ["O", 52, 0]], [[1, 2], [2, 3]]);
    const { held, other } = await twoModels(heldDrawing, otherDrawing);
    const result = await joinModels({ held, other, fromAtomId: held.molecule.atoms[0]!.id, toAtomId: other.molecule.atoms[0]!.id, tools: fakeTools().tools, timeLimitMs: 2000 });
    if (result.status !== "joined") throw new Error(result.reason);
    const arrow: MechanismArrowObject = {
      id: "arrow", type: "mechanism-arrow", arrowKind: "full-headed", rotation: 0, style: {}, x: 0, y: 0, width: 10, height: 10, controlPoints: [], warnings: [],
      source: { kind: "atom", objectId: other.molecule.id, atomId: other.molecule.atoms[2]!.id },
      target: { kind: "atom", objectId: held.molecule.id, atomId: held.molecule.atoms[2]!.id }
    };
    const group = { id: "group", type: "group", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, childObjectIds: [other.molecule.id, "arrow"] } as DocumentObject;
    const marks = [mark(held.molecule, 2, "heldMark"), mark(other.molecule, 2, "otherMark")];
    const before = documentWith([held.molecule, other.molecule, ...marks, arrow, group]);
    return { held, other, result, before, marks };
  };
  const lonePair = (molecule: MoleculeObject, atom: number, id: string): ElectronMarkObject => {
    const at = molecule.atoms[atom]!;
    return { id, type: "electron-mark", markKind: "lone-pair", x: at.x + 6, y: at.y - 14, width: 8, height: 4, rotation: 0, style: {},
      anchor: { kind: "atom", objectId: molecule.id, atomId: at.id }, atomAssociation: "explicit" };
  };

  it("puts the joined molecule in the held one's place, carries each mark with its atom and names the new atoms in arrows and groups", async () => {
    const { held, other, result, before } = await pair(lonePair)();
    const joined = withModel3d(result.molecule, recordOf({ molecule: result.molecule, shape: result.shape, place: result.place }));
    const after = documentWithModelsJoined(before, held.molecule, other.molecule, joined, result.pair);
    const objects = after.pages[0]!.objects;
    expect(objects.map(object => object.id)).toEqual(["held", "heldMark", "otherMark", "arrow", "group"]);
    const owners = committedElectronMarkAssignments(after.pages[0]!).anchorByMarkId;
    expect(owners.get("heldMark")).toEqual({ objectId: "held", atomId: held.molecule.atoms[2]!.id });
    expect(owners.get("otherMark")).toEqual({ objectId: "held", atomId: result.pair.atomIdMap.get(other.molecule.atoms[2]!.id) });
    const arrow = objects.find(object => object.id === "arrow") as MechanismArrowObject;
    expect(arrow.source).toEqual({ kind: "atom", objectId: "held", atomId: result.pair.atomIdMap.get(other.molecule.atoms[2]!.id) });
    expect((objects.find(object => object.id === "group") as { childObjectIds: string[] }).childObjectIds).toEqual(["held", "arrow"]);
    // Each mark as far from its atom as it was; the other's where it was.
    const mark = (id: string) => objects.find(object => object.id === id) as ElectronMarkObject;
    const center = (m: ElectronMarkObject) => ({ x: m.x + m.width / 2, y: m.y + m.height / 2 });
    const [heldMark, otherMark] = [before.pages[0]!.objects[2] as ElectronMarkObject, before.pages[0]!.objects[3] as ElectronMarkObject];
    const reach = (m: ElectronMarkObject, atom: { x: number; y: number }) => Math.hypot(center(m).x - atom.x, center(m).y - atom.y);
    expect(reach(mark("heldMark"), joined.atoms[2]!)).toBeCloseTo(reach(heldMark, held.molecule.atoms[2]!), 9);
    expect(center(mark("otherMark"))).toEqual(center(otherMark));
    expect(modelsJoinedProblem(before, after, held.molecule, other.molecule, result)).toBeUndefined();
  });

  it.each(["lone-pair", "radical-dot", "charge"] as const)("lets a %s mark of a joined atom differ in place and turn (the window's clearing of the new bond), but not in kind, content or atom", async kind => {
    const markOf = (molecule: MoleculeObject, atom: number, id: string): ElectronMarkObject => {
      const at = molecule.atoms[atom]!;
      return { id, type: "electron-mark", markKind: kind, ...(kind === "charge" ? { charge: 1 } : {}), x: at.x + 6, y: at.y - 14, width: 6, height: 6, rotation: 0, style: {},
        anchor: { kind: "atom", objectId: molecule.id, atomId: at.id }, atomAssociation: "explicit" } as ElectronMarkObject;
    };
    const { held, other, result, before } = await pair(markOf)();
    const joined = withModel3d(result.molecule, recordOf({ molecule: result.molecule, shape: result.shape, place: result.place }));
    const after = documentWithModelsJoined(before, held.molecule, other.molecule, joined, result.pair);
    const problem = (change: (mark: ElectronMarkObject) => ElectronMarkObject, ids = ["heldMark", "otherMark"]) => modelsJoinedProblem(before,
      { ...after, pages: [{ ...after.pages[0]!, objects: after.pages[0]!.objects.map(object => ids.includes(object.id) ? change(object as ElectronMarkObject) : object) }] },
      held.molecule, other.molecule, result);
    expect(problem(mark => mark)).toBeUndefined();
    // Either atom's mark, or both: moved and turned somewhere clear of the new bond.
    for (const ids of [["heldMark"], ["otherMark"], ["heldMark", "otherMark"]]) {
      expect(problem(mark => ({ ...mark, x: mark.x - 9, y: mark.y + 11, rotation: 40 }), ids)).toBeUndefined();
    }
    // Not in kind, not in content, not in atom.
    expect(problem(mark => ({ ...mark, markKind: kind === "lone-pair" ? "radical-dot" : "lone-pair" }))).toMatch(/changed/);
    expect(problem(mark => ({ ...mark, width: mark.width + 2 }))).toMatch(/changed/);
    if (kind === "charge") expect(problem(mark => ({ ...mark, charge: -1 }))).toMatch(/changed/);
    expect(problem(mark => ({ ...mark, anchor: { kind: "atom", objectId: "held", atomId: held.molecule.atoms[0]!.id } }), ["otherMark"])).toBeDefined();
  });

  it("finds another object changed, a charge lost on either side, a turned-over piece, a mark that lost its atom, an extra bond", async () => {
    const { held, other, result, before } = await pair(lonePair)();
    const joined = withModel3d(result.molecule, recordOf({ molecule: result.molecule, shape: result.shape, place: result.place }));
    const after = documentWithModelsJoined(before, held.molecule, other.molecule, joined, result.pair);
    const problem = (change: (objects: DocumentObject[]) => DocumentObject[]) => modelsJoinedProblem(before,
      { ...after, pages: [{ ...after.pages[0]!, objects: change(after.pages[0]!.objects) }] }, held.molecule, other.molecule, result);
    const molecule = (objects: DocumentObject[]) => objects[0] as MoleculeObject;
    const withMolecule = (objects: DocumentObject[], next: MoleculeObject) => [next, ...objects.slice(1)];
    expect(problem(objects => objects)).toBeUndefined();
    expect(problem(objects => objects.map(object => object.id === "arrow" ? { ...object, x: object.x + 5 } : object))).toMatch(/another object changed/);
    const charged = (i: number) => (objects: DocumentObject[]) => withMolecule(objects, { ...molecule(objects),
      atoms: molecule(objects).atoms.map((atom, k) => k === i ? { ...atom, formalCharge: 1 } : atom) });
    expect(problem(charged(1))).toMatch(/changed/);
    expect(problem(charged(held.molecule.atoms.length + 1))).toMatch(/changed/);
    // The held piece mirrored in the drawing: its centers would read the other way round.
    const heldIds = new Set(held.molecule.atoms.map(atom => atom.id));
    const mirrored = (objects: DocumentObject[]) => withMolecule(objects, { ...molecule(objects),
      atoms: molecule(objects).atoms.map(atom => heldIds.has(atom.id) ? { ...atom, x: 2 * molecule(objects).atoms[0]!.x - atom.x } : atom) });
    expect(problem(mirrored)).toBeDefined();
    expect(problem(objects => objects.map(object => object.id === "heldMark"
      ? { ...object, x: object.x + 400, anchor: { kind: "point", point: { x: object.x + 400, y: object.y } } } as DocumentObject : object))).toBeDefined();
    const extra = (objects: DocumentObject[]) => withMolecule(objects, { ...molecule(objects), bonds: [...molecule(objects).bonds,
      { id: "bond_extra", fromAtomId: molecule(objects).atoms[1]!.id, toAtomId: molecule(objects).atoms[held.molecule.atoms.length + 1]!.id, order: "single" }] });
    expect(problem(extra)).toMatch(/other bonds were added/);
  });
});

/** A round bracket pair `pairId` around `atoms` (a third of a bond beyond them), as a repeat unit is drawn. */
function bracketsAround(atoms: readonly { x: number; y: number }[], pairId: string): DocumentObject[] {
  const [left, right] = [Math.min(...atoms.map(atom => atom.x)) - 8, Math.max(...atoms.map(atom => atom.x)) + 8];
  const [top, bottom] = [Math.min(...atoms.map(atom => atom.y)) - 8, Math.max(...atoms.map(atom => atom.y)) + 8];
  const glyph = (side: "open" | "close", x: number) => ({
    id: `${pairId}_${side}`, type: "bracket", bracketKind: "round", side, pairId, x, y: top, width: 1, height: bottom - top, rotation: 0, style: {},
    containedObjectIds: []
  }) as unknown as DocumentObject;
  return [glyph("open", left), glyph("close", right - 1)];
}

describe("what named the other molecule", () => {
  const chain = () => drawn([["C", 0, 0], ["C", 26, 15], ["O", 52, 0]], [[1, 2], [2, 3]]);
  const base = { x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {} };

  /** Two models joined at their first atoms, a third molecule beside them, and a reaction, a note and a crossing that name the other. */
  async function named(components: ReactionObject["components"] = [{ role: "reactant", objectId: "held" }, { role: "product", objectId: "other" }]) {
    const { held, other } = await twoModels(chain(), chain());
    const result = await joinModels({ held, other, fromAtomId: held.molecule.atoms[0]!.id, toAtomId: other.molecule.atoms[0]!.id, tools: fakeTools().tools, timeLimitMs: 2000 });
    if (result.status !== "joined") throw new Error(result.reason);
    const third = { ...chain(), id: "third" };
    const reaction: ReactionObject = { ...base, id: "rxn", type: "reaction", components, conditionsTextObjectIds: [], mappingState: "unknown",
      compatibility: { warnings: [], unknown: { cdxmlStepReferences: { ReactionStepProducts: ["other"], ReactionStepReactants: ["held"] } } } };
    const note: AnnotationObject = { ...base, id: "note", type: "annotation", targetObjectIds: ["held", "other"], message: "check" };
    const bond = (molecule: MoleculeObject) => ({ objectId: molecule.id, bondId: molecule.bonds[0]!.id });
    const page = { ...pageWith([held.molecule, other.molecule, third, reaction, note]),
      crossings: [{ bonds: [bond(other.molecule), bond(third)] as [ReturnType<typeof bond>, ReturnType<typeof bond>], front: bond(other.molecule) }] };
    const before: ChemDraftDocument = { ...createPhase4Document(), pages: [page] };
    const joined = withModel3d(result.molecule, recordOf({ molecule: result.molecule, shape: result.shape, place: result.place }));
    const after = documentWithModelsJoined(before, held.molecule, other.molecule, joined, result.pair, result.from);
    return { held, other, result, before, after, objects: after.pages[0]! };
  }

  it("keeps the other's role in a reaction, its step reference, a note's target and a crossing on its bond, under the joined molecule", async () => {
    const { held, other, result, before, after, objects } = await named();
    const reaction = objects.objects.find(object => object.id === "rxn") as ReactionObject;
    // The joined molecule is the reactant it was and the product the other was: both roles stay.
    expect(reaction.components).toEqual([{ role: "reactant", objectId: "held" }, { role: "product", objectId: "held" }]);
    expect(reaction.compatibility?.unknown.cdxmlStepReferences).toEqual({ ReactionStepProducts: ["held"], ReactionStepReactants: ["held"] });
    expect((objects.objects.find(object => object.id === "note") as AnnotationObject).targetObjectIds).toEqual(["held"]);
    // The bond crossing the third molecule's is the other's first bond, under its new id.
    const crossed = result.pair.bondIdMap.get(other.molecule.bonds[0]!.id)!;
    expect(objects.crossings).toEqual([{ bonds: expect.arrayContaining([{ objectId: "held", bondId: crossed }, { objectId: "third", bondId: expect.any(String) }]),
      front: { objectId: "held", bondId: crossed } }]);
    expect(held.molecule.bonds.map(bond => bond.id)).not.toContain(crossed);
    expect(modelsJoinedProblem(before, after, held.molecule, other.molecule, result)).toBeUndefined();
  });

  it("names the joined molecule once where it already stood in the role", async () => {
    const { held, other, result, before, after, objects } = await named([{ role: "product", objectId: "held" }, { role: "product", objectId: "other" }]);
    const reaction = objects.objects.find(object => object.id === "rxn") as ReactionObject;
    expect(reaction.components).toEqual([{ role: "product", objectId: "held" }]);
    expect(modelsJoinedProblem(before, after, held.molecule, other.molecule, result)).toBeUndefined();
  });

  it("finds a document that lost one of them, or still names the other molecule", async () => {
    const { held, other, result, before, after } = await named();
    const problem = (change: (object: DocumentObject) => DocumentObject | undefined, crossings = after.pages[0]!.crossings) => modelsJoinedProblem(before,
      { ...after, pages: [{ ...after.pages[0]!, crossings, objects: after.pages[0]!.objects.flatMap(object => change(object) ?? []) }] },
      held.molecule, other.molecule, result);
    expect(problem(object => object)).toBeUndefined();
    // The product gone from the reaction (removeObject pruned it), the step list emptied, the note without a target, the crossing gone.
    const lost = (object: DocumentObject) => object.id === "rxn" ? { ...object, components: [{ role: "reactant", objectId: "held" }] } as DocumentObject : object;
    expect(problem(lost)).toMatch(/reaction that named the other molecule does not name the joined one/);
    const noSteps = (object: DocumentObject) => object.id === "rxn"
      ? { ...object, compatibility: { warnings: [], unknown: { cdxmlStepReferences: { ReactionStepProducts: [], ReactionStepReactants: ["held"] } } } } as DocumentObject : object;
    expect(problem(noSteps)).toMatch(/reaction that named the other molecule/);
    expect(problem(object => object.id === "note" ? { ...object, targetObjectIds: [] } as DocumentObject : object)).toMatch(/annotation that named the other molecule/);
    expect(problem(object => object, [])).toMatch(/crossing/);
    // A note that still names the molecule that is gone.
    expect(problem(object => object.id === "note" ? { ...object, targetObjectIds: ["held", "other"] } as DocumentObject : object)).toMatch(/still names the other molecule/);
  });

  it("does not count a reaction that never named the other molecule", async () => {
    const { held, other, result, before, after } = await named([{ role: "reactant", objectId: "held" }, { role: "product", objectId: "third" }]);
    const reaction = after.pages[0]!.objects.find(object => object.id === "rxn") as ReactionObject;
    expect(reaction.components).toEqual([{ role: "reactant", objectId: "held" }, { role: "product", objectId: "third" }]);
    expect(modelsJoinedProblem(before, after, held.molecule, other.molecule, result)).toBeUndefined();
  });
});

const shiftedDrawing = (molecule: MoleculeObject, dx: number): MoleculeObject =>
  normalizeNativeMoleculeGeometry({ ...molecule, atoms: molecule.atoms.map(atom => ({ ...atom, x: atom.x + dx })) });

describe("repeat-unit brackets in a join of two models", () => {
  const chain = () => drawn([["C", 0, 0], ["C", 26, 15], ["C", 52, 0], ["C", 78, 15]], [[1, 2], [2, 3], [3, 4]]);

  /** The held and the other model, with brackets around atoms 1 and 2 (the middle two) of the molecules named. */
  async function bracketed(around: ("held" | "other")[]) {
    // The other beside the held one, not on it: a bracket round one holds the atoms of whatever is drawn there.
    const { held, other } = await twoModels(chain(), shiftedDrawing(chain(), 300));
    const objects = around.flatMap(id => bracketsAround((id === "held" ? held : other).molecule.atoms.slice(1, 3).map(atom => transformPointForObject(
      (id === "held" ? held : other).molecule, atom)), `p_${id}`));
    // The brackets are drawn around the atoms where the page shows them: the held molecule's own, the stored other's by its layout.
    return { held, other, document: documentWith([held.molecule, other.molecule, ...objects]) };
  }

  it("joins a bracketed held molecule without moving its flat drawing, and the brackets hold the same atoms after", async () => {
    for (const around of [["held"], ["held", "other"]] as ("held" | "other")[][]) {
      const { held, other, document } = await bracketed(around);
      const pair = modelPair(held, other, document);
      if ("status" in pair) throw new Error(pair.reason);
      // Held at its own size where it is: the brackets drawn round it still hold its atoms.
      expect(pair.molecule.atoms.slice(0, held.molecule.atoms.length).map(atom => [atom.x, atom.y]))
        .toEqual(held.molecule.atoms.map(atom => [atom.x, atom.y]));
      const result = await joinModels({ held, other, fromAtomId: held.molecule.atoms[0]!.id, toAtomId: other.molecule.atoms[0]!.id, tools: fakeTools().tools,
        timeLimitMs: 2000, document });
      if (result.status !== "joined") throw new Error(result.reason);
      for (const atom of pair.molecule.atoms) {
        const now = result.molecule.atoms.find(a => a.id === atom.id)!;
        expect([now.x, now.y]).toEqual([atom.x, atom.y]);
      }
      const joined = withModel3d(result.molecule, recordOf({ molecule: result.molecule, shape: result.shape, place: result.place }));
      const after = documentWithModelsJoined(document, held.molecule, other.molecule, joined, result.pair, result.from);
      expect(after.pages[0]!.objects.filter(object => object.type === "bracket")).toHaveLength(2 * around.length);
      expect(modelsJoinedProblem(document, after, held.molecule, other.molecule, result)).toBeUndefined();
    }
  });

  it("moves a held molecule whose partner is the bracketed one, and every repeat unit holds the same atoms after", async () => {
    const { held, other, document } = await bracketed(["other"]);
    const pair = modelPair(held, other, document);
    expect("status" in pair).toBe(false);
    const result = await joinModels({ held, other, fromAtomId: held.molecule.atoms[0]!.id, toAtomId: other.molecule.atoms[3]!.id, tools: fakeTools().tools, timeLimitMs: 2000, document });
    if (result.status !== "joined") throw new Error(result.reason);
    const joined = withModel3d(result.molecule, recordOf({ molecule: result.molecule, shape: result.shape, place: result.place }));
    const after = documentWithModelsJoined(document, held.molecule, other.molecule, joined, result.pair, result.from);
    const brackets = after.pages[0]!.objects.filter(object => object.type === "bracket");
    expect(brackets).toHaveLength(2);
    expect(modelsJoinedProblem(document, after, held.molecule, other.molecule, result)).toBeUndefined();
    // A repeat unit that no longer holds them is found: the brackets drawn around nothing.
    const moved = { ...after, pages: [{ ...after.pages[0]!, objects: after.pages[0]!.objects.map(object =>
      object.type === "bracket" ? { ...object, x: object.x + 900 } : object) }] };
    expect(modelsJoinedProblem(document, moved, held.molecule, other.molecule, result)).toMatch(/repeat-unit bracket would hold other atoms/);
  });
});
