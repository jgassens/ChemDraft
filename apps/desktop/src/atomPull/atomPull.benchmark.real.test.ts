// The atom-pull measurement (docs/benchmarks/atom-pull.md): the molecules below on the real engine module
// (in a Node stand-in for its worker), hydrogens from the app's conformer worker runtime, pulls of 1, 2
// and 4 A in three directions on four atoms (a ring atom and an added hydrogen among them), out and back
// to the start, 2 A pulls let go at the far end, and for some the pulls that would turn a center, a
// double bond, an axis or a ring nitrogen over. Every different reported shape is judged once: every stereo element of
// the whole structure against the opening shape (`atomPullStereoJudge`), the drawing's own strict check,
// the held centers, atoms on top of each other and stretched bonds. It fails on a molecule that doesn't
// open, an out-and-back pull that doesn't come home, more than a tenth of its releases put back, a
// settled overlap or badly stretched settled bond, and any stereo change. Opt-in, minutes long:
// `node scripts/atom-pull-benchmark.mjs`.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { Engine3DPullHold } from "@chemdraft/engine3d-api";
import { ensureRdkit, resetRdkitForTesting, type RdkitJsMol, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { openAtomPull, type AtomPullState, type AtomPullTrace, type AtomPullVec3 } from "./atomPullController";
import { changedElements, judgeMolfile, stereoJudge } from "./atomPullStereoJudge";
import {
  drawSmiles, inProcessHydrogenPlacer, manualFrames, mirrored, moduleTransport, otherKekule, pullAlong, recordingTransport,
  relabel, spin3dShape, straightPath, strictStereoCheck
} from "./atomPullTestKit";
import { molfileAtomSymbols } from "./engineInput";
import { lockedCenterChange, lockedCenters } from "./lockedCenters";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const RUN = process.env.ATOM_PULL_BENCHMARK === "1";

/** Extra pulls for a case: the atom, and where to take it (and a third as far again). */
type Turns = (shape: Float64Array, hydrogenOn: (atom: number) => number) => [number, AtomPullVec3][];
type Case = {
  name: string; smiles: string; labels?: Record<number, string>; flipRing?: number[]; turns?: Turns;
  /** Why it can't be pulled at all. */
  unavailable?: string;
  /** Why more than a tenth of its releases may be put back. */
  sticks?: string;
  /** Nitrogens a cage holds that RDKit's smallest rings don't show (docs/benchmarks/atom-pull.md). */
  caged?: number[];
  /** Also aim each three-bonded nitrogen, and each of its neighbors, straight through to the other side. */
  aimAtNitrogens?: boolean;
};

const at = (shape: Float64Array, atom: number): AtomPullVec3 => [shape[3 * atom]!, shape[3 * atom + 1]!, shape[3 * atom + 2]!];
/** Each ligand of a center to the other side of the plane through it and the other two, and the center through. */
const throughCenter = ([center, a, b, c]: readonly [number, number, number, number]): Turns => shape => [
  [a, mirrored(shape, a, [center, b, c])], [b, mirrored(shape, b, [center, a, c])], [c, mirrored(shape, c, [center, a, b])],
  [center, mirrored(shape, center, [a, b, c])]
];
/** Atoms taken across the plane through three others. */
const across = (...moves: [number, [number, number, number]][]): Turns => shape =>
  moves.map(([atom, plane]) => [atom, mirrored(shape, atom, plane)]);
const CAGE = "pulls aim its nitrogens through their planes, which the cage forbids";
const THREE_RING = "UFF's energy of the opening shape is beyond the display range";
const CASES: Case[] = [
  { name: "ethanol", smiles: "CCO" },
  { name: "cyclohexane", smiles: "C1CCCCC1" },
  { name: "menthol", smiles: "CC(C)[C@@H]1CC[C@@H](C)C[C@H]1O" },
  { name: "beta-D-glucose", smiles: "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O" },
  { name: "caffeine", smiles: "Cn1cnc2c1c(=O)n(C)c(=O)n2C" },
  { name: "(S)-ibuprofen", smiles: "CC(C)Cc1ccc(cc1)[C@H](C)C(=O)O" },
  { name: "testosterone", smiles: "C[C@]12CC[C@H]3[C@@H](CCC4=CC(=O)CC[C@]34C)[C@@H]1CC[C@@H]2O" },
  { name: "atorvastatin", smiles: "CC(C)c1c(C(=O)Nc2ccccc2)c(-c2ccccc2)c(-c2ccc(F)cc2)n1CC[C@@H](O)C[C@@H](O)CC(=O)O" },
  { name: "penicillin G", smiles: "CC1(C)S[C@@H]2[C@H](NC(=O)Cc3ccccc3)C(=O)N2[C@H]1C(=O)O", aimAtNitrogens: true },
  { name: "morphine", smiles: "CN1CC[C@]23c4c5ccc(O)c4O[C@H]2[C@@H](O)C=C[C@H]3[C@H]1C5" },
  { name: "strychnine", smiles: "C1CN2CC3=CCO[C@H]4CC(=O)N5[C@H]6[C@H]4[C@H]3C[C@H]2[C@@]61C7=CC=CC=C75", aimAtNitrogens: true, caged: [2] },
  { name: "Leu-enkephalin", smiles: "N[C@@H](Cc1ccc(O)cc1)C(=O)NCC(=O)NCC(=O)N[C@@H](Cc1ccccc1)C(=O)N[C@@H](CC(C)C)C(=O)O" },
  {
    name: "paclitaxel",
    smiles: "CC1=C2[C@H](C(=O)[C@@]3([C@H](C[C@@H]4[C@]([C@H]3[C@@H]([C@@](C2(C)C)(C[C@@H]1OC(=O)[C@@H]([C@H](c5ccccc5)NC(=O)c6ccccc6)O)O)OC(=O)c7ccccc7)(CO4)OC(=O)C)O)C)OC(=O)C"
  },
  {
    name: "cyclosporin A",
    smiles: "CC[C@H]1C(=O)N(CC(=O)N([C@H](C(=O)N[C@H](C(=O)N([C@H](C(=O)N[C@H](C(=O)N[C@@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N1)[C@@H]([C@H](C)C/C=C/C)O)C)C(C)C)C)CC(C)C)C)CC(C)C)C)C)C)CC(C)C)C)C(C)C)CC(C)C)C)C"
  },
  { name: "Tröger's base", smiles: "Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3", aimAtNitrogens: true },
  {
    name: "1-methylbicyclo[2.1.0]pentane", smiles: "C[C@@]12CC[C@@H]1C2",
    sticks: "the two rings are so strained that the engine's settle refuses every release, as it would invert or flatten a stereocenter"
  },
  { name: "(E)-cinnamic acid", smiles: "OC(=O)/C=C/c1ccccc1" },
  { name: "L-alanine zwitterion", smiles: "C[C@H]([NH3+])C(=O)[O-]" },
  { name: "TEMPO (radical)", smiles: "CC1(C)CCCC(C)(C)N1[O]" },
  { name: "aza Tröger's base", smiles: "Cc1ccc2c(c1)CN3c4ncc(C)cc4CN2C3", aimAtNitrogens: true },
  { name: "aza Tröger's base, other Kekulé", smiles: "Cc1ccc2c(c1)CN3c4ncc(C)cc4CN2C3", flipRing: [9, 10, 11, 12, 14, 15] },
  { name: "quinolizidine", smiles: "C1CCN2CCCCC2C1", aimAtNitrogens: true },
  { name: "quinuclidine", smiles: "C1CN2CCC1CC2", aimAtNitrogens: true },
  { name: "labels OH, NH2, Me", smiles: "CC(O)CCN", labels: { 0: "Me", 2: "OH", 5: "NH2" } },
  { name: "anisole, label OMe", smiles: "Oc1ccccc1", labels: { 0: "OMe" } },
  { name: "label Ph", smiles: "Cc1ccccc1O", labels: { 0: "Ph" } },
  { name: "label CO2H", smiles: "OCCc1ccccc1", labels: { 0: "CO2H" } },
  { name: "label R1", smiles: "OC[C@@H](N)C", labels: { 0: "R1" } },
  { name: "sugar, labels OMe and OAc", smiles: "O[C@@H]1O[C@H](CO)[C@@H](O)[C@H](O)[C@H]1O", labels: { 0: "OMe", 5: "OAc" } },
  // Undrawn centers and double bonds beside labels, which the engine must tell apart.
  { name: "undrawn, label Ph beside CH3", smiles: "CC(O)C", labels: { 3: "Ph" }, turns: throughCenter([1, 0, 2, 3]) },
  { name: "undrawn, label OMe beside OH", smiles: "OC(O)CC", labels: { 0: "OMe" }, turns: throughCenter([1, 0, 2, 3]) },
  { name: "undrawn, label CO2H beside CH2OH", smiles: "OCC(C)C", labels: { 4: "CO2H" }, turns: throughCenter([2, 1, 3, 4]) },
  { name: "undrawn, labels Et and OMe", smiles: "CC(O)C", labels: { 2: "OMe", 3: "Et" }, turns: throughCenter([1, 0, 2, 3]) },
  { name: "wedged, label Ph", smiles: "C[C@H](O)C", labels: { 3: "Ph" }, turns: throughCenter([1, 0, 2, 3]) },
  {
    name: "alkene, labels Ph and Et", smiles: "CC(C)=CC", labels: { 0: "Ph", 2: "Et" },
    turns: shape => [[0, at(shape, 2)], [2, at(shape, 0)]]
  },
  // Sulfur, phosphorus and axes.
  { name: "methyl phenyl sulfoxide, undrawn", smiles: "CS(=O)c1ccccc1", turns: across([2, [1, 0, 3]], [1, [0, 2, 3]]) },
  { name: "methyl phenyl sulfoxide, drawn", smiles: "C[S@](=O)c1ccccc1", turns: across([2, [1, 0, 3]], [1, [0, 2, 3]]) },
  { name: "methylphenylpropylphosphine", smiles: "CCCP(C)c1ccccc1", turns: across([4, [3, 2, 5]], [3, [2, 4, 5]]) },
  {
    name: "penta-2,3-diene", smiles: "CC=C=CC",
    turns: (shape, hydrogenOn) => across([0, [1, 3, 4]], [4, [3, 1, 0]], [hydrogenOn(1), [1, 3, 4]])(shape, hydrogenOn)
  },
  {
    name: "2,2'-dimethyl-6,6'-dimethoxybiphenyl", smiles: "COc1cccc(C)c1-c1c(C)cccc1OC",
    turns: across([7, [9, 10, 15]], [11, [8, 2, 6]], [1, [9, 10, 15]])
  },
  // Ring nitrogens that turn over freely, and caged ones that do not.
  { name: "julolidine", smiles: "c1cc2c3c(c1)CCCN3CCC2", aimAtNitrogens: true },
  { name: "lilolidine", smiles: "c1cc2c3c(c1)CCN3CCC2", aimAtNitrogens: true },
  { name: "fused enamine", smiles: "C1CCN2C=CCCC2C1", aimAtNitrogens: true },
  { name: "hexahydropyridoquinoline", smiles: "C1CCN2CCCC3=CC=CC1=C23", aimAtNitrogens: true },
  { name: "fused indoline", smiles: "c1ccc2c(c1)CC1CCCCN21", aimAtNitrogens: true },
  { name: "hexahydropyrroloindole", smiles: "c1ccc2c(c1)CC1CCCN21", aimAtNitrogens: true },
  { name: "benzoquinuclidine", smiles: "c1ccc2c(c1)C1CCN2CC1", aimAtNitrogens: true },
  { name: "DABCO", smiles: "C1CN2CCN1CC2", aimAtNitrogens: true, sticks: CAGE },
  { name: "hexamethylenetetramine", smiles: "C1N2CN3CN1CN(C2)C3", aimAtNitrogens: true, sticks: CAGE },
  { name: "2-quinuclidone", smiles: "O=C1CN2CCC1CC2", aimAtNitrogens: true },
  { name: "ethano-bridged Tröger's base", smiles: "c1ccc2c(c1)CN1CCN2Cc2ccccc21", aimAtNitrogens: true, sticks: CAGE },
  { name: "carbapenem core", smiles: "O=C1C[C@@H]2CC=C(C(=O)O)N12", aimAtNitrogens: true },
  { name: "cephem core", smiles: "O=C1C[C@@H]2SCC=C(C(=O)O)N12", aimAtNitrogens: true },
  { name: "azirino-indoline", smiles: "c1ccc2c(c1)CC1CN12", unavailable: THREE_RING },
  { name: "1-azabicyclo[3.1.0]hex-2-ene", smiles: "C1C=CN2CC12", unavailable: THREE_RING },
  { name: "bicyclo[3.3.1] lactam", smiles: "O=C1CCC2CCCN1C2", aimAtNitrogens: true },
  { name: "bicyclo[4.3.1] lactam", smiles: "O=C1CCCC2CCCN1C2", aimAtNitrogens: true },
  { name: "pyrrolo[2,1-a]isoquinoline", smiles: "c1ccc2c(c1)C=Cn1cccc1-2", aimAtNitrogens: true },
  { name: "isoindoline fused to piperidine", smiles: "c1ccc2c(c1)CN1CCCCC21", aimAtNitrogens: true },
  { name: "sparteine", smiles: "C1CCN2C[C@@H]3C[C@H]([C@H]2C1)CN1CCCC[C@@H]13", aimAtNitrogens: true }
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
  name: string; atoms: number; available: string; hydrogensMs?: number; engineMs?: number;
  frames: number; medianMs?: number; p95Ms?: number; pulls: number; atPointer: number;
  held: Partial<Record<Engine3DPullHold | "stereo" | "catching-up" | "no gap", number>>;
  returned: number; outAndBack: number; releases: number; putBack: number; putBackReasons: string[];
  refusedFrames: number; refusals: Record<string, number>;
  /** Of the releases, those of pulls aimed through a plane, and how many of them were put back. */
  aimed: number; aimedPutBack: number;
  /** Ring nitrogens the judge counts, and the engine's answers with `energy: null`, by request and report. */
  nitrogens: number; noEnergy: Record<string, number>;
  /** Stereo elements the opening shape has, those the engine said it doesn't hold, and those that changed. */
  elements: number; unheld: number; changed: Record<string, number>;
  shapes: number; stereoBreaks: number;
  /** Different shapes shown during pulls, and settled ones (after opening and after each release). */
  pulling: Geometry; settled: Geometry;
}

/** Atoms closer than OVERLAP: two hydrogens of one atom, and any other two not bonded to each other. */
interface Contacts { shapes: number; closest: number; pair: string }
interface Geometry { shapes: number; hydrogenPairs: Contacts; others: Contacts; stretched: number; maxStretch: number }
const contacts = (): Contacts => ({ shapes: 0, closest: Infinity, pair: "" });
const geometry = (): Geometry => ({ shapes: 0, hydrogenPairs: contacts(), others: contacts(), stretched: 0, maxStretch: 1 });

/** Covalent radii in Angstrom (Cordero 2008), for the elements these molecules have. */
const RADII: Record<string, number> = { C: 0.76, N: 0.71, O: 0.66, S: 1.05 };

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

  it.each(CASES)("$name", { timeout: 900_000 }, async ({ smiles, labels, flipRing, name, turns, sticks, caged, aimAtNitrogens, unavailable }) => {
    const plain = drawSmiles(rdkit, smiles);
    const drawn = flipRing ? otherKekule(plain, flipRing) : plain;
    const molecule = labels ? relabel(drawn, labels) : drawn;
    const coords = await spin3dShape(molecule);
    const strict = await strictStereoCheck(molecule);
    const frames = manualFrames();
    const noEnergy: Record<string, number> = {};
    const recorder = recordingTransport(moduleTransport(), message => {
      const { eventType, energy, forceField, requestType } = message as typeof message &
        { eventType?: string; energy?: number | null; forceField?: { status: string; warning?: string } };
      if (eventType !== "energyChanged" || energy !== null) return;
      const key = `${requestType} ${forceField?.status}${forceField?.warning ? ", with a warning" : ""}`;
      noEnergy[key] = (noEnergy[key] ?? 0) + 1;
    });
    const traces: AtomPullTrace[] = [];
    const opening = await openAtomPull({
      molecule, coords, checkStereo: strict, placeHydrogens: inProcessHydrogenPlacer(), transport: recorder.transport,
      engineStatus: async () => undefined, scheduleFrame: frames.schedule, trace: event => traces.push(event)
    });
    const row: Row = {
      name, atoms: molecule.atoms.length, available: "yes", frames: 0, pulls: 0, atPointer: 0, held: {},
      returned: 0, outAndBack: 0, releases: 0, putBack: 0, putBackReasons: [], refusedFrames: 0, refusals: {},
      elements: 0, unheld: 0, changed: {}, shapes: 0, stereoBreaks: 0, aimed: 0, aimedPutBack: 0, nitrogens: 0, noEnergy,
      pulling: geometry(), settled: geometry()
    };
    rows.push(row);
    if (opening.status !== "ready") {
      row.available = `no (${opening.code}: ${opening.reason})`;
      console.log(JSON.stringify(row));
    }
    if (unavailable) return expect(row.available, unavailable).toMatch(/not finite/);
    expect(row.available).toBe("yes");
    const session = (opening as Extract<typeof opening, { status: "ready" }>).session;
    const open = traces.find((event): event is Extract<AtomPullTrace, { kind: "open" }> => event.kind === "open")!;
    Object.assign(row, { atoms: session.atomCount, hydrogensMs: open.hydrogensMs, engineMs: open.engineMs });
    const start = Float64Array.from([...session.state.drawn, ...session.state.hydrogens]);
    const count = molecule.atoms.length;
    const sentMolfile = (recorder.requests[0] as unknown as { input: { molfile: string } }).input.molfile;
    const read = stereoJudge(rdkit, judgeMolfile(sentMolfile, molecule, session.standInAtoms), start, caged);
    const openingElements = read(start);
    Object.assign(row, { elements: openingElements.size, unheld: session.unheldStereo.length,
      nitrogens: [...openingElements.keys()].filter(key => key.startsWith("nitrogen")).length });
    const sent = molfileAtomSymbols(sentMolfile);
    const locked = lockedCenters(molecule, session.state.hydrogenParents, start, session.unheldStereo);
    const bonds: [number, number, number][] = [
      ...molecule.bonds.map(bond => [molecule.atoms.findIndex(a => a.id === bond.fromAtomId), molecule.atoms.findIndex(a => a.id === bond.toAtomId)] as [number, number]),
      ...session.state.hydrogenParents.map((parent, h) => [parent, count + h] as [number, number])
    ].map(([a, b]) => {
      const opened = Math.hypot(...[0, 1, 2].map(axis => start[3 * a + axis]! - start[3 * b + axis]!));
      // Spin 3D puts a placeholder far too close (about 0.85 A), so a stand-in's bond is judged against
      // the length it should have.
      const standsIn = b < count && (session.standInAtoms.includes(a) || session.standInAtoms.includes(b));
      return [a, b, standsIn ? Math.max(opened, RADII[sent[a]!]! + RADII[sent[b]!]!) : opened];
    });
    const bonded = new Set(bonds.map(([a, b]) => `${Math.min(a, b)}-${Math.max(a, b)}`));
    const symbol = (atom: number) => atom < count ? molecule.atoms[atom]!.element : "H";
    const parentOf = (atom: number) => atom < count ? undefined : session.state.hydrogenParents[atom - count];
    const seen = { all: new Set<string>(), pulling: new Set<string>(), ready: new Set<string>() };
    const judge = (state: AtomPullState) => {
      const shape = Float64Array.from([...state.drawn, ...state.hydrogens]);
      const key = createHash("sha1").update(new Uint8Array(shape.buffer)).digest("base64");
      if (!seen.all.has(key)) {
        seen.all.add(key);
        row.shapes += 1;
        const changed = changedElements(openingElements, read(shape));
        for (const element of changed) row.changed[element] = (row.changed[element] ?? 0) + 1;
        if (changed.length || strict(state.drawn) || lockedCenterChange(molecule, locked, shape)) row.stereoBreaks += 1;
      }
      if (state.phase !== "ready" && state.phase !== "pulling") return;
      if (seen[state.phase].has(key)) return;
      seen[state.phase].add(key);
      const kind = state.phase === "ready" ? row.settled : row.pulling;
      kind.shapes += 1;
      let worst = 1;
      for (const [a, b, rest] of bonds) {
        worst = Math.max(worst, Math.hypot(...[0, 1, 2].map(axis => shape[3 * a + axis]! - shape[3 * b + axis]!)) / rest);
      }
      kind.maxStretch = Math.max(kind.maxStretch, worst);
      if (worst > STRETCHED) kind.stretched += 1;
      const found = { hydrogenPairs: false, others: false };
      const n = shape.length / 3;
      for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
        if (bonded.has(`${a}-${b}`)) continue;
        const d = Math.hypot(shape[3 * a]! - shape[3 * b]!, shape[3 * a + 1]! - shape[3 * b + 1]!, shape[3 * a + 2]! - shape[3 * b + 2]!);
        const which = parentOf(a) !== undefined && parentOf(a) === parentOf(b) ? "hydrogenPairs" : "others";
        if (d < kind[which].closest) { kind[which].closest = d; kind[which].pair = `${symbol(a)}${a + 1}-${symbol(b)}${b + 1}`; }
        if (d < OVERLAP) found[which] = true;
      }
      if (found.hydrogenPairs) kind.hydrogenPairs.shapes += 1;
      if (found.others) kind.others.shapes += 1;
    };
    judge(session.state);
    session.subscribe(judge);
    const atEnd = (state: AtomPullState) => {
      row.pulls += 1;
      if (state.gap && state.gap.distance <= AT_POINTER) row.atPointer += 1;
      else {
        const why = state.gap ? state.gap.heldBy ?? "catching-up" : "no gap";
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
    const releases = () => traces.filter((event): event is Extract<AtomPullTrace, { kind: "settle" }> =>
      event.kind === "settle" && event.outcome !== "cancelled");
    const ordinary = releases().length;
    const hydrogenOn = (atom: number) => count + session.state.hydrogenParents.indexOf(atom);
    const atNitrogens = !aimAtNitrogens ? [] : molecule.atoms.flatMap((atom, index) => {
      const near = molecule.bonds.flatMap(bond => [bond.fromAtomId, bond.toAtomId].includes(atom.id)
        ? [molecule.atoms.findIndex(a => a.id === (bond.fromAtomId === atom.id ? bond.toAtomId : bond.fromAtomId))] : []);
      return atom.element === "N" && near.length === 3
        ? throughCenter([index, ...near] as [number, number, number, number])(start, hydrogenOn) : [];
    });
    for (const [atom, target] of [...turns?.(start, hydrogenOn) ?? [], ...atNitrogens]) {
      // Toward the other side and a third as far again: out and back, then out and let go.
      for (const letGoThere of [false, true]) {
        session.grab(atom);
        const from = session.state.heldPosition!;
        const direction = [target[0] - from[0], target[1] - from[1], target[2] - from[2]] as const;
        const out = straightPath(from, direction, Math.hypot(...direction) * 4 / 3);
        atEnd(await pullAlong(session, frames, out, REST_FRAMES));
        if (!letGoThere) {
          const home = await pullAlong(session, frames, [...out.slice(0, -1).reverse(), from], REST_FRAMES);
          row.outAndBack += 1;
          if (home.heldPosition && Math.hypot(...home.heldPosition.map((v, i) => v - from[i]!)) <= AT_POINTER) row.returned += 1;
        }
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
    const settles = releases();
    row.aimed = settles.length - ordinary;
    row.aimedPutBack = settles.slice(ordinary).filter(event => event.outcome === "put-back").length;
    const putBacks = settles.filter(event => event.outcome === "put-back");
    row.releases = settles.length;
    row.putBack = putBacks.length;
    row.putBackReasons = [...new Set(putBacks.map(event => event.reason ?? ""))];
    console.log(JSON.stringify(row));
    expect(row.stereoBreaks, "stereo breaks").toBe(0);
    if (!sticks) expect(row.putBack, `put back of ${row.releases} releases`).toBeLessThanOrEqual(row.releases / 10);
    expect(row.returned, "out-and-back pulls that came home").toBe(row.outAndBack);
    expect(row.settled.hydrogenPairs.shapes + row.settled.others.shapes, "settled shapes with an overlap").toBe(0);
    expect(row.settled.maxStretch, "worst settled bond stretch").toBeLessThanOrEqual(STRETCHED);
    expect(row.held["no gap"], "pulls lost").toBeUndefined();
  });
});
