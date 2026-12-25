/**
 * What an atom pull sends the 3D engine: Spin 3D's molfile (`serializeEngine3dMolfile`, group labels
 * spelled the way its conformer reads them) with every hydrogen as an atom of its own, and the shape
 * to keep. Pure: no engine, worker or RDKit here.
 */
import { atomStatedHydrogenCount, chemicalBonds, type MoleculeObject } from "@chemdraft/chem-core";
import { expandNativeMoleculeLabelGroups } from "@chemdraft/document-workflow-core";
import {
  atomDerivedHydrogenCount, atomDrawnHydrogenCount, hydrogenCountElement, nativeBondOrderResolution,
  nativeSingleHeavyElementLabelValence
} from "@chemdraft/layout-engine";
import {
  createEngine3DBondSignature, createEngine3DGraphSignature, type Engine3DCoordinate, type Engine3DSessionInput
} from "@chemdraft/engine3d-api";
import type { HydrogenPlacement } from "../chemistry3d/hydrogens";
import { ENGINE3D_MOLFILE_MAX_COUNT } from "../engine3dSidecar";

/** Why pulling is not offered for a molecule; the caller keeps turning it. */
export type AtomPullUnavailableCode =
  | "closed" | "too-large" | "placeholder" | "metal" | "unsupported-element" | "unknown-bond" | "no-engine"
  | "no-worker" | "hydrogens" | "stereo" | "start-failed" | "start-timeout";

export class AtomPullUnavailable extends Error {
  constructor(readonly code: AtomPullUnavailableCode, message: string) {
    super(message);
  }
}

/**
 * The elements UFF has parameters for that the engine does not count as metals
 * (`HeldStereo::isMetal` in engine3d_session.cpp), noble gases left out.
 */
const PULLABLE_ELEMENTS = new Set(["H", "D", "T", "B", "C", "N", "O", "F", "Si", "P", "S", "Cl", "Ge", "As", "Se", "Br",
  "Sb", "Te", "I"]);
const NOBLE_GASES = new Set(["He", "Ne", "Ar", "Kr", "Xe", "Rn"]);

/** The symbol of each atom line of a V2000 molfile, in order. */
export function molfileAtomSymbols(molfile: string): string[] {
  const lines = molfile.split(/\r?\n/);
  const count = Number(lines[3]?.slice(0, 3));
  return Array.from({ length: Number.isInteger(count) ? count : 0 }, (_, i) => (lines[4 + i] ?? "").slice(31, 34).trim());
}

/** Refuses, as unavailable, a molecule whose engine molfile has an atom UFF cannot pull. */
export function assertPullableAtoms(molecule: MoleculeObject, molfile: string): void {
  const symbols = molfileAtomSymbols(molfile);
  for (const [index, symbol] of symbols.entries()) {
    const label = molecule.atoms[index]?.element.trim() ?? symbol;
    if (PULLABLE_ELEMENTS.has(symbol)) continue;
    if (symbol === "*") {
      throw new AtomPullUnavailable("placeholder", `the label "${label}" is a placeholder in 3D, which UFF can't pull`);
    }
    if (NOBLE_GASES.has(symbol) || !/^[A-Z][a-z]?$/.test(symbol)) {
      throw new AtomPullUnavailable("unsupported-element", `UFF can't pull ${symbol === label ? symbol : `"${label}"`}`);
    }
    throw new AtomPullUnavailable("metal", `pulling a molecule with a metal (${symbol}) isn't supported`);
  }
}

/**
 * The hydrogens each drawn atom has, as the drawing says: a stated count, the derived one, a typed
 * label's own ("OH", "NH2"), or a one-atom group's ("Me"). A typed element label means exactly what it
 * says, so it has none. Undefined where the drawing gives no count (a placeholder label).
 */
export function drawnHydrogenCounts(molecule: MoleculeObject): (number | undefined)[] {
  const { atoms, bonds } = molecule;
  const resolution = nativeBondOrderResolution(atoms, bonds);
  let expanded: MoleculeObject | undefined;
  return atoms.map((atom, index) => {
    if (hydrogenCountElement(atom)) {
      if (atom.labelLiteral === true) return atomStatedHydrogenCount(atom, bonds) ?? 0;
      // A carbon bonded only datively draws no count; the engine molfile counts the derived one.
      return atomDrawnHydrogenCount(atom, bonds, atoms, resolution) ?? atomDerivedHydrogenCount(atom, bonds, atoms, resolution);
    }
    const spelled = nativeSingleHeavyElementLabelValence(atom.element.trim());
    if (spelled) return spelled.hydrogens;
    expanded ??= expandNativeMoleculeLabelGroups(molecule).molecule;
    const live = expanded.atoms[index];
    return live?.id === atom.id && hydrogenCountElement(live)
      ? atomDerivedHydrogenCount(live, expanded.bonds, expanded.atoms)
      : undefined;
  });
}

/** Refuses, as unavailable, hydrogens that are not the drawing's: one atom with more or fewer. */
export function assertDrawnHydrogenCounts(molecule: MoleculeObject, placement: HydrogenPlacement): void {
  const drawn = drawnHydrogenCounts(molecule);
  for (const [index, expected] of drawn.entries()) {
    const added = placement.addedPerAtom[index] ?? 0;
    if (expected === added) continue;
    const atom = molecule.atoms[index];
    const name = `${atom?.element.trim() ?? "atom "}${index + 1}`;
    throw new AtomPullUnavailable("hydrogens", expected === undefined
      ? `the drawing gives ${name} no hydrogen count`
      : `${name} would have ${added} hydrogen${added === 1 ? "" : "s"} in 3D where the drawing has ${expected}`);
  }
}

/** Ids for the added hydrogens that no drawn atom has. */
export function addedHydrogenIds(molecule: MoleculeObject, count: number): string[] {
  const taken = new Set(molecule.atoms.map(atom => atom.id));
  let prefix = "atom-pull-h";
  while ([...taken].some(id => id.startsWith(prefix))) prefix += "-";
  return Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
}

export interface AtomPullEngineInput {
  /** Every atom the engine has: the drawn ones in order, then the added hydrogens. */
  atomIds: readonly string[];
  /** Without coordinates: each session adds the shape it opens on. */
  input: Omit<Engine3DSessionInput, "coords3dByAtomId">;
}

/**
 * The engine's input: `molfile` (written for `molecule`, one line per drawn atom) with an atom line and
 * a single bond for each added hydrogen. Refuses, as unavailable, more than V2000's 999 atoms or bonds.
 */
export function atomPullEngineInput(molecule: MoleculeObject, molfile: string, placement: HydrogenPlacement): AtomPullEngineInput {
  const lines = molfile.split(/\r?\n/);
  const atomCount = Number(lines[3]?.slice(0, 3));
  const bondCount = Number(lines[3]?.slice(3, 6));
  if (atomCount !== molecule.atoms.length || !Number.isInteger(bondCount)) {
    throw new AtomPullUnavailable("start-failed", "the 3D molfile doesn't list the drawn atoms");
  }
  const added = placement.parents.length;
  const atoms = atomCount + added;
  const bonds = bondCount + added;
  if (atoms > ENGINE3D_MOLFILE_MAX_COUNT || bonds > ENGINE3D_MOLFILE_MAX_COUNT) {
    throw new AtomPullUnavailable("too-large",
      `with its hydrogens it has ${atoms} atoms and ${bonds} bonds, more than the 3D engine's ${ENGINE3D_MOLFILE_MAX_COUNT}`);
  }
  const n3 = (value: number) => String(value).padStart(3);
  const hydrogenLines = placement.parents.map(() =>
    `${"0.0000".padStart(10).repeat(3)} H   0  0  0  0  0  0  0  0  0  0  0  0`);
  const hydrogenBonds = placement.parents.map((parent, h) => `${n3(parent + 1)}${n3(atomCount + h + 1)}  1  0  0  0  0`);
  const bondEnd = 4 + atomCount + bondCount;
  const written = [
    ...lines.slice(0, 3),
    `${n3(atoms)}${n3(bonds)}${lines[3]!.slice(6)}`,
    ...lines.slice(4, 4 + atomCount),
    ...hydrogenLines,
    ...lines.slice(4 + atomCount, bondEnd),
    ...hydrogenBonds,
    ...lines.slice(bondEnd)
  ].join("\n");
  const hydrogenIds = addedHydrogenIds(molecule, added);
  const atomIds = [...molecule.atoms.map(atom => atom.id), ...hydrogenIds];
  const signatureBonds = [
    ...chemicalBonds(molecule.bonds).map(bond => ({ fromAtomId: bond.fromAtomId, toAtomId: bond.toAtomId, order: bond.order })),
    ...placement.parents.map((parent, h) => ({ fromAtomId: molecule.atoms[parent]!.id, toAtomId: hydrogenIds[h]!, order: "single" }))
  ];
  return {
    atomIds,
    input: {
      molfile: written,
      format: "molfile-v2000",
      atomIdByMolfileIndex: atomIds,
      graphSignature: createEngine3DGraphSignature({
        atoms: [...molecule.atoms.map(atom => ({ id: atom.id, element: atom.element })), ...hydrogenIds.map(id => ({ id, element: "H" }))],
        bonds: signatureBonds
      }),
      bondSignature: createEngine3DBondSignature(signatureBonds),
      keepSeed: true
    }
  };
}

/** A shape (x, y, z per atom, in `atomIds` order) as the engine takes it. */
export function coordsByAtomId(atomIds: readonly string[], shape: ArrayLike<number>): Record<string, Engine3DCoordinate> {
  return Object.fromEntries(atomIds.map((id, i) => [id, { x: shape[3 * i]!, y: shape[3 * i + 1]!, z: shape[3 * i + 2]! }]));
}
