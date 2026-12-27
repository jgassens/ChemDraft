// The first shape's ways around a stored model it can't use, and its embed in the shared conformer worker.
import {
  MODEL3D_KEY, buildModel3dRecord, readModel3d, withModel3d, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import type { Generate3DConformerResult } from "@chemdraft/chemistry-adapter";
import { isTilted, moleculeBeforeTilt, withFlatDrawingOfTilt } from "@chemdraft/document-workflow-core";
import { ensureRdkit, generate3DConformerProgressive, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ConformerStageHandlers, ConformerWorkerClient } from "../conformerClient";
import { openAtomPull } from "../atomPull/atomPullController";
import { directHydrogenPlacer, drawSmiles, fakeEngineTransport, relabel, strictStereoCheck } from "../atomPull/atomPullTestKit";
import { conformerWorkerEmbed, firstModel3dShape, type Model3dEmbed } from "./firstShape";
import { buildModel3dRecordFromSession } from "./record";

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

/** `molecule` with a model stored from its fresh shape. */
async function stored(molecule: MoleculeObject): Promise<{ molecule: MoleculeObject; record: Model3dRecordV1 }> {
  const checkStereo = await strictStereoCheck(molecule);
  const first = await firstModel3dShape({ molecule, checkStereo, embed });
  if (first.status !== "ready") throw new Error(first.reason);
  const opening = await openAtomPull({
    molecule, coords: first.shape.coords, checkStereo, placeHydrogens, transport: fakeEngineTransport().transport,
    engineStatus: async () => undefined
  });
  if (opening.status !== "ready") throw new Error(opening.reason);
  const { session } = opening;
  const record = buildModel3dRecordFromSession({ molecule, session, state: session.state, view: first.shape.view });
  session.close();
  return { molecule: withModel3d(molecule, record), record };
}

const withRaw = (molecule: MoleculeObject, raw: unknown): MoleculeObject =>
  ({ ...molecule, compatibility: { warnings: [], unknown: { ...molecule.compatibility?.unknown, [MODEL3D_KEY]: raw } } });

function tilt(molecule: MoleculeObject, axis: "x" | "y", degrees: number): MoleculeObject {
  const middle = moleculeBeforeTilt(molecule).atoms.reduce((sum, atom) => ({ x: sum.x + atom.x / molecule.atoms.length,
    y: sum.y + atom.y / molecule.atoms.length }), { x: 0, y: 0 });
  const angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  return withFlatDrawingOfTilt(molecule, {
    ...molecule, transform: { scaleX: 1, scaleY: 1, rotationDegrees: 0, ...molecule.transform,
      tiltXDegrees: axis === "x" ? degrees : 0, tiltYDegrees: axis === "y" ? degrees : 0 },
    atoms: molecule.atoms.map(atom => {
      const distance = axis === "x" ? atom.y - middle.y : atom.x - middle.x;
      return { ...atom, ...(axis === "x" ? { y: middle.y + distance * cos } : { x: middle.x + distance * cos }), z: distance * sin };
    })
  });
}

function untilt(molecule: MoleculeObject): MoleculeObject {
  const flat = moleculeBeforeTilt(molecule);
  return withFlatDrawingOfTilt(molecule, { ...flat, atoms: flat.atoms.map(atom => ({ ...atom, z: 0 })) });
}

describe("a stored model that can't be used", () => {
  it("a damaged one is refused as such, and a fresh shape can be asked for instead", LIMIT, async () => {
    const { molecule, record } = await stored(drawSmiles(await ensureRdkit(), "CCO"));
    const damaged = withRaw(molecule, { ...record, settings: { ...record.settings, style: "sculpture" } });
    const read = readModel3d(damaged);
    if (read.status !== "unreadable") throw new Error(read.status);
    expect(read.reason).toMatch(/unknown style "sculpture"/);
    const checkStereo = await strictStereoCheck(damaged);
    const refused = await firstModel3dShape({ molecule: damaged, checkStereo, embed });
    expect(refused).toEqual({ status: "unavailable", reason: read.reason, storedUnusable: true });
    const fresh = await firstModel3dShape({ molecule: damaged, checkStereo, embed, fresh: true });
    if (fresh.status !== "ready") throw new Error(fresh.reason);
    expect(fresh.shape).toMatchObject({ source: "embedded", storedNotUsed: read.reason });
    expect(fresh.shape.stored).toBeUndefined();
  });

  it("a current one that does not match the drawing is refused, and a fresh shape can be asked for instead", LIMIT, async () => {
    const { molecule, record } = await stored(drawSmiles(await ensureRdkit(), "C[C@H](N)C(=O)O"));
    // The mirror image, signed for the drawing: current, but of the other hand.
    const { drawnAt: _drawnAt, ...view } = record.view;
    const mirror = buildModel3dRecord({
      molecule, atoms: record.atoms, bonds: record.bonds, view,
      coords3d: record.coords3d.map((value, index) => index % 3 === 2 ? -value : value)
    });
    const mirrored = withModel3d(molecule, mirror);
    expect(readModel3d(mirrored).status).toBe("current");
    const checkStereo = await strictStereoCheck(mirrored);
    const refused = await firstModel3dShape({ molecule: mirrored, checkStereo, embed });
    expect(refused).toMatchObject({ status: "unavailable", storedUnusable: true });
    if (refused.status === "unavailable") expect(refused.reason).toMatch(/^the stored shape doesn't match the drawing: /);
    const fresh = await firstModel3dShape({ molecule: mirrored, checkStereo, embed, fresh: true });
    if (fresh.status !== "ready") throw new Error(fresh.reason);
    expect(fresh.shape).toMatchObject({ source: "embedded", storedNotUsed: "a new shape was asked for" });
    expect(checkStereo(fresh.shape.coords)).toBeUndefined();
  });

  it("an outdated one gives a new shape that says why", LIMIT, async () => {
    const { molecule } = await stored(drawSmiles(await ensureRdkit(), "CCO"));
    const changed = { ...molecule, atoms: molecule.atoms.map((atom, index) => index === 0 ? { ...atom, element: "N" } : atom) };
    const read = readModel3d(changed);
    if (read.status !== "outdated") throw new Error(read.status);
    const result = await firstModel3dShape({ molecule: changed, checkStereo: await strictStereoCheck(changed), embed });
    if (result.status !== "ready") throw new Error(result.reason);
    expect(result.shape).toMatchObject({ source: "embedded", storedNotUsed: read.reason });
  });

  it("a molecule with no model says nothing about one", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "CCO");
    const result = await firstModel3dShape({ molecule, checkStereo: await strictStereoCheck(molecule), embed, fresh: true });
    if (result.status !== "ready") throw new Error(result.reason);
    expect(result.shape.storedNotUsed).toBeUndefined();
  });

  it("a stored one keeps the user's choices for the next save", LIMIT, async () => {
    const { molecule, record } = await stored(drawSmiles(await ensureRdkit(), "CCO"));
    const chosen = withRaw(molecule, { ...record, show: "3d", settings: { ...record.settings, style: "stick" }, later: { kept: true } });
    const result = await firstModel3dShape({ molecule: chosen, checkStereo: await strictStereoCheck(chosen), embed });
    if (result.status !== "ready") throw new Error(result.reason);
    expect(result.shape.stored).toEqual({ show: "3d", settings: { ...record.settings, style: "stick" }, extra: { later: { kept: true } } });
    expect(result.shape).not.toHaveProperty("record");
  });
});

describe("a fresh shape of a tilted drawing", () => {
  it("uses the untilted drawing for the opening fit, fragment placement, size and stereo at every tilt", async () => {
    const rdkit = await ensureRdkit();
    const charged = relabel(drawSmiles(rdkit, "CC(=O)[O-]"), { 2: "OMe" });
    const fixtures: [string, MoleculeObject][] = [
      ["E-but-2-ene", drawSmiles(rdkit, "C/C=C/C")], ["Z-but-2-ene", drawSmiles(rdkit, "C/C=C\\C")],
      ["wedged center with object rotation", { ...drawSmiles(rdkit, "C[C@H](N)C(=O)O"), rotation: 37 }],
      ["label and charge", charged], ["two fragments", drawSmiles(rdkit, "CCO.CC")]
    ];
    for (const [name, drawing] of fixtures) {
      const raw = Float64Array.from(moleculeBeforeTilt(drawing).atoms.flatMap((atom, index) => {
        const middle = drawing.atoms.reduce((sum, other) => ({ x: sum.x + other.x / drawing.atoms.length,
          y: sum.y + other.y / drawing.atoms.length }), { x: 0, y: 0 });
        return [(atom.x - middle.x) / 22, -(atom.y - middle.y) / 22, (index % 3) * 0.2];
      }));
      const fakeEmbed: Model3dEmbed = async input => ({
        embed: { status: "ok" }, mapping: { coords3dByOriginalAtom: raw,
          originalToEngineAtom: Array.from({ length: input.originalAtomCount }, (_, index) => index),
          engineToOriginalAtom: Array.from({ length: input.originalAtomCount }, (_, index) => index), generatedHydrogenEngineAtoms: [] },
        warnings: [], unsupportedFeatures: [],
        engine: { name: "test", version: "1", parameters: {} }, generatedAtomCount: 0,
        hydrogens: { added: false, explicitInputHydrogensPreserved: true }, originalAtomCount: input.originalAtomCount
      }) as Generate3DConformerResult;
      const open = async (molecule: MoleculeObject) => {
        const checked: Float64Array[] = [];
        const result = await firstModel3dShape({ molecule, checkStereo: coords => { checked.push(coords); return undefined; }, embed: fakeEmbed, fresh: true });
        if (result.status !== "ready") throw new Error(`${name}: ${result.reason}`);
        expect(checked).toHaveLength(1);
        return result.shape;
      };
      const before = await open(drawing);
      for (const axis of ["x", "y"] as const) for (const degrees of [20, 60, 88, 120, 180]) {
        const tilted = tilt(drawing, axis, degrees);
        expect(isTilted(tilted), `${name} ${axis} ${degrees}`).toBe(true);
        const shape = await open(tilted);
        expect(shape.coords, `${name} ${axis} ${degrees}`).toEqual(before.coords);
        expect(shape.view, `${name} ${axis} ${degrees}`).toEqual(before.view);
        const back = untilt(tilted);
        expect(isTilted(back)).toBe(false);
        expect((await open(back)).view).toEqual(before.view);
      }
    }
  }, 120_000);
});

describe("the embed in the shared conformer worker", () => {
  type Attempt = (handlers: ConformerStageHandlers) => void;
  const crashed: Attempt = handlers => {
    handlers.onError("conformer worker restarted to cancel another request", { workerCrashed: true });
    handlers.onEnded?.();
  };
  /** A client whose generate requests go as `attempts` say, each later than the call, as the real one answers. */
  function client(attempts: Attempt[]) {
    const calls: unknown[][] = [];
    const generate: ConformerWorkerClient["generate"] = (...args) => {
      calls.push(args);
      const attempt = attempts[calls.length - 1]!;
      setTimeout(() => attempt(args[4]), 0);
      return () => undefined;
    };
    return { client: { generate } as unknown as ConformerWorkerClient, calls };
  }
  const input = { molfile: "", originalAtomCount: 3 };
  const signal = new AbortController().signal;

  it("retries once when another request restarted the worker", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "CCO");
    const { client: worker, calls } = client([crashed, handlers => {
      void embed(calls[1]![0] === undefined ? input : { molfile: calls[1]![0] as string, originalAtomCount: calls[1]![1] as number }, signal)
        .then(result => { handlers.onEmbedded(result); handlers.onEnded?.(); });
    }]);
    const result = await firstModel3dShape({
      molecule, checkStereo: await strictStereoCheck(molecule), embed: conformerWorkerEmbed(() => worker)
    });
    expect(result.status).toBe("ready");
    expect(calls).toHaveLength(2);
    expect(calls[1]!.slice(0, 4)).toEqual(calls[0]!.slice(0, 4));
  });

  it("gives up after the second restart", async () => {
    const { client: worker, calls } = client([crashed, crashed]);
    await expect(conformerWorkerEmbed(() => worker)(input, signal)).rejects.toThrow("conformer worker restarted to cancel another request");
    expect(calls).toHaveLength(2);
  });

  it("does not retry an engine's own failure", async () => {
    const { client: worker, calls } = client([handlers => { handlers.onError("RDKit could not read the molfile", { workerCrashed: false }); handlers.onEnded?.(); }]);
    await expect(conformerWorkerEmbed(() => worker)(input, signal)).rejects.toThrow("RDKit could not read the molfile");
    expect(calls).toHaveLength(1);
  });

  it("resolves with the embedded stage", async () => {
    const embedded = { embed: { status: "ok" } } as unknown as Generate3DConformerResult;
    const { client: worker } = client([handlers => { handlers.onEmbedded(embedded); handlers.onEnded?.(); }]);
    await expect(conformerWorkerEmbed(() => worker)(input, signal)).resolves.toBe(embedded);
  });

  it("says when the window has no worker", async () => {
    await expect(conformerWorkerEmbed(() => undefined)(input, signal)).rejects.toThrow("this window has no worker for RDKit conformers");
  });
});
