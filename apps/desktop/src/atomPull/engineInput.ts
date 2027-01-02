/**
 * What an atom pull sends the 3D engine: Spin 3D's molfile (`serializeEngine3dMolfile`) with a stand-in
 * atom for each label it could only send as a placeholder, every hydrogen as an atom of its own, and
 * the shape to keep. Pure: no engine, worker or RDKit here.
 */
import { atomStatedHydrogenCount, chemicalBonds, type MoleculeObject } from "@chemdraft/chem-core";
import { expandNativeMoleculeLabelGroups, nativeAtomChargeSupportsValence } from "@chemdraft/document-workflow-core";
import {
  atomDerivedHydrogenCount, atomDrawnHydrogenCount, hydrogenCountElement, nativeBondOrderResolution,
  nativeSingleHeavyElementLabelValence, type NativeElementSymbol
} from "@chemdraft/layout-engine";
import {
  createEngine3DBondSignature, createEngine3DGraphSignature, type Engine3DCoordinate, type Engine3DSessionInput
} from "@chemdraft/engine3d-api";
import type { HydrogenPlacement } from "../chemistry3d/hydrogens";
import { zincComplexIssue } from "../model3d/zinc";
import {
  ENGINE3D_MOLFILE_MAX_COUNT, molfileLabelNumbers, serializeEngine3dMolfile, withMolfileMasses
} from "../engine3dSidecar";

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

/**
 * `molecule` and `molfile` (the engine's, written for it) with each atom the engine would get as the
 * placeholder "*" replaced by a stand-in: the atom the group is attached through (O for OMe, C for Ph,
 * N for NHBoc), or carbon for a label with no known expansion (R1, X, "*"). RDKit then puts hydrogens
 * where the rest of the group was. Refuses, as unavailable, drawn bonds the stand-in can't hold.
 *
 * Each stand-in carries its label's mass number. The engine holds only the centers, double bonds and
 * axes it can tell apart, and reads isotopes for that and nothing else (`HeldStereo::atomClasses`): as a
 * bare carbon, "Ph" beside CH3 would leave an undrawn center free to turn over.
 */
export function atomPullStandIns(molecule: MoleculeObject, molfile: string): { molecule: MoleculeObject; molfile: string; atoms: number[] } {
  const atoms = molfileAtomSymbols(molfile).flatMap((symbol, index) => symbol === "*" ? [index] : []);
  if (atoms.length === 0) return { molecule, molfile, atoms };
  const { molecule: expanded, expansions } = expandNativeMoleculeLabelGroups(molecule);
  const written = new Set(expansions.map(expansion => expansion.atomId));
  const replaced = molecule.atoms.map((atom, index) => {
    if (!atoms.includes(index)) return atom;
    const attached = written.has(atom.id) ? expanded.atoms[index] : undefined;
    const {
      labelLiteral: _literal, labelAsGroup: _group, schemeAbbreviation: _scheme, hydrogenCount: _count, isotope: _isotope, ...rest
    } = atom;
    return { ...rest, element: attached?.element ?? "C", formalCharge: attached?.formalCharge ?? atom.formalCharge };
  });
  const standing = { ...molecule, atoms: replaced };
  const sent = serializeEngine3dMolfile(standing, []);
  const orders = molfileBondOrderSums(sent);
  for (const index of atoms) {
    const atom = replaced[index]!;
    const used = (orders[index] ?? 0) + (atom.markRadicals ?? 0);
    if (!nativeAtomChargeSupportsValence(atom.element as NativeElementSymbol, used, atom.formalCharge)) {
      throw new AtomPullUnavailable("placeholder",
        `the label "${molecule.atoms[index]!.element.trim()}" has more bonds than pulling can stand an atom in for`);
    }
  }
  // No mass drawn anywhere is used, so a stand-in is never taken for a drawn isotope either.
  const drawnMasses = new Set(molecule.atoms.flatMap(atom => atom.isotope ?? []));
  return { molecule: standing, molfile: withMolfileMasses(sent, molfileLabelNumbers(molecule, atoms, drawnMasses)), atoms };
}

/** Per atom, the orders of its bond lines in a V2000 molfile added up; a coordination bond (type 9) counts 0. */
function molfileBondOrderSums(molfile: string): number[] {
  const lines = molfile.split(/\r?\n/);
  const atomCount = Number(lines[3]?.slice(0, 3));
  const sums = new Array<number>(atomCount).fill(0);
  for (const line of lines.slice(4 + atomCount, 4 + atomCount + Number(lines[3]?.slice(3, 6)))) {
    const order = Number(line.slice(6, 9));
    for (const atom of [Number(line.slice(0, 3)) - 1, Number(line.slice(3, 6)) - 1]) {
      sums[atom]! += order === 4 ? 1.5 : order === 9 ? 0 : order;
    }
  }
  return sums;
}

/**
 * Refuses, as unavailable, a molecule whose engine molfile has an atom UFF cannot pull. Zinc is pulled when the
 * zinc rules (`zincComplexIssue`) have nothing against the molecule, and refused with their reason otherwise.
 */
export function assertPullableAtoms(molecule: MoleculeObject, molfile: string): void {
  const symbols = molfileAtomSymbols(molfile);
  let zinc = false;
  for (const [index, symbol] of symbols.entries()) {
    const label = molecule.atoms[index]?.element.trim() ?? symbol;
    if (PULLABLE_ELEMENTS.has(symbol)) continue;
    if (symbol === "Zn") {
      zinc = true;
      continue;
    }
    if (NOBLE_GASES.has(symbol) || !/^[A-Z][a-z]?$/.test(symbol)) {
      throw new AtomPullUnavailable("unsupported-element", `UFF can't pull ${symbol === label ? symbol : `"${label}"`}`);
    }
    throw new AtomPullUnavailable("metal", `pulling a molecule with a metal (${symbol}) isn't supported`);
  }
  const issue = zinc ? zincComplexIssue(molecule) : undefined;
  if (issue) throw new AtomPullUnavailable("metal", issue);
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

/**
 * Refuses, as unavailable, hydrogens that are not the drawing's: a list that doesn't hold together, or
 * one atom with more or fewer. A stand-in's hydrogens stand for the rest of its group, so they are free.
 */
export function assertDrawnHydrogenCounts(molecule: MoleculeObject, placement: HydrogenPlacement, standIns: readonly number[]): void {
  const added = new Array<number>(molecule.atoms.length).fill(0);
  if (placement.coords.length !== placement.parents.length * 3 || !placement.coords.every(Number.isFinite)) {
    throw new AtomPullUnavailable("hydrogens", "hydrogens could not be placed: not every one has a place");
  }
  for (const parent of placement.parents) {
    if (!Number.isInteger(parent) || parent < 0 || parent >= added.length) {
      throw new AtomPullUnavailable("hydrogens", "hydrogens could not be placed: one is on no drawn atom");
    }
    added[parent]! += 1;
  }
  for (const [index, expected] of drawnHydrogenCounts(molecule).entries()) {
    if (standIns.includes(index) || expected === added[index]) continue;
    const name = `${molecule.atoms[index]!.element.trim()}${index + 1}`;
    throw new AtomPullUnavailable("hydrogens", expected === undefined
      ? `the drawing gives ${name} no hydrogen count`
      : `${name} would have ${added[index]} hydrogen${added[index] === 1 ? "" : "s"} in 3D where the drawing has ${expected}`);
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
 * a single bond for each added hydrogen, and each coordination bond (type 9) as a plain single bond, the only
 * kind the engine reads. Refuses, as unavailable, more than V2000's 999 atoms or bonds.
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
    ...lines.slice(4 + atomCount, bondEnd).map(line => line.slice(6, 9) === "  9" ? `${line.slice(0, 6)}  1${line.slice(9)}` : line),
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
