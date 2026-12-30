import { chemicalBonds, isDativeBond, molfileWritableBonds, tetrahedralParity, v3000DativeBondEnds, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import {
  expandNativeMoleculeLabelGroups, moleculeBeforeTilt, moleculeSmiles, nativeElementFromAtomLabel, nativeMoleculeUnspellableLabels,
  nativeSingleBondGraphMetadata, nativeSingleHeavyElementLabelValence, smilesStereoElementCounts, type ComputeStructureIdentifiers
} from "@chemdraft/document-workflow-core";
import { readMolfilePasteTable } from "@chemdraft/clipboard-adapter";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import { errorStatusText, isTransientEngineFailure, withoutRawEngineWording } from "./engineFailureStatus";

/**
 * Clean Up's stereo guard (AGENTS.md section 7: Clean Up moves coordinates only).
 *
 * Every structure Clean Up would change is read twice, as drawn and as laid out, through the molfile
 * route of Copy As SMILES (`moleculeSmiles`, the export itself, run through a recorder). Every readable
 * form of a miscounted dative bond must agree before and after, and the drawn double-bond sides and
 * wedge/hash handedness are compared independently; the export itself and the drawing stay unchanged.
 * The RDKit graph behind those SMILES is read too, atom by atom and bond by bond in the export's own atom order (the drawn
 * atoms first, in document order, then the atoms of any abbreviation): each atom's chiral tag and
 * each double bond's cis/trans. If the SMILES, any atom's tag or any bond's cis/trans differ, the
 * structure keeps its drawing and the status names what would have changed: "it would reverse the
 * E/Z geometry of its N2=C3 double bond", "it would invert the stereocenter at C2". Comparing atom
 * by atom catches what the canonical SMILES cannot: a meso compound whose two centers both invert
 * reads the same SMILES. If RDKit cannot read a drawing, only structures with no drawn stereo
 * evidence may use a layout verified directly against the native atoms and bonds. If RDKit does
 * not load, the status says why. Atoms are named as "Show atom numbers" names them.
 */

/** Why Clean Up kept a molecule as drawn: its stereo would change, its stereo could not be read,
 *  or its layout would be worse than the drawing. */
export type CleanUpRefusal = "changed" | "unchecked" | "layout";

/** One molecule Clean Up kept as drawn. */
export interface CleanUpSkip {
  objectId: string;
  reason: CleanUpRefusal;
  /** What tidying it would have done, or why it could not be checked: the end of the status
   *  sentence that names the structure ("it would invert the stereocenter at C2"). */
  detail: string;
}

/** One representation of a miscounted dative bond that the checker can read. */
export type CleanUpStereoReadForm = "as-written" | "charge-separated" | "bond-omitted";

/** A structure's stereo as the checker reads it. */
export interface CleanUpStereoReading {
  /** Which representation of a miscounted dative bond RDKit read. */
  readForm: CleanUpStereoReadForm;
  /** The isomeric SMILES of the form the checker read. */
  smiles: string;
  /** Tetrahedral centers RDKit reads, by export atom index: RDKit's chiral tag, relative to the
   *  order of the atom's bonds in the export molfile (the same before and after a layout). */
  centers: ReadonlyMap<number, string>;
  /** Double bonds RDKit reads stereo for, keyed "i-j" by export atom indices (i < j): "cis" or
   *  "trans" between the lowest-indexed other neighbor at each end, or RDKit's own word ("either"
   *  for a double bond drawn with a substituent in line). */
  doubleBonds: ReadonlyMap<string, string>;
  /** Export atom index to the drawn atom's name ("C2"); an abbreviation's atoms are named by the
   *  drawn atom that carries the label. */
  atomNames: readonly string[];
  /** The molblock RDKit read for this reading. */
  molblock: string;
}

export type CleanUpStereoReadResult = { ok: true; reading: CleanUpStereoReading;
    /** Every readable form of a miscounted dative bond, not just the first. */
    readings?: readonly CleanUpStereoReading[];
    /** The miscounted arrows: rings they close still need the drawn E/Z check. */
    dativeBondIds?: readonly string[] } |
  { ok: false; detail: string; /** The engine failed during the read; the reading says nothing about the structure. */
    engineFailure?: true };
/** Reads one structure's stereo as Copy As SMILES exports it. Never throws. */
export type CleanUpStereoReader = (molecule: MoleculeObject) => Promise<CleanUpStereoReadResult>;

/** The status detail for a structure whose reading failed because the chemistry engine failed. */
export const CLEAN_UP_STEREO_ENGINE_FAILED =
  "the chemistry engine stopped while checking it and was restarted; run Clean Up again";

/** The status detail for a structure whose stereo reader could not be loaded at all. */
export const CLEAN_UP_STEREO_READER_UNAVAILABLE =
  "the structure checker couldn't load (RDKit did not initialize)";

// Match the 2D depiction worker's startup deadline.
export const CLEAN_UP_STEREO_LOAD_TIMEOUT_MS = 10_000;

export class CleanUpStereoEngineTimeoutError extends Error {}

/** Give each Clean Up attempt its own deadline while the shared engine load continues. */
export async function waitForCleanUpStereoEngine<T>(
  load: Promise<T>, engine: "RDKit" | "OpenChemLib", timeoutMs = CLEAN_UP_STEREO_LOAD_TIMEOUT_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([load, new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new CleanUpStereoEngineTimeoutError(`Clean Up could not check stereochemistry: ${engine} did not finish loading`));
      }, timeoutMs);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

interface RdkitStereoJson {
  molecules?: { atoms?: { stereo?: string }[]; bonds?: { atoms?: number[]; stereo?: string; stereoAtoms?: number[] }[] }[];
}

/**
 * The reader for `compute` (RDKit's `computeStructureIdentifiers`, what Copy As SMILES uses) and
 * `parse` (RDKit's JSON for the very molblock the export handed it, parsed the same way: explicit
 * hydrogens kept). Results are cached per molecule object, except a reading that failed because the
 * engine failed: the engine replaces itself, so the next Clean Up reads the molecule again.
 */
export function createCleanUpStereoReader(
  compute: ComputeStructureIdentifiers, parse: (molblock: string) => string | undefined,
  acceptorElementIsMiscounted: (element: string) => boolean
): CleanUpStereoReader {
  const cache = new WeakMap<MoleculeObject, Promise<CleanUpStereoReadResult>>();
  return drawn => {
    const molecule = moleculeBeforeTilt(drawn);
    let result = cache.get(molecule);
    if (!result) {
      const reading = readCleanUpStereo(molecule, compute, parse, acceptorElementIsMiscounted);
      result = reading;
      cache.set(molecule, reading);
      void reading.then(read => {
        if (!read.ok && read.engineFailure && cache.get(molecule) === reading) cache.delete(molecule);
      });
    }
    return result;
  };
}

async function readCleanUpStereo(
  molecule: MoleculeObject, compute: ComputeStructureIdentifiers, parse: (molblock: string) => string | undefined,
  acceptorElementIsMiscounted: (element: string) => boolean
): Promise<CleanUpStereoReadResult> {
  let dative: ReturnType<typeof cleanUpDativeReadForms>;
  try {
    dative = cleanUpDativeReadForms(molecule, acceptorElementIsMiscounted);
  } catch {
    dative = undefined;
  }
  if (!dative) return readCleanUpStereoForm(molecule, molecule, "as-written", compute, parse);
  const attempts: { input: MoleculeObject; readForm: CleanUpStereoReadForm }[] = [
    { input: dative.chargeSeparated, readForm: "charge-separated" },
    { input: molecule, readForm: "as-written" },
    { input: dative.bondOmitted, readForm: "bond-omitted" }
  ];
  const readings: CleanUpStereoReading[] = [];
  let ordinary: CleanUpStereoReadResult | undefined;
  for (const attempt of attempts) {
    const result = await readCleanUpStereoForm(molecule, attempt.input, attempt.readForm, compute, parse);
    if (!result.ok && result.engineFailure) return result;
    if (result.ok) readings.push(result.reading);
    else if (attempt.readForm === "as-written") ordinary = result;
  }
  return readings.length ? { ok: true, reading: readings[0]!, readings, dativeBondIds: dative.dativeBondIds } : ordinary!;
}

async function readCleanUpStereoForm(
  drawn: MoleculeObject, input: MoleculeObject, readForm: CleanUpStereoReadForm,
  compute: ComputeStructureIdentifiers, parse: (molblock: string) => string | undefined
): Promise<CleanUpStereoReadResult> {
  const warnings: Parameters<typeof moleculeSmiles>[2] = [];
  let readError: string | undefined;
  // An engine failure anywhere in the read, even one the export caught and fell back from.
  let engineFailed = false;
  const noteEngineFailure = (error: unknown) => { if (isTransientEngineFailure(error)) engineFailed = true; };
  const engineFailure: CleanUpStereoReadResult = { ok: false, detail: CLEAN_UP_STEREO_ENGINE_FAILED, engineFailure: true };
  const unreadable = (reason = readError ?? warnings.find(warning => warning.code === "export.invalid_structure")?.message
    ?? "RDKit returned no usable structure", overflow?: string): CleanUpStereoReadResult => {
    const bond = drawn.bonds.find(bond => bond.order === "unknown");
    if (bond) {
      const name = (id: string) => {
        const index = drawn.atoms.findIndex(atom => atom.id === id);
        return index < 0 ? id : `${drawn.atoms[index]!.element}${index + 1}`;
      };
      reason = `unknown-order bond ${name(bond.fromAtomId)}-${name(bond.toAtomId)}`;
    }
    if (engineFailed) return engineFailure;
    if (overflow && !bond) return { ok: false, detail: overflow };
    return { ok: false, detail: `the structure checker couldn't read this molecule (${withoutRawEngineWording(reason).replace(/\.$/, "")})` };
  };
  try {
    // The export records the molblock it handed RDKit and the SMILES RDKit wrote for it. Only that
    // route writes stereo; the native fallback writes none, so it cannot stand for the export.
    let molblock: string | undefined, engineSmiles: string | undefined;
    const recorded: ComputeStructureIdentifiers = async (input, options) => {
      const identifiers = await compute(input, options).catch(error => {
        noteEngineFailure(error);
        readError = errorStatusText(error);
        throw error;
      });
      molblock = input;
      engineSmiles = identifiers?.smiles;
      return identifiers;
    };
    const smiles = await moleculeSmiles(input, 0, warnings, recorded);
    if (!molblock?.includes("M  END") || !engineSmiles || smiles !== engineSmiles) {
      // The SMILES fallback may hide a V2000 writer failure before RDKit receives a molblock.
      if (!molblock && !readError) {
        const expanded = expandNativeMoleculeLabelGroups(input).molecule;
        // The bonds the V2000 writer counts: the writer's own rule, shared through chem-core.
        const writableBonds = (m: MoleculeObject) => molfileWritableBonds(m).length;
        const over = (what: "atoms" | "bonds", count: number, drawnCount: number) =>
          `the structure checker reads at most 999 ${what}, and this molecule has ${count.toLocaleString("en-US")}` +
          (count !== drawnCount ? " with its abbreviations expanded" : "");
        const bondCount = writableBonds(expanded);
        if (expanded.atoms.length > 999) return unreadable(undefined, over("atoms", expanded.atoms.length, drawn.atoms.length));
        if (bondCount > 999) return unreadable(undefined, over("bonds", bondCount, writableBonds(drawn)));
      }
      return unreadable();
    }
    const json = parse(molblock);
    const graph = json ? (JSON.parse(json) as RdkitStereoJson).molecules?.[0] : undefined;
    if (!graph?.atoms) return unreadable();
    const centers = new Map<number, string>();
    graph.atoms.forEach((atom, index) => { if (atom.stereo) centers.set(index, atom.stereo); });
    const neighbors = graph.atoms.map(() => [] as number[]);
    for (const bond of graph.bonds ?? []) {
      const [a, b] = bond.atoms ?? [];
      if (a === undefined || b === undefined) continue;
      neighbors[a]?.push(b);
      neighbors[b]?.push(a);
    }
    const doubleBonds = new Map<string, string>();
    for (const bond of graph.bonds ?? []) {
      const [a, b] = bond.atoms ?? [];
      if (a === undefined || b === undefined || !bond.stereo) continue;
      doubleBonds.set(`${Math.min(a, b)}-${Math.max(a, b)}`, normalizedBondStereo(a, b, bond.stereo, bond.stereoAtoms, neighbors));
    }
    return { ok: true, reading: { readForm, smiles, centers, doubleBonds, atomNames: exportAtomNames(drawn, graph.atoms.length), molblock } };
  } catch (error) {
    noteEngineFailure(error);
    return unreadable(errorStatusText(error));
  }
}

function cleanUpDativeReadForms(
  molecule: MoleculeObject, acceptorElementIsMiscounted: (element: string) => boolean
): { chargeSeparated: MoleculeObject; bondOmitted: MoleculeObject; dativeBondIds: string[] } | undefined {
  if (!molecule.bonds.some(isDativeBond)) return undefined;
  const { molecule: expanded } = expandNativeMoleculeLabelGroups(molecule);
  const atoms = new Map(expanded.atoms.map(atom => [atom.id, atom]));
  const element = (id: string) => {
    const label = atoms.get(id)?.element ?? "";
    return nativeElementFromAtomLabel(label) ?? nativeSingleHeavyElementLabelValence(label)?.element;
  };
  const options = {
    kekuleBondOrders: nativeBondOrderResolution(expanded.atoms, expanded.bonds).kekuleOrders,
    spellLabel: nativeSingleHeavyElementLabelValence
  };
  const directions = new Map<string, { donorAtomId: string; acceptorAtomId: string }>();
  for (const bond of expanded.bonds) {
    if (!isDativeBond(bond)) continue;
    const ends = v3000DativeBondEnds(expanded, bond, options);
    if (element(ends.donorAtomId) !== undefined && acceptorElementIsMiscounted(element(ends.acceptorAtomId) ?? "")) {
      directions.set(bond.id, ends);
    }
  }
  if (directions.size === 0) return undefined;
  const ids = new Set(directions.keys());
  const dative = molecule.bonds.filter(bond => ids.has(bond.id));
  if (dative.length === 0) return undefined;

  const deltas = new Map<string, number>();
  const addCharge = (id: string, delta: number) => deltas.set(id, (deltas.get(id) ?? 0) + delta);
  for (const bond of dative) {
    const ends = directions.get(bond.id)!;
    addCharge(ends.donorAtomId, 1);
    addCharge(ends.acceptorAtomId, -1);
  }
  const chargeSeparated: MoleculeObject = {
    ...molecule,
    structure: "",
    atoms: molecule.atoms.map(atom => ({ ...atom, formalCharge: atom.formalCharge + (deltas.get(atom.id) ?? 0) })),
    bonds: molecule.bonds.map(bond => ids.has(bond.id) ? { ...bond, display: undefined } : bond)
  };
  const bondOmitted = { ...molecule, structure: "", bonds: molecule.bonds.filter(bond => !ids.has(bond.id)) };
  return { chargeSeparated, bondOmitted, dativeBondIds: [...ids] };
}

/** "cis" or "trans" between the lowest-indexed other neighbor at each end of the bond a=b, so two
 *  readings that chose different reference atoms still compare. */
function normalizedBondStereo(
  a: number, b: number, stereo: string, stereoAtoms: readonly number[] | undefined, neighbors: readonly (readonly number[])[]
): string {
  if ((stereo !== "cis" && stereo !== "trans") || stereoAtoms?.length !== 2) return stereo;
  let parity = stereo === "cis" ? 0 : 1;
  for (const [end, other] of [[a, b], [b, a]] as const) {
    const others = (neighbors[end] ?? []).filter(atom => atom !== other);
    const reference = Math.min(...others);
    const chosen = stereoAtoms.find(atom => others.includes(atom));
    if (chosen === undefined) return stereo;
    if (chosen !== reference) parity ^= 1;
  }
  return parity === 0 ? "cis" : "trans";
}

/** Export atom index to the name the status uses. */
function exportAtomNames(molecule: MoleculeObject, count: number): string[] {
  const drawn = molecule.atoms.map((atom, index) => `${atom.element}${index + 1}`);
  if (count <= drawn.length) return drawn.slice(0, count);
  const { molecule: expanded, expansions } = expandNativeMoleculeLabelGroups(molecule);
  const drawnIndex = new Map(molecule.atoms.map((atom, index) => [atom.id, index]));
  const host = new Map(expansions.flatMap(expansion => expansion.atomIds.map(id => [id, expansion.atomId] as const)));
  return Array.from({ length: count }, (_, index) => {
    if (index < drawn.length) return drawn[index]!;
    const hostIndex = drawnIndex.get(host.get(expanded.atoms[index]?.id ?? "") ?? "");
    return hostIndex === undefined ? `atom ${index + 1}` : drawn[hostIndex]!;
  });
}

/** A guard refusal with a detail explaining the failed check or naming the stereo change. */
export interface CleanUpStereoVerdict {
  reason: "changed" | "unchecked";
  detail: string;
}

/** Imported molfiles can retain atom parity or enhanced stereo in their stored source. */
function molfileSourceMayCarryStereo(molecule: MoleculeObject): boolean {
  if (molecule.structureFormat === "molfile-v2000") {
    const lines = molecule.structure.split(/\r?\n/);
    const count = Number(lines[3]?.slice(0, 3));
    if (lines.slice(4, 4 + count).some(line => /[1-9]/.test(line.slice(39, 42)))) return true;
  }
  return molecule.structureFormat === "molfile-v3000" && (
    /\bMDLV30\/STE(?:ABS|REL\d*|RAC\d*)\b/i.test(molecule.structure) ||
    /\bCFG=[1-9]/.test(molecule.structure.split(/BEGIN ATOM|END ATOM/)[1] ?? "")
  );
}

/** The largest ring whose double bond cannot be trans: a ring of up to 7 atoms holds only the cis form. */
const largestRingWithoutEZ = 7;

/** Whether the bond between atoms `from` and `to` lies in a ring of 3 to 7 atoms: a path between its ends, not through it, of at most 6 bonds. */
function inSmallRing(adjacent: ReadonlyMap<number, readonly number[]>, from: number, to: number): boolean {
  let frontier = [from];
  const seen = new Set(frontier);
  for (let length = 1; length < largestRingWithoutEZ && frontier.length > 0; length++) {
    const next: number[] = [];
    for (const atom of frontier) for (const other of adjacent.get(atom) ?? []) {
      // The bond itself is no way round: the first step off `from` may not be straight to `to`.
      if (atom === from && other === to && length === 1) continue;
      if (other === to) return true;
      if (!seen.has(other)) { seen.add(other); next.push(other); }
    }
    frontier = next;
  }
  return false;
}

/**
 * Whether the molfile stored with a molecule says anything of bond stereo: a V2000 bond stereo code (wedge, hash, either) or a
 * V3000 bond CFG, or an acyclic double bond with a neighbor other than a hydrogen at each end, whose E/Z a molfile gives by its
 * coordinates alone (every code 0). A double bond in a ring of 3 to 7 atoms, or with only hydrogens at an end, has no E/Z to lose.
 * Read with the clipboard adapter's molfile reader, which exposes these; nothing here parses a molfile.
 */
function molfileBondStereo(molecule: MoleculeObject): boolean {
  if (molecule.structureFormat !== "molfile-v2000" && molecule.structureFormat !== "molfile-v3000") return false;
  try {
    const { atoms, bonds, unreadStructure, countMismatch } = readMolfilePasteTable(molecule.structure, molecule.structureFormat);
    // An atom or bond record that failed to read (or a count mismatch) could hold stereo. Property lines and skipped blocks
    // (M lines, S-group and R-group sections) cannot, so app-written molfiles with abbreviations or charges stay quiet.
    if (unreadStructure || countMismatch) return true;
    if (bonds.some(bond => bond.stereoCode !== 0)) return true;
    const hydrogens = new Set(atoms.filter(atom => atom.element === "H" && !atom.isotope).map(atom => atom.number));
    const adjacent = new Map<number, number[]>();
    for (const bond of bonds) {
      // Only covalent bonds close a ring: a dative (9) or hydrogen (10) bond does not.
      if (bond.orderCode === 9 || bond.orderCode === 10) continue;
      adjacent.set(bond.fromIndex, [...adjacent.get(bond.fromIndex) ?? [], bond.toIndex]);
      adjacent.set(bond.toIndex, [...adjacent.get(bond.toIndex) ?? [], bond.fromIndex]);
    }
    // An end carries E/Z only with another neighbor that is not a hydrogen; two hydrogens (or none) at an end leave nothing to tell apart.
    const hasSubstituent = (end: number, partner: number) =>
      (adjacent.get(end) ?? []).some(other => other !== partner && !hydrogens.has(other));
    return bonds.some(bond => bond.orderCode === 2 && hasSubstituent(bond.fromIndex, bond.toIndex) &&
      hasSubstituent(bond.toIndex, bond.fromIndex) && !inSmallRing(adjacent, bond.fromIndex, bond.toIndex));
  } catch {
    // A source that cannot be read cannot be shown to hold no stereo.
    return true;
  }
}

/**
 * Whether the source stored with a molecule (its SMILES or molfile, whatever the format) says anything of stereo: a
 * tetrahedral tag or a directed double bond in a SMILES, atom parity, enhanced stereo or bond stereo in a molfile. Only the stored
 * source is read: neither the drawing nor the file records kept beside it (`compatibility.unknown`).
 */
export function storedSourceMayCarryStereo(molecule: MoleculeObject): boolean {
  if (molecule.structureFormat === "smiles") {
    const counts = smilesStereoElementCounts(molecule.structure);
    return counts.tetrahedral + counts.doubleBonds > 0;
  }
  return molfileSourceMayCarryStereo(molecule) || molfileBondStereo(molecule);
}

/** Stereo evidence in the drawn model, including annotations retained from imports. */
export function cleanUpDrawingMayCarryStereo(molecule: MoleculeObject): boolean {
  if (molecule.chemistry?.stereochemistry.length) return true;
  const metadata = molecule.compatibility?.unknown;
  if (["cdxmlAtomStereochemistryByAtomId", "atomStereochemistryByAtomId", "stereochemistryByAtomId",
    "enhancedStereoByAtomId", "atomEnhancedStereoByAtomId", "cdxmlEnhancedStereoByAtomId"]
    .some(key => {
      const entries = metadata?.[key];
      return entries && typeof entries === "object" && Object.keys(entries).length > 0;
    })) return true;

  if (molfileSourceMayCarryStereo(molecule)) return true;

  if (molecule.bonds.some(bond => {
    const style = bond.display?.bondStyle;
    return style === "wedge" || style === "hashed" || style === "wavy";
  })) return true;
  const geometryBonds = molecule.bonds.filter(bond => bond.order === "double" && bond.stereo !== "either");
  if (geometryBonds.length === 0) return false;
  const neighbors = new Map(molecule.atoms.map(atom => [atom.id, new Set<string>()]));
  for (const { fromAtomId, toAtomId } of chemicalBonds(molecule.bonds)) {
    neighbors.get(fromAtomId)?.add(toAtomId);
    neighbors.get(toAtomId)?.add(fromAtomId);
  }
  return geometryBonds.some(bond =>
    (neighbors.get(bond.fromAtomId)?.size ?? 0) > 1 && (neighbors.get(bond.toAtomId)?.size ?? 0) > 1);
}

/** Verify the native chemistry of an unreadable drawing without inferring bond orders or valence. */
export function cleanUpNativeIdentityRefusal(before: MoleculeObject, after: MoleculeObject | undefined): string | undefined {
  if (!after || before.atoms.length !== after.atoms.length || before.bonds.length !== after.bonds.length) {
    return "it would change the number of atoms or bonds in the unreadable drawing";
  }
  for (const [i, atom] of before.atoms.entries()) {
    const next = after.atoms[i]!;
    if (atom.id !== next.id || atom.element !== next.element || atom.formalCharge !== next.formalCharge ||
      atom.isotope !== next.isotope || (atom.markRadicals ?? 0) !== (next.markRadicals ?? 0) ||
      atom.hydrogenCount !== next.hydrogenCount || atom.labelLiteral !== next.labelLiteral ||
      (atom.labelAsGroup ?? false) !== (next.labelAsGroup ?? false) || atom.schemeAbbreviation !== next.schemeAbbreviation || atom.labelBondSide?.side !== next.labelBondSide?.side ||
      atom.labelBondSide?.atomId !== next.labelBondSide?.atomId) {
      return `it would change atom ${atom.element}${i + 1} (${atom.id}) in the unreadable drawing`;
    }
  }
  for (const [i, bond] of before.bonds.entries()) {
    const next = after.bonds[i]!;
    if (bond.id !== next.id || bond.fromAtomId !== next.fromAtomId || bond.toAtomId !== next.toAtomId ||
      bond.order !== next.order || bond.stereo !== next.stereo || bond.display?.bondStyle !== next.display?.bondStyle) {
      return `it would change bond ${bond.id} in the unreadable drawing`;
    }
  }
  if (cleanUpDrawingMayCarryStereo(after)) return "it would introduce stereo into the unreadable drawing";
}

/**
 * Whether `after` (Clean Up's layout) may replace `before` (the drawing). Undefined when every form
 * readable on either side reads the same isomeric SMILES on both, RDKit reads the same chiral tag at
 * every atom and the same cis/trans at every double bond, and any dative drawing's own geometry agrees.
 * Otherwise "changed" with a detail naming each stereo
 * element that would change. An unreadable layout needs identical native chemistry and no drawn
 * stereo. With no reader the caller keeps the drawing.
 */
export async function cleanUpStereoVerdict(
  before: MoleculeObject, after: MoleculeObject, reader: CleanUpStereoReader | undefined,
  verifiedByNativeGraph?: Set<string>
): Promise<CleanUpStereoVerdict | undefined> {
  if (!reader) return { reason: "unchecked", detail: CLEAN_UP_STEREO_READER_UNAVAILABLE };
  const drawn = await reader(before);
  if (!drawn.ok) {
    if (cleanUpDrawingMayCarryStereo(before)) return { reason: "unchecked", detail: drawn.detail };
    const detail = cleanUpNativeIdentityRefusal(before, after);
    if (detail) return { reason: "changed", detail };
    verifiedByNativeGraph?.add(before.id);
    return undefined;
  }
  const laidOut = await reader(after);
  if (!laidOut.ok) return { reason: "unchecked", detail: laidOut.detail };
  const wasReadings = drawn.readings ?? [drawn.reading], nowReadings = laidOut.readings ?? [laidOut.reading];
  const forms = new Set<CleanUpStereoReadForm>([...wasReadings, ...nowReadings].map(reading => reading.readForm));
  for (const form of forms) {
    const was = wasReadings.find(reading => reading.readForm === form);
    const now = nowReadings.find(reading => reading.readForm === form);
    if (!was || !now) {
      return { reason: "unchecked", detail: "the structure checker couldn't read this molecule in the same form before and after Clean Up" };
    }
    if (was.smiles !== now.smiles || !sameEntries(was.centers, now.centers) || !sameEntries(was.doubleBonds, now.doubleBonds)) {
      return { reason: "changed", detail: stereoChangeDetail(was, now) };
    }
  }
  if (drawn.readings || laidOut.readings) {
    return cleanUpDrawnStereoRefusal(before, after, wasReadings, nowReadings, new Set(drawn.dativeBondIds ?? laidOut.dativeBondIds));
  }
  return undefined;
}

type DrawnTurn = -1 | 1 | undefined;

function drawnDirection(molecule: MoleculeObject, fromId: string, toId: string): [number, number] | undefined {
  const from = molecule.atoms.find(atom => atom.id === fromId), to = molecule.atoms.find(atom => atom.id === toId);
  if (!from || !to) return undefined;
  const x = to.x - from.x, y = to.y - from.y, length = Math.hypot(x, y);
  return length > 0 ? [x / length, y / length] : undefined;
}

function drawnCross(a: readonly number[], b: readonly number[]): number {
  return a[0]! * b[1]! - a[1]! * b[0]!;
}

function drawnTurn(value: number, tolerance = 0.05): DrawnTurn {
  return Math.abs(value) > tolerance ? value > 0 ? 1 : -1 : undefined;
}

/** The side of b=c on which a and d are drawn, with dative bonds counted as ordinary neighbors. */
function drawnDoubleBondSide(molecule: MoleculeObject, a: string, b: string, c: string, d: string): DrawnTurn {
  const axis = drawnDirection(molecule, b, c), first = drawnDirection(molecule, b, a), second = drawnDirection(molecule, c, d);
  if (!axis || !first || !second) return undefined;
  const left = drawnTurn(drawnCross(axis, first), 0.001), right = drawnTurn(drawnCross(axis, second), 0.001);
  return left && right ? left === right ? 1 : -1 : undefined;
}

function drawnNeighborOrder(molecule: MoleculeObject): Map<string, string[]> {
  const neighbors = new Map(molecule.atoms.map(atom => [atom.id, [] as string[]]));
  for (const bond of chemicalBonds(molecule.bonds)) {
    neighbors.get(bond.fromAtomId)?.push(bond.toAtomId);
    neighbors.get(bond.toAtomId)?.push(bond.fromAtomId);
  }
  return neighbors;
}

type DrawnAdjacency = ReadonlyMap<string, readonly { atomId: string; bond: MoleculeBond }[]>;

function drawnAdjacency(molecule: MoleculeObject, omittedBondIds: ReadonlySet<string> = new Set<string>()): DrawnAdjacency {
  const adjacent = new Map<string, { atomId: string; bond: MoleculeBond }[]>();
  for (const atom of molecule.atoms) adjacent.set(atom.id, []);
  for (const bond of chemicalBonds(molecule.bonds)) {
    if (omittedBondIds.has(bond.id)) continue;
    adjacent.get(bond.fromAtomId)?.push({ atomId: bond.toAtomId, bond });
    adjacent.get(bond.toAtomId)?.push({ atomId: bond.fromAtomId, bond });
  }
  return adjacent;
}

/** Constitutional atom classes, including drawn atom marks, refined until the partition stops growing. */
function drawnAtomClasses(molecule: MoleculeObject, adjacent: DrawnAdjacency): ReadonlyMap<string, number> {
  const marked = new Set(molecule.bonds.filter(bond => ["wedge", "hashed"].includes(bond.display?.bondStyle ?? ""))
    .map(bond => bond.fromAtomId));
  const compress = (entries: readonly (readonly [string, string])[]) => {
    const signatures = [...new Set(entries.map(([, signature]) => signature))].sort();
    const numbers = new Map(signatures.map((signature, index) => [signature, index]));
    return new Map(entries.map(([id, signature]) => [id, numbers.get(signature)!]));
  };
  let classes = compress(molecule.atoms.map(atom => [atom.id,
    JSON.stringify([atom.element, atom.formalCharge, atom.isotope ?? 0, marked.has(atom.id),
      atom.markRadicals ?? 0, atom.hydrogenCount ?? 0])]));
  let distinct = new Set(classes.values()).size;
  for (;;) {
    const next = compress(molecule.atoms.map(atom => [atom.id, JSON.stringify([
      classes.get(atom.id),
      (adjacent.get(atom.id) ?? []).map(({ atomId, bond }) =>
        `${classes.get(atomId)}:${isDativeBond(bond) ? "dative" : bond.order}`).sort()
    ])]));
    const nextDistinct = new Set(next.values()).size;
    if (nextDistinct === distinct) return next;
    classes = next;
    distinct = nextDistinct;
  }
}

function drawnOrdinaryEdges(adjacent: DrawnAdjacency, id: string) {
  return (adjacent.get(id) ?? []).filter(edge => !isDativeBond(edge.bond));
}

function drawnSideIsStereoFree(molecule: MoleculeObject, adjacent: DrawnAdjacency, smallRingAdjacent: DrawnAdjacency,
  bond: MoleculeBond, endId: string, beforeReadings: readonly CleanUpStereoReading[]): boolean {
  const side = new Set([endId]);
  const queue = [endId];
  for (let index = 0; index < queue.length; index++) {
    for (const edge of adjacent.get(queue[index]!) ?? []) {
      if (edge.bond.id === bond.id || side.has(edge.atomId)) continue;
      side.add(edge.atomId);
      queue.push(edge.atomId);
    }
  }
  const furtherGroups = (id: string, otherId: string, omitted: string) => (adjacent.get(id) ?? [])
    .filter(edge => edge.atomId !== otherId && edge.bond.id !== omitted);
  for (const candidate of molecule.bonds) {
    if (!side.has(candidate.fromAtomId) && !side.has(candidate.toAtomId)) continue;
    if (isDativeBond(candidate)) return false;
    if (["wedge", "hashed", "wavy"].includes(candidate.display?.bondStyle ?? "")) return false;
    if (candidate.id === bond.id || candidate.order !== "double" || candidate.stereo === "either" ||
      drawnDoubleInSmallRing(smallRingAdjacent, candidate)) continue;
    if (furtherGroups(candidate.fromAtomId, candidate.toAtomId, candidate.id).length > 0 &&
      furtherGroups(candidate.toAtomId, candidate.fromAtomId, candidate.id).length > 0) return false;
  }
  return !molecule.atoms.some((atom, index) => side.has(atom.id) &&
    beforeReadings.some(reading => {
      const tag = reading.centers.get(index);
      return tag === "cw" || tag === "ccw";
    }));
}

/** Skip equal groups only when their whole side, reached over every chemical bond without crossing
 *  the double bond, has no arrow, no stereo marks, no other double bond that can carry E/Z, and no
 *  engine-defined handed center. */
function drawnHasEqualSubstituents(molecule: MoleculeObject, adjacent: DrawnAdjacency, smallRingAdjacent: DrawnAdjacency,
  bond: MoleculeBond, endId: string, substituents: readonly string[], classes: ReadonlyMap<string, number>,
  beforeReadings: readonly CleanUpStereoReading[]): boolean {
  let equal = false;
  for (const [index, id] of substituents.entries()) for (const other of substituents.slice(index + 1)) {
    if (classes.get(id) === undefined || classes.get(id) !== classes.get(other)) continue;
    if (!drawnSideIsStereoFree(molecule, adjacent, smallRingAdjacent, bond, endId, beforeReadings)) return false;
    equal = true;
  }
  return equal;
}

/** A double bond in a ring of three through seven atoms has no freely drawn E/Z geometry.
 *  Miscounted dative bonds are absent from the adjacency, so an arrow-closed ring does not qualify. */
function drawnDoubleInSmallRing(adjacent: DrawnAdjacency, bond: MoleculeBond): boolean {
  const seen = new Set([bond.fromAtomId]);
  const queue = [{ atomId: bond.fromAtomId, distance: 0 }];
  for (let index = 0; index < queue.length; index++) {
    const { atomId, distance } = queue[index]!;
    if (distance >= 6) continue;
    for (const edge of adjacent.get(atomId) ?? []) {
      if (edge.bond.id === bond.id || seen.has(edge.atomId)) continue;
      if (edge.atomId === bond.toAtomId) {
        if (distance + 1 >= 2) return true;
        continue;
      }
      seen.add(edge.atomId);
      queue.push({ atomId: edge.atomId, distance: distance + 1 });
    }
  }
  return false;
}

function drawnWedgeMarks(molecule: MoleculeObject): Map<string, Map<string, string>> {
  const marks = new Map<string, Map<string, string>>();
  for (const bond of molecule.bonds) {
    const style = bond.display?.bondStyle;
    if (style !== "wedge" && style !== "hashed") continue;
    const center = marks.get(bond.fromAtomId) ?? new Map<string, string>();
    center.set(bond.toAtomId, style);
    marks.set(bond.fromAtomId, center);
  }
  return marks;
}

/** Handedness of one wedge/hash center, in the neighbor order supplied by the caller. */
function drawnCenterTurn(molecule: MoleculeObject, centerId: string, order: readonly string[],
  marks: ReadonlyMap<string, string>): DrawnTurn {
  if (order.length !== 3 && order.length !== 4) return undefined;
  const center = molecule.atoms.find(atom => atom.id === centerId);
  if (!center) return undefined;
  const flat = new Map<string, [number, number]>();
  for (const id of order) {
    const direction = drawnDirection(molecule, centerId, id);
    if (!direction) return undefined;
    flat.set(id, direction);
  }
  if (order.length === 3) {
    const around = order.map((id, index) => drawnTurn(drawnCross(flat.get(id)!, flat.get(order[(index + 1) % 3]!)!)));
    if (!around[0] || around.some(way => way !== around[0])) return undefined;
  }
  const readings = [...marks].map(([markedId, style]) => {
    if (!flat.has(markedId)) return undefined;
    const points = order.map(id => [...flat.get(id)!, id === markedId ? style === "wedge" ? 1 : -1 : 0] as const);
    // A nearly flat center has no reliable hand; drawnTurn applies that tolerance to the volume.
    return drawnTurn((order.length === 3 ? 4 : 1) * tetrahedralParity([0, 0, 0], points));
  });
  return readings.every(reading => reading === readings[0]) ? readings[0] : undefined;
}

function engineCenterTag(reading: CleanUpStereoReading, molecule: MoleculeObject, centerId: string): string | undefined {
  const tag = reading.centers.get(molecule.atoms.findIndex(atom => atom.id === centerId));
  return tag === "cw" || tag === "ccw" ? tag : undefined;
}

function sameDefinedEngineCenter(beforeReadings: readonly CleanUpStereoReading[], afterReadings: readonly CleanUpStereoReading[],
  before: MoleculeObject, after: MoleculeObject, centerId: string): boolean {
  return beforeReadings.some(was => {
    const tag = engineCenterTag(was, before, centerId);
    const now = afterReadings.find(reading => reading.readForm === was.readForm);
    return tag !== undefined && now !== undefined && engineCenterTag(now, after, centerId) === tag;
  });
}

/** Drawn stereo evidence for a miscounted dative drawing, with engine readings where geometry is ambiguous. */
export function cleanUpDrawnStereoRefusal(before: MoleculeObject, after: MoleculeObject,
  beforeReadings: readonly CleanUpStereoReading[] = [], afterReadings: readonly CleanUpStereoReading[] = [],
  miscountedDativeBondIds: ReadonlySet<string> = new Set<string>()): CleanUpStereoVerdict | undefined {
  const name = (molecule: MoleculeObject, id: string) => {
    const index = molecule.atoms.findIndex(atom => atom.id === id);
    return index < 0 ? id : `${molecule.atoms[index]!.element}${index + 1}`;
  };
  const beforeNeighbors = drawnNeighborOrder(before), afterNeighbors = drawnNeighborOrder(after);
  const adjacent = drawnAdjacency(before), ringAdjacent = drawnAdjacency(before, miscountedDativeBondIds);
  let classes: ReadonlyMap<string, number> | undefined;
  const substituents = (endId: string, otherId: string) => (adjacent.get(endId) ?? [])
    .filter(edge => edge.atomId !== otherId && !isDativeBond(edge.bond)).map(edge => edge.atomId);
  for (const bond of before.bonds) {
    if (bond.order !== "double" || bond.stereo === "either") continue;
    const next = after.bonds.find(candidate => candidate.id === bond.id);
    if (!next) return { reason: "changed", detail: "it would remove a double bond from the drawing" };
    if ([bond.fromAtomId, bond.toAtomId].some(endId => (adjacent.get(endId) ?? [])
      .some(edge => edge.bond.id !== bond.id && edge.bond.order === "double")) || drawnDoubleInSmallRing(ringAdjacent, bond)) continue;
    const first = substituents(bond.fromAtomId, bond.toAtomId);
    const second = substituents(bond.toAtomId, bond.fromAtomId);
    if (!first.length || !second.length) continue;
    classes ??= drawnAtomClasses(before, adjacent);
    if (drawnHasEqualSubstituents(before, adjacent, ringAdjacent, bond, bond.fromAtomId, first, classes, beforeReadings) ||
      drawnHasEqualSubstituents(before, adjacent, ringAdjacent, bond, bond.toAtomId, second, classes, beforeReadings)) continue;
    for (const a of first) for (const d of second) {
      const was = drawnDoubleBondSide(before, a, bond.fromAtomId, bond.toAtomId, d);
      const now = drawnDoubleBondSide(after, a, bond.fromAtomId, bond.toAtomId, d);
      if (was === now) continue;
      const label = `its ${name(before, bond.fromAtomId)}=${name(before, bond.toAtomId)} double bond`;
      if (was !== undefined && now !== undefined) return { reason: "changed", detail: `it would reverse the drawn geometry of ${label}` };
      return { reason: "unchecked", detail: `a substituent of ${label} is in line with the double bond before or after Clean Up, so its E/Z geometry cannot be checked` };
    }
  }

  const beforeMarks = drawnWedgeMarks(before), afterMarks = drawnWedgeMarks(after);
  const centers = new Set(beforeMarks.keys());
  for (const center of afterMarks.keys()) {
    if (!centers.has(center) && beforeReadings.some(reading => engineCenterTag(reading, before, center) !== undefined)) centers.add(center);
  }
  for (const center of centers) {
    const wasMarks = beforeMarks.get(center), nowMarks = afterMarks.get(center);
    const order = beforeNeighbors.get(center) ?? [], nextOrder = afterNeighbors.get(center) ?? [];
    if (order.length !== nextOrder.length || order.some(id => !nextOrder.includes(id))) {
      return { reason: "changed", detail: `it would change the neighbors at the wedge or hash center ${name(before, center)}` };
    }
    const engineAgrees = sameDefinedEngineCenter(beforeReadings, afterReadings, before, after, center);
    if (!wasMarks) {
      if (engineAgrees) continue;
      return { reason: "changed", detail: `it would add a wedge or hash mark that changes the stereocenter at ${name(before, center)}` };
    }
    if (!nowMarks) {
      if (engineAgrees) continue;
      return { reason: "changed", detail: `it would remove the wedge or hash marks at ${name(before, center)} without preserving its stereocenter` };
    }
    const was = drawnCenterTurn(before, center, order, wasMarks);
    const now = drawnCenterTurn(after, center, order, nowMarks);
    if (was !== undefined && now !== undefined) {
      if (was === now) continue;
      return { reason: "changed", detail: `it would invert the drawn handedness at ${name(before, center)}` };
    }
    if (engineAgrees) continue;
    return { reason: "unchecked", detail: `the drawn handedness at ${name(before, center)} is unclear, and the structure checker cannot confirm that Clean Up preserves it` };
  }
  return undefined;
}

function sameEntries<K>(a: ReadonlyMap<K, string>, b: ReadonlyMap<K, string>): boolean {
  return a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);
}

/** Each stereo element the two readings disagree on, as the end of a status sentence. */
function stereoChangeDetail(was: CleanUpStereoReading, now: CleanUpStereoReading): string {
  const name = (index: number) => was.atomNames[index] ?? `atom ${index + 1}`;
  const changes: string[] = [];
  const bondKeys = [...new Set([...was.doubleBonds.keys(), ...now.doubleBonds.keys()])]
    .sort((p, q) => { const [a, b] = p.split("-").map(Number), [c, d] = q.split("-").map(Number); return a! - c! || b! - d!; });
  // Only cis/trans and cw/ccw are a defined geometry; RDKit's other words ("either" for a bond
  // drawn in line, an unknown center) define none.
  const defined = (value: string | undefined, kinds: readonly string[]) => value !== undefined && kinds.includes(value);
  for (const key of bondKeys) {
    const before = was.doubleBonds.get(key), after = now.doubleBonds.get(key);
    if (before === after) continue;
    const [a, b] = key.split("-").map(Number);
    const bond = `its ${name(a!)}=${name(b!)} double bond`;
    const wasDefined = defined(before, ["cis", "trans"]), nowDefined = defined(after, ["cis", "trans"]);
    if (wasDefined && nowDefined) changes.push(`reverse the E/Z geometry of ${bond}`);
    else if (nowDefined) changes.push(`give ${bond} an E/Z geometry it is not drawn with`);
    else if (wasDefined) changes.push(`lose the E/Z geometry of ${bond}`);
    else changes.push(`change how the E/Z geometry of ${bond} is read`);
  }
  const centerKeys = [...new Set([...was.centers.keys(), ...now.centers.keys()])].sort((a, b) => a - b);
  for (const index of centerKeys) {
    const before = was.centers.get(index), after = now.centers.get(index);
    if (before === after) continue;
    const wasDefined = defined(before, ["cw", "ccw"]), nowDefined = defined(after, ["cw", "ccw"]);
    if (wasDefined && nowDefined) changes.push(`invert the stereocenter at ${name(index)}`);
    else if (nowDefined) changes.push(`make ${name(index)} a stereocenter it is not drawn as`);
    else if (wasDefined) changes.push(`lose the stereocenter at ${name(index)}`);
    else changes.push(`change how the stereocenter at ${name(index)} is read`);
  }
  if (changes.length === 0) return "tidying it would have changed the stereochemistry Copy As SMILES writes for it";
  const shown = changes.length > 4 ? [...changes.slice(0, 3), `change ${changes.length - 3} more stereo elements`] : changes;
  return `it would ${shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`}`;
}

/**
 * How the status names each structure in `molecules` (a Clean Up's targets): its molecular formula,
 * with any R group, placeholder or abbreviation it is drawn with ("C13H19 with R1"), and, when
 * another target reads the same, where it is among them ("the leftmost C14H22").
 */
export function cleanUpStructureNames(molecules: readonly MoleculeObject[]): Map<string, string> {
  const base = new Map(molecules.map(molecule => [molecule.id, cleanUpStructureBaseName(molecule)]));
  const names = new Map<string, string>();
  const groups = new Map<string, MoleculeObject[]>();
  for (const molecule of molecules) {
    const key = base.get(molecule.id)!;
    groups.set(key, [...(groups.get(key) ?? []), molecule]);
  }
  for (const [label, group] of groups) {
    if (group.length === 1) { names.set(group[0]!.id, label); continue; }
    const centers = group.map(molecule => {
      const n = Math.max(1, molecule.atoms.length);
      return { id: molecule.id, x: molecule.atoms.reduce((sum, atom) => sum + atom.x, 0) / n,
        y: molecule.atoms.reduce((sum, atom) => sum + atom.y, 0) / n };
    });
    const spread = (axis: "x" | "y") => Math.max(...centers.map(c => c[axis])) - Math.min(...centers.map(c => c[axis]));
    const horizontal = spread("x") >= spread("y");
    const axis = horizontal ? "x" : "y";
    const ordered = [...centers].sort((p, q) => p[axis] - q[axis]);
    const [first, last, from] = horizontal ? ["leftmost", "rightmost", "left"] : ["topmost", "bottommost", "top"];
    ordered.forEach((center, rank) => {
      names.set(center.id, rank === 0 ? `the ${first} ${label}` : rank === ordered.length - 1 ? `the ${last} ${label}`
        : `the ${ORDINALS[rank] ?? `${rank + 1}th`} ${label} from the ${from}`);
    });
  }
  return names;
}

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];

/** A structure's formula and the drawn labels the formula does not show. */
function cleanUpStructureBaseName(molecule: MoleculeObject): string {
  let formula: string | undefined;
  let labels: string[] = [];
  try {
    formula = nativeSingleBondGraphMetadata(molecule.atoms, molecule.bonds).formula || undefined;
    labels = [...new Set([...nativeMoleculeUnspellableLabels(molecule),
      ...expandNativeMoleculeLabelGroups(molecule).expansions.map(expansion => expansion.label)])];
  } catch {
    // A structure the formula writer cannot read is still named, by its size.
  }
  const head = formula ?? `the ${molecule.atoms.length}-atom structure`;
  return labels.length ? `${head} with ${labels.join(", ")}` : head;
}

/** Most structures one status names, sentence by sentence. */
const CLEAN_UP_SKIPS_NAMED = 3;

/**
 * The status for the structures Clean Up kept as drawn, one sentence each, naming the structure
 * among `molecules` (the Clean Up's targets as drawn); undefined when none were kept.
 */
export function cleanUpSkipStatus(skipped: readonly CleanUpSkip[], molecules: readonly MoleculeObject[], loadError?: string): string | undefined {
  const unique = skipped.filter((entry, index) => skipped.findIndex(other => other.objectId === entry.objectId) === index);
  if (unique.length === 0) return undefined;
  const loadFailure = loadError ? `the structure checker couldn't load (${loadError})` : CLEAN_UP_STEREO_READER_UNAVAILABLE;
  if (unique.every(entry => entry.detail === CLEAN_UP_STEREO_READER_UNAVAILABLE)) {
    return unique.length === 1
      ? `Clean Up skipped this structure: ${loadFailure}.`
      : `Clean Up skipped ${unique.length} structures: ${loadFailure}.`;
  }
  const names = cleanUpStructureNames(molecules);
  const sentences = unique.slice(0, CLEAN_UP_SKIPS_NAMED)
    .map(entry => {
      const name = names.get(entry.objectId) ?? "a structure";
      const detail = entry.detail === CLEAN_UP_STEREO_READER_UNAVAILABLE ? loadFailure : entry.detail;
      return entry.reason === "unchecked"
        ? `Clean Up skipped ${name}: ${detail}.`
        : `Clean Up left ${name} unchanged: ${detail}.`;
    });
  const more = unique.length - CLEAN_UP_SKIPS_NAMED;
  if (more > 0) sentences.push(`It also left ${more} more ${more === 1 ? "structure" : "structures"} unchanged.`);
  return sentences.join(" ");
}

/**
 * The reader Clean Up uses in the app: RDKit, loaded on first use (never at startup, AGENTS.md
 * section 13), through the same loader and identifier route as Copy As SMILES. Undefined when
 * RDKit cannot be loaded; the caller then keeps every proposed layout from replacing its drawing.
 */
export async function loadCleanUpStereoReader(onLoadError?: (message: string) => void): Promise<CleanUpStereoReader | undefined> {
  try {
    const { registerRdkitWasmLoader } = await import("./rdkitWasmLoader");
    registerRdkitWasmLoader();
    const [{ computeStructureIdentifiers }, { acceptorElementIsMiscounted, ensureRdkit }] = await Promise.all([
      import("@chemdraft/rdkit-adapter/identifiers"), import("@chemdraft/rdkit-adapter")
    ]);
    const rdkit = await ensureRdkit();
    return createCleanUpStereoReader(computeStructureIdentifiers, molblock => {
      const mol = rdkit.get_mol(molblock, JSON.stringify({ removeHs: false }));
      if (!mol) return undefined;
      try {
        return mol.get_json?.();
      } finally {
        mol.delete();
      }
    }, acceptorElementIsMiscounted);
  } catch (error) {
    onLoadError?.(errorStatusText(error));
    return undefined;
  }
}
