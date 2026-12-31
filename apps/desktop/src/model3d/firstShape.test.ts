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
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { conformerWorkerEmbed, firstModel3dShape, type FirstModel3dShapeResult, type Model3dEmbed } from "./firstShape";
import { fakeShape } from "./liveModelTestKit";
import { buildModel3dRecordFromSession } from "./record";
import { ZincDrawing, zincChlorideWithPyridines, zincWith, zincWithFourWaters } from "./zincTestKit";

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

describe("another start for a zinc complex", () => {
  const good = (molecule: MoleculeObject) => ({
    embed: { status: "ok" }, mapping: { coords3dByOriginalAtom: fakeShape(molecule) }, warnings: [], engine: { name: "test" }
  }) as unknown as Generate3DConformerResult;
  const failed = (failureReason: string) => ({ embed: { status: "failed", failureReason }, warnings: [] }) as unknown as Generate3DConformerResult;
  type Start = (molecule: MoleculeObject) => Generate3DConformerResult | Promise<Generate3DConformerResult>;

  /** firstModel3dShape with an embed that answers as `starts` say, and what it was asked. */
  async function run(molecule: MoleculeObject, starts: Start[], options: Partial<Parameters<typeof firstModel3dShape>[0]> = {}) {
    const inputs: Parameters<Model3dEmbed>[0][] = [];
    const result = await firstModel3dShape({
      molecule, checkStereo: () => undefined,
      embed: async input => { inputs.push(input); return starts[inputs.length - 1]!(molecule); }, ...options
    });
    return { result, inputs, seeds: inputs.map(input => input.seed) };
  }
  /** The molfile of `molecule` with its zinc atoms at `charge`, as the serializer writes it. */
  const embedMolfileOf = (molecule: MoleculeObject, charge: number) =>
    serializeEngine3dMolfile({ ...molecule, atoms: molecule.atoms.map(atom => atom.element === "Zn" ? { ...atom, formalCharge: charge } : atom) }, []);
  const fails = (reason: string): Start => () => failed(reason);

  it("takes the first start that can be used, asked for as any molecule's", async () => {
    const molecule = zincWithFourWaters();
    const { result, inputs } = await run(molecule, [good]);
    expect(result.status).toBe("ready");
    // Only RDKit may make it: the worker's OpenChemLib shape leaves out the bonds to zinc.
    expect(inputs).toEqual([{ molfile: embedMolfileOf(molecule, -2), originalAtomCount: 5, fallback: false }]);
  });

  it("writes zinc with charge -2 in the molfile it embeds, however it is drawn, and nothing else changes", async () => {
    const charges = (molfile: string) => molfile.split("\n").filter(line => line.startsWith("M  CHG"));
    // Drawn 2+ with dative bonds, and drawn 0 with two ordinary bonds beside dative ones.
    const drawn = [zincWithFourWaters(), zincChlorideWithPyridines()];
    for (const molecule of drawn) {
      const before = structuredClone(molecule);
      const { inputs } = await run(molecule, [good]);
      expect(inputs[0]!.molfile).toBe(embedMolfileOf(molecule, -2));
      expect(charges(inputs[0]!.molfile)).toEqual([expect.stringMatching(/^M {2}CHG {2}1 +1 +-2$/)]);
      expect(molecule).toEqual(before);
    }
    // The other atoms keep their charges; the drawn one is not what is sent.
    const ammonium = zincWith("N", 4);
    ammonium.atoms[1] = { ...ammonium.atoms[1]!, formalCharge: 1 };
    const { inputs } = await run(ammonium, [good]);
    expect(charges(inputs[0]!.molfile)).toEqual(["M  CHG  2   1  -2   2   1"]);
    expect(inputs[0]!.molfile).not.toBe(serializeEngine3dMolfile(ammonium, []));
  });

  /** Zn at (x, 100) with `n` ethylenediamine arms (N-C-C-N, both N dative) going up and down. */
  function addChelates(d: ZincDrawing, zinc: number, x: number, n: number, charge = 2) {
    d.atoms[zinc] = { ...d.atoms[zinc]!, formalCharge: charge };
    for (let i = 0; i < n; i += 1) {
      const y = i % 2 ? 160 : 40;
      const [n1, c1, c2, n2] = [d.atom({ element: "N", x: x - 30, y }), d.atom({ element: "C", x: x - 15, y }), d.atom({ element: "C", x: x + 15, y }), d.atom({ element: "N", x: x + 30, y })];
      d.bond(n1, c1), d.bond(c1, c2), d.bond(c2, n2), d.dative(n1, zinc), d.dative(n2, zinc);
    }
  }
  const zincCharges = async (molecule: MoleculeObject) => {
    const { inputs } = await run(molecule, [good]);
    return inputs[0]!.molfile;
  };

  it("keeps the drawn charge on a zinc that a ligand chelates and writes -2 on one with separate ligands", async () => {
    const chelate = new ZincDrawing();
    addChelates(chelate, chelate.atom({ element: "Zn", x: 100, y: 100 }), 100, 2);
    const chelated = chelate.molecule("chelate");
    expect(await zincCharges(chelated)).toBe(serializeEngine3dMolfile(chelated, []));

    const separate = zincWith("N", 4);
    expect(await zincCharges(separate)).toBe(embedMolfileOf(separate, -2));

    // One of each: the first zinc is chelated, the second has four ammonias and nothing joining them.
    const both = new ZincDrawing();
    addChelates(both, both.atom({ element: "Zn", x: 100, y: 100 }), 100, 2);
    const second = both.atom({ element: "Zn", x: 300, y: 100, formalCharge: 2 });
    for (const dx of [-45, -15, 15, 45]) both.dative(both.atom({ element: "N", x: 300 + dx, y: 100 }), second);
    const mixed = both.molecule("mixed");
    const sent = await zincCharges(mixed);
    expect(sent).toBe(serializeEngine3dMolfile({ ...mixed, atoms: mixed.atoms.map(atom => atom.id === mixed.atoms[second]!.id ? { ...atom, formalCharge: -2 } : atom) }, []));
    expect(sent.split("\n").filter(line => line.startsWith("M  CHG"))).toEqual([expect.stringMatching(/^M {2}CHG {2}2 +1 +2 +\d+ +-2$/)]);
  });

  it("does not count a path through zinc: two zincs sharing four oxygens, and nothing else, are both written at -2", async () => {
    const d = new ZincDrawing();
    const left = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
    const right = d.atom({ element: "Zn", x: 160, y: 100, formalCharge: 2 });
    for (const y of [40, 70, 130, 160]) {
      const o = d.atom({ element: "O", x: 130, y, formalCharge: -1 });
      d.dative(o, left), d.dative(o, right);
    }
    const molecule = d.molecule("zn-o4-zn");
    expect(await zincCharges(molecule)).toBe(embedMolfileOf(molecule, -2));
  });

  it("goes on after an embed that fails and one that throws, from seeds not used yet", async () => {
    const { result, seeds } = await run(zincWithFourWaters(), [fails("no shape"), () => { throw new Error("the worker broke"); }, good]);
    expect(result.status).toBe("ready");
    expect(seeds).toEqual([undefined, 46, 50]);
  });

  it("goes on after a start that contradicts the drawing", async () => {
    let checks = 0;
    const { result, seeds } = await run(zincWithFourWaters(), [good, good], { checkStereo: () => (checks += 1) === 1 ? "C1 is mirrored" : undefined });
    expect(result.status).toBe("ready");
    expect(seeds).toEqual([undefined, 46]);
  });

  it("gives the first start's own reason when four can't be used", async () => {
    const { result, seeds, inputs } = await run(zincWithFourWaters(), ["first", "second", "third", "fourth"].map(fails));
    expect(result).toEqual({ status: "unavailable", reason: "first" });
    expect(seeds).toEqual([undefined, 46, 50, 54]);
    expect(inputs.map(input => input.fallback)).toEqual([false, false, false, false]);
  });

  it("asks for RDKit's shape alone for a zinc complex, never for another molecule", async () => {
    const zinc = await run(zincWithFourWaters(), [good]);
    expect(zinc.inputs.map(input => input.fallback)).toEqual([false]);
    const plain = await run(drawSmiles(await ensureRdkit(), "CCO"), [good]);
    expect(plain.inputs.map(input => "fallback" in input)).toEqual([false]);
  });

  it("begins none later than 20 seconds after the first", async () => {
    let now = 5_000;
    const slow = (ms: number, reason: string): Start => () => { now += ms; return failed(reason); };
    const { result, seeds } = await run(zincWithFourWaters(), [slow(14_000, "first"), slow(6_000, "second"), slow(1, "third")], { clock: () => now });
    expect(result).toEqual({ status: "unavailable", reason: "first" });
    expect(seeds).toEqual([undefined, 46, 50]);
  });

  it("names the stereo problem when every start contradicts the drawing", async () => {
    const { result, seeds } = await run(zincWithFourWaters(), [good, good, good, good], { checkStereo: () => "C1 is mirrored" });
    expect(result).toEqual({ status: "unavailable", reason: "the shape doesn't match the drawing: C1 is mirrored" });
    expect(seeds).toEqual([undefined, 46, 50, 54]);
  });

  it("names RDKit as unavailable when every start is refused for that", async () => {
    const { result } = await run(zincWithFourWaters(), [1, 2, 3, 4].map(() => fails("RDKit is unavailable")));
    expect(result).toEqual({ status: "unavailable", reason: "RDKit is unavailable" });
  });

  it("ends when the view closes", async () => {
    const closing = new AbortController();
    const { result, seeds } = await run(zincWithFourWaters(), [fails("first"), () => { closing.abort(); throw new Error("stopped"); }],
      { signal: closing.signal });
    expect(result).toEqual({ status: "unavailable", reason: "the view closed" });
    expect(seeds).toEqual([undefined, 46]);
  });

  it("a molecule without zinc gets one embed, whether it can be used or not", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "CCO");
    const asked = [{ molfile: serializeEngine3dMolfile(molecule, []), originalAtomCount: 3 }];
    const contradicted = { checkStereo: () => "C1 is mirrored" };
    const cases: [Start, object, FirstModel3dShapeResult | undefined][] = [
      [good, {}, undefined], [fails("no shape"), {}, { status: "unavailable", reason: "no shape" }],
      [() => { throw new Error("the worker broke"); }, {}, { status: "unavailable", reason: "the worker broke" }],
      [good, contradicted, { status: "unavailable", reason: "the shape doesn't match the drawing: C1 is mirrored" }]
    ];
    for (const [start, options, expected] of cases) {
      const { result, inputs } = await run(molecule, [start], options);
      if (expected) expect(result).toEqual(expected);
      else expect(result.status).toBe("ready");
      expect(inputs).toStrictEqual(asked);
    }
  });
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

  it("embeds from seed 42 unless asked for another", async () => {
    const embedded = { embed: { status: "ok" } } as unknown as Generate3DConformerResult;
    const answer: Attempt = handlers => handlers.onEmbedded(embedded);
    const { client: worker, calls } = client([answer, answer]);
    const molfile = "\n  ChemDraft\n\n  0  0\nM  END\n";
    await conformerWorkerEmbed(() => worker)({ ...input, molfile }, signal);
    await conformerWorkerEmbed(() => worker)({ ...input, molfile, seed: 46 }, signal);
    // The worker keeps a shape per text, so the second one's differs, in its comment line alone.
    expect(calls.map(call => call[0])).toEqual([molfile, "\n  ChemDraft\nseed 46\n  0  0\nM  END\n"]);
    expect(calls.map(call => call[2])).toEqual([42, 46].map(seed => ({ optimize: "none", seed, embedCandidates: 4 })));
  });

  it("asks the worker for RDKit's shape alone only when told to", async () => {
    const embedded = { embed: { status: "ok" } } as unknown as Generate3DConformerResult;
    const answer: Attempt = handlers => handlers.onEmbedded(embedded);
    const { client: worker, calls } = client([answer, answer]);
    await conformerWorkerEmbed(() => worker)({ ...input, molfile: "a" }, signal);
    await conformerWorkerEmbed(() => worker)({ ...input, molfile: "b", fallback: false }, signal);
    expect(calls.map(call => call[2])).toEqual([
      { optimize: "none", seed: 42, embedCandidates: 4 }, { optimize: "none", seed: 42, embedCandidates: 4, fallback: false }
    ]);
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
