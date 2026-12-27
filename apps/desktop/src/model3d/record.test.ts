import { chemicalBonds, isDativeBond, readModel3d, withModel3d, type Model3dRecordV1, type MoleculeObject } from "@chemdraft/chem-core";
import { generate3DConformerProgressive, ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openAtomPull, type AtomPullSession } from "../atomPull/atomPullController";
import {
  directHydrogenPlacer, drawSmiles, fakeEngineTransport, handedness, manualFrames, relabel, strictStereoCheck
} from "../atomPull/atomPullTestKit";
import { applyNativeAtomElementTarget, createPhase4Document } from "../documentWorkflow";
import { quatToViewMatrix } from "../interaction/rotation3d";
import { firstModel3dShape, type FirstModel3dShape, type Model3dEmbed } from "./firstShape";
import { buildModel3dRecordFromSession, model3dSessionSeed } from "./record";

const LIMIT = { timeout: 120_000 };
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

async function fresh(molecule: MoleculeObject) {
  const checkStereo = await strictStereoCheck(molecule);
  const result = await firstModel3dShape({ molecule, checkStereo, embed });
  if (result.status !== "ready") throw new Error(result.reason);
  return { ...result.shape, checkStereo };
}

async function open(molecule: MoleculeObject, shape: FirstModel3dShape, checkStereo: (drawn: Float64Array) => string | undefined) {
  const opening = await openAtomPull({
    molecule, coords: shape.coords, checkStereo, placeHydrogens, transport: fakeEngineTransport().transport,
    engineStatus: async () => undefined, scheduleFrame: manualFrames().schedule, givenHydrogens: shape.givenHydrogens
  });
  if (opening.status !== "ready") throw new Error(opening.reason);
  return opening.session;
}

function recordOf(molecule: MoleculeObject, session: AtomPullSession, shape: FirstModel3dShape): Model3dRecordV1 {
  return buildModel3dRecordFromSession({
    molecule, session, state: session.state, view: shape.view, updatedAt: "2026-12-25T12:00:00Z", ...shape.stored
  });
}

/** `smiles` drawn, with atom `atom` relabeled as the label tool does it. */
async function labelled(smiles: string, atom: number, label: string, literal: boolean): Promise<MoleculeObject> {
  const molecule = drawSmiles(await ensureRdkit(), smiles);
  const blank = createPhase4Document();
  const document = { ...blank, pages: [{ ...blank.pages[0]!, objects: [molecule] }] };
  const target = { kind: "atom", objectId: molecule.id, atomId: molecule.atoms[atom]!.id, distanceToPointer: 0 } as
    Parameters<typeof applyNativeAtomElementTarget>[1];
  const changed = applyNativeAtomElementTarget(document, target, label, { literal });
  const relabeled = changed.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  if (!literal) expect(relabeled.atoms[atom]!.labelLiteral).not.toBe(true);
  return relabeled;
}

function expectRecordRoundTrip(molecule: MoleculeObject, record: Model3dRecordV1, reopened: AtomPullSession) {
  const seed = model3dSessionSeed(molecule, record);
  expect(Array.from(seed.coords)).toEqual(record.atoms.flatMap((atom, index) => atom.id === undefined ? [] : record.coords3d.slice(3 * index, 3 * index + 3)));
  const storedHydrogens = record.atoms.flatMap((atom, index) => atom.id === undefined && atom.element === "H" ? [index] : []);
  expect(Array.from(seed.givenHydrogens.coords)).toEqual(storedHydrogens.flatMap(index => record.coords3d.slice(3 * index, 3 * index + 3)));
  expect(Array.from(reopened.state.drawn)).toEqual(Array.from(seed.coords));
  expect(Array.from(reopened.state.hydrogens.slice(0, seed.givenHydrogens.coords.length))).toEqual(Array.from(seed.givenHydrogens.coords));
  expect(reopened.state.hydrogenParents.slice(0, seed.givenHydrogens.parents.length)).toEqual(seed.givenHydrogens.parents);
}

describe("shape to record to shape", () => {
  it.each([
    ["a chiral molecule", "C[C@H](N)C(=O)O", undefined],
    ["an OMe label", "Oc1ccccc1", { 0: "OMe" }],
    ["D and T", "[2H]CO[3H]", undefined],
    ["a charge", "[NH3+]CC(=O)[O-]", undefined]
  ] as const)("%s keeps every stored coordinate to four decimals and the same hand", LIMIT, async (_name, smiles, labels) => {
    const rdkit = await ensureRdkit();
    const original = drawSmiles(rdkit, smiles);
    const molecule = labels ? relabel(original, labels) : original;
    const first = await fresh(molecule);
    const session = await open(molecule, first, first.checkStereo);
    const record = recordOf(molecule, session, first);
    expect(record.coords3d.every(value => Math.abs(value * 10_000 - Math.round(value * 10_000)) < 1e-7)).toBe(true);
    expect(record.engine).toMatchObject({ name: "avogadro3d-wasm", forceField: "UFF" });
    expect(record.bonds.slice(0, chemicalBonds(molecule.bonds).length)).toEqual(chemicalBonds(molecule.bonds).map(bond => [
      molecule.atoms.findIndex(atom => atom.id === bond.fromAtomId), molecule.atoms.findIndex(atom => atom.id === bond.toAtomId),
      isDativeBond(bond) ? "dative" : bond.order
    ]));
    if (_name === "an OMe label") {
      expect(session.standInHydrogens.length).toBeGreaterThan(0);
      expect(record.atoms.filter(atom => atom.parent === 0)).toHaveLength(0);
    }
    if (_name === "D and T") {
      expect(record.atoms.filter(atom => atom.element === "D" || atom.element === "T").map(atom => atom.element).sort()).toEqual(["D", "T"]);
    }
    const storedMolecule = withModel3d(molecule, record);
    const reopenedShape = await firstModel3dShape({
      molecule: storedMolecule, checkStereo: first.checkStereo,
      embed: async () => { throw new Error("a current record must not be embedded again"); }
    });
    if (reopenedShape.status !== "ready") throw new Error(reopenedShape.reason);
    expect(reopenedShape.shape.source).toBe("stored");
    expect(reopenedShape.shape.coords).toEqual(model3dSessionSeed(molecule, record).coords);
    expect(reopenedShape.shape.view).toEqual(first.view);
    const reopened = await open(storedMolecule, reopenedShape.shape, first.checkStereo);
    expectRecordRoundTrip(molecule, record, reopened);
    expect(first.checkStereo(reopened.state.drawn)).toBeUndefined();
    if (_name === "a chiral molecule") {
      const before = Float64Array.from([...session.state.drawn, ...session.state.hydrogens]);
      const after = Float64Array.from([...reopened.state.drawn, ...reopened.state.hydrogens]);
      expect(handedness(after, [1, 0, 2, 3])).toBe(handedness(before, [1, 0, 2, 3]));
    }
    session.close();
    reopened.close();
  });
});

describe("every common label can be stored", () => {
  // Ethanol's methyl carbon relabeled: the record holds the element the engine simulated there, and the drawn charge.
  const cases: [label: string, element: string, charge?: number][] = [
    ["OH", "O"], ["NH2", "N"], ["Me", "C"], ["CH3", "C"], ["OMe", "O"], ["NO2", "N"], ["Ph", "C"], ["NH3+", "N", 1],
    ["O-", "O", -1], ["D", "D"], ["T", "T"]
  ];
  it.each(cases.flatMap(([label, element, charge]) => [true, false].map(literal => [label, literal, element, charge] as const)))(
    "%s (labelLiteral %s) is stored as %s and opens again", LIMIT, async (label, literal, element, charge) => {
      const molecule = await labelled("CCO", 0, label, literal);
      const first = await fresh(molecule);
      const session = await open(molecule, first, first.checkStereo);
      const record = recordOf(molecule, session, first);
      expect(record.atoms[0]).toEqual({ element, ...(charge ? { formalCharge: charge } : {}), id: molecule.atoms[0]!.id });
      const storedMolecule = withModel3d(molecule, record);
      expect(readModel3d(storedMolecule).status).toBe("current");
      const reopenedShape = await firstModel3dShape({
        molecule: storedMolecule, checkStereo: first.checkStereo,
        embed: async () => { throw new Error("a current record must not be embedded again"); }
      });
      if (reopenedShape.status !== "ready") throw new Error(reopenedShape.reason);
      expect(reopenedShape.shape.source).toBe("stored");
      const reopened = await open(storedMolecule, reopenedShape.shape, first.checkStereo);
      expectRecordRoundTrip(molecule, record, reopened);
      expect(recordOf(storedMolecule, reopened, reopenedShape.shape)).toEqual(record);
      session.close();
      reopened.close();
    });
});

describe("the first shape", () => {
  it("faces the drawing with a proper rotation, never a mirror", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "C[C@H](N)C(=O)O");
    const first = await fresh(molecule);
    const m = quatToViewMatrix(first.view.rotation);
    const determinant = m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[1]! * (m[4]! * m[10]! - m[6]! * m[8]!) +
      m[2]! * (m[4]! * m[9]! - m[5]! * m[8]!);
    expect(determinant).toBeCloseTo(1, 9);
    expect(first.checkStereo(first.coords)).toBeUndefined();
    expect(first.source).toBe("embedded");
  });

  it("allows disconnected parts the engine supports, each as an intact part", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "CC(=O)[O-].[NH4+]");
    const first = await fresh(molecule);
    expect(first.coords).toHaveLength(molecule.atoms.length * 3);
    const session = await open(molecule, first, first.checkStereo);
    expect(session.atomCount).toBeGreaterThan(molecule.atoms.length);
    expect(first.checkStereo(session.state.drawn)).toBeUndefined();
    session.close();
  });

  it("says plainly when the engine cannot do a disconnected metal salt", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "[Na+].[O-]C(=O)c1ccccc1");
    const result = await firstModel3dShape({ molecule, checkStereo: () => undefined, embed });
    expect(result).toMatchObject({ status: "unavailable", reason: "pulling a molecule with a metal (Na) isn't supported" });
  });

  it("returns the embed's own failure reason", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "CCO");
    const result = await firstModel3dShape({
      molecule, checkStereo: () => undefined,
      embed: async () => ({ embed: { status: "failed", failureReason: "ETKDG could not embed this graph" }, warnings: [] }) as never
    });
    expect(result).toEqual({ status: "unavailable", reason: "ETKDG could not embed this graph" });
  });
});
