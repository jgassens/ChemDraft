import {
  nativeDrawingStyleFromObjectStyle,
  type DocumentObject,
  type DocumentPage,
  type ElectronMarkObject,
  type MoleculeObject
} from "@chemdraft/chem-core";
import type { ExportWarning } from "@chemdraft/export-engine";
import {
  ElectronMarkPlacementIndex,
  nativeChargeMarkSizePx,
  nativeRadicalPlacementPointForAtom,
  transformPointForObject
} from "@chemdraft/layout-engine";
import { moleculeSmiles, type ComputeStructureIdentifiers } from "./moleculeSmiles";

export interface RadicalAtomState {
  radicals: number;
  hydrogens: number;
  charge: number;
  isotope: number;
}

type EngineAtom = Partial<Record<"z" | "nRad" | "impHs" | "chg" | "isotope", number>>;

/** Read RDKit's atom states in input order, including hydrogen atoms kept in the graph. */
export function radicalAtomStatesFromEngineJson(json: string): RadicalAtomState[] {
  const { defaults, molecules } = JSON.parse(json) as {
    defaults?: { atom?: EngineAtom };
    molecules?: { atoms?: EngineAtom[]; bonds?: { atoms: [number, number] }[] }[];
  };
  const graph = molecules?.[0];
  if (!graph?.atoms) return [];
  const atoms = graph.atoms.map(atom => ({ ...defaults?.atom, ...atom }));
  const states = atoms.map(atom => ({
    radicals: atom.nRad ?? 0, hydrogens: atom.impHs ?? 0, charge: atom.chg ?? 0, isotope: atom.isotope ?? 0
  }));
  for (const { atoms: [a, b] } of graph.bonds ?? []) {
    if (atoms[b]?.z === 1 && states[a]) states[a].hydrogens++;
    if (atoms[a]?.z === 1 && states[b]) states[b].hydrogens++;
  }
  return states;
}

export class RadicalRepresentationError extends Error {
  override readonly name = "RadicalRepresentationError";
  readonly radicalRepresentationRefusal = true;
}

export function isRadicalRepresentationRefusal(error: unknown): error is RadicalRepresentationError {
  return error instanceof Error && (error as Partial<RadicalRepresentationError>).radicalRepresentationRefusal === true;
}

export function refuseUnrepresentableRadicals(states: readonly RadicalAtomState[]): void {
  const index = states.findIndex(atom => atom.radicals > 2);
  if (index !== -1) {
    throw new RadicalRepresentationError(
      `Atom ${index + 1} carries ${states[index]!.radicals} radical electrons; ChemDraft can draw at most two unpaired electrons on one atom.`
    );
  }
}

function carriesRadical(mark: ElectronMarkObject): boolean {
  return mark.markKind === "radical-dot" || (mark.markKind === "charge" && mark.radical === true);
}

/** Supply editable marks for the part of each atom's radical count the page does not carry yet. */
export function radicalDotMarksForMolecule(
  page: DocumentPage,
  molecule: MoleculeObject,
  options?: { unbounded?: boolean }
): { marks: ElectronMarkObject[]; warnings: string[] } {
  const marks: ElectronMarkObject[] = [];
  const warnings: string[] = [];
  if (!molecule.atoms.some(atom => (atom.markRadicals ?? 0) > 0)) return { marks, warnings };

  const unbounded = options?.unbounded === true;
  const ids = new Set(page.objects.map(object => object.id));
  ids.add(molecule.id);
  const size = nativeChargeMarkSizePx;
  let placementMolecule = molecule;
  let placementObjects = page.objects;
  let dx = 0;
  let dy = 0;
  if (unbounded) {
    // The placement tool still clamps to the top and left at infinite page size.
    // Move its origin away from the molecule, then restore the original coordinates.
    const margin = 3 * Math.max(size, nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx);
    let minX = 0;
    let minY = 0;
    for (const atom of molecule.atoms) {
      const placed = transformPointForObject(molecule, atom);
      minX = Math.min(minX, atom.x, placed.x);
      minY = Math.min(minY, atom.y, placed.y);
    }
    dx = margin - minX;
    dy = margin - minY;
    const shift = <T extends { x: number; y: number }>(item: T): T =>
      ({ ...item, x: item.x + dx, y: item.y + dy });
    placementMolecule = { ...shift(molecule), atoms: molecule.atoms.map(shift) };
    placementObjects = page.objects.map(object => object.type === "electron-mark" ? shift(object) : object);
  }
  const placement = ElectronMarkPlacementIndex.of(placementObjects);
  const width = unbounded ? Number.POSITIVE_INFINITY : page.width;
  const height = unbounded ? Number.POSITIVE_INFINITY : page.height;

  for (const [atomIndex, atom] of placementMolecule.atoms.entries()) {
    const radicals = atom.markRadicals ?? 0;
    if (radicals <= 0) continue;
    const carried = placement.marksOnAtom(molecule.id, atom.id).filter(carriesRadical).length;
    for (let index = 0; index < radicals - carried; index++) {
      let point = nativeRadicalPlacementPointForAtom(placementMolecule, atom.id, placement, width, height);
      if (!point) {
        const center = transformPointForObject(placementMolecule, atom);
        point = { x: center.x + size * (index + 1), y: center.y - size };
        warnings.push(`No free spot was found beside atom ${atomIndex + 1} (${atom.element}) for its radical dot, ` +
          "so the dot was placed at a default position next to the atom and may overlap its label or bonds; the radical is kept.");
      }
      let id = `${molecule.id}_${atom.id}_radical_${index + 1}`;
      while (ids.has(id)) id += "_";
      ids.add(id);
      const x = point.x - size / 2;
      const y = point.y - size / 2;
      const mark: ElectronMarkObject = {
        id, type: "electron-mark", markKind: "radical-dot",
        x: unbounded ? x : Math.max(0, Math.min(x, width - size)),
        y: unbounded ? y : Math.max(0, Math.min(y, height - size)),
        width: size, height: size, rotation: 0, style: { source: "chemdraft-native-charge" },
        anchor: { kind: "atom", objectId: molecule.id, atomId: atom.id },
        atomAssociation: "explicit"
      };
      placement.add(mark);
      marks.push(unbounded ? { ...mark, x: x - dx, y: y - dy } : mark);
    }
  }
  return { marks, warnings };
}

export function verifyRadicalMarks(molecule: MoleculeObject, objects: readonly DocumentObject[]): void {
  const counts = new Map(molecule.atoms.map(atom => [atom.id, 0]));
  for (const object of objects) {
    if (object.type !== "electron-mark" || !carriesRadical(object)) continue;
    const { anchor } = object;
    if (anchor.kind !== "atom" || anchor.objectId !== molecule.id) continue;
    const count = anchor.atomId === undefined ? undefined : counts.get(anchor.atomId);
    if (count === undefined) {
      throw new RadicalRepresentationError(
        `Radical dot "${object.id}" is anchored to atom "${anchor.atomId}", which molecule "${molecule.id}" does not have.`
      );
    }
    counts.set(anchor.atomId!, count + 1);
  }
  for (const [index, atom] of molecule.atoms.entries()) {
    const radicals = atom.markRadicals ?? 0;
    const dots = counts.get(atom.id)!;
    if (radicals !== dots) {
      throw new RadicalRepresentationError(
        `Atom ${index + 1} (${atom.element}) has ${radicals} radical electron${radicals === 1 ? "" : "s"} ` +
        `but ${dots} radical dot${dots === 1 ? "" : "s"}.`
      );
    }
  }
}

export async function assertEngineAtomStates(
  molecule: MoleculeObject,
  computeStructureIdentifiers: ComputeStructureIdentifiers,
  molfile?: string
): Promise<ExportWarning[]> {
  const warnings: ExportWarning[] = [];
  await moleculeSmiles(molecule, 0, warnings, computeStructureIdentifiers, molfile, { requireEngineAtomStates: true });
  const loss = warnings.find(warning => [
    "export.smiles_radical_loss", "export.smiles_hydrogen_loss", "export.smiles_charge_loss",
    "export.smiles_isotope_loss", "export.smiles_element_loss", "export.smiles_atom_state_unverified"
  ].includes(warning.code));
  if (loss) throw new RadicalRepresentationError(`Cannot verify chemical identity: ${loss.message}`);
  return warnings;
}
