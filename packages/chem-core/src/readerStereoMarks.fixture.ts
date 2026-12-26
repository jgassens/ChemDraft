import type { MoleculeObject } from "./schemas";

/** One drawing, y up. Bonds: [from, to, mark, order]; a mark starts at `from`. */
export interface MarkDrawing {
  name: string;
  atoms: readonly (readonly [element: string, x: number, y: number])[];
  bonds: readonly (readonly [from: number, to: number, mark?: "wedge" | "hashed" | "wavy", order?: "single" | "double"])[];
  /** Atom index to its letter, worked out by hand from the drawing (the notes beside each say how). */
  letters: Readonly<Record<number, "R" | "S">>;
}

/** A point at `degrees` around (x, y). */
const at = (degrees: number, length = 1.5, x = 0, y = 0): [number, number] =>
  [x + length * Math.cos(degrees * Math.PI / 180), y + length * Math.sin(degrees * Math.PI / 180)];

/**
 * Bicyclo[2.2.1]heptan-2-one: the bridge wedged inside the ring, each bridgehead's H hashed outside.
 * The bridge comes forward. C1 (atom 0): C2 (O,O,C) before C7 (its C4 has C,C,H) before C6 (its C5 has
 * C,H,H). Seen from the side away from the H that turns left: S. C4 (atom 3) is the mirrored corner,
 * C3 before C7 before C5: R.
 */
const norbornanone: MarkDrawing = {
  name: "norbornanone bridgeheads",
  atoms: [
    ["C", -1.5, 0], ["C", -0.75, 1.3], ["C", 0.75, 1.3], ["C", 1.5, 0], ["C", 0.75, -1.3], ["C", -0.75, -1.3],
    ["C", 0, 0.1], ["O", -1.5, 2.6], ["H", -3, 0], ["H", 3, 0]
  ],
  bonds: [
    [0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [0, 6, "wedge"], [3, 6, "wedge"], [1, 7, undefined, "double"],
    [0, 8, "hashed"], [3, 9, "hashed"]
  ],
  letters: { 0: "S", 3: "R" }
};

/** 2,2-Dimethylcyclohexanol, the H inside the ring opposite the OH. H behind: O, CMe2 (left), CH2 turn left: S. */
const cyclohexanol: MarkDrawing = {
  name: "cyclohexanol, H opposite the OH",
  atoms: [
    ["C", 0, 0], ["C", -1.3, -0.75], ["C", -1.3, -2.25], ["C", 0, -3], ["C", 1.3, -2.25], ["C", 1.3, -0.75],
    ["O", 0, 1.5], ["H", 0, -1.2], ["C", -2.6, 0], ["C", -2.8, -1]
  ],
  bonds: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [0, 6, "wedge"], [0, 7, "hashed"], [1, 8], [1, 9]],
  letters: { 0: "S" }
};

/** Butan-2-ol, the H opposite the OH. H behind: O (up), CH2 (right), CH3 (left) turn right: R. */
const butanol: MarkDrawing = {
  name: "open chain, H opposite the OH",
  atoms: [["C", 0, 0], ["C", ...at(210)], ["C", ...at(330)], ["C", 2.6, 0], ["O", ...at(90)], ["H", ...at(270)]],
  bonds: [[0, 1], [0, 2], [2, 3], [0, 4, "wedge"], [0, 5, "hashed"]],
  letters: { 0: "R" }
};

/**
 * 2-Chlorobutane, the Cl between the two carbons. The Cl comes forward and the H points down: seen from
 * above, Cl, CH2 (left on the page), CH3 turn right: R.
 */
const chlorobutane: MarkDrawing = {
  name: "open chain, marked bond between the others",
  atoms: [["C", 0, 0], ["C", ...at(30)], ["C", ...at(150)], ["C", -2.6, 0], ["Cl", ...at(90)], ["H", ...at(270)]],
  bonds: [[0, 1], [0, 2], [2, 3], [0, 4, "wedge"], [0, 5, "hashed"]],
  letters: { 0: "R" }
};

/** O-methyl methylphosphinothioate, P(=S)(H)(CH3)OCH3. H behind: S (up), O (right), C (left) turn right: R. */
const phosphorus: MarkDrawing = {
  name: "phosphorus center",
  atoms: [["P", 0, 0], ["S", ...at(90)], ["O", ...at(330)], ["C", ...at(210)], ["C", 2.6, 0], ["H", ...at(150)]],
  bonds: [[0, 1, undefined, "double"], [0, 2, "wedge"], [0, 3], [2, 4], [0, 5, "hashed"]],
  letters: { 0: "R" }
};

const withHydrogen = (drawing: MarkDrawing, symbol: "D" | "T"): MarkDrawing => ({
  ...drawing, name: `${drawing.name}, ${symbol} for H`,
  atoms: drawing.atoms.map(([element, x, y]) => [element === "H" ? symbol : element, x, y])
});

/** Centers with a wedge and a hash the rule decides between. D and T rank last as H does. */
export const contradictingMarkDrawings: readonly MarkDrawing[] = [
  norbornanone, cyclohexanol, butanol, chlorobutane, phosphorus,
  withHydrogen(norbornanone, "D"), withHydrogen(cyclohexanol, "D"), withHydrogen(cyclohexanol, "T"), withHydrogen(phosphorus, "T")
];

/** Every wedge a hash and every hash a wedge: the mirror image, so every letter turns. */
export const swappedMarks = (drawing: MarkDrawing): MarkDrawing => ({
  ...drawing, name: `${drawing.name}, marks swapped`,
  bonds: drawing.bonds.map(([from, to, mark, order]) => [from, to, mark === "wedge" ? "hashed" : mark === "hashed" ? "wedge" : mark, order]),
  letters: Object.fromEntries(Object.entries(drawing.letters).map(([atom, letter]) => [atom, letter === "R" ? "S" : "R"]))
});

/** One center: a carbon with F, Cl, Br and H at these angles, F marked `mark` and H `ownMark`. */
export const fourAround = (
  angles: readonly [fluorine: number, chlorine: number, bromine: number, hydrogen: number],
  mark: "wedge" | "hashed" | "wavy" | undefined = "wedge", ownMark: "wedge" | "hashed" | "wavy" | undefined = "hashed"
): MarkDrawing => ({
  name: angles.join(" "),
  atoms: [["C", 0, 0], ...(["F", "Cl", "Br", "H"] as const).map((element, i) => [element, ...at(angles[i]!)] as const)],
  bonds: [[0, 1, mark], [0, 2], [0, 3], [0, 4, ownMark]],
  letters: {}
});

/**
 * 2,2-Dimethylcyclooctanol, the ring a regular octagon with C1 at the top. `oxygen` and `hydrogen` are
 * how far above C1 (below, if negative) its OH (wedge) and H (hash) are drawn: one outward, one inward.
 */
export const cyclooctanol = (oxygen: number, hydrogen: number): MarkDrawing => {
  const radius = 0.75 / Math.sin(Math.PI / 8);
  return {
    name: "cyclooctanol",
    atoms: [
      ...Array.from({ length: 8 }, (_, i) => ["C", ...at(90 + 45 * i, radius, 0, -radius)] as const),
      ["O", 0, oxygen], ["H", 0, hydrogen], ["C", ...at(120, radius + 1.5, 0, -radius)], ["C", ...at(150, radius + 1.5, 0, -radius)]
    ],
    bonds: [
      ...Array.from({ length: 8 }, (_, i) => [i, (i + 1) % 8] as const),
      [0, 8, "wedge"], [0, 9, "hashed"], [1, 10], [1, 11]
    ],
    // The OH comes forward wherever it is drawn: O, CMe2, CH2 turn left, S, as in the drawing without the H.
    // With the OH inward, the H hashed outside does not turn it over.
    letters: { 0: "S" }
  };
};

/**
 * 2-Methylcycloalkanol, the ring a regular polygon with C1 at the top: the OH wedged outward or inward,
 * `tilt` degrees off the ring's radius, and, unless `hydrogen` is false, C1's H hashed straight opposite
 * that radius. The OH comes forward: O, CHMe, CH2 turn left, S, with or without the H.
 */
export const ringAlcohol = (size: number, inward: boolean, tilt = 0, hydrogen = true): MarkDrawing => {
  const radius = 0.75 / Math.sin(Math.PI / size);
  const ring = Array.from({ length: size }, (_, i) => at(90 + 360 / size * i, radius, 0, -radius));
  const side = inward ? -90 : 90;
  return {
    name: `${size}-ring, OH ${inward ? "inward" : "outward"}, tilted ${tilt}`,
    atoms: [
      ...ring.map(([x, y]) => ["C", x, y] as const),
      ["O", ...at(side + tilt, 1)], ["C", ...at(90 + 360 / size, 1.2, ...ring[1]!)],
      ...(hydrogen ? [["H", ...at(side + 180, 1)] as const] : [])
    ],
    bonds: [
      ...ring.map((_, i) => [i, (i + 1) % size] as const),
      [0, size, "wedge"], [1, size + 1], ...(hydrogen ? [[0, size + 2, "hashed"] as const] : [])
    ],
    letters: { 0: "S" }
  };
};

/** The drawing as a native molecule (page frame, y down), turned, scaled, mirrored, or its atoms and bonds in another order. */
export function markMolecule(
  drawing: MarkDrawing, { turn = 0, scale = 20, mirror = false, shuffle = 0 }: { turn?: number; scale?: number; mirror?: boolean; shuffle?: number } = {}
): MoleculeObject {
  const radians = turn * Math.PI / 180;
  let seed = shuffle;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const mixed = <T>(items: T[]): T[] => shuffle === 0 ? items
    : items.map(item => ({ item, key: next() })).sort((a, b) => a.key - b.key).map(({ item }) => item);
  return {
    id: "marks", type: "molecule", x: 100, y: 100, width: 200, height: 200, rotation: 0, style: {},
    structureFormat: "unknown", structure: "", superatoms: [], rGroups: [],
    atoms: mixed(drawing.atoms.map(([element, x, y], i) => {
      const side = mirror ? -x : x;
      return {
        id: `a${i}`, element, formalCharge: 0,
        x: 200 + scale * (side * Math.cos(radians) - y * Math.sin(radians)),
        y: 200 - scale * (side * Math.sin(radians) + y * Math.cos(radians))
      };
    })),
    bonds: mixed(drawing.bonds.map(([from, to, mark, order = "single"], i) => ({
      id: `b${i}`, fromAtomId: `a${from}`, toAtomId: `a${to}`, order, ...(mark ? { display: { bondStyle: mark } } : {})
    })))
  };
}
