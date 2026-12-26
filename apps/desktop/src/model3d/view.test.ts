// Opening a stored model and saving it again never changes what the page draws, however the drawing was
// turned, flipped, scaled or moved since; and a fresh model faces the drawing as the page shows it.
import {
  createEmptyDocument, model3dDrawingCenter, readModel3d, withModel3d,
  type DocumentPage, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { layoutStoredModel3d, planPageSvgRender, transformPointForObject, type LayoutPoint } from "@chemdraft/layout-engine";
import { isTilted, moleculeBeforeTilt, withFlatDrawingOfTilt } from "@chemdraft/document-workflow-core";
import { ensureRdkit, generate3DConformerProgressive, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openAtomPull, type AtomPullSession } from "../atomPull/atomPullController";
import { directHydrogenPlacer, drawSmiles, fakeEngineTransport, manualFrames, strictStereoCheck } from "../atomPull/atomPullTestKit";
import { firstModel3dShape, type FirstModel3dShape, type Model3dEmbed } from "./firstShape";
import { quatConjugate, quatMultiply } from "../interaction/rotation3d";
import { buildModel3dRecordFromSession } from "./record";
import { model3dDrawingView, storedModel3dView } from "./view";

const LIMIT = { timeout: 120_000 };
const UPDATED = "2026-12-25T12:00:00Z";
let placeHydrogens: Awaited<ReturnType<typeof directHydrogenPlacer>>;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  await ensureRdkit();
  placeHydrogens = await directHydrogenPlacer();
}, 60_000);
afterAll(() => resetRdkitForTesting());

const embed: Model3dEmbed = async input => {
  const { embedded } = await generate3DConformerProgressive(input, { optimize: "none", seed: 42, embedCandidates: 4 });
  return embedded;
};
const noEmbed: Model3dEmbed = async () => { throw new Error("a current record must not be embedded again"); };

async function shapeOf(molecule: MoleculeObject, fresh = true): Promise<FirstModel3dShape> {
  const result = await firstModel3dShape({ molecule, checkStereo: await strictStereoCheck(moleculeBeforeTilt(molecule)), embed: fresh ? embed : noEmbed });
  if (result.status !== "ready") throw new Error(result.reason);
  expect(result.shape.source).toBe(fresh ? "embedded" : "stored");
  return result.shape;
}

/** Opens a session on `shape` and stores what it holds, as the Workshop's save does. */
async function save(molecule: MoleculeObject, shape: FirstModel3dShape): Promise<Model3dRecordV1> {
  const opening = await openAtomPull({
    molecule: moleculeBeforeTilt(molecule), coords: shape.coords, checkStereo: await strictStereoCheck(moleculeBeforeTilt(molecule)), placeHydrogens,
    transport: fakeEngineTransport().transport, engineStatus: async () => undefined, scheduleFrame: manualFrames().schedule,
    givenHydrogens: shape.givenHydrogens
  });
  if (opening.status !== "ready") throw new Error(opening.reason);
  const session: AtomPullSession = opening.session;
  try {
    return buildModel3dRecordFromSession({ molecule, session, state: session.state, view: shape.view, updatedAt: UPDATED, ...shape.stored });
  } finally {
    session.close();
  }
}

const pageOf = (objects: MoleculeObject[]): DocumentPage =>
  ({ ...createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "page_1" }).pages[0]!, objects });

/** The model the page draws for `molecule`: its text with numbers taken out, and the numbers. */
function drawnModel(molecule: MoleculeObject) {
  expect(readModel3d(molecule).status).toBe("current");
  const plan = planPageSvgRender(pageOf([molecule]));
  expect(plan.warnings).toEqual([]);
  const model = plan.fragments.filter(fragment => fragment.key === `stored-model3d-${molecule.id}`);
  expect(model).toHaveLength(1);
  const numbers: number[] = [];
  // A color stays text: "#1e8800" is no number.
  const text = JSON.stringify(model).replace(/#[0-9a-f]{3,8}\b|-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi, match => {
    if (match.startsWith("#")) return match;
    numbers.push(Number(match));
    return "@";
  });
  return { text, numbers };
}

function expectSameDrawing(before: ReturnType<typeof drawnModel>, after: ReturnType<typeof drawnModel>) {
  expect(after.text).toBe(before.text);
  expect(after.numbers).toHaveLength(before.numbers.length);
  const worst = Math.max(...after.numbers.map((value, index) => Math.abs(value - before.numbers[index]!)));
  expect(worst).toBeLessThanOrEqual(0.01);
}

const mapped = (molecule: MoleculeObject, to: (p: LayoutPoint) => LayoutPoint): MoleculeObject =>
  ({ ...molecule, atoms: molecule.atoms.map(atom => ({ ...atom, ...to(atom) })) });
function turned(molecule: MoleculeObject, degrees: number): MoleculeObject {
  const c = model3dDrawingCenter(molecule), a = degrees * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  return mapped(molecule, p => ({ x: c.x + cos * (p.x - c.x) - sin * (p.y - c.y), y: c.y + sin * (p.x - c.x) + cos * (p.y - c.y) }));
}
const flippedX = (m: MoleculeObject) => { const c = model3dDrawingCenter(m); return mapped(m, p => ({ x: 2 * c.x - p.x, y: p.y })); };
const flippedY = (m: MoleculeObject) => { const c = model3dDrawingCenter(m); return mapped(m, p => ({ x: p.x, y: 2 * c.y - p.y })); };
const scaled = (m: MoleculeObject) => { const c = model3dDrawingCenter(m); return mapped(m, p => ({ x: c.x + 1.7 * (p.x - c.x), y: c.y + 1.7 * (p.y - c.y) })); };
const moved = (m: MoleculeObject) => mapped(m, p => ({ x: p.x + 120, y: p.y - 45 }));
function tilted(molecule: MoleculeObject, axis: "x" | "y", degrees: number): MoleculeObject {
  const middle = model3dDrawingCenter(molecule), angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  return withFlatDrawingOfTilt(molecule, {
    ...molecule, transform: { scaleX: 1, scaleY: 1, rotationDegrees: 0, ...molecule.transform,
      tiltXDegrees: axis === "x" ? degrees : 0, tiltYDegrees: axis === "y" ? degrees : 0 },
    atoms: molecule.atoms.map(atom => {
      const distance = axis === "x" ? atom.y - middle.y : atom.x - middle.x;
      return { ...atom, ...(axis === "x" ? { y: middle.y + distance * cos } : { x: middle.x + distance * cos }), z: distance * sin };
    })
  });
}

// Paracetamol: no wedge, so a flip keeps its model current.
const SMILES = "CC(=O)Nc1ccc(O)cc1";

describe("open and save never change what the page draws", () => {
  it.each([
    ["turned 90 degrees", 0, (m: MoleculeObject) => turned(m, 90)],
    ["turned 33 degrees", 0, (m: MoleculeObject) => turned(m, 33)],
    ["flipped horizontally", 0, flippedX],
    ["flipped vertically", 0, flippedY],
    ["scaled", 0, scaled],
    ["moved", 0, moved],
    ["given an object rotation", 0, (m: MoleculeObject) => ({ ...m, rotation: 30 })],
    ["with an object rotation, turned, flipped and rotated again", 25,
      (m: MoleculeObject) => ({ ...flippedX(turned(m, 33)), rotation: 60 })]
  ] as const)("a drawing %s", LIMIT, async (_name, rotation, change) => {
    const drawn = { ...drawSmiles(await ensureRdkit(), SMILES), rotation };
    const original = withModel3d(drawn, await save(drawn, await shapeOf(drawn)));
    const now = change(original);
    const before = drawnModel(now);

    const opened = await shapeOf(now, false);
    const saved = await save(now, opened);
    expectSameDrawing(before, drawnModel(withModel3d(now, saved)));

    // A second round changes nothing at all.
    const again = await save(withModel3d(now, saved), await shapeOf(withModel3d(now, saved), false));
    expect(again).toEqual(saved);
  });
});

describe("the view handed on", () => {
  it("is the stored view turned with the drawing, never the stored view itself", LIMIT, async () => {
    const drawn = drawSmiles(await ensureRdkit(), SMILES);
    const record = await save(drawn, await shapeOf(drawn));
    const now = turned(withModel3d(drawn, record), 90);
    const { view } = await shapeOf(now, false);
    expect(view).toEqual(storedModel3dView(now, record));
    // A quarter turn on the page is a quarter turn about the viewing axis: the view times the stored one undone.
    const [a, b] = [view.rotation, record.view.rotation];
    const difference = quatMultiply(a, quatConjugate(b));
    expect(Math.hypot(difference.x, difference.y) / Math.hypot(difference.w, difference.z)).toBeLessThan(1e-9);
    const degrees = Math.abs(2 * Math.atan2(difference.z, difference.w) * 180 / Math.PI) % 360;
    expect(Math.min(degrees, 360 - degrees)).toBeCloseTo(90, 1);
  });

  it("cannot be a record's raw view", LIMIT, async () => {
    const drawn = drawSmiles(await ensureRdkit(), SMILES);
    const shape = await shapeOf(drawn);
    const record = await save(drawn, shape);
    const opening = await openAtomPull({
      molecule: drawn, coords: shape.coords, checkStereo: () => undefined, placeHydrogens,
      transport: fakeEngineTransport().transport, engineStatus: async () => undefined
    });
    if (opening.status !== "ready") throw new Error(opening.reason);
    const { session } = opening;
    expect(() => buildModel3dRecordFromSession({
      // @ts-expect-error A stored view is not a view on the drawing as it is now.
      molecule: drawn, session, state: session.state, view: record.view
    })).toThrow(/placed on the drawing as it is now/);
    expect(() => buildModel3dRecordFromSession({
      // Nor is a copy of a placed one (the type can't tell): it is made again on purpose, or not at all.
      molecule: drawn, session, state: session.state, view: { ...shape.view }
    })).toThrow(/placed on the drawing as it is now/);
    // @ts-expect-error A stored view has drawnAt.
    expect(() => model3dDrawingView(record.view)).toThrow(/use storedModel3dView/);
    expect(buildModel3dRecordFromSession({
      molecule: drawn, session, state: session.state, updatedAt: UPDATED,
      view: model3dDrawingView({ rotation: shape.view.rotation, unitsPerAngstrom: shape.view.unitsPerAngstrom, offset: shape.view.offset })
    })).toEqual(record);
    session.close();
  });
});

describe("a fresh model of a turned molecule", () => {
  /** The angle (degrees) that best turns `from` onto `to`, both about their own middles. */
  function turnBetween(from: readonly LayoutPoint[], to: readonly LayoutPoint[]): number {
    const middle = (points: readonly LayoutPoint[]) => ({
      x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length
    });
    const a = middle(from), b = middle(to);
    let cos = 0, sin = 0;
    from.forEach((p, i) => {
      const [px, py, qx, qy] = [p.x - a.x, p.y - a.y, to[i]!.x - b.x, to[i]!.y - b.y];
      cos += px * qx + py * qy;
      sin += px * qy - py * qx;
    });
    return Math.atan2(sin, cos) * 180 / Math.PI;
  }

  it.each([0, 40])("faces the way its drawing is seen on the page (rotation %i)", LIMIT, async rotation => {
    const drawn = { ...drawSmiles(await ensureRdkit(), "C[C@H](N)C(=O)O"), rotation };
    const shape = await shapeOf(drawn);
    const record = await save(drawn, shape);
    const layout = layoutStoredModel3d(withModel3d(drawn, record), record)!;
    const onModel = drawn.atoms.map((_atom, index) => layout.atoms.find(atom => atom.id === String(index))!);
    const onPage = drawn.atoms.map(atom => transformPointForObject(drawn, atom));
    expect(Math.abs(turnBetween(onModel, onPage))).toBeLessThan(5);
  });

  it("opens a real conformer from the drawing before an 88-degree tilt, in the turned frame", LIMIT, async () => {
    const drawing = { ...drawSmiles(await ensureRdkit(), "C[C@H](N)C(=O)O"), rotation: 40 };
    const tiltedDrawing = tilted(drawing, "x", 88);
    expect(isTilted(tiltedDrawing)).toBe(true);
    const shape = await shapeOf(tiltedDrawing);
    const flatShape = await shapeOf(drawing);
    expect(shape.coords).toEqual(flatShape.coords);
    expect(shape.view).toEqual(flatShape.view);
    const record = await save(tiltedDrawing, shape), flatRecord = await save(drawing, flatShape);
    expect(readModel3d(withModel3d(tiltedDrawing, record)).status).toBe("current");
    expect(record.view).toEqual(flatRecord.view);
    const before = layoutStoredModel3d(withModel3d(drawing, flatRecord), flatRecord)!;
    const after = layoutStoredModel3d(withModel3d(tiltedDrawing, record), record)!;
    const onModel = drawing.atoms.map((_atom, index) => after.atoms.find(atom => atom.id === String(index))!);
    const onPage = drawing.atoms.map((_atom, index) => before.atoms.find(atom => atom.id === String(index))!);
    expect(Math.abs(turnBetween(onModel, onPage))).toBeLessThan(0.01);
  });
});
