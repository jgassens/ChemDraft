// The shared molecule table for the two chemistry rules of the three bonds (test-only, exported
// through `@chemdraft/layout-engine/testing`):
// - RULE H: every chemical answer for a molecule with hydrogen bonds equals the answer for the same
//   atoms with those bonds erased (`withHydrogenBonds` against `molecule`).
// - RULE D: every chemical answer for a molecule with a single bond drawn "dashed-single" equals the
//   answer with the plain single bond (`withDashedSingleBonds` against `molecule`).
// Each case's `molecule` already holds every piece its hydrogen bonds join, so the two sides of RULE H
// differ only by the hydrogen bonds.
import type { MoleculeAtom, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";

export interface HydrogenBondCase {
  name: string;
  molecule: MoleculeObject;
  /** Atom pairs to join by a hydrogen bond; "within" joins atoms of one covalent piece, "between" two pieces. */
  hydrogenBonds: readonly { from: string; to: string; kind: "within" | "between" }[];
  /** Plain single bonds that RULE D draws "dashed-single" (empty where the case has none). */
  dashedSingleBondIds: readonly string[];
  /** Atoms an SRU bracket holds, for the cases that have one. */
  repeatUnitAtomIds?: readonly string[];
}

const L = 20;

type AtomSpec = [id: string, element: string, x: number, y: number, extra?: Partial<MoleculeAtom>];
type BondSpec = [id: string, from: string, to: string, order?: MoleculeBond["order"], display?: MoleculeBond["display"]];

function molecule(id: string, atoms: readonly AtomSpec[], bonds: readonly BondSpec[]): MoleculeObject {
  return {
    id, type: "molecule", x: 0, y: 0, width: 200, height: 200, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    atoms: atoms.map(([atomId, element, x, y, extra]) => ({ id: atomId, element, x, y, formalCharge: 0, ...extra })),
    bonds: bonds.map(([bondId, from, to, order = "single", display]) =>
      ({ id: bondId, fromAtomId: from, toAtomId: to, order, ...(display ? { display } : {}) }))
  };
}

/** Ring atoms around (cx, cy), the first at `start` radians, at bond length L. */
function ring(prefix: string, count: number, cx: number, cy: number, start = -Math.PI / 2, element = "C"): AtomSpec[] {
  const radius = L / (2 * Math.sin(Math.PI / count));
  return Array.from({ length: count }, (_, index) => {
    const angle = start + (2 * Math.PI * index) / count;
    return [`${prefix}${index + 1}`, element, cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)] as AtomSpec;
  });
}

function ringBonds(prefix: string, count: number, orders: readonly MoleculeBond["order"][]): BondSpec[] {
  return Array.from({ length: count }, (_, index) =>
    [`${prefix}b${index + 1}`, `${prefix}${index + 1}`, `${prefix}${(index + 1) % count + 1}`, orders[index % orders.length]] as BondSpec);
}

const water = (id: string, x: number, y: number): AtomSpec => [id, "O", x, y];

const benzeneRing = ring("r", 6, 0, 0);
const kekule: MoleculeBond["order"][] = ["double", "single"];

export const hydrogenBondCases: readonly HydrogenBondCase[] = [
  {
    name: "ethanol chain",
    molecule: molecule("ethanol", [["c1", "C", 0, 0], ["c2", "C", L, -10], ["o", "O", 2 * L, 0], water("w", 3 * L + 10, 0)],
      [["b1", "c1", "c2"], ["b2", "c2", "o"]]),
    hydrogenBonds: [{ from: "c1", to: "o", kind: "within" }, { from: "o", to: "w", kind: "between" }],
    dashedSingleBondIds: ["b1", "b2"]
  },
  {
    name: "(E)-but-2-ene",
    molecule: molecule("butene", [["c1", "C", 0, 10], ["c2", "C", L, 0], ["c3", "C", 2 * L, 10], ["c4", "C", 3 * L, 0], water("w", L, -40)],
      [["b1", "c1", "c2"], ["b2", "c2", "c3", "double"], ["b3", "c3", "c4"]]),
    hydrogenBonds: [{ from: "c2", to: "w", kind: "between" }, { from: "c1", to: "c4", kind: "within" }],
    dashedSingleBondIds: ["b1"]
  },
  {
    name: "cyclohexane",
    molecule: molecule("cyclohexane", [...ring("r", 6, 0, 0), water("w", 60, 0)], ringBonds("r", 6, ["single"])),
    hydrogenBonds: [{ from: "r1", to: "r4", kind: "within" }, { from: "r2", to: "w", kind: "between" }],
    dashedSingleBondIds: ["rb1"]
  },
  {
    name: "benzene drawn aromatic",
    molecule: molecule("benzene", [...ring("r", 6, 0, 0), water("w", 60, 0)], ringBonds("r", 6, ["aromatic"])),
    hydrogenBonds: [{ from: "r1", to: "r4", kind: "within" }, { from: "r3", to: "w", kind: "between" }],
    dashedSingleBondIds: []
  },
  {
    name: "toluene Kekule",
    molecule: molecule("toluene", [...benzeneRing, ["me", "C", 0, -2 * L], water("w", 60, 0)],
      [...ringBonds("r", 6, kekule), ["bme", "r1", "me"]]),
    hydrogenBonds: [{ from: "me", to: "r3", kind: "within" }, { from: "r4", to: "w", kind: "between" }],
    dashedSingleBondIds: ["bme", "rb2"]
  },
  {
    name: "pyrrole N-H drawn aromatic",
    molecule: molecule("pyrrole", [...ring("p", 5, 0, 0).map(([id, , x, y]) => [id, id === "p1" ? "N" : "C", x, y] as AtomSpec), water("w", 0, -50)],
      ringBonds("p", 5, ["aromatic"])),
    hydrogenBonds: [{ from: "p1", to: "w", kind: "between" }, { from: "p1", to: "p3", kind: "within" }],
    dashedSingleBondIds: []
  },
  {
    name: "pyrrole with its N-H stated",
    molecule: molecule("pyrroleStated", [...ring("p", 5, 0, 0).map(([id, , x, y]) =>
      [id, id === "p1" ? "N" : "C", x, y, id === "p1" ? { hydrogenCount: 1 } : undefined] as AtomSpec), water("w", 0, -50)],
    ringBonds("p", 5, ["aromatic"])),
    hydrogenBonds: [{ from: "p1", to: "w", kind: "between" }],
    dashedSingleBondIds: []
  },
  {
    name: "pyridine N",
    molecule: molecule("pyridine", [...ring("r", 6, 0, 0).map(([id, , x, y]) => [id, id === "r1" ? "N" : "C", x, y] as AtomSpec), water("w", 0, -50)],
      ringBonds("r", 6, kekule)),
    hydrogenBonds: [{ from: "r1", to: "w", kind: "between" }, { from: "r1", to: "r4", kind: "within" }],
    dashedSingleBondIds: ["rb2"]
  },
  {
    name: "salicylaldehyde with its internal O-H...O bond",
    molecule: molecule("salicylaldehyde", [...benzeneRing,
      ["oh", "O", 0, -40], ["cho", "C", 34.6, -20], ["oc", "O", 34.6, -40]],
    [...ringBonds("r", 6, kekule), ["boh", "r1", "oh"], ["bcho", "r2", "cho"], ["bco", "cho", "oc", "double"]]),
    hydrogenBonds: [{ from: "oh", to: "oc", kind: "within" }],
    dashedSingleBondIds: ["boh", "bcho"]
  },
  {
    name: "water dimer with the donor H drawn",
    molecule: molecule("waterDimer", [["o1", "O", 0, 0], ["h1", "H", L, 0], ["o2", "O", 2 * L + 10, 0]], [["bh", "o1", "h1"]]),
    hydrogenBonds: [{ from: "h1", to: "o2", kind: "between" }],
    dashedSingleBondIds: ["bh"]
  },
  {
    name: "water dimer as two lone O",
    molecule: molecule("waterPair", [["o1", "O", 0, 0], ["o2", "O", 30, 0]], []),
    hydrogenBonds: [{ from: "o1", to: "o2", kind: "between" }],
    dashedSingleBondIds: []
  },
  {
    name: "acetic acid dimer",
    molecule: molecule("aceticDimer", [
      ["c1", "C", 0, 0], ["m1", "C", -L, 0], ["o1", "O", 10, -17], ["oh1", "O", 10, 17], ["h1", "H", 30, 17],
      ["c2", "C", 60, 0], ["m2", "C", 80, 0], ["o2", "O", 50, 17], ["oh2", "O", 50, -17], ["h2", "H", 30, -17]
    ], [["a1", "c1", "m1"], ["a2", "c1", "o1", "double"], ["a3", "c1", "oh1"], ["a4", "oh1", "h1"],
      ["b1", "c2", "m2"], ["b2", "c2", "o2", "double"], ["b3", "c2", "oh2"], ["b4", "oh2", "h2"]]),
    hydrogenBonds: [{ from: "h1", to: "o2", kind: "between" }, { from: "h2", to: "o1", kind: "between" }],
    dashedSingleBondIds: ["a1", "b3"]
  },
  {
    name: "base pair (uracil and 2-aminopyridine)",
    molecule: molecule("basePair", [
      ...ring("u", 6, 0, 0, 0).map(([id, , x, y]) => [id, id === "u2" || id === "u6" ? "N" : "C", x, y] as AtomSpec),
      ["uo1", "O", 40, 0], ["uo5", "O", -20, -34.6],
      ...ring("p", 6, 90, -34.6, Math.PI).map(([id, , x, y]) => [id, id === "p2" ? "N" : "C", x, y] as AtomSpec),
      ["pn", "N", 50, -34.6]
    ], [
      ["ub1", "u1", "u2"], ["ub2", "u2", "u3"], ["ub3", "u3", "u4", "double"], ["ub4", "u4", "u5"], ["ub5", "u5", "u6"], ["ub6", "u6", "u1"],
      ["uc1", "u1", "uo1", "double"], ["uc5", "u5", "uo5", "double"],
      ...ringBonds("p", 6, kekule), ["pnb", "p1", "pn"]
    ]),
    hydrogenBonds: [{ from: "u6", to: "p2", kind: "between" }, { from: "pn", to: "uo1", kind: "between" }],
    dashedSingleBondIds: ["ub1", "pnb"]
  },
  {
    name: "charged ammonium acetate",
    molecule: molecule("ammoniumAcetate", [["n", "N", 0, 0, { formalCharge: 1 }],
      ["c", "C", 50, 0], ["m", "C", 70, 0], ["o1", "O", 40, -17], ["o2", "O", 40, 17, { formalCharge: -1 }]],
    [["b1", "c", "m"], ["b2", "c", "o1", "double"], ["b3", "c", "o2"]]),
    hydrogenBonds: [{ from: "n", to: "o2", kind: "between" }],
    dashedSingleBondIds: ["b1", "b3"]
  },
  {
    name: "ethyl radical",
    molecule: molecule("ethylRadical", [["c1", "C", 0, 0, { markRadicals: 1 }], ["c2", "C", L, 0], water("w", -30, 0)], [["b1", "c1", "c2"]]),
    hydrogenBonds: [{ from: "c1", to: "w", kind: "between" }],
    dashedSingleBondIds: ["b1"]
  },
  {
    name: "13C methanol",
    molecule: molecule("methanol13", [["c", "C", 0, 0, { isotope: 13 }], ["o", "O", L, 0], water("w", 50, 0)], [["b1", "c", "o"]]),
    hydrogenBonds: [{ from: "o", to: "w", kind: "between" }],
    dashedSingleBondIds: ["b1"]
  },
  {
    name: "HOD and a lone H",
    molecule: molecule("hod", [["o", "O", 0, 0], ["d", "D", L, 0], ["h", "H", -30, 0], water("w", 50, 0)], [["b1", "o", "d"]]),
    hydrogenBonds: [{ from: "d", to: "w", kind: "between" }, { from: "h", to: "o", kind: "between" }],
    dashedSingleBondIds: ["b1"]
  },
  {
    name: "anisole drawn with OMe",
    molecule: molecule("anisole", [...benzeneRing, ["ome", "OMe", 0, -2 * L], water("w", 0, -70)],
      [...ringBonds("r", 6, kekule), ["bo", "r1", "ome"]]),
    hydrogenBonds: [{ from: "ome", to: "w", kind: "between" }, { from: "ome", to: "r3", kind: "within" }],
    dashedSingleBondIds: ["bo"]
  },
  {
    name: "benzophenone drawn with Ph",
    molecule: molecule("benzophenone", [["c", "C", 0, 0], ["o", "O", 0, -L], ["ph1", "Ph", -17, 10], ["ph2", "Ph", 17, 10], water("w", 0, -50)],
      [["bo", "c", "o", "double"], ["b1", "c", "ph1"], ["b2", "c", "ph2"]]),
    hydrogenBonds: [{ from: "o", to: "w", kind: "between" }, { from: "ph1", to: "ph2", kind: "within" }],
    dashedSingleBondIds: ["b1"]
  },
  {
    name: "acetamide drawn with a typed Ac",
    molecule: molecule("acetamide", [["n", "N", 0, 0], ["ac", "Ac", L, 0, { labelLiteral: true }], water("w", -30, 0)], [["b1", "n", "ac"]]),
    hydrogenBonds: [{ from: "n", to: "w", kind: "between" }, { from: "ac", to: "w", kind: "between" }],
    dashedSingleBondIds: ["b1"]
  },
  {
    name: "a lone typed Ac held only by a hydrogen bond",
    molecule: molecule("loneAc", [["ac", "Ac", 0, 0, { labelLiteral: true }], water("w", 30, 0)], []),
    hydrogenBonds: [{ from: "ac", to: "w", kind: "between" }],
    dashedSingleBondIds: []
  },
  {
    name: "tosylamide drawn with a typed Ts",
    molecule: molecule("tosylamide", [["n", "N", 0, 0], ["ts", "Ts", L, 0, { labelLiteral: true }], water("w", -30, 0)], [["b1", "n", "ts"]]),
    hydrogenBonds: [{ from: "n", to: "w", kind: "between" }, { from: "ts", to: "w", kind: "between" }],
    dashedSingleBondIds: ["b1"]
  },
  {
    name: "stated hydrogen counts",
    molecule: molecule("stated", [["c", "C", 0, 0], ["o", "O", L, 0, { hydrogenCount: 0 }], ["n", "N", -L, 0, { hydrogenCount: 3 }], water("w", 50, 0)],
      [["b1", "c", "o"], ["b2", "c", "n"]]),
    hydrogenBonds: [{ from: "o", to: "w", kind: "between" }, { from: "n", to: "o", kind: "within" }],
    dashedSingleBondIds: ["b1"]
  },
  {
    name: "(R)-butan-2-ol with a wedge",
    molecule: molecule("butanol", [["c1", "C", -17, 10], ["c2", "C", 0, 0], ["c3", "C", 17, 10], ["c4", "C", 34, 0],
      ["o", "O", 0, -L], ["h", "H", -8, 18], water("w", 0, -50)],
    [["b1", "c2", "c1"], ["b2", "c2", "c3"], ["b3", "c3", "c4"], ["b4", "c2", "o", "single", { bondStyle: "wedge" }], ["b5", "c2", "h", "single", { bondStyle: "hashed" }]]),
    hydrogenBonds: [{ from: "o", to: "w", kind: "between" }, { from: "c2", to: "w", kind: "between" }, { from: "c1", to: "c4", kind: "within" }],
    dashedSingleBondIds: ["b3"]
  },
  {
    name: "zinc with dative and arrow-dative amines",
    molecule: molecule("zinc", [["zn", "Zn", 0, 0], ["n1", "N", -L, 0], ["n2", "N", L, 0], ["cl", "Cl", 0, -L], water("w", -50, 0)],
      [["d1", "n1", "zn", "single", { bondStyle: "dashed" }], ["d2", "zn", "n2", "single", { bondStyle: "dashed", dativeArrow: true }], ["b1", "zn", "cl"]]),
    hydrogenBonds: [{ from: "n1", to: "w", kind: "between" }, { from: "n2", to: "cl", kind: "within" }],
    dashedSingleBondIds: ["b1"]
  },
  {
    name: "pyridine on zinc",
    molecule: molecule("pyridineZinc", [...ring("r", 6, 0, 0).map(([id, , x, y]) => [id, id === "r1" ? "N" : "C", x, y] as AtomSpec),
      ["zn", "Zn", 0, -40], water("w", 30, -40)],
    [...ringBonds("r", 6, kekule), ["d", "r1", "zn", "single", { bondStyle: "dashed" }]]),
    hydrogenBonds: [{ from: "zn", to: "w", kind: "between" }, { from: "r1", to: "w", kind: "between" }],
    dashedSingleBondIds: ["rb2"]
  },
  {
    name: "polyethylene repeat unit",
    molecule: molecule("polyethylene", [["a0", "C", 0, 0], ["a1", "C", L, 10], ["a2", "C", 2 * L, 0], ["a3", "C", 3 * L, 10], water("w", L, 50)],
      [["b0", "a0", "a1"], ["b1", "a1", "a2"], ["b2", "a2", "a3"]]),
    hydrogenBonds: [{ from: "a1", to: "w", kind: "between" }, { from: "a0", to: "a2", kind: "within" }],
    dashedSingleBondIds: ["b1"],
    repeatUnitAtomIds: ["a1", "a2"]
  },
  {
    name: "a hydroxyl label on the left of its bond",
    molecule: molecule("hydroxyl", [["o", "O", 0, 0], ["c1", "C", L, 0], ["c2", "C", 2 * L, 10], water("w", -30, 0)],
      [["b1", "o", "c1"], ["b2", "c1", "c2"]]),
    hydrogenBonds: [{ from: "w", to: "o", kind: "between" }],
    dashedSingleBondIds: ["b1"]
  },
  {
    name: "a thiocyanate label whose reading depends on its side",
    molecule: molecule("thiocyanate", [["c", "C", 0, 0], ["scn", "SCN", L, 0, { labelLiteral: true }], water("w", 50, 0)], [["b1", "c", "scn"]]),
    hydrogenBonds: [{ from: "scn", to: "w", kind: "between" }],
    dashedSingleBondIds: ["b1"]
  },
  {
    name: "methane, water and ammonia held only by hydrogen bonds",
    molecule: molecule("smallPieces", [["c", "C", 0, 0], ["o", "O", 30, 0], ["n", "N", 60, 0]], []),
    hydrogenBonds: [{ from: "c", to: "o", kind: "between" }, { from: "o", to: "n", kind: "between" }],
    dashedSingleBondIds: []
  },
  {
    name: "acetonitrile",
    molecule: molecule("acetonitrile", [["m", "C", 0, 0], ["c", "C", L, 0], ["n", "N", 2 * L, 0], water("w", 70, 0)],
      [["b1", "m", "c"], ["b2", "c", "n", "triple"]]),
    hydrogenBonds: [{ from: "n", to: "w", kind: "between" }],
    dashedSingleBondIds: ["b1"]
  },
  {
    name: "naphthalene drawn aromatic",
    molecule: molecule("naphthalene", [...ring("a", 6, 0, 0, Math.PI / 6),
      ...ring("b", 6, 34.64, 0, Math.PI + Math.PI / 6).filter(([id]) => id !== "b1" && id !== "b6"), water("w", 80, 0)],
    [...ringBonds("a", 6, ["aromatic"]),
      ["n1", "a6", "b2", "aromatic"], ["n2", "b2", "b3", "aromatic"], ["n3", "b3", "b4", "aromatic"], ["n4", "b4", "b5", "aromatic"], ["n5", "b5", "a1", "aromatic"]]),
    hydrogenBonds: [{ from: "a3", to: "b4", kind: "within" }, { from: "b3", to: "w", kind: "between" }],
    dashedSingleBondIds: []
  }
];

/** The case's molecule with its hydrogen bonds drawn (all, or those of `kind`). */
export function withHydrogenBonds(testCase: HydrogenBondCase, kind?: "within" | "between"): MoleculeObject {
  const added = testCase.hydrogenBonds
    .filter(pair => kind === undefined || pair.kind === kind)
    .map((pair, index): MoleculeBond => ({ id: `hb${index + 1}`, fromAtomId: pair.from, toAtomId: pair.to, order: "hydrogen" }));
  return { ...testCase.molecule, bonds: [...testCase.molecule.bonds, ...added] };
}

/** The case's molecule with its listed single bonds drawn "dashed-single". */
export function withDashedSingleBonds(testCase: HydrogenBondCase): MoleculeObject {
  const restyled = new Set(testCase.dashedSingleBondIds);
  return {
    ...testCase.molecule,
    bonds: testCase.molecule.bonds.map(bond => restyled.has(bond.id)
      ? { ...bond, display: { ...bond.display, bondStyle: "dashed-single" as const } } : bond)
  };
}
