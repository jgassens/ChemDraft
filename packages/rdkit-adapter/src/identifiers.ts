/**
 * Structure identifiers for Copy As: canonical SMILES, InChI, and InChI Key, straight from the
 * engine. Export verification optionally reparses the returned SMILES; every value is RDKit's
 * own (never re-derived here), per the
 * one-interpretation-engine rule in AGENTS.md §8 Analysis and prediction claims.
 */
import { ensureRdkit, type RdkitMinimalModule } from "./conformer";
import { throwIfRdkitEngineError } from "./engineGuard";
import { elementSymbol, rdkitHasIndeterminateBonds, type RdkitJson } from "./composition";

export interface StructureIdentifiers {
  smiles?: string;
  inchi?: string;
  inchiKey?: string;
  /** Reparsed states in SMILES output order; empty when requested but unverified. */
  smilesAtomStates?: SmilesAtomState[];
  /** Output index → input CTAB index, supplied by RDKit's SMILES writer. */
  smilesAtomOrder?: number[];
}

interface IdentifierCapableMol {
  get_num_atoms?(): number;
  get_smiles?(): string;
  get_inchi?(): string;
  get_json?(): string;
  get_prop?(name: string): string;
  delete(): void;
}

interface IdentifierCapableModule extends RdkitMinimalModule {
  get_inchikey_for_inchi?(inchi: string): string;
}

/**
 * Parse a molblock and read the identifiers the loaded engine build supports. Returns undefined
 * when the engine cannot parse the structure at all; individual fields are absent when the
 * artifact lacks the binding (probed by value, not presence — an old artifact simply omits them).
 */
export async function computeStructureIdentifiers(
  molblock: string,
  options: { includeAtomStates?: boolean } = {}
): Promise<StructureIdentifiers | undefined> {
  const module = (await ensureRdkit()) as IdentifierCapableModule;
  const molecule = (options.includeAtomStates
    ? module.get_mol(molblock, JSON.stringify({ removeHs: false }))
    : module.get_mol(molblock)) as IdentifierCapableMol | null;
  if (!molecule) {
    return undefined;
  }

  try {
    // No atoms means nothing to identify. Asked first because the engine's JSON writer throws a C++
    // exception for an empty molecule, and an exception escaping the engine retires the instance.
    if (isEmptyMolecule(molecule)) return undefined;
    if (typeof molecule.get_json === "function" && rdkitHasIndeterminateBonds(JSON.parse(molecule.get_json()) as RdkitJson)) {
      return undefined;
    }
    const identifiers: StructureIdentifiers = {};
    if (typeof molecule.get_smiles === "function") {
      const smiles = molecule.get_smiles();
      if (smiles) {
        identifiers.smiles = smiles;
        if (options.includeAtomStates) {
          // Distinguish failed verification from identifier-only callers without a parser.
          identifiers.smilesAtomStates = [];
          try {
            // get_smiles sets this property to the exact traversal it just emitted. Retaining
            // explicit H above keeps these indices aligned with the input CTAB atom block.
            const value = molecule.get_prop?.("_smilesAtomOutputOrder");
            const order: unknown = value ? JSON.parse(value) : undefined;
            const states = await computeSmilesAtomStates(smiles);
            if (states && Array.isArray(order) && order.length === states.length &&
                order.every((index: unknown) => Number.isInteger(index) && Number(index) >= 0) &&
                new Set(order).size === order.length) {
              identifiers.smilesAtomStates = states;
              identifiers.smilesAtomOrder = order as number[];
            }
          } catch (error) {
            // An engine failure escapes: the SMILES above came from the same retired instance.
            throwIfRdkitEngineError(error);
            // Keep the SMILES, but leave explicit evidence that its atom states are unverified.
          }
        }
      }
    }
    if (typeof molecule.get_inchi === "function") {
      const inchi = molecule.get_inchi();
      if (inchi) {
        identifiers.inchi = inchi;
        if (typeof module.get_inchikey_for_inchi === "function") {
          const inchiKey = module.get_inchikey_for_inchi(inchi);
          if (inchiKey) {
            identifiers.inchiKey = inchiKey;
          }
        }
      }
    }
    return identifiers;
  } finally {
    molecule.delete();
  }
}

function isEmptyMolecule(molecule: IdentifierCapableMol): boolean {
  return typeof molecule.get_num_atoms === "function" && molecule.get_num_atoms() === 0;
}

/** RDKit's sanitized state; hydrogenCount includes bracket/implicit H and bonded H atoms. */
export interface SmilesAtomState {
  element: string;
  formalCharge: number;
  isotope: number;
  nRad: number;
  hydrogenCount: number;
}

/**
 * Read atoms in SMILES token order without canonicalizing or removing explicit hydrogen atoms.
 * Uses the registered, cached engine; importing this module does not initialize RDKit.
 * An absent/empty JSON binding is an unavailable capability, never a zero-valued atom state.
 */
export async function computeSmilesAtomStates(smiles: string): Promise<SmilesAtomState[] | undefined> {
  const module = await ensureRdkit();
  const molecule = module.get_mol(smiles, JSON.stringify({ removeHs: false })) as IdentifierCapableMol | null;
  if (!molecule) return undefined;
  try {
    if (isEmptyMolecule(molecule) || typeof molecule.get_json !== "function") return undefined;
    const value = molecule.get_json();
    if (!value) return undefined;
    const json = JSON.parse(value) as RdkitJson;
    const graph = json.molecules?.[0];
    const defaults = json.defaults?.atom;
    // Required CommonChem defaults, not a parallel set of chemistry defaults.
    if (!graph || !defaults || ["z", "chg", "isotope", "nRad", "impHs"].some(
      (key) => !Number.isInteger(defaults[key as keyof typeof defaults])
    )) return undefined;
    const atoms = graph.atoms.map((atom) => ({ ...defaults, ...atom }));
    const bondedHydrogens = new Array<number>(atoms.length).fill(0);
    for (const { atoms: [a, b] } of graph.bonds ?? []) {
      if (atoms[b]?.z === 1) bondedHydrogens[a]! += 1;
      if (atoms[a]?.z === 1) bondedHydrogens[b]! += 1;
    }
    return atoms.map((atom, index) => ({
      element: elementSymbol(atom.z!), formalCharge: atom.chg!, isotope: atom.isotope!,
      nRad: atom.nRad!, hydrogenCount: atom.impHs! + bondedHydrogens[index]!
    }));
  } finally {
    molecule.delete();
  }
}

/**
 * What RDKit reads of the stereochemistry of one drawing, place by place, in the molfile's own atom order. Two drawings
 * of one graph, written in the same order, can be compared: each hand is relative to that order, never to CIP rank.
 */
export interface DrawnStereoReading {
  /**
   * Canonical isomeric SMILES. The molecule reads differently only when this does: in a symmetric ring both hands can turn
   * over while the molecule stays the same.
   */
  smiles: string;
  /** Atom index and the hand it holds. */
  centers: readonly (readonly [atom: number, hand: "cw" | "ccw"])[];
  /** The two ends, lower index first, and how the lowest-numbered neighbors of both ends lie. */
  doubleBonds: readonly (readonly [from: number, to: number, side: "cis" | "trans"])[];
  /** CIP letters, when asked for: R, S (r, s where the hand depends on other centers), E or Z. */
  letters?: {
    centers: readonly (readonly [atom: number, letter: string])[];
    doubleBonds: readonly (readonly [from: number, to: number, letter: string])[];
  };
}

/**
 * The reading with an engine that is already loaded (the identity worker holds one). Undefined when RDKit cannot read
 * the structure, or when a bond order is unknown to it.
 */
export function drawnStereoReading(
  module: Pick<RdkitMinimalModule, "get_mol">, molblock: string, options: { letters?: boolean } = {}
): DrawnStereoReading | undefined {
  const molecule = module.get_mol(molblock, JSON.stringify({ removeHs: false })) as
    (IdentifierCapableMol & { get_stereo_tags?(): string }) | null;
  if (!molecule) return undefined;
  try {
    if (isEmptyMolecule(molecule) || !molecule.get_json || !molecule.get_smiles) return undefined;
    const json = JSON.parse(molecule.get_json()) as RdkitJson;
    const graph = json.molecules[0];
    if (!graph || rdkitHasIndeterminateBonds(json)) return undefined;
    const smiles = molecule.get_smiles();
    if (!smiles) return undefined;
    const reading: DrawnStereoReading = {
      smiles,
      centers: graph.atoms.flatMap(({ stereo }, atom) => stereo === "cw" || stereo === "ccw" ? [[atom, stereo] as const] : []),
      doubleBonds: graph.bonds.flatMap((bond) => {
        const side = doubleBondSide(bond, graph.bonds);
        return side ? [[Math.min(...bond.atoms), Math.max(...bond.atoms), side] as const] : [];
      })
    };
    if (!options.letters || !molecule.get_stereo_tags) return reading;
    const tags = JSON.parse(molecule.get_stereo_tags()) as {
      CIP_atoms?: [number, string][]; CIP_bonds?: [number, number, string][];
    };
    const letter = (tag: string): string => tag.replace(/[()]/g, "");
    const known = (tag: string): boolean => /^[RSrsEZ]$/.test(letter(tag));
    return { ...reading, letters: {
      centers: (tags.CIP_atoms ?? []).filter(([, tag]) => known(tag)).map(([atom, tag]) => [atom, letter(tag)] as const),
      doubleBonds: (tags.CIP_bonds ?? []).filter(([, , tag]) => known(tag))
        .map(([a, b, tag]) => [Math.min(a, b), Math.max(a, b), letter(tag)] as const)
    } };
  } finally {
    molecule.delete();
  }
}

/** RDKit names a side for two neighbors of its own choice. Name it for the lowest-numbered ones, so two readings compare. */
function doubleBondSide(
  bond: RdkitJson["molecules"][number]["bonds"][number], bonds: RdkitJson["molecules"][number]["bonds"]
): "cis" | "trans" | undefined {
  const { stereo, stereoAtoms } = bond;
  if ((stereo !== "cis" && stereo !== "trans") || stereoAtoms?.length !== 2) return undefined;
  const swaps = bond.atoms.filter((end, index) => {
    const other = bond.atoms[1 - index]!;
    const neighbors = bonds.flatMap(({ atoms: [a, b] }) => a === end && b !== other ? [b] : b === end && a !== other ? [a] : []);
    return !stereoAtoms.includes(Math.min(...neighbors));
  }).length;
  return swaps % 2 === 0 ? stereo : stereo === "cis" ? "trans" : "cis";
}

/** `drawnStereoReading` with the shared engine, which this loads when it is asked for the first time. */
export async function computeDrawnStereoReading(
  molblock: string, options: { letters?: boolean } = {}
): Promise<DrawnStereoReading | undefined> {
  return drawnStereoReading(await ensureRdkit(), molblock, options);
}
