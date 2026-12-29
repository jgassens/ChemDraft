// Zinc complexes on the real RDKit and the real 3D engine: opened from the drawing, settled, pulled, stored and
// reopened, and the drawn stereo that is held or refused. Bond lengths are bounded loosely enough for an engine with
// and without zinc's measured lengths.
import { readModel3d, withModel3d, withoutModel3d, type MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, generate3DConformerProgressive, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openAtomPull } from "../atomPull/atomPullController";
import {
  directHydrogenPlacer, handedness, inProcessConformerWorkerFactory, moduleTransport, nextTick, straightPath, strictStereoCheck
} from "../atomPull/atomPullTestKit";
import { drawnHydrogenCounts } from "../atomPull/engineInput";
import { createConformerWorkerClient } from "../conformerClient";
import { conformerWorkerEmbed, firstModel3dShape, type FirstModel3dShape, type Model3dEmbed } from "./firstShape";
import { buildModel3dRecordFromSession } from "./record";
import { model3dStereoReference } from "./zincStereo";
import { ZincDrawing, twoZincCore, zincChlorideWithPyridines, zincWith, zincWithFourWaters } from "./zincTestKit";

// The conformer worker runs in this process on Node's RDKit; its browser loader would replace that.
vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 120_000 };
let placeHydrogens: Awaited<ReturnType<typeof directHydrogenPlacer>>;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  await ensureRdkit();
  placeHydrogens = await directHydrogenPlacer();
}, 60_000);
afterAll(() => resetRdkitForTesting());

const embed: Model3dEmbed = async ({ seed = 42, ...input }) =>
  (await generate3DConformerProgressive(input, { optimize: "none", seed, embedCandidates: 4 })).embedded;

async function firstShape(molecule: MoleculeObject): Promise<FirstModel3dShape> {
  const first = await firstModel3dShape({ molecule, checkStereo: await strictStereoCheck(molecule), embed });
  if (first.status !== "ready") throw new Error(first.reason);
  return first.shape;
}

async function openSession(molecule: MoleculeObject, shape: FirstModel3dShape) {
  const opening = await openAtomPull({
    molecule, coords: shape.coords, givenHydrogens: shape.givenHydrogens, checkStereo: await strictStereoCheck(molecule),
    placeHydrogens, transport: moduleTransport(), engineStatus: async () => undefined, scheduleFrame: nextTick
  });
  if (opening.status !== "ready") throw new Error(opening.reason);
  return opening.session;
}

type Shape = ArrayLike<number>;
const between = (shape: Shape, a: number, b: number) => Math.hypot(...[0, 1, 2].map(axis => shape[3 * a + axis]! - shape[3 * b + axis]!));
const angle = (shape: Shape, a: number, center: number, b: number) => {
  const [p, q, r] = [between(shape, a, center), between(shape, b, center), between(shape, a, b)];
  return Math.acos(Math.max(-1, Math.min(1, (p * p + q * q - r * r) / (2 * p * q)))) * 180 / Math.PI;
};

/** Each zinc's index and those of the atoms drawn bound to it. */
const zincs = (molecule: MoleculeObject) => molecule.atoms.flatMap((zinc, index) => zinc.element !== "Zn" ? [] : [{
  zinc: index,
  partners: molecule.atoms.flatMap((atom, other) => molecule.bonds.some(bond =>
    [bond.fromAtomId, bond.toAtomId].includes(zinc.id) && [bond.fromAtomId, bond.toAtomId].includes(atom.id) && atom !== zinc) ? [other] : [])
}]);

/** The drawn partners of every zinc, and no other drawn atom, are bound to it. */
function expectPartners(molecule: MoleculeObject, shape: Shape) {
  for (const { zinc, partners } of zincs(molecule)) {
    for (const partner of partners) {
      expect(between(shape, zinc, partner)).toBeGreaterThan(1.75);
      expect(between(shape, zinc, partner)).toBeLessThan(2.35);
    }
    const near = molecule.atoms.flatMap((_, other) => other !== zinc && between(shape, zinc, other) < 2.5 ? [other] : []);
    expect(near).toEqual(partners);
  }
}

describe("a zinc complex in 3D", () => {
  it("opens the two-zinc core, keeps its shape through pulls, and reopens as it was stored", LIMIT, async () => {
    const molecule = twoZincCore();
    const before = structuredClone(molecule);
    const first = await firstShape(molecule);
    const session = await openSession(molecule, first);
    session.optimize();
    const settled = await session.whenIdle();
    expect(settled.optimizationReason).toBeUndefined();
    expectPartners(molecule, settled.drawn);
    const hydrogens = molecule.atoms.map((_, atom) => settled.hydrogenParents.filter(parent => parent === atom).length);
    expect(hydrogens).toEqual(drawnHydrogenCounts(molecule));

    const centers = zincs(molecule);
    const hands = (shape: Shape) => centers.map(({ zinc, partners: [a, b, c] }) => handedness(shape, [zinc, a!, b!, c!]));
    const angles = (shape: Shape) => centers.flatMap(({ zinc, partners }) =>
      partners.flatMap((a, i) => partners.slice(i + 1).map(b => angle(shape, a, zinc, b))));
    const ammonia = molecule.atoms.findIndex(atom => atom.element === "NH3");
    // The phenolate's far carbon, a pyridine's far carbon, an ammonia, and a zinc itself.
    for (const [atom, direction] of [[3, [0, 1, 1]], [12, [0, 0, 1]], [ammonia, [1, -1, 0]], [centers[1]!.zinc, [0, 1, -1]]] as const) {
      const start = session.state.drawn;
      expect(session.grab(atom)).toBe(true);
      for (const point of straightPath([start[3 * atom]!, start[3 * atom + 1]!, start[3 * atom + 2]!], direction, 3)) {
        session.aim(point);
        await session.whenQuiet();
      }
      const pulled = session.state.drawn;
      expect(Math.hypot(...[0, 1, 2].map(axis => pulled[3 * atom + axis]! - start[3 * atom + axis]!))).toBeGreaterThan(0.5);
      session.release();
      await session.whenIdle();
      session.optimize();
      const after = (await session.whenIdle()).drawn;
      expectPartners(molecule, after);
      expect(hands(after)).toEqual(hands(settled.drawn));
      angles(after).forEach((value, i) => expect(Math.abs(value - angles(settled.drawn)[i]!)).toBeLessThan(10));
    }

    const record = buildModel3dRecordFromSession({ molecule, session, state: session.state, view: first.view });
    const last = session.state.drawn;
    session.close();
    expect(record.bonds.filter(([, , order]) => order === "dative")).toHaveLength(8);
    const stored = JSON.parse(JSON.stringify(withModel3d(molecule, record))) as MoleculeObject;
    expect(readModel3d(stored).status).toBe("current");
    const again = await firstShape(stored);
    expect(again.source).toBe("stored");
    const reopened = await openSession(stored, again);
    const shape = reopened.state.drawn;
    reopened.close();
    molecule.atoms.forEach((_, atom) => expect(Math.hypot(...[0, 1, 2].map(axis => shape[3 * atom + axis]! - last[3 * atom + axis]!))).toBeLessThan(0.01));
    expect(molecule).toEqual(before);
    expect(withoutModel3d(stored)).toMatchObject(before);
  });

  it.each([
    ["zinc with four waters", zincWithFourWaters()],
    ["zinc chloride with two pyridines", zincChlorideWithPyridines()],
    ["zinc with five typed OH2", zincWith("OH2", 5, { label: true })],
    ["zinc with six typed OH2", zincWith("OH2", 6, { label: true })]
  ])("opens %s with its partners", LIMIT, async (_name, molecule) => {
    const session = await openSession(molecule, await firstShape(molecule));
    session.optimize();
    const { drawn } = await session.whenIdle();
    session.close();
    expectPartners(molecule, drawn);
  });
});

describe("another start in the app's conformer worker", () => {
  it("is another shape, not the one the worker kept for the molecule", LIMIT, async () => {
    const client = createConformerWorkerClient(inProcessConformerWorkerFactory())!;
    const checked: Float64Array[] = [];
    const result = await firstModel3dShape({
      molecule: twoZincCore(), embed: conformerWorkerEmbed(() => client),
      checkStereo: drawn => { checked.push(drawn); return checked.length === 1 ? "the first is refused" : undefined; }
    });
    expect(result.status).toBe("ready");
    expect(checked).toHaveLength(2);
    expect(Math.max(...checked[0]!.map((value, i) => Math.abs(value - checked[1]![i]!)))).toBeGreaterThan(0.01);
  });
});

describe("the drawn stereo of a zinc complex", () => {
  /**
   * Zn(2+) with three waters and a carbon arm ending in NH2 on a dative bond. `arms` draws what hangs on the arm's
   * second carbon, given that atom.
   */
  function withArm(arms: (d: ZincDrawing, center: number) => void): MoleculeObject {
    const d = new ZincDrawing();
    const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
    for (const [x, y] of [[70, 100], [100, 130], [100, 70]]) d.dative(d.atom({ element: "O", x: x!, y: y! }), zinc);
    const donor = d.atom({ element: "N", x: 130, y: 100 });
    d.dative(donor, zinc);
    const carbon = d.atom({ element: "C", x: 156, y: 115 });
    d.bond(donor, carbon);
    const center = d.atom({ element: "C", x: 182, y: 100 });
    d.bond(carbon, center);
    arms(d, center);
    return d.molecule();
  }
  /** The other arm, the same as the bound one but for zinc. */
  const freeArm = (d: ZincDrawing, center: number) => {
    const carbon = d.atom({ element: "C", x: 208, y: 115 });
    d.bond(center, carbon);
    d.bond(carbon, d.atom({ element: "N", x: 234, y: 100 }));
  };
  const wedge = { display: { bondStyle: "wedge" as const } };

  it("holds a stereocenter away from the zinc", LIMIT, async () => {
    const molecule = withArm((d, center) => {
      d.bond(center, d.atom({ element: "F", x: 182, y: 70 }), "single", wedge);
      d.bond(center, d.atom({ element: "C", x: 208, y: 115 }));
    });
    const reference = model3dStereoReference(await ensureRdkit(), molecule);
    const { coords } = await firstShape(molecule);
    expect(reference.checkGeometry(coords, true)).toBeUndefined();
    expect(reference.checkGeometry(coords.map((value, i) => i % 3 === 2 ? -value : value), true)).toMatch(/C7/);
  });

  it("refuses a stereocenter that only the bond to zinc makes one", LIMIT, async () => {
    const molecule = withArm((d, center) => {
      d.bond(center, d.atom({ element: "F", x: 182, y: 70 }), "single", wedge);
      freeArm(d, center);
    });
    const rdkit = await ensureRdkit();
    expect(() => model3dStereoReference(rdkit, molecule))
      .toThrow("the stereocenter at C7 depends on the dative bonds to zinc, which 3D Workshop can't verify yet");
  });

  it("refuses a stereocenter beside two different placeholders that only the bond to zinc makes one", LIMIT, async () => {
    // R and X are two ligands, never one dummy atom twice: with them told apart, the bound arm is what makes C7 a center.
    const molecule = withArm((d, center) => {
      d.bond(center, d.atom({ element: "R", x: 182, y: 70 }), "single", wedge);
      d.bond(center, d.atom({ element: "X", x: 156, y: 85 }));
      freeArm(d, center);
    });
    const rdkit = await ensureRdkit();
    expect(() => model3dStereoReference(rdkit, molecule))
      .toThrow("the stereocenter at C7 depends on the dative bonds to zinc, which 3D Workshop can't verify yet");
  });

  it("holds the same placeholders on a center away from the zinc, and its mirror image fails", LIMIT, async () => {
    const molecule = withArm((d, center) => {
      d.bond(center, d.atom({ element: "R", x: 182, y: 70 }), "single", wedge);
      d.bond(center, d.atom({ element: "X", x: 156, y: 85 }));
      d.bond(center, d.atom({ element: "C", x: 208, y: 115 }));
    });
    const reference = model3dStereoReference(await ensureRdkit(), molecule);
    const { coords } = await firstShape(molecule);
    expect(reference.checkGeometry(coords, true)).toBeUndefined();
    expect(reference.checkGeometry(coords.map((value, i) => i % 3 === 2 ? -value : value), true)).toMatch(/C7/);
  });

  it("refuses a double bond whose E/Z only the bond to zinc makes", LIMIT, async () => {
    const molecule = withArm((d, center) => {
      const end = d.atom({ element: "C", x: 182, y: 70 });
      d.bond(center, end, "double");
      d.bond(end, d.atom({ element: "C", x: 208, y: 55 }));
      freeArm(d, center);
    });
    const rdkit = await ensureRdkit();
    expect(() => model3dStereoReference(rdkit, molecule))
      .toThrow("the C7=C8 double bond's E/Z depends on the dative bonds to zinc, which 3D Workshop can't verify yet");
  });
});
