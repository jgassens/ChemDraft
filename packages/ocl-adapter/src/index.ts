/**
 * OpenChemLib 3D conformer adapter (Phase 2 — the v1 engine behind the spin tool).
 *
 * Implements the engine-neutral `ConformerGenerator3D` contract from
 * `@chemdraft/chemistry-adapter` using OpenChemLib's `ConformerGenerator` +
 * `ForceFieldMMFF94`. The conformer worker loads it, including ~1.3 MB of torsion
 * resources, during idle warm-up shortly after the document window opens or on the
 * first spin. The document window also preloads the JS module on the main thread
 * with a non-blocking dynamic import for the stereo perceiver used by rotate
 * commits. OCL totals ~2.3 MB (1.0 MB JS + 1.3 MB torsion resources); neither path
 * blocks the window from opening.
 *
 * Atom-identity discipline (verified against the live engine):
 *   1. Parse the molfile -> an OCL `Molecule` (OCL perceives drawn wedge stereo).
 *   2. Tag every parsed atom with `setAtomMapNo(i, i+1)` BEFORE handoff.
 *   3. Copy the molecule (`copyMolecule`) — `getOneConformerAsMolecule` mutates its
 *      argument IN PLACE (saturates with H, writes 3D coords), so the conformer runs
 *      on the copy and the parsed reference is never disturbed.
 *   4. Generate the conformer, optionally MMFF94-minimise.
 *   5. Rebuild the original<->engine atom map via `getAtomMapNo` (generated H carry
 *      mapNo 0) and read `getAtomX/Y/Z` into `coords3dByOriginalAtom`.
 *
 * OCL `ConformerGenerator` requires static torsion resources to be registered once
 * before use (`Resources.register*`); `init()` handles this for Node and browser.
 */

import { readerMolfile } from "@chemdraft/chem-core";
import * as OCL from "openchemlib";
import type {
  ConformerGenerator3D,
  ConformerInput,
  Generate3DConformerOptions,
  Generate3DConformerResult,
  ProgressiveConformerResult,
  ChemistryWarning
} from "@chemdraft/chemistry-adapter";

let resourcesPromise: Promise<void> | undefined;
let resourcesUrlOverride: string | undefined;
let activeTraceSink: ((event: OclConformerTraceEvent) => void) | undefined;
let traceCounter = 0;

export type OclTraceStatus = "started" | "completed" | "failed" | "info";

export interface OclConformerTraceEvent {
  spanId: string;
  stage: string;
  status: OclTraceStatus;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  atomCount?: number;
  message?: string;
  warningCount?: number;
  error?: string;
}

/** OpenChemLib version string (from the package's own constant when present). */
function oclVersion(): string {
  const v = (OCL as unknown as { version?: string }).version;
  return typeof v === "string" ? v : "unknown";
}

function oclTraceNow(): number {
  return Date.now();
}

function startOclTraceSpan(stage: string, extras: Partial<OclConformerTraceEvent> = {}) {
  const startedAt = oclTraceNow();
  const spanId = `${stage}:${++traceCounter}`;
  emitOclTrace({ ...extras, spanId, stage, status: "started", startedAt });

  return {
    complete(extra: Partial<OclConformerTraceEvent> = {}) {
      const endedAt = oclTraceNow();
      emitOclTrace({
        ...extras,
        ...extra,
        spanId,
        stage,
        status: "completed",
        startedAt,
        endedAt,
        durationMs: Math.max(0, endedAt - startedAt)
      });
    },
    fail(error: unknown, extra: Partial<OclConformerTraceEvent> = {}) {
      const endedAt = oclTraceNow();
      emitOclTrace({
        ...extras,
        ...extra,
        spanId,
        stage,
        status: "failed",
        startedAt,
        endedAt,
        durationMs: Math.max(0, endedAt - startedAt),
        error: error instanceof Error ? error.message : String(error)
      });
    }
  };
}

function emitOclTrace(event: OclConformerTraceEvent): void {
  activeTraceSink?.(event);
}

/**
 * Browser/Tauri bundles MUST call this before the first conformer generation.
 * `registerFromUrl()` with no argument fetches `resources.json` relative to the
 * OCL module's URL — which, in a bundled Vite app, is a hashed chunk and 404s.
 * The Vite recipe (see the Phase 4 spec in docs/architecture/3d-spin-flatten.md):
 *
 *   import oclResourcesUrl from "openchemlib/dist/resources.json?url";
 *   setOclResourcesUrl(oclResourcesUrl);
 *
 * No-op concern in Node: the Node path reads the file from disk and ignores this.
 */
export function setOclResourcesUrl(url: string): void {
  resourcesUrlOverride = url;
}

export async function withOclConformerTrace<T>(
  sink: (event: OclConformerTraceEvent) => void,
  run: () => Promise<T>
): Promise<T> {
  const previous = activeTraceSink;
  activeTraceSink = sink;
  try {
    return await run();
  } finally {
    activeTraceSink = previous;
  }
}

/**
 * Register OCL's static torsion resources exactly once. In Node the bundled
 * `resources.json` is read synchronously from disk; in a browser/Tauri bundle the
 * URL set via `setOclResourcesUrl` is fetched (falling back to OCL's
 * module-relative default, which only works unbundled).
 */
export function ensureOclResources(): Promise<void> {
  // Cache the in-flight registration promise so two concurrent first callers don't BOTH pass
  // a "not yet registered" check and register the torsion tables twice (a TOCTOU race, since
  // registration awaits). On failure, clear the cache so a later call can retry.
  if (!resourcesPromise) {
    resourcesPromise = registerOclResources().catch((error) => {
      resourcesPromise = undefined;
      throw error;
    });
  }
  return resourcesPromise;
}

async function registerOclResources(): Promise<void> {
  const span = startOclTraceSpan("resources");
  const Resources = (OCL as unknown as {
    Resources?: {
      registerFromNodejs?: () => void;
      registerFromUrl?: (url?: string) => Promise<void>;
    };
  }).Resources;
  if (!Resources) {
    span.complete({ message: "no resources API" });
    return;
  }
  const nodeVersion = (globalThis as { process?: { versions?: { node?: string } } }).process?.versions
    ?.node;
  const isNode = typeof nodeVersion === "string";
  try {
    if (isNode && Resources.registerFromNodejs) {
      Resources.registerFromNodejs();
    } else if (Resources.registerFromUrl) {
      await Resources.registerFromUrl(resourcesUrlOverride);
    }
    span.complete({ message: isNode ? "node" : "url" });
  } catch (error) {
    span.fail(error);
    throw error;
  }
}

type OclMolecule = InstanceType<typeof OCL.Molecule>;

interface InputOrderedOclMolecule {
  molecule: OclMolecule;
  /** Maps each molfile atom index to the corresponding OCL atom index. */
  originalToEngineAtom: number[];
  /** Maps each OCL atom index back to its molfile atom index. */
  engineToOriginalAtom: number[];
  /** Maps each OCL bond index back to its V2000 molfile bond index when available. */
  engineToOriginalBond?: number[];
}

interface V2000Blocks {
  lines: string[];
  countsLineIndex: number;
  atomCount: number;
  bondCount: number;
  atomLines: string[];
  bondLines: string[];
}

function v2000Blocks(molfile: string): V2000Blocks | undefined {
  const lines = molfile.split(/\r?\n/);
  const countsLineIndex = lines.findIndex((line) => /\bV2000\b/.test(line));
  if (countsLineIndex < 0) return undefined;
  const countsLine = lines[countsLineIndex] ?? "";
  const atomCount = Number.parseInt(countsLine.slice(0, 3).trim(), 10);
  const bondCount = Number.parseInt(countsLine.slice(3, 6).trim(), 10);
  if (!Number.isInteger(atomCount) || !Number.isInteger(bondCount)) return undefined;
  const atomStart = countsLineIndex + 1;
  const atomLines = lines.slice(atomStart, atomStart + atomCount);
  const bondLines = lines.slice(atomStart + atomCount, atomStart + atomCount + bondCount);
  if (atomLines.length !== atomCount || bondLines.length !== bondCount) return undefined;
  return { lines, countsLineIndex, atomCount, bondCount, atomLines, bondLines };
}

function v2000BondAtomIndices(line: string): { from: number; to: number } | undefined {
  const from = Number.parseInt(line.slice(0, 3).trim(), 10) - 1;
  const to = Number.parseInt(line.slice(3, 6).trim(), 10) - 1;
  return Number.isInteger(from) && from >= 0 && Number.isInteger(to) && to >= 0 ? { from, to } : undefined;
}

function numericAtomPairKey(from: number, to: number): string {
  return from < to ? `${from}::${to}` : `${to}::${from}`;
}

function v2000EngineToOriginalBondMap(
  molfile: string,
  molecule: OclMolecule,
  engineToOriginalAtom: readonly number[]
): number[] | undefined {
  const blocks = v2000Blocks(molfile);
  if (!blocks || blocks.bondCount !== molecule.getAllBonds()) return undefined;
  const originalIndicesByPair = new Map<string, number[]>();
  blocks.bondLines.forEach((line, originalBondIndex) => {
    const atoms = v2000BondAtomIndices(line);
    if (!atoms) return;
    const key = numericAtomPairKey(atoms.from, atoms.to);
    originalIndicesByPair.set(key, [...(originalIndicesByPair.get(key) ?? []), originalBondIndex]);
  });

  const engineToOriginalBond: number[] = [];
  for (let engineBondIndex = 0; engineBondIndex < molecule.getAllBonds(); engineBondIndex++) {
    const engineFrom = molecule.getBondAtom(0, engineBondIndex);
    const engineTo = molecule.getBondAtom(1, engineBondIndex);
    const originalFrom = engineToOriginalAtom[engineFrom];
    const originalTo = engineToOriginalAtom[engineTo];
    if (originalFrom === undefined || originalTo === undefined) return undefined;
    const candidates = originalIndicesByPair.get(numericAtomPairKey(originalFrom, originalTo));
    const originalBondIndex = candidates?.shift();
    if (originalBondIndex === undefined) return undefined;
    engineToOriginalBond.push(originalBondIndex);
  }
  return engineToOriginalBond;
}

function v2000Coordinate(value: number): string {
  const safe = Number.isFinite(value) ? value + 0 : 0;
  const text = safe.toFixed(4);
  if (text.length > 10) {
    throw new Error("OpenChemLib returned a 2D coordinate outside V2000's fixed-width range.");
  }
  return text.padStart(10);
}

/**
 * Keep the caller's atom/bond order and all original atom-indexed property lines (`M  CHG`,
 * `M  ISO`, `M  RAD`, etc.), replacing only the freshly invented geometry and wedge assignment.
 * Reordering OCL's serialized atom block alone would leave those property lines pointing at the
 * wrong atoms whenever OCL compacted an explicit hydrogen.
 */
function rewriteOriginalV2000Depiction(molfile: string, depiction: Depiction2D): string {
  const blocks = v2000Blocks(molfile);
  if (!blocks || blocks.atomCount !== depiction.atoms.length || blocks.bondCount !== depiction.bonds.length) {
    throw new Error("OpenChemLib returned a 2D depiction that cannot be mapped onto the input V2000 structure.");
  }

  const atomLines = blocks.atomLines.map((line, index) => {
    const atom = depiction.atoms[index];
    if (!atom) throw new Error("OpenChemLib omitted an atom from its 2D depiction.");
    return `${v2000Coordinate(atom.x)}${v2000Coordinate(atom.y)}${v2000Coordinate(0)}${line.slice(30)}`;
  });
  const depictionBondByPair = new Map(
    depiction.bonds.map((bond) => [numericAtomPairKey(bond.from, bond.to), bond])
  );
  const bondLines = blocks.bondLines.map((line) => {
    const inputAtoms = v2000BondAtomIndices(line);
    if (!inputAtoms) throw new Error("Input V2000 structure contains an invalid bond line.");
    const bond = depictionBondByPair.get(numericAtomPairKey(inputAtoms.from, inputAtoms.to));
    if (!bond) throw new Error("OpenChemLib omitted a bond from its 2D depiction.");
    const stereoCode = bond.wedge === "wedge" ? 1 : bond.wedge === "hashed" ? 6 : bond.wedge === "wavy" ? 4 : 0;
    const originalStereoCode = Number.parseInt(line.slice(9, 12).trim(), 10) || 0;
    const from = bond.wedge ? bond.from : inputAtoms.from;
    const to = bond.wedge ? bond.to : inputAtoms.to;
    const stereo = bond.wedge || originalStereoCode === 1 || originalStereoCode === 6
      ? stereoCode
      : originalStereoCode;
    return `${String(from + 1).padStart(3)}${String(to + 1).padStart(3)}${line.slice(6, 9)}${String(stereo).padStart(3)}${line.slice(12)}`;
  });

  const atomStart = blocks.countsLineIndex + 1;
  const suffixStart = atomStart + blocks.atomCount + blocks.bondCount;
  return [
    ...blocks.lines.slice(0, atomStart),
    ...atomLines,
    ...bondLines,
    ...blocks.lines.slice(suffixStart)
  ].join("\n");
}

/** OCL's MOL reader interprets single-bond either as an up bond. Read the explicit
 * unknown centres from the source, including V3000's possibly nonsequential atom ids. */
function molfileWavyBonds(molfile: string): { from: number; to: number }[] {
  const blocks = v2000Blocks(molfile);
  if (blocks) return blocks.bondLines.flatMap((line) => {
    const atoms = v2000BondAtomIndices(line);
    return atoms && Number(line.slice(6, 9)) === 1 && Number(line.slice(9, 12)) === 4 ? [atoms] : [];
  });
  const atomIds = new Map<string, number>();
  const result: { from: number; to: number }[] = [];
  let section = "";
  const logical = molfile.replace(/-\r?\nM  V30 /g, "");
  for (const line of logical.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields[0] !== "M" || fields[1] !== "V30") continue;
    if (fields[2] === "BEGIN") { section = fields[3]!; continue; }
    if (fields[2] === "END") { section = ""; continue; }
    if (section === "ATOM") atomIds.set(fields[2]!, atomIds.size);
    if (section === "BOND" && fields[3] === "1" && fields.includes("CFG=2")) {
      const from = atomIds.get(fields[4]!), to = atomIds.get(fields[5]!);
      if (from !== undefined && to !== undefined) result.push({ from, to });
    }
  }
  return result;
}

/** OCL compacts explicit H and may move another atom into its slot. Keep the parser's map
 * whenever values cross the adapter boundary; explicit unknown configuration overrides wedges.
 * Of two contradicting marks at one center it reads the one `readerMolfile` keeps, as RDKit does. */
function parseMolfileWithInputOrder(molfile: string): InputOrderedOclMolecule {
  const parsed = OCL.Molecule.fromMolfileWithAtomMap(readerMolfile(molfile));
  const molecule = parsed.molecule as OclMolecule;
  const originalToEngineAtom = [...parsed.map];
  const engineToOriginalAtom = new Array<number>(molecule.getAllAtoms()).fill(-1);

  originalToEngineAtom.forEach((engineIndex, originalIndex) => {
    if (
      !Number.isInteger(engineIndex) ||
      engineIndex < 0 ||
      engineIndex >= engineToOriginalAtom.length ||
      engineToOriginalAtom[engineIndex] !== -1
    ) {
      throw new Error("OpenChemLib returned an invalid molfile atom-order map.");
    }
    engineToOriginalAtom[engineIndex] = originalIndex;
  });

  if (
    originalToEngineAtom.length !== molecule.getAllAtoms() ||
    engineToOriginalAtom.some((originalIndex) => originalIndex === -1)
  ) {
    throw new Error("OpenChemLib could not preserve every molfile atom index.");
  }

  for (const { from } of molfileWavyBonds(molfile)) {
    const atom = originalToEngineAtom[from];
    if (atom === undefined) continue;
    for (let bond = 0; bond < molecule.getAllBonds(); bond++) {
      const type = molecule.getBondType(bond);
      if (molecule.getBondAtom(0, bond) === atom &&
          (type === OCL.Molecule.cBondTypeUp || type === OCL.Molecule.cBondTypeDown)) {
        molecule.setBondType(bond, OCL.Molecule.cBondTypeSingle);
      }
    }
    molecule.setAtomConfigurationUnknown(atom, true);
    molecule.setAtomParity(atom, OCL.Molecule.cAtomParityUnknown, false);
  }
  const engineToOriginalBond = v2000EngineToOriginalBondMap(molfile, molecule, engineToOriginalAtom);
  return { molecule, originalToEngineAtom, engineToOriginalAtom, engineToOriginalBond };
}

// ---------------------------------------------------------------------------
// 2D depiction utility (SMILES -> laid-out 2D structure with wedges + molfile)
// ---------------------------------------------------------------------------

export type DepictionBondOrder = "single" | "double" | "triple" | "aromatic" | "unknown";

export interface DepictionAtom2D {
  element: string;
  x: number;
  y: number;
  charge: number;
}

export interface DepictionBond2D {
  from: number;
  to: number;
  order: DepictionBondOrder;
  stereo?: "either";
  /** Drawn stereo at `from`: wedge (up), hashed (down), wavy (explicitly unknown), or none. */
  wedge: "wedge" | "hashed" | "wavy" | null;
}

export interface Depiction2D {
  molfile: string;
  atoms: DepictionAtom2D[];
  bonds: DepictionBond2D[];
}

/**
 * Map one OCL bond onto a depiction bond order without ever collapsing an unresolved bond to single
 * (AGENTS.md §6.18, §5.7).
 *
 * `getBondOrder` cannot carry that signal: it only returns 0-3 and reports a bond explicitly held
 * as delocalized as 1. The signal is the simple bond type. Measured on openchemlib 9.22.1 after
 * `inventCoordinates` + `ensureHelperArrays(cHelperParities)`: a V2000 molfile with type-4 bonds
 * (benzene, pyridine, furan, an N-H-less pyrrole, a cyclopentadienyl ring) keeps every ring bond as
 * `cBondTypeDelocalized` with order 1, while every aromatic SMILES tried comes back Kekulé (types
 * 1/2). `isDelocalizedBond`/`isAromaticBond` are NOT the signal — both are true for a kekulized
 * benzene whose single/double orders are definite and must stay so.
 */
function depictionOrder(mol: OclMolecule, bond: number): DepictionBondOrder {
  if (mol.getBondTypeSimple(bond) === OCL.Molecule.cBondTypeDelocalized) {
    return "aromatic";
  }
  switch (mol.getBondOrder(bond)) {
    case 1:
      return "single";
    case 2:
      return "double";
    case 3:
      return "triple";
    default:
      // Order 0 (dative/metal-ligand) or anything else OCL cannot express as a plain order.
      return "unknown";
  }
}

/** Invent fresh 2D coordinates for an OCL molecule and read the result back as a Depiction2D.
 *  Shared by the SMILES depictor and molfile re-layout. Coordinate invention keeps OCL's parsed
 *  atom table stable; `inputOrder` restores the caller's pre-compaction molfile indices. */
function inventDepiction2D(
  mol: OclMolecule,
  inputOrder: Pick<InputOrderedOclMolecule, "originalToEngineAtom" | "engineToOriginalAtom"> | undefined,
  openUnspecifiedDoubleBonds: boolean,
  keepMarkedAtomCoordinates = false
): Depiction2D {
  // Ordinary explicit H atoms are real ChemDraft atoms. OCL removes them by default during
  // coordinate invention, so keeping them is required for both atom identity and index mapping.
  mol.inventCoordinates({ keepHydrogens: true, ...(keepMarkedAtomCoordinates ? { keepMarkedAtomCoordinates: true } : {}) });
  mol.ensureHelperArrays(OCL.Molecule.cHelperParities);

  const up = OCL.Molecule.cBondTypeUp;
  const down = OCL.Molecule.cBondTypeDown;

  const engineAtoms: DepictionAtom2D[] = [];
  for (let i = 0; i < mol.getAllAtoms(); i++) {
    engineAtoms.push({
      element: mol.getAtomLabel(i),
      x: mol.getAtomX(i),
      // OCL's 2D layout is screen-oriented (y grows DOWN); its molfile writer flips
      // y to the chemistry-standard y-up. We emit y-up too so the depiction's
      // perceived chirality matches the molfile / 3D conformer (verified via the
      // RDKit oracle — without this flip the wedge reads as the mirror enantiomer).
      y: -mol.getAtomY(i),
      charge: mol.getAtomCharge(i)
    });
  }

  const engineBonds: DepictionBond2D[] = [];
  for (let b = 0; b < mol.getAllBonds(); b++) {
    const type = mol.getBondType(b);
    engineBonds.push({
      from: mol.getBondAtom(0, b),
      to: mol.getBondAtom(1, b),
      order: depictionOrder(mol, b),
      ...(openUnspecifiedDoubleBonds && mol.getBondOrder(b) === 2 &&
          (type === OCL.Molecule.cBondTypeCross || mol.getBondParity(b) === OCL.Molecule.cBondParityUnknown)
        ? { stereo: "either" as const } : {}),
      wedge: type === up ? "wedge" : type === down ? "hashed" : null
    });
  }

  const atoms = inputOrder
    ? inputOrder.originalToEngineAtom.map((engineIndex) => engineAtoms[engineIndex])
    : engineAtoms;
  if (atoms.some((atom) => atom === undefined)) {
    throw new Error("OpenChemLib lost an atom while inventing 2D coordinates.");
  }

  const bonds = inputOrder
    ? engineBonds.map((bond) => {
        const from = inputOrder.engineToOriginalAtom[bond.from];
        const to = inputOrder.engineToOriginalAtom[bond.to];
        if (from === undefined || from < 0 || to === undefined || to < 0) {
          throw new Error("OpenChemLib returned a bond with an unmapped atom.");
        }
        return { ...bond, from, to };
      })
    : engineBonds;

  return { molfile: mol.toMolfile(), atoms: atoms as DepictionAtom2D[], bonds };
}

/**
 * Lay out a SMILES into a 2D depiction with wedge/hash stereo bonds derived from
 * its parities, returning both a structured form (atom order preserved) and the
 * corresponding molfile. Atom indices in `bonds` and the molfile match the `atoms`
 * array, so coordinates returned by `generate3DConformer(molfile)` align 1:1.
 */
export function depictSmiles2D(smiles: string, options: { openUnspecifiedDoubleBonds?: boolean } = {}): Depiction2D {
  const molecule = OCL.Molecule.fromSmiles(smiles);
  const brackets = tagBracketAtoms(smiles);
  const tagged = brackets.atoms.length > 0 ? reparseTaggedSmiles(brackets.smiles, molecule) : undefined;
  if (hasRadical(molecule) && !hasOnlyRequestedBracketRadicals(brackets, tagged)) {
    throw new UnrequestedSmilesRadicalError(smiles);
  }
  if (brackets.atoms.length > 0) {
    const verdict = bracketHydrogenVerdict(brackets, tagged);
    if (verdict !== "match") throw new UnrequestedSmilesHydrogenError(smiles, verdict);
  }
  return inventDepiction2D(molecule, undefined, options.openUnspecifiedDoubleBonds ?? false);
}

/**
 * A SMILES the OpenChemLib route refuses because reading it would change the structure. Callers
 * that import this package lazily cannot use `instanceof`, so they test `smilesChemistryRefusal`.
 */
export class SmilesChemistryRefusalError extends Error {
  readonly smilesChemistryRefusal = true;
}

/** True for every refusal `depictSmiles2D` throws instead of changing the structure. */
export function isSmilesChemistryRefusal(error: unknown): error is SmilesChemistryRefusalError {
  return error instanceof Error && (error as Partial<SmilesChemistryRefusalError>).smilesChemistryRefusal === true;
}

/** A parsed radical that cannot be traced to an explicitly under-valent input atom. */
export class UnrequestedSmilesRadicalError extends SmilesChemistryRefusalError {
  constructor(smiles: string) {
    super(
      `OpenChemLib could not read SMILES "${smiles}": reading it would invent an unpaired electron. ` +
      "Its aromatic ring may not be able to be given alternating single and double bonds. " +
      "Check the ring's hydrogens (for example [nH])."
    );
    this.name = "UnrequestedSmilesRadicalError";
  }
}

/** A bracket atom whose parsed hydrogen count differs from the count its bracket writes. */
export interface SmilesHydrogenMismatch {
  /** The bracket token as written, e.g. `[N]`. */
  bracket: string;
  /** 1-based position of the atom among the input's atoms. */
  atomNumber: number;
  /** Hydrogens the bracket writes (0 when it writes no H). */
  written: number;
  /** Hydrogens OpenChemLib attached to that atom, not counting the input's own [H] atoms. */
  parsed: number;
}

/**
 * A bracket atom would carry hydrogens its bracket does not write. Without `mismatch`, the bracket
 * hydrogens could not be checked at all, which is refused too rather than trusted.
 */
export class UnrequestedSmilesHydrogenError extends SmilesChemistryRefusalError {
  readonly mismatch?: SmilesHydrogenMismatch;

  constructor(smiles: string, mismatch?: SmilesHydrogenMismatch) {
    super(mismatch ? hydrogenMismatchMessage(smiles, mismatch) :
      `SMILES "${smiles}" has bracket atoms whose hydrogens could not be checked against what the ` +
      "input writes; refusing rather than risk changing the structure.");
    this.name = "UnrequestedSmilesHydrogenError";
    this.mismatch = mismatch;
  }
}

function hydrogenMismatchMessage(smiles: string, { bracket, atomNumber, written, parsed }: SmilesHydrogenMismatch): string {
  const count = (n: number) => (n === 1 ? "a hydrogen" : `${n} hydrogens`);
  const where = `bracket atom ${bracket} (atom ${atomNumber})`;
  const change = parsed > written
    ? `would gain ${count(parsed - written)} at ${where} that the input does not write`
    : `would lose ${count(written - parsed)} that the input writes at ${where}`;
  return `SMILES "${smiles}" ${change}; refusing rather than changing the structure.`;
}

function hasRadical(molecule: OclMolecule): boolean {
  for (let atom = 0; atom < molecule.getAllAtoms(); atom += 1) {
    if (molecule.getAtomRadical(atom) !== 0) return true;
  }
  return false;
}

interface TaggedBracketAtom {
  /** The token as written, user atom map included. */
  token: string;
  /** 1-based position among all input atoms (organic-subset and bracket). */
  atomNumber: number;
  /** Hydrogens the bracket writes; undefined when its contents cannot be read. */
  hydrogens: number | undefined;
  /** An aliphatic (uppercase) element symbol. */
  aliphatic: boolean;
  /** The atom is itself a hydrogen ([H], [2H], ...). */
  hydrogenAtom: boolean;
}

interface TaggedBracketSmiles {
  /** The input with each bracket atom given the unique map `index + 1` of `atoms`. */
  smiles: string;
  atoms: TaggedBracketAtom[];
}

// isotope? symbol chirality? hydrogens? charge? — the atom map is stripped before matching.
const BRACKET_ATOM = /^(\d+)?(\*|[A-Z][a-z]?|[a-z][a-z]?)(@(?:@|TH[12]|AL[12]|SP[1-3]|TB\d{1,2}|OH\d{1,2})?)?(?:H(\d*))?(?:[+-](?:\d+|[+-]*))?$/;

function tagBracketAtoms(smiles: string): TaggedBracketSmiles {
  // Atom indices cannot identify bracket tokens: OCL may compact/reorder explicit hydrogens.
  // Tag bracket atoms only with unique maps, leaving implicit-H atoms untouched. Existing user
  // maps are replaced in this temporary parse; the returned molecule keeps the user's maps.
  // Outside brackets only organic-subset atoms are letters, so they are counted for atom numbers.
  const atoms: TaggedBracketAtom[] = [];
  let atomNumber = 0;
  const tagged = smiles.replace(/\[([^\[\]]+)\]|Cl|Br|[BCNOPSFI*bcnops]/g, (token, contents?: string) => {
    atomNumber += 1;
    if (contents === undefined) return token;
    const unmapped = contents.replace(/:\d+$/, "");
    const match = BRACKET_ATOM.exec(unmapped);
    atoms.push({
      token,
      atomNumber,
      hydrogens: match ? (match[4] === undefined ? 0 : match[4] === "" ? 1 : Number(match[4])) : undefined,
      aliphatic: match ? /^[A-Z]/.test(match[2]) : /^\d*[A-Z][a-z]?/.test(unmapped),
      hydrogenAtom: match?.[2] === "H"
    });
    return `[${unmapped}:${atoms.length}]`;
  });
  return { smiles: tagged, atoms };
}

/**
 * Reparse the tagged SMILES. Undefined when OCL cannot parse it or the tags changed the chemistry:
 * mapping must not alter chemical identity, so callers fail closed.
 */
function reparseTaggedSmiles(taggedSmiles: string, molecule: OclMolecule): OclMolecule | undefined {
  try {
    const tagged = OCL.Molecule.fromSmiles(taggedSmiles);
    return tagged.getIDCode() === molecule.getIDCode() ? tagged : undefined;
  } catch {
    return undefined;
  }
}

function hasOnlyRequestedBracketRadicals(brackets: TaggedBracketSmiles, tagged: OclMolecule | undefined): boolean {
  // An aliphatic bracket specifies its H count (omitted H means zero), so under-valence asks for a
  // radical. Aromatic bracket radicals are ambiguous with failed kekulization; refuse them
  // conservatively, even if OCL happened to place its invented radical on that bracket.
  if (!tagged || !brackets.atoms.some((atom) => atom.aliphatic)) return false;
  let radicals = 0;
  for (let atom = 0; atom < tagged.getAllAtoms(); atom += 1) {
    if (tagged.getAtomRadical(atom) === 0) continue;
    radicals += 1;
    if (!brackets.atoms[tagged.getAtomMapNo(atom) - 1]?.aliphatic) return false;
  }
  return radicals > 0;
}

/**
 * Compare each bracket's written hydrogen count with the hydrogens OCL attached to that atom
 * (implicit plus explicit). Hydrogens the input writes as their own [H] atoms are graph atoms, not
 * part of the bracket's count, so each atom's input [H] neighbours are added to what it writes.
 */
function bracketHydrogenVerdict(
  brackets: TaggedBracketSmiles,
  tagged: OclMolecule | undefined
): "match" | SmilesHydrogenMismatch | undefined {
  if (!tagged || brackets.atoms.some((atom) => atom.hydrogens === undefined)) return undefined;
  const inputHydrogenNeighbours = inputHydrogenNeighbourCounts(brackets);
  if (!inputHydrogenNeighbours) return undefined;
  const seen = new Set<number>();
  for (let atom = 0; atom < tagged.getAllAtoms(); atom += 1) {
    const map = tagged.getAtomMapNo(atom);
    const bracket = brackets.atoms[map - 1];
    if (!bracket) continue;
    seen.add(map);
    const written = bracket.hydrogens as number;
    const parsed = tagged.getAllHydrogens(atom) - (inputHydrogenNeighbours.get(map) ?? 0);
    if (parsed !== written) return { bracket: bracket.token, atomNumber: bracket.atomNumber, written, parsed };
  }
  // OCL folds an input [H] into its neighbour's count; any other bracket atom it dropped cannot be
  // checked.
  const allSeen = brackets.atoms.every((atom, index) => atom.hydrogenAtom || seen.has(index + 1));
  return allSeen ? "match" : undefined;
}

/**
 * How many of the input's own hydrogen atoms each bracket atom (by tag) is bonded to. The default
 * parse folds such hydrogens into their neighbour, so a second parse keeps them as atoms. Only its
 * bonds are read: making hydrogens explicit can change how OCL places aromatic double bonds
 * ([nH+]1ccccc1), so its chemistry is not otherwise trusted. Undefined if it cannot be parsed.
 */
function inputHydrogenNeighbourCounts(brackets: TaggedBracketSmiles): Map<number, number> | undefined {
  const counts = new Map<number, number>();
  if (!brackets.atoms.some((atom) => atom.hydrogenAtom)) return counts;
  try {
    const explicit = new OCL.SmilesParser({ makeHydrogenExplicit: true })
      .parseMolecule(brackets.smiles, { noCoordinates: true });
    explicit.ensureHelperArrays(OCL.Molecule.cHelperNeighbours);
    for (let atom = 0; atom < explicit.getAllAtoms(); atom += 1) {
      if (!brackets.atoms[explicit.getAtomMapNo(atom) - 1]?.hydrogenAtom) continue;
      for (let index = 0; index < explicit.getAllConnAtoms(atom); index += 1) {
        const neighbourMap = explicit.getAtomMapNo(explicit.getConnAtom(atom, index));
        if (neighbourMap > 0) counts.set(neighbourMap, (counts.get(neighbourMap) ?? 0) + 1);
      }
    }
    return counts;
  } catch {
    return undefined;
  }
}

/**
 * Regenerate a clean 2D layout for an existing structure (the "3D Cleanup" engine): parse the
 * molfile (OCL perceives the drawn wedge/hash stereo into parities), invent fresh coordinates, and
 * re-derive the wedge bonds from those parities on the new geometry. Atom order is preserved, so the
 * result maps back onto the source structure by index. Throws if the re-layout would change the
 * molecule's identity (canonical idcode compared before/after — belt and braces; the inventor only
 * writes coordinates and stereo bonds).
 */
export function relayoutMolfile2D(molfile: string, options: { fixedAtomIndices?: readonly number[] } = {}): Depiction2D {
  // Only explicit input CTfile markers carry intent. OCL also reports unknown parity for
  // degenerate geometry, which must not turn an ordinary native bond into an open bond.
  const inputEitherPairs = new Set(v2000Blocks(molfile)?.bondLines.flatMap((line) => {
    const atoms = v2000BondAtomIndices(line);
    return atoms && Number(line.slice(6, 9)) === 2 && Number(line.slice(9, 12)) === 3
      ? [numericAtomPairKey(atoms.from, atoms.to)] : [];
  }));
  const parsed = parseMolfileWithInputOrder(molfile);
  const identityBefore = parsed.molecule.getIDCode();
  for (const index of options.fixedAtomIndices ?? []) {
    const engineIndex = parsed.originalToEngineAtom[index];
    if (!Number.isInteger(index) || engineIndex === undefined) throw new Error("Invalid fixed atom index for 2D cleanup.");
    parsed.molecule.setAtomMarker(engineIndex, true);
  }
  // Marked coordinates guide the inventor's attachment angles. The caller must still restore
  // fixed coordinates exactly: OCL normalizes scale and may repack disconnected fragments.
  const laidOut = inventDepiction2D(parsed.molecule, parsed, false, (options.fixedAtomIndices?.length ?? 0) > 0);
  const waves = new Map(molfileWavyBonds(molfile).map((bond) => [numericAtomPairKey(bond.from, bond.to), bond]));
  const invented = {
    ...laidOut,
    bonds: laidOut.bonds.map((bond) => {
      const pair = numericAtomPairKey(bond.from, bond.to);
      const wave = waves.get(pair);
      return wave ? { ...bond, ...wave, wedge: "wavy" as const }
        : inputEitherPairs.has(pair) ? { ...bond, stereo: "either" as const } : bond;
    })
  };
  const depiction = { ...invented, molfile: rewriteOriginalV2000Depiction(molfile, invented) };
  // Reparse the actual serialized output. Comparing the same mutable OCL object before/after does
  // not validate the wedge/coordinate representation that crosses the adapter boundary.
  const identityAfter = parseMolfileWithInputOrder(depiction.molfile).molecule.getIDCode();
  if (identityBefore !== identityAfter) {
    throw new Error("2D re-layout unexpectedly changed the molecule's identity.");
  }
  return depiction;
}

/** The handedness at every atom (centers and allene middles) and every bond (E/Z and axes), by place in the
 * molfile. The parities count neighbors by atom number, so only drawings of the same atoms in the same order can
 * be compared. A relative parity (cis or trans across a ring) says nothing on its own: the ring turned over is the
 * same compound with every such parity reversed. So only its presence is listed; the canonical code covers the rest.
 * A double bond in a ring of up to seven atoms has no E/Z, but the engine may report a parity for a distorted one. */
function stereoByPosition({ molecule, originalToEngineAtom, engineToOriginalAtom }: InputOrderedOclMolecule): string {
  molecule.ensureHelperArrays(OCL.Molecule.cHelperParities);
  const atoms = originalToEngineAtom.map((atom) => {
    const parity = molecule.getAtomParity(atom);
    return parity !== OCL.Molecule.cAtomParityUnknown && molecule.isAtomParityPseudo(atom) ? "relative" : parity;
  });
  const bonds: string[] = [];
  for (let bond = 0; bond < molecule.getAllBonds(); bond++) {
    const parity = molecule.getBondParity(bond);
    if (parity === OCL.Molecule.cBondParityNone || molecule.isSmallRingBond(bond)) continue;
    const ends = numericAtomPairKey(engineToOriginalAtom[molecule.getBondAtom(0, bond)]!, engineToOriginalAtom[molecule.getBondAtom(1, bond)]!);
    bonds.push(`${ends} ${parity !== OCL.Molecule.cBondParityUnknown && molecule.isBondParityPseudo(bond) ? "relative" : parity}`);
  }
  return JSON.stringify([atoms, bonds.sort()]);
}

/** Read the actual final coordinates/wedges, including E/Z, isotopes, charges and radicals.
 * Used after fitting a constrained layout back onto fixed native atoms.
 * The canonical code speaks for the molecule as a whole: in a symmetric one, two reversed centers cancel out (R,S
 * reads the same as S,R). A caller whose two molfiles hold the same atoms in the same order asks for `everyCenter`
 * to compare each of them too. Others (the commit check, which pairs atoms by id and spells out labels) do not. */
export function assertConstrainedLayoutIdentity(before: string, after: string, options: { everyCenter?: boolean } = {}): void {
  const [drawn, laidOut] = [before, after].map(parseMolfileWithInputOrder) as [InputOrderedOclMolecule, InputOrderedOclMolecule];
  if (drawn.molecule.getIDCode() !== laidOut.molecule.getIDCode() ||
      (options.everyCenter && stereoByPosition(drawn) !== stereoByPosition(laidOut))) {
    throw new Error("Clean Up Selection refused: the constrained layout would change stereochemistry. The drawing was kept unchanged.");
  }
}

/** Per-atom stereo verdict, index-aligned to the molfile's atom order (so index i corresponds to
 *  the i-th atom of the molecule that produced `molfile`). */
export interface OclAtomStereo {
  /** True only when the atom is an ACTUAL tetrahedral stereocenter (constitutionally chiral),
   *  not merely an atom that happens to carry a drawn wedge/hash. */
  isStereoCenter: boolean;
  /** CIP descriptor when OCL can assign one; `"unspecified"` otherwise. */
  descriptor: "R" | "S" | "unspecified";
}

/**
 * Perceive which atoms are TRUE stereocenters. A drawn wedge/hash only encodes stereochemistry at
 * a real chiral center; on many structures a wedge is a graphic "projects toward/away" cue on an
 * atom that is not chiral at all (and would otherwise be (mis)treated as a specified center and
 * block a flatten). OCL reads the molfile's 2D coordinates + wedge bonds to decide. The returned
 * array is index-aligned to the molfile's atom order.
 */
export function perceiveStereoCentersFromMolfile(molfile: string): OclAtomStereo[] {
  const parsed = parseMolfileWithInputOrder(molfile);
  const mol = parsed.molecule;
  mol.ensureHelperArrays(OCL.Molecule.cHelperCIP);
  return parsed.originalToEngineAtom.map((engineIndex): OclAtomStereo => {
    const isStereoCenter = mol.isAtomStereoCenter(engineIndex);
    let descriptor: OclAtomStereo["descriptor"] = "unspecified";
    // A cumulated-π axial center (allene/cumulene, pi ≥ 2) is a genuine stereocenter, but its hand
    // is carried by the AXIS, not by a σ-bond wedge, so a flat 2D depiction cannot encode it. Leave
    // its descriptor "unspecified" so the flatten read-back guard never treats it as a center it
    // must preserve — which it never can, so the whole flatten would otherwise be refused. Such
    // axes are surfaced separately by perceiveUnrepresentableStereo.
    if (isStereoCenter && mol.getAtomPi(engineIndex) < 2) {
      const cip = mol.getAtomCIPParity(engineIndex);
      if (cip === OCL.Molecule.cAtomCIPParityRorM) descriptor = "R";
      else if (cip === OCL.Molecule.cAtomCIPParitySorP) descriptor = "S";
    }
    return { isStereoCenter, descriptor };
  });
}

/** Specified, stereogenic double bonds, with endpoints in the input molfile atom order.
 * Equivalent ligands, terminal bonds and either markers do not appear in this list. */
export interface OclDoubleBondStereo {
  from: number;
  to: number;
  /** A specified parity may still have an unassignable CIP descriptor. */
  descriptor: "E" | "Z" | "unspecified";
}

export function perceiveDoubleBondStereoFromMolfile(molfile: string): OclDoubleBondStereo[] {
  const { molecule: mol, originalToEngineAtom } = parseMolfileWithInputOrder(molfile);
  mol.ensureHelperArrays(OCL.Molecule.cHelperCIP);
  const inputIndex = new Map(originalToEngineAtom.map((engine, input) => [engine, input]));
  const result: OclDoubleBondStereo[] = [];
  for (let bond = 0; bond < mol.getAllBonds(); bond++) {
    if (mol.getBondOrder(bond) !== 2) continue;
    const parity = mol.getBondParity(bond);
    if (parity !== OCL.Molecule.cBondParityEor1 && parity !== OCL.Molecule.cBondParityZor2) continue;
    const from = inputIndex.get(mol.getBondAtom(0, bond));
    const to = inputIndex.get(mol.getBondAtom(1, bond));
    if (from === undefined || to === undefined) continue;
    const cip = mol.getBondCIPParity(bond);
    result.push({ from, to, descriptor: cip === OCL.Molecule.cBondCIPParityEorP ? "E"
      : cip === OCL.Molecule.cBondCIPParityZorM ? "Z" : "unspecified" });
  }
  return result;
}

/** Verify stored math-frame coordinates against drawn stereo without projecting or repairing
 * them. `unmarkedMolfile` is the same graph with drawn wedge/hash styles removed. Coordinates
 * use input atom order, including explicit hydrogens; no engine objects leave the adapter. */
export function storedCoordinatesMatchStereo(
  referenceMolfile: string, unmarkedMolfile: string, coords: ArrayLike<number>
): boolean {
  const reference = perceiveStereoCentersFromMolfile(referenceMolfile);
  if (coords.length !== reference.length * 3 || Array.from(coords).some(value => !Number.isFinite(value))) return false;
  const stored = OCL.Molecule.fromMolfileWithAtomMap(unmarkedMolfile);
  if (stored.map.length !== reference.length) return false;
  reference.forEach((_, index) => {
    const atom = stored.map[index];
    stored.molecule.setAtomX(atom, coords[index * 3]);
    stored.molecule.setAtomY(atom, coords[index * 3 + 1]);
    stored.molecule.setAtomZ(atom, coords[index * 3 + 2]);
  });
  stored.molecule.invalidateHelperArrays(OCL.Molecule.cHelperAll);
  const storedMolfile = stored.molecule.toMolfile();
  const actual = perceiveStereoCentersFromMolfile(storedMolfile);
  for (let index = 0; index < reference.length; index++) {
    const expected = reference[index];
    if (expected.isStereoCenter && (expected.descriptor === "R" || expected.descriptor === "S") &&
      actual[stored.map[index]]?.descriptor !== expected.descriptor) return false;
  }
  // Compare CIP parity in 3D, independent of the stored view's XY projection.
  const spatial = OCL.Molecule.fromMolfileWithAtomMap(storedMolfile);
  spatial.molecule.ensureHelperArrays(OCL.Molecule.cHelperCIP);
  for (const bond of perceiveDoubleBondStereoFromMolfile(referenceMolfile)) {
    if (bond.descriptor === "unspecified") return false;
    const index = spatial.molecule.getBond(spatial.map[stored.map[bond.from]], spatial.map[stored.map[bond.to]]);
    if (index < 0) return false;
    const expected = bond.descriptor === "E" ? OCL.Molecule.cBondCIPParityEorP : OCL.Molecule.cBondCIPParityZorM;
    if (spatial.molecule.getBondCIPParity(index) !== expected) return false;
  }
  return true;
}

export interface UnrepresentableStereo {
  /** Allene / cumulene axial stereocenters: the central atom's asymmetry is carried by a
   *  cumulated-π AXIS (≥2 π bonds), not by four σ substituents — there is no bond to wedge. */
  alleneAtoms: number[];
  /** Atropisomer (BINAP-type) hindered-rotation stereo axes, reported by their V2000 input bond
   *  index. For V3000, where OCL exposes no original bond map, this remains the engine bond index. */
  atropisomerBonds: number[];
}

/**
 * Detect stereogenic units a FLAT 2D wedge drawing cannot carry — the "axial" chirality types
 * OpenChemLib still recognizes: allene/cumulene axes and atropisomer (BINAP) axes. Used to WARN a
 * user that flattening a spun 3D model drops stereochemistry the 2D depiction can't hold.
 *
 * Deliberate gap: PLANAR (cyclophane, trans-cyclooctene) and HELICAL (helicene) chirality are
 * invisible to CIP perception AND inexpressible in 2D notation, so they can be neither detected
 * here nor supplied as 2D input — a molecule only acquires them from a hand-built 3D structure.
 * Atom indices are in molfile input order. Bond indices are in V2000 input order; see the V3000
 * limitation on `atropisomerBonds` above.
 */
export function perceiveUnrepresentableStereo(molfile: string): UnrepresentableStereo {
  const parsed = parseMolfileWithInputOrder(molfile);
  const mol = parsed.molecule;
  mol.ensureHelperArrays(OCL.Molecule.cHelperCIP);
  const alleneAtoms: number[] = [];
  for (let engineIndex = 0; engineIndex < mol.getAllAtoms(); engineIndex++) {
    if (mol.isAtomStereoCenter(engineIndex) && mol.getAtomPi(engineIndex) >= 2) {
      alleneAtoms.push(parsed.engineToOriginalAtom[engineIndex]);
    }
  }
  const atropisomerBonds: number[] = [];
  for (let b = 0; b < mol.getAllBonds(); b++) {
    if (mol.isBINAPChiralityBond(b)) atropisomerBonds.push(parsed.engineToOriginalBond?.[b] ?? b);
  }
  return { alleneAtoms, atropisomerBonds };
}

function countExplicitHydrogens(mol: OclMolecule): number {
  let count = 0;
  for (let i = 0; i < mol.getAllAtoms(); i++) {
    if (mol.getAtomicNo(i) === 1) count += 1;
  }
  return count;
}

/** Read the original-atom mapping + coordinates out of a (tagged) conformer molecule. */
function readConformerMapping(
  conformer: OclMolecule,
  originalAtomCount: number,
  warnings: ChemistryWarning[]
): Generate3DConformerResult["mapping"] {
  const engineAtomCount = conformer.getAllAtoms();
  const coords3dByOriginalAtom = new Float64Array(originalAtomCount * 3);
  const originalToEngineAtom = new Array<number>(originalAtomCount).fill(-1);
  const engineToOriginalAtom = new Array<number>(engineAtomCount).fill(-1);
  const generatedHydrogenEngineAtoms: number[] = [];

  for (let engineIdx = 0; engineIdx < engineAtomCount; engineIdx++) {
    const mapNo = conformer.getAtomMapNo(engineIdx);
    if (mapNo > 0) {
      const originalIdx = mapNo - 1;
      originalToEngineAtom[originalIdx] = engineIdx;
      engineToOriginalAtom[engineIdx] = originalIdx;
      coords3dByOriginalAtom[originalIdx * 3] = conformer.getAtomX(engineIdx);
      coords3dByOriginalAtom[originalIdx * 3 + 1] = conformer.getAtomY(engineIdx);
      coords3dByOriginalAtom[originalIdx * 3 + 2] = conformer.getAtomZ(engineIdx);
    } else {
      generatedHydrogenEngineAtoms.push(engineIdx);
    }
  }

  const unmapped = originalToEngineAtom.filter((engineIdx) => engineIdx === -1).length;
  if (unmapped > 0) {
    warnings.push({
      code: "ocl.unmapped-original-atoms",
      message: `${unmapped} original atom(s) could not be located in the conformer by map number.`,
      severity: "error"
    });
  }

  return { coords3dByOriginalAtom, originalToEngineAtom, engineToOriginalAtom, generatedHydrogenEngineAtoms };
}

/**
 * Two-stage generation: the embedded conformer is delivered as soon as it exists
 * (already collision-free with correct E/Z + R/S parities — fully usable for an
 * interactive overlay); `refineFromEmbedded()` then runs the (capped) MMFF94
 * minimisation from the embedded coordinates and re-reads them. This splits the two
 * dominant latency costs so callers can put the overlay up after the first, and is
 * re-runnable so a caller can try different iteration caps without re-embedding.
 */
export async function generate3DConformerProgressive(
  input: ConformerInput,
  options: Generate3DConformerOptions = {}
): Promise<ProgressiveConformerResult> {
  await ensureOclResources();

  const warnings: ChemistryWarning[] = [];
  const unsupportedFeatures: ChemistryWarning[] = [];
  const seed = options.seed ?? 42;
  const optimize = options.optimize ?? "auto";

  // v1 stereo invariants are enforced by construction: OCL's ConformerGenerator embeds the
  // stereo parsed from the molfile and never invents unspecified centres. The two options
  // exist to make that contract explicit; only their default (true / false) is supported, so
  // surface a warning rather than silently ignoring a caller that asked for the opposite.
  if (options.preserveSpecifiedStereo === false || options.allowInventStereo === true) {
    warnings.push({
      code: "ocl.stereo-option-unsupported",
      message:
        "OCL always preserves specified stereo and never invents unspecified stereo; " +
        "preserveSpecifiedStereo:false / allowInventStereo:true are not supported.",
      severity: "warning"
    });
  }

  const parseSpan = startOclTraceSpan("parse-molfile");
  let parsed: OclMolecule;
  let originalToEngineAtom: number[];
  try {
    const inputOrdered = parseMolfileWithInputOrder(input.molfile);
    parsed = inputOrdered.molecule;
    originalToEngineAtom = inputOrdered.originalToEngineAtom;
    parseSpan.complete({ atomCount: originalToEngineAtom.length });
  } catch (error) {
    parseSpan.fail(error);
    throw error;
  }
  const originalAtomCount = originalToEngineAtom.length;
  const explicitInputHydrogens = countExplicitHydrogens(parsed);

  if (typeof input.originalAtomCount === "number" && input.originalAtomCount !== originalAtomCount) {
    warnings.push({
      code: "ocl.atom-count-mismatch",
      message: `Parsed ${originalAtomCount} atoms but caller expected ${input.originalAtomCount}.`,
      severity: "warning"
    });
  }

  // Tag every original atom so it survives H-saturation and any reordering.
  for (let originalIndex = 0; originalIndex < originalAtomCount; originalIndex++) {
    parsed.setAtomMapNo(originalToEngineAtom[originalIndex], originalIndex + 1, false);
  }

  // Work on a copy — the conformer generator mutates its argument in place.
  const work: OclMolecule = new OCL.Molecule(0, 0);
  parsed.copyMolecule(work);

  const embedSpan = startOclTraceSpan("embed-conformer", { atomCount: originalAtomCount });
  const generator = new OCL.ConformerGenerator(seed);
  let conformer: OclMolecule | null;
  try {
    conformer = generator.getOneConformerAsMolecule(work);
  } catch (error) {
    embedSpan.fail(error, { atomCount: originalAtomCount });
    throw error;
  }

  const engine = { name: "openchemlib", version: oclVersion(), parameters: { seed, optimize } } as const;
  const hydrogens = (added: boolean) => ({
    added,
    explicitInputHydrogensPreserved: explicitInputHydrogens > 0
  });

  if (!conformer) {
    embedSpan.fail(new Error("ConformerGenerator returned no collision-free conformer"), { atomCount: originalAtomCount });
    return {
      embedded: {
        mapping: {
          coords3dByOriginalAtom: new Float64Array(originalAtomCount * 3),
          originalToEngineAtom: new Array(originalAtomCount).fill(-1),
          engineToOriginalAtom: [],
          generatedHydrogenEngineAtoms: []
        },
        originalAtomCount,
        generatedAtomCount: 0,
        hydrogens: hydrogens(false),
        engine,
        embed: { status: "failed", failureReason: "ConformerGenerator returned no collision-free conformer" },
        unsupportedFeatures,
        warnings
      }
    };
  }
  embedSpan.complete({ atomCount: originalAtomCount });

  const embeddedMappingSpan = startOclTraceSpan("atom-mapping.embedded", { atomCount: originalAtomCount });
  const embeddedMapping = readConformerMapping(conformer, originalAtomCount, warnings);
  embeddedMappingSpan.complete({ atomCount: originalAtomCount, warningCount: warnings.length });
  const embedded: Generate3DConformerResult = {
    mapping: embeddedMapping,
    originalAtomCount,
    generatedAtomCount: embeddedMapping.generatedHydrogenEngineAtoms.length,
    hydrogens: hydrogens(embeddedMapping.generatedHydrogenEngineAtoms.length > 0),
    engine,
    embed: { status: "ok" },
    forceField: { name: optimize === "none" ? "none" : "MMFF94", status: "not-run" },
    unsupportedFeatures: [...unsupportedFeatures],
    warnings: [...warnings]
  };

  if (optimize === "none") {
    return { embedded };
  }

  // Embed-stage warnings, snapshotted so each (re-runnable) refinement starts from them
  // rather than appending to a shared array — otherwise deriving multiple modes from one
  // embed would duplicate/accumulate mapping warnings across calls.
  const embeddedWarnings: ChemistryWarning[] = [...warnings];

  // Snapshot the pristine embedded coordinates so refinement can be re-run from them
  // for different iteration caps / modes WITHOUT re-embedding. MMFF94's minimise() is
  // single-shot and mutates the conformer in place, and re-minimising from already-
  // relaxed coordinates warps geometry (notably flattening aromatic rings); restoring
  // the embed before each run keeps every call independent and reproducible.
  const engineAtomCount = conformer.getAllAtoms();
  const embeddedCoords = new Float64Array(engineAtomCount * 3);
  for (let i = 0; i < engineAtomCount; i++) {
    embeddedCoords[i * 3] = conformer.getAtomX(i);
    embeddedCoords[i * 3 + 1] = conformer.getAtomY(i);
    embeddedCoords[i * 3 + 2] = conformer.getAtomZ(i);
  }
  const restoreEmbeddedCoords = (): void => {
    for (let i = 0; i < engineAtomCount; i++) {
      conformer.setAtomX(i, embeddedCoords[i * 3]);
      conformer.setAtomY(i, embeddedCoords[i * 3 + 1]);
      conformer.setAtomZ(i, embeddedCoords[i * 3 + 2]);
    }
  };

  const refineFromEmbedded = (maxItsOverride?: number): Generate3DConformerResult => {
    const maxIts = maxItsOverride ?? options.maxMinimiseIterations;
    restoreEmbeddedCoords(); // every refinement starts from the pristine embed
    // Per-call warnings: start from the embed-stage snapshot so re-running a different mode
    // never inherits or re-appends a prior call's refine/mapping warnings.
    const refineWarnings: ChemistryWarning[] = [...embeddedWarnings];
    let forceField: Generate3DConformerResult["forceField"];
    const refineSpan = startOclTraceSpan("mmff94-refine", { atomCount: originalAtomCount });
    try {
      const ff = new OCL.ForceFieldMMFF94(conformer, OCL.ForceFieldMMFF94.MMFF94, {});
      const rc = maxIts !== undefined ? ff.minimise({ maxIts }) : ff.minimise();
      forceField = {
        name: "MMFF94",
        status: rc === 0 ? "converged" : "not-converged",
        returnCode: rc,
        energy: typeof ff.getTotalEnergy === "function" ? ff.getTotalEnergy() : undefined
      };
      refineSpan.complete({ atomCount: originalAtomCount, message: forceField.status });
    } catch (error) {
      forceField = { name: "MMFF94", status: "setup-failed" };
      refineWarnings.push({
        code: "ocl.forcefield-unavailable",
        message: `MMFF94 setup failed: ${(error as Error).message}`,
        severity: "warning"
      });
      refineSpan.fail(error, { atomCount: originalAtomCount });
    }
    const refinedMappingSpan = startOclTraceSpan("atom-mapping.refined", { atomCount: originalAtomCount });
    const refinedMapping = readConformerMapping(conformer, originalAtomCount, refineWarnings);
    refinedMappingSpan.complete({ atomCount: originalAtomCount, warningCount: refineWarnings.length });
    return {
      mapping: refinedMapping,
      originalAtomCount,
      generatedAtomCount: refinedMapping.generatedHydrogenEngineAtoms.length,
      hydrogens: hydrogens(refinedMapping.generatedHydrogenEngineAtoms.length > 0),
      engine,
      embed: { status: "ok" },
      forceField,
      unsupportedFeatures: [...unsupportedFeatures],
      warnings: [...refineWarnings]
    };
  };

  return { embedded, refineFromEmbedded };
}

export const oclConformerGenerator: ConformerGenerator3D = {
  engineName: "openchemlib",
  canGenerate3DConformer: true,

  async init(): Promise<void> {
    await ensureOclResources();
  },

  async generate3DConformer(
    input: ConformerInput,
    options: Generate3DConformerOptions = {}
  ): Promise<Generate3DConformerResult> {
    const { embedded, refineFromEmbedded } = await generate3DConformerProgressive(input, options);
    return refineFromEmbedded ? refineFromEmbedded() : embedded;
  }
};
