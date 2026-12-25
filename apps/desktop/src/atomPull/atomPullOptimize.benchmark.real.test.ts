// Opt-in optimization benchmark (ATOM_PULL_OPTIMIZE_BENCHMARK=1), real module and RDKit embedded seeds.
// Node's default session pacer waits 16 ms between chunks, as a display frame does.
import { generate3DConformerProgressive, ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { openAtomPull, type AtomPullTrace } from "./atomPullController";
import { directHydrogenPlacer, drawSmiles, moduleTransport, strictStereoCheck } from "./atomPullTestKit";

const RUN = process.env.ATOM_PULL_OPTIMIZE_BENCHMARK === "1";
const LIMIT = { timeout: 600_000 };
const CASES: [string, string][] = [
  ["(S)-ibuprofen", "CC(C)Cc1ccc(cc1)[C@H](C)C(=O)O"],
  ["caffeine", "Cn1cnc2c1c(=O)n(C)c(=O)n2C"],
  ["testosterone", "C[C@]12CC[C@H]3[C@@H](CCC4=CC(=O)CC[C@]34C)[C@@H]1CC[C@@H]2O"],
  ["cyclosporin A", "CC[C@H]1C(=O)N(CC(=O)N([C@H](C(=O)N[C@H](C(=O)N([C@H](C(=O)N[C@H](C(=O)N[C@@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N1)[C@@H]([C@H](C)C/C=C/C)O)C)C(C)C)C)CC(C)C)C)CC(C)C)C)C(C)C)C)C(C)C)C)C(C)C)CC(C)C)C)C"],
  ["300-atom peptide", ""]
];
const selected = new Set((process.env.ATOM_PULL_OPTIMIZE_CASES ?? "").split(",").filter(Boolean));
let placeHydrogens: Awaited<ReturnType<typeof directHydrogenPlacer>>;
beforeAll(async () => {
  if (!RUN) return;
  installNodeRdkitModuleLoader();
  await ensureRdkit();
  placeHydrogens = await directHydrogenPlacer();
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

describe.runIf(RUN)("optimization by molecule size", () => {
  it.each(CASES.filter(([name]) => selected.size === 0 || selected.has(name)))("%s", LIMIT, async (name, source) => {
    // 41 glycines and one alanine: 170 drawn atoms, 130 added hydrogens, exactly 300 atoms and 299 bonds.
    const smiles = source || `${Array.from({ length: 42 }, (_, i) => i === 20 ? "N[C@@H](C)C(=O)" : "NCC(=O)").join("")}O`;
    const rdkit = await ensureRdkit();
    const molecule = drawSmiles(rdkit, smiles);
    const { embedded } = await generate3DConformerProgressive(
      { molfile: serializeEngine3dMolfile(molecule, []), originalAtomCount: molecule.atoms.length },
      { optimize: "none", seed: 42, embedCandidates: 4 });
    expect(embedded.embed.status).toBe("ok");
    const coords = embedded.mapping.coords3dByOriginalAtom;
    const traces: AtomPullTrace[] = [];
    const opening = await openAtomPull({
      molecule, coords, checkStereo: await strictStereoCheck(molecule), placeHydrogens, transport: moduleTransport(),
      engineStatus: async () => undefined, trace: event => traces.push(event),
      timeouts: { startMs: 120_000, hydrogensMs: 120_000, frameMs: 120_000, settleMs: 120_000 }
    });
    if (opening.status !== "ready") throw new Error(opening.reason);
    const { session } = opening;
    expect(session.atomCount).toBe(name === "300-atom peptide" ? 300 : session.atomCount);
    const started = performance.now();
    session.optimize();
    const after = await session.whenIdle();
    const wallMs = performance.now() - started;
    session.close();
    expect(after.phase).toBe("ready");
    expect(after.optimizationStopReason).toBeDefined();
    const chunks = traces.flatMap(event => event.kind === "optimize" ? [event] : []);
    const frameMs = chunks.map(chunk => chunk.ms);
    console.log(`ATOM_PULL_OPTIMIZE ${JSON.stringify({
      name, drawnAtoms: molecule.atoms.length, atoms: session.atomCount, frames: chunks.length,
      iterations: chunks.reduce((sum, chunk) => sum + chunk.iterations, 0),
      frameMedianMs: +median(frameMs).toFixed(2), frameP95Ms: +p95(frameMs).toFixed(2),
      engineMs: Math.round(frameMs.reduce((sum, ms) => sum + ms, 0)), wallMs: Math.round(wallMs),
      stopReason: after.optimizationStopReason, reason: after.optimizationReason
    })}`);
  });
});
