// How a pull's frames and settles grow with size (docs/benchmarks/atom-pull.md, "Size"): a peptide of
// glycine with an L-alanine every fifth residue, one chain or several copies side by side in one drawing
// (RDKit's embed times out on one chain much past 300 atoms with hydrogens on a busy machine), on the real
// engine module, hydrogens from the app's conformer worker runtime, an alpha carbon of the middle chain
// pulled 2 A out in 0.5 A steps and let go. Opt-in, minutes long: ATOM_PULL_SIZES=1.
import { ensureOclResources, generate3DConformerProgressive as oclGenerate3DConformerProgressive } from "@chemdraft/ocl-adapter";
import { generate3DConformerProgressive, ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pegTtf } from "../chemistry3d/perfFixtures";
import { SPIN3D_EMBED_CANDIDATES } from "../chemistry3d/settings";
import { effectiveRefineForceField } from "../conformerWorkerShared";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { conformerOptionsForSpin3d, DEFAULT_SPIN3D_SETTINGS } from "../spin3dSettings";
import { openAtomPull, type AtomPullTrace } from "./atomPullController";
import { drawSmiles, inProcessHydrogenPlacer, manualFrames, moduleTransport, pullAlong, straightPath, strictStereoCheck } from "./atomPullTestKit";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const RUN = process.env.ATOM_PULL_SIZES === "1";
/** Residues per chain x chains: 13 residues are 103 atoms with hydrogens, 26 are 203. */
const CASES = (process.env.ATOM_PULL_SIZES_CASES ?? "13x1,26x1,13x3,13x4,13x5,13x6,13x7,13x8,13x9")
  .split(",").map(text => text.split("x").map(Number) as [number, number]);

let placeHydrogens: ReturnType<typeof inProcessHydrogenPlacer>;
beforeAll(async () => {
  if (!RUN) return;
  installNodeRdkitModuleLoader();
  await ensureRdkit();
  placeHydrogens = inProcessHydrogenPlacer();
}, 120_000);
afterAll(() => resetRdkitForTesting());

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)]! : NaN;
};
const p95 = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]! : NaN;
};

describe.runIf(RUN)("pull frames and settles by size", () => {
  it.each(CASES)("%i residues x %i chains", async (residues, chains) => {
    const rdkit = await ensureRdkit();
    const residue = (i: number) => i % 5 === 2 ? "N[C@@H](C)C(=O)" : "NCC(=O)";
    const chainSmiles = `${Array.from({ length: residues }, (_, i) => residue(i)).join("")}O`;
    const chain = drawSmiles(rdkit, chainSmiles);
    const embedStarted = performance.now();
    const { embedded } = await generate3DConformerProgressive(
      { molfile: serializeEngine3dMolfile(chain, []), originalAtomCount: chain.atoms.length },
      { optimize: "auto", seed: 42, embedCandidates: 1 });
    expect(embedded.embed.status).toBe("ok");
    const one = embedded.mapping.coords3dByOriginalAtom;
    const embedMs = performance.now() - embedStarted;
    // The copies, in the drawing's atom order, a chain's length apart along z.
    const molecule = drawSmiles(rdkit, Array.from({ length: chains }, () => chainSmiles).join("."));
    expect(molecule.atoms.map(atom => atom.element)).toEqual(Array.from({ length: chains }, () => chain.atoms.map(atom => atom.element)).flat());
    const coords = Float64Array.from({ length: one.length * chains }, (_, i) =>
      one[i % one.length]! + (i % 3 === 2 ? 12 * Math.floor(i / one.length) : 0));
    const traces: AtomPullTrace[] = [];
    const frames = manualFrames();
    const opened = performance.now();
    const opening = await openAtomPull({
      molecule, coords, checkStereo: await strictStereoCheck(molecule), placeHydrogens, transport: moduleTransport(),
      engineStatus: async () => undefined, scheduleFrame: frames.schedule, trace: event => traces.push(event),
      timeouts: { startMs: 120_000, hydrogensMs: 120_000, frameMs: 60_000, settleMs: 120_000 }
    });
    const openMs = performance.now() - opened;
    if (opening.status !== "ready") throw new Error(opening.reason);
    const { session } = opening;
    // An alpha carbon of the middle chain: a carbon bonded to a nitrogen.
    const middle = chain.atoms.length * Math.floor(chains / 2) + Math.floor(chain.atoms.length / 2);
    const atom = molecule.atoms.findIndex((candidate, i) => i >= middle && candidate.element === "C" && molecule.bonds.some(bond =>
      [bond.fromAtomId, bond.toAtomId].includes(candidate.id) &&
      molecule.atoms.find(other => other.id === (bond.fromAtomId === candidate.id ? bond.toAtomId : bond.fromAtomId))?.element === "N"));
    expect(atom).toBeGreaterThan(0);
    session.grab(atom);
    await pullAlong(session, frames, straightPath(session.state.heldPosition!, [0.3, 1, 0.4], 2), 10);
    session.release();
    await session.whenIdle();
    session.close();
    const frameMs = traces.flatMap(event => event.kind === "frame" ? [event.ms] : []);
    const settleMs = traces.flatMap(event => event.kind === "settle" ? [event.ms] : []);
    const open = traces.find(event => event.kind === "open");
    const row = {
      residues, chains, drawn: molecule.atoms.length, withHydrogens: session.atomCount, embedMs: Math.round(embedMs),
      openMs: Math.round(openMs), hydrogensMs: open?.kind === "open" ? Math.round(open.hydrogensMs) : undefined,
      engineMs: open?.kind === "open" ? Math.round(open.engineMs) : undefined,
      frames: frameMs.length, frameMedianMs: +median(frameMs).toFixed(1), frameP95Ms: +p95(frameMs).toFixed(1),
      settleMs: settleMs.map(ms => Math.round(ms))
    };
    console.log(`ATOM_PULL_SIZE ${JSON.stringify(row)}`);
  }, 600_000);
});

// When pulling becomes available: Spin 3D's refinement, timed as the conformer worker runs it (default
// settings), on the PEG-armed tetrathiafulvalenes of the conformer performance fixtures. Refinement starts as
// the shape appears, and atoms can be pulled once it has ended.
describe.runIf(RUN)("refinement by size", () => {
  it.each([0, 2, 6, 15])("a tetrathiafulvalene with %i ethylene glycol units per arm", async repeats => {
    const molecule = drawSmiles(await ensureRdkit(), pegTtf(repeats));
    const options = conformerOptionsForSpin3d(DEFAULT_SPIN3D_SETTINGS, molecule.atoms.length);
    const input = { molfile: serializeEngine3dMolfile(molecule, []), originalAtomCount: molecule.atoms.length };
    const embedOptions = { optimize: "auto" as const, seed: options.seed, embedCandidates: SPIN3D_EMBED_CANDIDATES };
    let embedStarted = performance.now();
    let engine: "rdkit-wasm" | "openchemlib" = "rdkit-wasm";
    let progressive = await generate3DConformerProgressive(input, embedOptions);
    if (progressive.embedded.embed.status !== "ok") {
      // As the worker does: a structure RDKit can't embed goes to OpenChemLib, and is refined by it.
      engine = "openchemlib";
      await ensureOclResources();
      embedStarted = performance.now();
      progressive = await oclGenerate3DConformerProgressive(input, embedOptions);
    }
    const embedMs = performance.now() - embedStarted;
    expect(progressive.embedded.embed.status).toBe("ok");
    // A minimization blocks this thread for up to a minute: let the runner's own messages through first.
    await new Promise(resolve => setTimeout(resolve, 1000));
    const started = performance.now();
    const refined = progressive.refineFromEmbedded!(options.maxMinimiseIterations, {
      forceField: effectiveRefineForceField(options, engine)
    });
    console.log(`ATOM_PULL_REFINE ${JSON.stringify({
      heavy: molecule.atoms.length, engine, embedMs: Math.round(embedMs), refineMs: Math.round(performance.now() - started),
      cap: options.maxMinimiseIterations, status: refined.forceField?.status, iterations: refined.forceField?.iterations
    })}`);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }, 600_000);
});
