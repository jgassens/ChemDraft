import {
  amideBonds, at, cross, dot, norm, orderOf, protectedAxis, sub, unit, type EditGraph
} from "./geometry";

type Side = "+" | "-" | "cis" | "trans" | "unreadable";
type Ledger = ReadonlyMap<string, Side>;

function sign(value: number, threshold: number): Side {
  return value > threshold ? "+" : value < -threshold ? "-" : "unreadable";
}

// A shared path must start at N. A route through the third ligand just combines two rings.
function lockedNitrogen(near: readonly number[][], n: number): boolean {
  const ligands = near[n]!;
  if (ligands.some(a => near[a]!.some(b => ligands.includes(b)))) return true;
  const way = (from: number, to: number) => {
    const third = ligands.find(i => i !== from && i !== to);
    const distances = new Map([[to, 0]]);
    for (const [atom, distance] of distances) {
      if (distance >= 10 || distances.has(from)) break;
      for (const i of near[atom]!) {
        if (i !== n && i !== third && !distances.has(i)) distances.set(i, distance + 1);
      }
    }
    const length = distances.get(from) ?? Infinity;
    return { length, starts: near[from]!.filter(i => distances.get(i) === length - 1) };
  };
  return ligands.some(a => {
    const [b, c] = ligands.filter(i => i !== a);
    const ab = way(a, b!), ac = way(a, c!);
    return ab.starts.some(i => ac.starts.includes(i)) &&
      Math.abs(ab.length - ac.length) <= way(b!, c!).length;
  });
}

function projection(shape: ArrayLike<number>, a: number, b: number, p: number, q: number, twist: boolean): number {
  const ray = (i: number, j: number) => unit(sub(at(shape, j), at(shape, i)));
  const axis = ray(a, b);
  const u = cross(axis, ray(a, p)), v = cross(axis, ray(b, q));
  if (norm(u) < 0.1 || norm(v) < 0.1) return 0;
  return twist ? dot(axis, cross(unit(u), unit(v))) : dot(unit(u), unit(v));
}

/** Every reading uses engine indices, including the hydrogens on a single parent. */
export function sides(graph: EditGraph, shape: ArrayLike<number>): Ledger {
  const result = new Map<string, Side>();
  const name = (i: number) => graph.elements[i] + String(i + 1);
  const near = graph.neighbors.map(list => [...list].sort((a, b) => a - b));
  const others = (a: number, b: number) => near[a]!.filter(i => i !== b);

  for (const [i, list] of near.entries()) {
    const e = graph.elements[i]!;
    if (list.length === 3) {
      if (e === "N" ? !lockedNitrogen(near, i) : !["S", "Se", "P", "As", "Sb"].includes(e)) continue;
    } else if (list.length !== 4) continue;
    const origin = at(shape, list[3] ?? i);
    const [a, b, c] = list.map(n => unit(sub(at(shape, n), origin)));
    result.set(`center ${name(i)}`, sign(dot(cross(a!, b!), c!), 0.06));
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

  const doubles = near.map(() => [] as number[]);
  for (const { a, b, order } of graph.bonds) {
    if (order === "single" && protectedAxis(graph, a, b)) read("axis", a, b, others(a, b), others(b, a));
    if (order !== "double") continue;
    doubles[a]!.push(b);
    doubles[b]!.push(a);
  }
  // Only a linear cumulene is read end to end.
  const internal = (i: number) => doubles[i]!.length === 2 && near[i]!.length === 2;
  for (const [a, list] of doubles.entries()) {
    if (internal(a)) continue;
    for (const first of list) {
      let previous = a, end = first, count = 1;
      while (internal(end)) {
        [previous, end] = [end, doubles[end]!.find(i => i !== previous)!];
        count++;
      }
      if (a < end) read(count % 2 ? "double bond" : "axis", a, end, others(a, first), others(end, previous));
    }
  }
  for (const [c, n] of amideBonds(graph)) {
    const o = near[c]!.find(i => ["O", "S"].includes(graph.elements[i]!) && orderOf(graph, c, i) === "double")!;
    for (const q of others(n, c)) read("amide", c, n, [o], [q]);
  }
  return result;
}

export function ledgerChange(before: Ledger, after: Ledger): string | undefined {
  for (const [key, side] of before) {
    const now = after.get(key);
    if (!now || now === "unreadable" || side === "unreadable") return `can't tell the side of ${key}`;
    if (now !== side) return `the side of ${key} would change`;
  }
  return undefined;
}
