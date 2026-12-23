// Molfile tables that hold a hydrogen bond (type 10), as programs outside ChemDraft spell them.
import { isHydrogenBond, moleculeToMolfileV2000, moleculeToMolfileV3000, type MoleculeObject } from "@chemdraft/chem-core";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";

type TableFormat = "molfile-v2000" | "molfile-v3000";

/** The drawing's table, its hydrogen bonds written as type 10; in V2000 as an outside writer puts them there. */
export function tableWithType10(molecule: MoleculeObject, format: TableFormat): string {
  const options = { fromDocFrame: true, kekuleBondOrders: nativeBondOrderResolution(molecule.atoms, molecule.bonds).kekuleOrders };
  if (format === "molfile-v3000") return moleculeToMolfileV3000(molecule, { ...options, hydrogenBonds: "export" }).contents;
  const lines = moleculeToMolfileV2000(molecule, options).contents.split("\n");
  const atoms = Number(lines[3]!.slice(0, 3)), bonds = Number(lines[3]!.slice(3, 6)), pad = (value: number) => String(value).padStart(3);
  const place = (id: string) => pad(molecule.atoms.findIndex(atom => atom.id === id) + 1);
  const hydrogen = molecule.bonds.filter(isHydrogenBond).map(bond => `${place(bond.fromAtomId)}${place(bond.toAtomId)} 10  0  0  0  0`);
  lines[3] = `${pad(atoms)}${pad(bonds + hydrogen.length)}${lines[3]!.slice(6)}`;
  lines.splice(4 + atoms + bonds, 0, ...hydrogen);
  return lines.join("\n");
}

/** Spellings the paste reader reads and `molfileWithoutHydrogenBonds` leaves in, or breaks the table over. */
export const typeTenSpellings: [name: string, format: TableFormat, respell: (table: string) => string][] = [
  ["V3000, a tab after M  V30", "molfile-v3000", table => table.replace(/^M {2}V30 (?=\d+ 10 )/gm, "M  V30\t")],
  ["V3000, two spaces before BEGIN BOND", "molfile-v3000", table => table.replace("M  V30 BEGIN BOND", "M  V30  BEGIN BOND")],
  ["V3000, no END BOND", "molfile-v3000", table => table.replace("M  V30 END BOND\n", "")],
  ["V3000, a continuation line with trailing spaces", "molfile-v3000", table => table.replace(/^(M {2}V30 \d+) (10 .+)$/gm, "$1 -  \nM  V30 $2")],
  ["V2000, an extra blank first line", "molfile-v2000", table => `\n${table}`],
  ["V2000, a loosely spaced bond row", "molfile-v2000", table => table.replace(/^ *(\d+) +(\d+) 10  0  0  0  0$/gm, "$1 $2 10 0")],
  ["V2000, no V2000 tag", "molfile-v2000", table => table.replace(/ V2000$/m, "")]
];
