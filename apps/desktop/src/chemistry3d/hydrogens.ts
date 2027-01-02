/**
 * Hydrogens for a 3D shape the caller already has (a new conformer, a stored one, a pulled one), placed
 * one way for all of them: RDKit's own `addHs` with coordinates, on the given atoms. Worker-only.
 *
 * The given atoms never move: their coordinates are only read. RDKit places each added hydrogen from
 * the four-decimal coordinates a V2000 molfile can carry, so each is then shifted by its parent's
 * rounding, which puts it at RDKit's bond vector from the exact parent.
 */
import type { RdkitJsMol, RdkitJson, RdkitMinimalModule } from "@chemdraft/rdkit-adapter";

export interface HydrogenPlacement {
  /** x, y, z of each added hydrogen, in RDKit's order (after every given atom). */
  coords: Float64Array;
  /** The given atom each added hydrogen is bonded to, by its index in the molfile. */
  parents: number[];
}

type RdkitConformerJson = { conformers?: { dim?: number; coords?: number[][] }[] };

/**
 * `molfile` is a V2000 molfile with one atom line per given atom; `coords` has x, y, z for each, in
 * Angstrom. Throws with what went wrong when RDKit cannot read or place them.
 */
export function placeHydrogensOnShape(rdkit: RdkitMinimalModule, molfile: string, coords: ArrayLike<number>): HydrogenPlacement {
  const lines = molfile.split(/\r?\n/);
  const counts = lines[3] ?? "";
  if (!counts.trimEnd().endsWith("V2000")) throw new Error("hydrogens need a V2000 molfile");
  const atomCount = Number(counts.slice(0, 3));
  if (!Number.isInteger(atomCount) || atomCount * 3 !== coords.length) {
    throw new Error(`the shape has ${coords.length / 3} atoms, the molfile ${atomCount}`);
  }
  const rounded = new Float64Array(coords.length);
  for (let i = 0; i < atomCount; i++) {
    const line = lines[4 + i];
    if (line === undefined || line.length < 34) throw new Error(`the molfile lacks atom ${i + 1}`);
    let xyz = "";
    for (let axis = 0; axis < 3; axis++) {
      const value = coords[3 * i + axis];
      const text = value.toFixed(4);
      if (!Number.isFinite(value) || text.length > 10) throw new Error(`atom ${i + 1} has a coordinate a molfile can't hold`);
      rounded[3 * i + axis] = Number(text);
      xyz += text.padStart(10);
    }
    lines[4 + i] = xyz + line.slice(30);
  }
  // Columns 21-22 say "3D", so RDKit places hydrogens in space, not in the plane.
  lines[1] = "  ChemDraft         3D";
  const mol = readWithOverfullAtoms(rdkit, lines, atomCount);
  if (!mol) throw new Error("RDKit could not read the structure");
  try {
    const withHs = mol as RdkitJsMol & { add_hs_in_place?(): void; get_json(): string };
    if (!withHs.add_hs_in_place) throw new Error("this RDKit build cannot add hydrogens");
    // add_hs() returns hydrogens at the origin on this build; only the in-place form places them.
    withHs.add_hs_in_place();
    const json = JSON.parse(withHs.get_json()) as RdkitJson;
    const molecule = json.molecules[0] as (RdkitJson["molecules"][number] & RdkitConformerJson) | undefined;
    const placed = molecule?.conformers?.[0]?.coords;
    if (!molecule || json.molecules.length !== 1 || !placed || placed.length !== molecule.atoms.length) {
      throw new Error("RDKit returned no coordinates for the hydrogens");
    }
    const added = molecule.atoms.length - atomCount;
    const parents = new Array<number>(added).fill(-1);
    for (const bond of molecule.bonds) {
      const [a, b] = bond.atoms;
      if (a >= atomCount && b < atomCount) parents[a - atomCount] = b;
      else if (b >= atomCount && a < atomCount) parents[b - atomCount] = a;
    }
    const hydrogenZ = (index: number) => molecule.atoms[index].z ?? json.defaults?.atom?.z ?? 6;
    const result = new Float64Array(added * 3);
    for (let h = 0; h < added; h++) {
      const parent = parents[h];
      const point = placed[atomCount + h];
      if (parent < 0 || hydrogenZ(atomCount + h) !== 1 || point?.length !== 3) {
        throw new Error("RDKit added an atom that is not a hydrogen on a given atom");
      }
      for (let axis = 0; axis < 3; axis++) {
        const value = point[axis] + coords[3 * parent + axis] - rounded[3 * parent + axis];
        if (!Number.isFinite(value)) throw new Error("RDKit placed a hydrogen at a coordinate that is not finite");
        result[3 * h + axis] = value;
      }
    }
    return { coords: result, parents };
  } finally {
    mol.delete();
  }
}

/**
 * RDKit's reading of the molfile `lines`. When RDKit refuses it, the atoms it refuses on their own (an overfull atom:
 * five lines at a carbon, two at a fluorine) are found by reading the molfile with only some atoms as written and the
 * rest as the dummy atom "*", which takes any bonds; halving keeps that to a few readings. Those atoms are then read as
 * dummies, so they get no hydrogen, and every other atom gets what it had. Undefined when that does not help either.
 */
function readWithOverfullAtoms(rdkit: RdkitMinimalModule, lines: readonly string[], atomCount: number): RdkitJsMol | undefined {
  const read = (dummies: (atom: number) => boolean) => rdkit.get_mol(
    lines.map((line, i) => i >= 4 && i < 4 + atomCount && dummies(i - 4) ? asDummy(line) : line).join("\n"),
    JSON.stringify({ removeHs: false })) ?? undefined;
  const whole = read(() => false);
  if (whole || atomCount === 0) return whole;
  const refused = new Set<number>();
  const search = (from: number, to: number) => {
    const mol = read(atom => atom < from || atom >= to);
    if (mol) return void mol.delete();
    if (to - from === 1) return void refused.add(from);
    const half = (from + to) >> 1;
    search(from, half);
    search(half, to);
  };
  search(0, atomCount);
  return refused.size ? read(atom => refused.has(atom)) : undefined;
}

/** A V2000 atom line as the dummy atom "*", with no valence of its own; place, charge and mass as they were. */
function asDummy(line: string): string {
  const dummy = `${line.slice(0, 31)}*  ${line.slice(34)}`;
  return dummy.length >= 51 ? `${dummy.slice(0, 48)}  0${dummy.slice(51)}` : dummy;
}
