// A hydrogen bond (V3000 type 10) and a dative bond (type 9, an arrow as written) read by both MOL readers, with
// stated valences counted as if the hydrogen bond were not there, and ChemDraft's own V3000 export read back.
import { describe, expect, it } from "vitest";
import { moleculeToMolfileV3000, type MoleculeObject } from "@chemdraft/chem-core";
import { parseMolfileGraph, parsedClipboardBondDisplay, type ParsedMolfileGraph } from "./index";
import { readOutsideMolfileGraph } from "./outsideReader/api";

const readers: [string, (text: string) => ParsedMolfileGraph][] = [
  ["the molfile parser", parseMolfileGraph],
  ["the outside reader", readOutsideMolfileGraph]
];

/** Ethanol and ethylamine, the O (3) and N (4) joined by a bond of `type`; `valences` adds VAL= to O and N. */
function v3000(type: number | undefined, valences?: { o: number; n: number }): string {
  const val = (value?: number) => value === undefined ? "" : ` VAL=${value}`;
  const bonds = [[1, 1, 2], [1, 2, 3], ...(type === undefined ? [] : [[type, 3, 4]]), [1, 4, 5], [1, 5, 6]];
  return [
    "", "  ChemDraft", "",
    "  0  0  0     0  0            999 V3000",
    "M  V30 BEGIN CTAB",
    `M  V30 COUNTS 6 ${bonds.length} 0 0 0`,
    "M  V30 BEGIN ATOM",
    "M  V30 1 C 0 0 0 0",
    "M  V30 2 C 0.866 0.5 0 0",
    `M  V30 3 O 1.732 0 0 0${val(valences?.o)}`,
    `M  V30 4 N 3.2 0 0 0${val(valences?.n)}`,
    "M  V30 5 C 4.066 0.5 0 0",
    "M  V30 6 C 4.932 0 0 0",
    "M  V30 END ATOM",
    "M  V30 BEGIN BOND",
    ...bonds.map(([bondType, from, to], index) => `M  V30 ${index + 1} ${bondType} ${from} ${to}`),
    "M  V30 END BOND",
    "M  V30 END CTAB",
    "M  END"
  ].join("\n");
}

function v2000(type: number): string {
  const atom = (x: number, element: string) => `${x.toFixed(4).padStart(10)}    0.0000    0.0000 ${element.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`;
  return [
    "", "  ChemDraft", "",
    "  2  1  0  0  0  0            999 V2000",
    atom(0, "O"), atom(1.5, "N"),
    `  1  2 ${String(type).padStart(2)}  0`,
    "M  END"
  ].join("\n");
}

describe("V3000 type 10", () => {
  it.each(readers)("%s reads it as a hydrogen bond, with no style and no warning", (_name, read) => {
    const graph = read(v3000(10));
    expect(graph.bonds.find(bond => bond.fromAtomId === "atom_003")).toEqual(
      { id: "bond_003", fromAtomId: "atom_003", toAtomId: "atom_004", order: "hydrogen" });
    expect(graph.warnings).toEqual([]);
  });

  it.each(readers)("%s counts stated valences without it (RULE H)", (_name, read) => {
    const valences = { o: 2, n: 3 };
    const counts = (graph: ParsedMolfileGraph) => graph.atoms.map(atom => [atom.element, atom.hydrogenCount]);
    const withBond = read(v3000(10, valences));
    const without = read(v3000(undefined, valences));
    expect(counts(withBond)).toEqual(counts(without));
    expect(counts(withBond).filter(([, count]) => count !== undefined)).toEqual([["O", 1], ["N", 2]]);
    expect(withBond.warnings).toEqual(without.warnings);
  });
});

describe("V2000 type 10", () => {
  it.each(readers)("%s reads it as a hydrogen bond with a warning, as type 9 is read", (_name, read) => {
    const graph = read(v2000(10));
    expect(graph.bonds).toEqual([{ id: "bond_001", fromAtomId: "atom_001", toAtomId: "atom_002", order: "hydrogen" }]);
    expect(graph.warnings.map(warning => warning.code)).toEqual(["clipboard.v2000_hydrogen_bond"]);
  });
});

describe("type 9", () => {
  it.each(readers)("%s reads it as a dative arrow in the direction written", (_name, read) => {
    const bond = read(v3000(9)).bonds.find(candidate => candidate.order === "single" && candidate.bondStyle === "dashed")!;
    expect(bond).toMatchObject({ fromAtomId: "atom_003", toAtomId: "atom_004", dativeArrow: true });
    expect(parsedClipboardBondDisplay(bond)).toEqual({ bondStyle: "dashed", dativeArrow: true });
  });
});

describe("ChemDraft's own V3000 export pasted back", () => {
  const molecule: MoleculeObject = {
    id: "m", type: "molecule", x: 0, y: 0, width: 100, height: 40, rotation: 0, style: {},
    structureFormat: "unknown", structure: "", superatoms: [], rGroups: [],
    atoms: [
      { id: "c1", element: "C", x: 0, y: 0, formalCharge: 0 },
      { id: "c2", element: "C", x: 20, y: -10, formalCharge: 0 },
      { id: "o", element: "O", x: 40, y: 0, formalCharge: 0 },
      { id: "n", element: "N", x: 65, y: 0, formalCharge: 0 },
      { id: "c3", element: "C", x: 85, y: -10, formalCharge: 0 },
      { id: "zn", element: "Zn", x: 65, y: 30, formalCharge: 0 },
      { id: "c4", element: "C", x: 105, y: 0, formalCharge: 0 }
    ],
    bonds: [
      { id: "b1", fromAtomId: "c1", toAtomId: "c2", order: "single" },
      { id: "b2", fromAtomId: "c2", toAtomId: "o", order: "single" },
      { id: "h", fromAtomId: "o", toAtomId: "n", order: "hydrogen" },
      { id: "b3", fromAtomId: "n", toAtomId: "c3", order: "single" },
      // Drawn from the metal: an arrow keeps the direction it was drawn in.
      { id: "a", fromAtomId: "zn", toAtomId: "n", order: "single", display: { bondStyle: "dashed", dativeArrow: true } },
      { id: "d", fromAtomId: "c3", toAtomId: "c4", order: "single", display: { bondStyle: "dashed-single" } }
    ]
  };

  it.each(readers)("%s gives back the same bonds", (_name, read) => {
    const written = moleculeToMolfileV3000(molecule, { hydrogenBonds: "export", kekuleBondOrders: new Map() });
    expect(written.warnings).toEqual([expect.stringContaining("A dashed single bond")]);
    const graph = read(written.contents);
    const index = new Map(molecule.atoms.map((atom, position) => [atom.id, `atom_${String(position + 1).padStart(3, "0")}`]));
    const bond = (from: string, to: string) => graph.bonds.find(candidate =>
      candidate.fromAtomId === index.get(from) && candidate.toAtomId === index.get(to));
    expect(bond("o", "n")).toMatchObject({ order: "hydrogen" });
    expect(bond("o", "n")?.bondStyle).toBeUndefined();
    expect(bond("zn", "n")).toMatchObject({ order: "single", bondStyle: "dashed", dativeArrow: true });
    // A dashed single bond's style has no molfile form (the writer warns); its chemistry, a single bond, comes back.
    expect(bond("c3", "c4")).toMatchObject({ order: "single" });
    expect(bond("c3", "c4")?.bondStyle).toBeUndefined();
    expect(graph.bonds).toHaveLength(molecule.bonds.length);
  });
});
