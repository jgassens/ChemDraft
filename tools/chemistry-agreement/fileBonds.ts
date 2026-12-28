import { isDativeBond, type MoleculeBond } from "@chemdraft/chem-core";
import { expandNativeMoleculeLabelGroups } from "@chemdraft/document-workflow-core";
import type { DrawingRow } from "./types";

export function fileBondText(from: number, to: number, order: string, display?: string, display2?: string): string {
  return `${from}-${to}:${order}${display && display !== "Solid" ? `:${display}` : ""}${display2 && display2 !== "Solid" ? `:${display2}` : ""}`;
}

export function expectedFileBonds(row: DrawingRow): string[] {
  const { molecule } = expandNativeMoleculeLabelGroups(row.molecule);
  const indices = new Map(molecule.atoms.map((atom, index) => [atom.id, index + 1]));
  const displays: Record<string, string> = {
    bold: "Bold", wedge: "WedgeBegin", hashed: "WedgedHashBegin", dashed: "Dash", wavy: "Wavy", "dashed-single": "Dash"
  };
  const orders: Record<string, string> = { single: "1", double: "2", triple: "3", aromatic: "1.5" };
  return molecule.bonds.map((bond: MoleculeBond) => fileBondText(indices.get(bond.fromAtomId)!, indices.get(bond.toAtomId)!,
    isDativeBond(bond) ? "dative" : orders[bond.order] ?? bond.order,
    bond.display?.bondStyle && !isDativeBond(bond) ? displays[bond.display.bondStyle] ?? bond.display.bondStyle : undefined));
}
