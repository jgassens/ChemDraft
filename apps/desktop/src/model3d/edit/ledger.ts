import type { MoleculeObject } from "@chemdraft/chem-core";
import {
  amideBonds, at, cross, dot, norm, orderOf, protectedAxis, ringThrough, sub, unit, withoutDativeToZinc, type EditGraph
} from "./geometry";

type Side = "+" | "-" | "cis" | "trans" | "unreadable";
type Ledger = ReadonlyMap<string, Side>;

function sign(value: number, threshold: number): Side {
  return value > threshold ? "+" : value < -threshold ? "-" : "unreadable";
}

function projection(shape: ArrayLike<number>, a: number, b: number, p: number, q: number, twist: boolean): number {
  const ray = (i: number, j: number) => unit(sub(at(shape, j), at(shape, i)));
  const axis = ray(a, b);
  const u = cross(axis, ray(a, p)), v = cross(axis, ray(b, q));
  if (norm(u) < 0.1 || norm(v) < 0.1) return 0;
  return twist ? dot(axis, cross(unit(u), unit(v))) : dot(unit(u), unit(v));
}

function centerKind(graph: EditGraph, i: number): "center" | "nitrogen" | undefined {
  const neighbors = graph.neighbors[i]!;
  // Zinc's partners are held by `zincChange`, and a nitrogen's third bond, to zinc, gives it no side of its own.
  if (graph.zincs?.includes(i)) return;
  if (neighbors.length === 4) return "center";
  if (neighbors.length !== 3) return;
  const element = graph.elements[i]!;
  if (graph.zincs && element === "N" && neighbors.some(n => graph.zincs!.includes(n))) return;
  if (element !== "N") return ["S", "Se", "P", "As", "Sb"].includes(element) ? "center" : undefined;

  // A flat intermediate must not hide a small-ring inversion across two edits.
  const sizes = neighbors.map(n => ringThrough(graph, i, n).length);
  if (sizes.includes(3) || (sizes.includes(4) && sizes.every(size => size > 0))) return "center";
  return sizes.every(size => size > 0) ? "nitrogen" : undefined;
}

/** The runs of double bonds, each as its atoms from the end with the lower index: only a linear cumulene has more than two. */
export function doubleBondRuns(whole: EditGraph): number[][] {
  // The ligand's: a dative bond to zinc gives a double bond's end no substituent.
  const graph = withoutDativeToZinc(whole);
  const doubles = graph.neighbors.map(() => [] as number[]);
  for (const { a, b, order } of graph.bonds) {
    if (order !== "double") continue;
    doubles[a]!.push(b);
    doubles[b]!.push(a);
  }
  const internal = (i: number) => doubles[i]!.length === 2 && graph.neighbors[i]!.length === 2;
  return doubles.flatMap((list, a) => internal(a) ? [] : list.flatMap(first => {
    const run = [a, first];
    while (internal(run.at(-1)!)) run.push(doubles[run.at(-1)!]!.find(i => i !== run.at(-2))!);
    return a < run.at(-1)! ? [run] : [];
  }));
}

/**
 * Whether a run of double bonds can have a side at all: not where an end is no flat atom. A phosphorus or sulfur with three
 * more neighbors is tetrahedral, and a sulfur with one double bond and two more neighbors is a pyramid: a center.
 */
function flatEnds(whole: EditGraph, run: readonly number[]): boolean {
  const graph = withoutDativeToZinc(whole);
  return [run[0]!, run.at(-1)!].every(i => {
    const near = graph.neighbors[i]!;
    return near.length < 4 && !(near.length === 3 && ["S", "Se"].includes(graph.elements[i]!) && near.filter(j => orderOf(graph, i, j) === "double").length === 1);
  });
}

/**
 * Every reading uses engine indices, including the hydrogens on a single parent. `index`: the number an atom goes by in
 * a row's name, for a graph whose added hydrogens are numbered otherwise than the one it is compared with; `elements`: the
 * elements of that one, by those numbers, where an atom became another element.
 */
export function sides(graph: EditGraph, shape: ArrayLike<number>, index = (i: number) => i, elements?: readonly string[]): Ledger {
  const result = new Map<string, Side>();
  const name = (i: number) => (elements?.[index(i)] ?? graph.elements[i]) + String(index(i) + 1);
  const sorted = (of: EditGraph) => of.neighbors.map(list => [...list].sort((a, b) => index(a) - index(b)));
  const near = sorted(graph);
  // A double bond's, an axis's and an amide's substituents are the ligand's: a bond to zinc gives them no side.
  const ligand = withoutDativeToZinc(graph);
  const flat = ligand === graph ? near : sorted(ligand);
  const others = (a: number, b: number) => flat[a]!.filter(i => i !== b);
  const bare = (list: number[]) => list.filter(i => !graph.zincs?.includes(i));

  for (const [i, list] of near.entries()) {
    const kind = centerKind(graph, i);
    if (!kind) continue;
    const origin = at(shape, list[3] ?? i);
    const [a, b, c] = list.map(n => unit(sub(at(shape, n), origin)));
    result.set(`${kind} ${name(i)}`, sign(dot(cross(a!, b!), c!), 0.06));
  }

  const read = (kind: "axis" | "double bond" | "amide", a: number, b: number, left: number[], right: number[]) => {
    if (!left.length || !right.length) return;
    const key = `${kind} ${name(a)}-${name(b)}` + (kind === "amide" ? ` at ${name(right[0]!)}` : "");
    const twist = kind === "axis";
    // Exchanging either reference ligand reverses the expected side.
    const readings = left.flatMap((p, i) => right.map((q, j) =>
      sign(projection(shape, a, b, p, q, twist) * (i === j ? 1 : -1), 0.2)));
    const side = new Set(readings).size === 1 ? readings[0]! : "unreadable";
    result.set(key, twist || side === "unreadable" ? side : side === "+" ? "cis" : "trans");
  };

  for (const { a, b, order } of graph.bonds) {
    if (order === "single" && protectedAxis(graph, a, b)) read("axis", a, b, bare(others(a, b)), bare(others(b, a)));
  }
  for (const run of doubleBondRuns(graph)) {
    if (!flatEnds(graph, run)) continue;
    const [a, end] = [run[0]!, run.at(-1)!];
    read(run.length % 2 ? "axis" : "double bond", a, end, others(a, run[1]!), others(end, run.at(-2)!));
  }
  for (const [c, n] of amideBonds(graph)) {
    const o = near[c]!.find(i => ["O", "S"].includes(graph.elements[i]!) && orderOf(graph, c, i) === "double")!;
    for (const q of others(n, c)) read("amide", c, n, [o], [q]);
  }
  return result;
}

/** The name of the row of a run of double bonds between drawn atoms. */
export const runRow = ({ elements }: Pick<EditGraph, "elements">, run: readonly number[]) =>
  `${run.length % 2 ? "axis" : "double bond"} ${[run[0]!, run.at(-1)!].map(i => elements[i] + String(i + 1)).join("-")}`;

/**
 * The rows that end, by name, when the bond between the drawn atoms `a` and `b` changes its order and the hydrogens
 * `lost` are given up: a center or ring nitrogen at an end, the bond's own side or that of the run of double bonds it is
 * or comes to be in, or of one with an end that is no flat atom any more, an amide whose C=O or C-N bond it is, and an
 * amide's row for a hydrogen that goes.
 */
export function rowsEnded(before: EditGraph, after: EditGraph, a: number, b: number, lost: readonly number[]): ReadonlySet<string> {
  const name = (i: number) => before.elements[i] + String(i + 1);
  const ended = new Set([a, b].flatMap(i => [`center ${name(i)}`, `nitrogen ${name(i)}`]));
  const holds = (run: readonly number[]) => run.includes(a) && run.includes(b);
  const joined = doubleBondRuns(after).filter(holds);
  for (const run of doubleBondRuns(before)) {
    if (!holds(run) && !joined.some(whole => run.every(i => whole.includes(i))) && flatEnds(after, run)) continue;
    ended.add(runRow(before, run));
  }
  for (const [c, n] of amideBonds(before)) {
    const own = [a, b].includes(c) && ([a, b].includes(n) || ["O", "S"].includes(before.elements[a === c ? b : a]!) && orderOf(before, a, b) === "double");
    for (const q of before.neighbors[n]!) if (q !== c && (own || lost.includes(q))) ended.add(`amide ${name(c)}-${name(n)} at ${name(q)}`);
  }
  return ended;
}

/**
 * The rows that end, by name, when the drawn atom `x` becomes another element: its own as a center or ring nitrogen, when
 * its added hydrogens change or it is no such atom any more; the side of its double bond (or run of them), when nothing
 * but added hydrogens gave it that side there, or when it is no flat atom any more (`flatEnds`); and an amide that is none any more.
 */
export function rowsEndedAt(before: EditGraph, after: EditGraph, x: number, drawnCount: number): ReadonlySet<string> {
  const name = (i: number) => before.elements[i] + String(i + 1);
  const added = (graph: EditGraph) => graph.neighbors[x]!.filter(i => i >= drawnCount).length;
  const hydrogens = added(before) !== added(after);
  const ended = new Set<string>();
  if (hydrogens || centerKind(before, x) !== centerKind(after, x)) ended.add(`center ${name(x)}`).add(`nitrogen ${name(x)}`);
  for (const run of doubleBondRuns(before)) {
    const next = run[0] === x ? run[1] : run.at(-1) === x ? run.at(-2) : undefined;
    if (next === undefined) continue;
    if ((hydrogens && !before.neighbors[x]!.some(i => i !== next && i < drawnCount)) || !flatEnds(after, run)) ended.add(runRow(before, run));
  }
  const still = new Set(amideBonds(after).map(String));
  for (const [c, n] of amideBonds(before)) {
    if (!still.has(String([c, n]))) for (const q of before.neighbors[n]!) if (q !== c) ended.add(`amide ${name(c)}-${name(n)} at ${name(q)}`);
  }
  return ended;
}

/**
 * The rows of `center` that no edit may ask about, judged on the drawing after it (`molecule`, with `graph`, its model's
 * graph, whose added hydrogens come after the drawn atoms): those of an atom that surely is no center. The drawing states
 * nothing of it (it is not in `stated`), and it has (a) two or more ordinary hydrogens the engine added (a drawn H, D or T
 * is no such one), or (b) two drawn neighbors that are single atoms of one kind: the same element, charge, isotope, radicals,
 * bond order and hydrogens, none of them a label, and no heavy neighbor but this atom (CF2, C(CH3)2). Nothing wider: two
 * groups that merely look alike (the classes of `setBondOrderGroups`) leave a pseudo-center. `elements` names the rows.
 */
export function noCenterRows(molecule: MoleculeObject, graph: EditGraph, stated: ReadonlySet<string>, elements: readonly string[] = graph.elements): ReadonlySet<string> {
  const n = molecule.atoms.length;
  const hydrogens = (i: number) => graph.neighbors[i]!.filter(j => graph.elements[j] === "H");
  /** What a single-atom neighbor `j` of `i` is, or undefined where it is no single atom. */
  const kind = (i: number, j: number) => {
    const atom = molecule.atoms[j];
    if (!atom || atom.labelLiteral || atom.labelAsGroup || atom.schemeAbbreviation || hydrogens(j).length !== graph.neighbors[j]!.length - 1) return undefined;
    return JSON.stringify([atom.element, atom.formalCharge ?? 0, atom.isotope, atom.markRadicals ?? 0, orderOf(graph, i, j),
      hydrogens(j).filter(h => h !== i).map(h => h < n ? molecule.atoms[h]!.isotope : undefined).sort()]);
  };
  return new Set(molecule.atoms.flatMap((atom, i) => {
    const near = graph.neighbors[i]!;
    if (near.length < 3 || stated.has(atom.id)) return [];
    const kinds = near.filter(j => j < n).map(j => kind(i, j)).filter(each => each !== undefined);
    return near.filter(j => j >= n).length >= 2 || new Set(kinds).size < kinds.length ? [`center ${elements[i]}${i + 1}`] : [];
  }));
}

/** Why a side of `before` is not kept in `after`, or undefined; `ended` rows are not compared. */
export function ledgerChange(before: Ledger, after: Ledger, ended?: ReadonlySet<string>): string | undefined {
  for (const [key, side] of before) {
    if (ended?.has(key)) continue;
    if (key.startsWith("amide ") && side === "unreadable") continue;
    const now = after.get(key);
    if (key.startsWith("nitrogen ") && now && (now === "unreadable" || side === "unreadable")) continue;
    if (!now || now === "unreadable" || side === "unreadable") return `can't tell the side of ${key}`;
    if (now !== side) return `the side of ${key} would change`;
  }
  return undefined;
}
