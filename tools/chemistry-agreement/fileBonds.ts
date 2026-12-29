import type { DrawingRow } from "./types";

export function fileBondText(from: number, to: number, order: string, display?: string, display2?: string): string {
  return `${from}-${to}:${order}${display && display !== "Solid" ? `:${display}` : ""}${display2 && display2 !== "Solid" ? `:${display2}` : ""}`;
}

export function expectedFileBonds(row: DrawingRow): string[] {
  if (row.fileBonds) return [...row.fileBonds];
  if (row.molecule.superatoms.length > 0) throw new Error(`Row "${row.id}" needs hand-written file bonds for its group.`);
  const indices = new Map(row.molecule.atoms.map((atom, index) => [atom.id, index + 1]));
  return row.molecule.bonds.map((bond) => {
    if (bond.order !== "single" || bond.display) throw new Error(`Row "${row.id}" needs hand-written file bonds.`);
    return fileBondText(indices.get(bond.fromAtomId)!, indices.get(bond.toAtomId)!, "1");
  });
}
