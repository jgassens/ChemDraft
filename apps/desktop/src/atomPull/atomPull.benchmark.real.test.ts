// The atom-pull measurement (docs/benchmarks/atom-pull.md): about 20 molecules on the real engine module,
// hydrogens from the app's conformer worker runtime, pulls of 1, 2 and 4 A in three directions on four
// atoms (a ring atom and an added hydrogen among them), out and back to the start, and 2 A pulls let go
// at the far end. Every reported shape is judged: RDKit's CIP labels of the whole 3D shape against the
// drawing's, the drawing's own strict check, the held ring junctions, atoms on top of each other and
// stretched bonds. Opt-in, minutes long: `node scripts/atom-pull-benchmark.mjs`.
import { writeFileSync } from "node:fs";
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { Engine3DPullHold } from "@chemdraft/engine3d-api";
import { ensureRdkit, resetRdkitForTesting, type RdkitJsMol, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { openAtomPull, type AtomPullState, type AtomPullTrace } from "./atomPullController";
import {
  drawSmiles, inProcessHydrogenPlacer, manualFrames, moduleTransport, pullAlong, recordingTransport, relabel, spin3dShape,
  straightPath, strictStereoCheck
} from "./atomPullTestKit";
import { lockedCenterChange, lockedCenters } from "./lockedCenters";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const RUN = process.env.ATOM_PULL_BENCHMARK === "1";

type Case = { name: string; smiles: string; labels?: Record<number, string> };
const CASES: Case[] = [
  { name: "ethanol", smiles: "CCO" },
  { name: "cyclohexane", smiles: "C1CCCCC1" },
  { name: "menthol", smiles: "CC(C)[C@@H]1CC[C@@H](C)C[C@H]1O" },
  { name: "beta-D-glucose", smiles: "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O" },
  { name: "caffeine", smiles: "Cn1cnc2c1c(=O)n(C)c(=O)n2C" },
  { name: "(S)-ibuprofen", smiles: "CC(C)Cc1ccc(cc1)[C@H](C)C(=O)O" },
  { name: "testosterone", smiles: "C[C@]12CC[C@H]3[C@@H](CCC4=CC(=O)CC[C@]34C)[C@@H]1CC[C@@H]2O" },
  { name: "atorvastatin", smiles: "CC(C)c1c(C(=O)Nc2ccccc2)c(-c2ccccc2)c(-c2ccc(F)cc2)n1CC[C@@H](O)C[C@@H](O)CC(=O)O" },
  { name: "penicillin G", smiles: "CC1(C)S[C@@H]2[C@H](NC(=O)Cc3ccccc3)C(=O)N2[C@H]1C(=O)O" },
  { name: "morphine", smiles: "CN1CC[C@]23c4c5ccc(O)c4O[C@H]2[C@@H](O)C=C[C@H]3[C@H]1C5" },
  { name: "strychnine", smiles: "C1CN2CC3=CCO[C@H]4CC(=O)N5[C@H]6[C@H]4[C@H]3C[C@H]2[C@@]61C7=CC=CC=C75" },
  { name: "Leu-enkephalin", smiles: "N[C@@H](Cc1ccc(O)cc1)C(=O)NCC(=O)NCC(=O)N[C@@H](Cc1ccccc1)C(=O)N[C@@H](CC(C)C)C(=O)O" },
  {
    name: "paclitaxel",
    smiles: "CC1=C2[C@H](C(=O)[C@@]3([C@H](C[C@@H]4[C@]([C@H]3[C@@H]([C@@](C2(C)C)(C[C@@H]1OC(=O)[C@@H]([C@H](c5ccccc5)NC(=O)c6ccccc6)O)O)OC(=O)c7ccccc7)(CO4)OC(=O)C)O)C)OC(=O)C"
  },
  {
    name: "cyclosporin A",
    smiles: "CC[C@H]1C(=O)N(CC(=O)N([C@H](C(=O)N[C@H](C(=O)N([C@H](C(=O)N[C@H](C(=O)N[C@@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N1)[C@@H]([C@H](C)C/C=C/C)O)C)C(C)C)C)CC(C)C)C)CC(C)C)C)C)C)CC(C)C)C)C(C)C)CC(C)C)C)C"
  },
  { name: "Tröger's base", smiles: "Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3" },
  { name: "1-methylbicyclo[2.1.0]pentane", smiles: "C[C@@]12CC[C@@H]1C2" },
  { name: "(E)-cinnamic acid", smiles: "OC(=O)/C=C/c1ccccc1" },
  { name: "L-alanine zwitterion", smiles: "C[C@H]([NH3+])C(=O)[O-]" },
  { name: "TEMPO (radical)", smiles: "CC1(C)CCCC(C)(C)N1[O]" },
  { name: "labels OH, NH2, Me", smiles: "CC(O)CCN", labels: { 0: "Me", 2: "OH", 5: "NH2" } },
  { name: "label OMe", smiles: "Oc1ccc(O)cc1", labels: { 5: "OMe" } },
  { name: "label Ph (placeholder)", smiles: "Cc1ccccc1O", labels: { 0: "Ph" } }
];

const DIRECTIONS: [number, number, number][] = [[1, 0, 0], [0, -0.6, 0.8], [0.577, 0.577, -0.577]];
const DISTANCES = [1, 2, 4];
const REST_FRAMES = 30;
const AT_POINTER = 0.1;
// Judges: two atoms not bonded to each other closer than this are on top of each other; a bond longer
// than this many times its length at opening is badly stretched.
const OVERLAP = 0.7;
const STRETCHED = 1.5;

interface Row {
  name: string; heavy: number; atoms: number; available: string; hydrogensMs?: number; engineMs?: number;
  frames: number; medianMs?: number; p95Ms?: number; pulls: number; atPointer: number; held: Partial<Record<Engine3DPullHold | "stereo", number>>;
  returned: number; outAndBack: number; putBack: number; putBackReasons: string[]; refusedFrames: number; refusals: Record<string, number>;
  shapes: number; stereoBreaks: number;
  /** Shapes shown during pulls, and settled ones (after opening and after each release). */
  pulling: Geometry; settled: Geometry;
}

interface Geometry { shapes: number; overlaps: number; stretched: number; maxStretch: number; minContact: number; closestPair: string }
const geometry = (): Geometry => ({ shapes: 0, overlaps: 0, stretched: 0, maxStretch: 1, minContact: Infinity, closestPair: "" });

/** CIP labels RDKit reads: drawn-atom index to "(R)"/"(S)", bond "a-b" to "(E)"/"(Z)". */
function cipLabels(mol: RdkitJsMol, atomCount: number): Map<string, string> {
  const tags = JSON.parse((mol as RdkitJsMol & { get_stereo_tags(): string }).get_stereo_tags()) as {
    CIP_atoms?: [number, string][]; CIP_bonds?: [number, number, string][];
  };
  const labels = new Map<string, string>();
  for (const [atom, label] of tags.CIP_atoms ?? []) if (atom < atomCount && label !== "(?)") labels.set(`${atom}`, label);
  for (const [a, b, label] of tags.CIP_bonds ?? []) if (a < atomCount && b < atomCount && label !== "(?)") labels.set(`${Math.min(a, b)}-${Math.max(a, b)}`, label);
  return labels;
}

/** The engine molfile (every hydrogen an atom) with a shape's coordinates, read by RDKit as 3D. */
function shapeLabels(rdkit: RdkitMinimalModule, molfile: string, shape: ArrayLike<number>, atomCount: number): Map<string, string> | undefined {
  const lines = molfile.split("\n");
  const count = Number(lines[3]!.slice(0, 3));
  lines[1] = "  ChemDraft         3D";
  for (let i = 0; i < count; i++) {
    lines[4 + i] = [0, 1, 2].map(axis => shape[3 * i + axis]!.toFixed(4).padStart(10)).join("") + lines[4 + i]!.slice(30);
  }
  const mol = rdkit.get_mol(lines.join("\n"), JSON.stringify({ removeHs: false }));
  if (!mol) return undefined;
  try { return cipLabels(mol, atomCount); } finally { mol.delete(); }
}

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]! : undefined;
};

/** Up to four atoms: a ring atom, a stereocenter or chain atom, a terminal heavy atom, an added hydrogen. */
function pulledAtoms(molecule: MoleculeObject, atomCount: number, rdkit: RdkitMinimalModule): number[] {
  const mol = rdkit.get_mol(serializeEngine3dMolfile(molecule, []), JSON.stringify({ removeHs: false }))!;
  let rings: number[][] = [];
  try {
    const json = JSON.parse((mol as RdkitJsMol & { get_json(): string }).get_json()) as { molecules: { extensions?: { name: string; atomRings?: number[][] }[] }[] };
    rings = json.molecules[0]?.extensions?.find(e => e.name === "rdkitRepresentation")?.atomRings ?? [];
  } finally { mol.delete(); }
  const degree = molecule.atoms.map(atom => molecule.bonds.filter(b => b.fromAtomId === atom.id || b.toAtomId === atom.id).length);
  const ringAtom = rings.flat()[Math.floor(rings.flat().length / 2)];
  const terminal = degree.findIndex((d, i) => d === 1 && molecule.atoms[i]!.element !== "H");
  const middle = Math.floor(molecule.atoms.length / 2);
  return [...new Set([ringAtom, middle, terminal, atomCount - 1].filter((atom): atom is number => atom !== undefined && atom >= 0))];
}

describe.skipIf(!RUN)("atom-pull measurement", () => {
  let rdkit: RdkitMinimalModule;
  const rows: Row[] = [];
  beforeAll(async () => {
    installNodeRdkitModuleLoader();
    rdkit = await ensureRdkit();
  }, 60_000);
  afterAll(() => {
    resetRdkitForTesting();
    const out = process.env.ATOM_PULL_BENCHMARK_OUT;
    if (out) writeFileSync(out, JSON.stringify(rows, null, 2));
  });

  it.each(CASES)("$name", { timeout: 900_000 }, async ({ smiles, labels, name }) => {
    const drawn = drawSmiles(rdkit, smiles);
    const molecule = labels ? relabel(drawn, labels) : drawn;
    const coords = await spin3dShape(molecule);
    const strict = await strictStereoCheck(molecule);
    const frames = manualFrames();
    const recorder = recordingTransport(moduleTransport());
    const traces: AtomPullTrace[] = [];
    const opening = await openAtomPull({
      molecule, coords, checkStereo: strict, placeHydrogens: inProcessHydrogenPlacer(), transport: recorder.transport,
      engineStatus: async () => undefined, scheduleFrame: frames.schedule, trace: event => traces.push(event)
    });
    const row: Row = {
      name, heavy: molecule.atoms.length, atoms: molecule.atoms.length, available: "yes", frames: 0, pulls: 0, atPointer: 0, held: {},
      returned: 0, outAndBack: 0, putBack: 0, putBackReasons: [], refusedFrames: 0, refusals: {}, shapes: 0, stereoBreaks: 0,
      pulling: geometry(), settled: geometry()
    };
    rows.push(row);
    if (opening.status !== "ready") {
      row.available = `no (${opening.code}: ${opening.reason})`;
      return;
    }
    const session = opening.session;
    const open = traces.find((event): event is Extract<AtomPullTrace, { kind: "open" }> => event.kind === "open")!;
    Object.assign(row, { atoms: session.atomCount, hydrogensMs: open.hydrogensMs, engineMs: open.engineMs });
    const engineMolfile = (recorder.requests[0] as unknown as { input: { molfile: string } }).input.molfile;
    const drawnLabels = cipLabels(rdkit.get_mol(serializeEngine3dMolfile(molecule, []))!, molecule.atoms.length);
    const start = Float64Array.from([...session.state.drawn, ...session.state.hydrogens]);
    const locked = lockedCenters(molecule, session.state.hydrogenParents, start);
    const bonds: [number, number, number][] = [
      ...molecule.bonds.map(bond => [molecule.atoms.findIndex(a => a.id === bond.fromAtomId), molecule.atoms.findIndex(a => a.id === bond.toAtomId)] as [number, number]),
      ...session.state.hydrogenParents.map((parent, h) => [parent, molecule.atoms.length + h] as [number, number])
    ].map(([a, b]) => [a, b, Math.hypot(...[0, 1, 2].map(axis => start[3 * a + axis]! - start[3 * b + axis]!))]);
    const bonded = new Set(bonds.map(([a, b]) => `${Math.min(a, b)}-${Math.max(a, b)}`));
    const symbol = (atom: number) => atom < molecule.atoms.length ? molecule.atoms[atom]!.element : "H";
    let lastRevision = -1;
    const judge = (state: AtomPullState) => {
      if (state.revision === lastRevision) return;
      lastRevision = state.revision;
      const shape = Float64Array.from([...state.drawn, ...state.hydrogens]);
      row.shapes += 1;
      const read = shapeLabels(rdkit, engineMolfile, shape, molecule.atoms.length);
      const cipBreak = !read || [...drawnLabels].some(([key, label]) => read.get(key) !== label);
      if (cipBreak || strict(state.drawn) || lockedCenterChange(molecule, locked, shape)) row.stereoBreaks += 1;
      const kind = state.phase === "ready" ? row.settled : row.pulling;
      if (state.phase !== "ready" && state.phase !== "pulling") return;
      kind.shapes += 1;
      let worst = 1;
      for (const [a, b, rest] of bonds) {
        worst = Math.max(worst, Math.hypot(...[0, 1, 2].map(axis => shape[3 * a + axis]! - shape[3 * b + axis]!)) / rest);
      }
      kind.maxStretch = Math.max(kind.maxStretch, worst);
      if (worst > STRETCHED) kind.stretched += 1;
      let closest = Infinity;
      let pair = "";
      const n = shape.length / 3;
      for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
        if (bonded.has(`${a}-${b}`)) continue;
        const d = Math.hypot(shape[3 * a]! - shape[3 * b]!, shape[3 * a + 1]! - shape[3 * b + 1]!, shape[3 * a + 2]! - shape[3 * b + 2]!);
        if (d < closest) { closest = d; pair = `${symbol(a)}${a + 1}-${symbol(b)}${b + 1}`; }
      }
      if (closest < kind.minContact) { kind.minContact = closest; kind.closestPair = pair; }
      if (closest < OVERLAP) kind.overlaps += 1;
    };
    judge(session.state);
    session.subscribe(judge);
    const atEnd = (state: AtomPullState) => {
      row.pulls += 1;
      if ((state.gap?.distance ?? 0) <= AT_POINTER) row.atPointer += 1;
      else {
        const why = state.gap?.heldBy ?? "catching-up";
        row.held[why] = (row.held[why] ?? 0) + 1;
      }
    };
    for (const atom of pulledAtoms(molecule, session.atomCount, rdkit)) {
      for (const direction of DIRECTIONS) {
        for (const distance of DISTANCES) {
          session.grab(atom);
          const from = session.state.heldPosition!;
          const out = straightPath(from, direction, distance);
          atEnd(await pullAlong(session, frames, out, REST_FRAMES));
          const back = [...out.slice(0, -1).reverse(), from];
          const home = await pullAlong(session, frames, back, REST_FRAMES);
          row.outAndBack += 1;
          if (home.heldPosition && Math.hypot(...home.heldPosition.map((v, i) => v - from[i]!)) <= AT_POINTER) row.returned += 1;
          session.release();
          await session.whenIdle();
        }
        session.grab(atom);
        atEnd(await pullAlong(session, frames, straightPath(session.state.heldPosition!, direction, 2), REST_FRAMES));
        session.release();
        await session.whenIdle();
      }
    }
    session.close();
    const frameTimes = traces.flatMap(event => event.kind === "frame" ? [event.ms] : []);
    row.frames = frameTimes.length;
    row.medianMs = percentile(frameTimes, 0.5);
    row.p95Ms = percentile(frameTimes, 0.95);
    for (const event of traces) {
      if (event.kind !== "frame" || event.shown) continue;
      row.refusedFrames += 1;
      row.refusals[event.refusal ?? ""] = (row.refusals[event.refusal ?? ""] ?? 0) + 1;
    }
    const putBacks = traces.filter((event): event is Extract<AtomPullTrace, { kind: "settle" }> => event.kind === "settle" && event.outcome === "put-back");
    row.putBack = putBacks.length;
    row.putBackReasons = [...new Set(putBacks.map(event => event.reason ?? ""))];
    console.log(JSON.stringify(row));
    expect(row.stereoBreaks).toBe(0);
  });
});
