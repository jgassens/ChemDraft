import {
  amideBonds, at, cross, dot, norm, orderOf, protectedAxis, ringThrough, sub, unit, type EditGraph
} from "./geometry";

type Side = "+" | "-" | "cis" | "trans" | "unreadable";
type Ledger = ReadonlyMap<string, Side>;

// Use the pull engine's cutoffs for volume, ligand sine and twist.
function sign(value: number, threshold: number): Side {
  return value > threshold ? "+" : value < -threshold ? "-" : "unreadable";
}

/** Every reading uses engine indices, including the hydrogens on a single parent. */
export function sides(graph: EditGraph, shape: ArrayLike<number>): Ledger {
  const result = new Map<string, Side>();
  const name = (i: number) => graph.elements[i] + String(i + 1);
  const ray = (a: number, b: number) => unit(sub(at(shape, b), at(shape, a)));
  const near = graph.neighbors.map(list => [...list].sort((a, b) => a - b));
  const other = (a: number, b: number) => near[a]!.find(i => i !== b);

  for (const [i, list] of near.entries()) {
    const e = graph.elements[i]!;
    if (list.length === 3) {
      const locked = e === "N" && (list.every(n => ringThrough(graph, i, n).length) ||
        list.some(n => ringThrough(graph, i, n).length === 3));
      if (!locked && !["S", "Se", "P", "As", "Sb"].includes(e)) continue;
    } else if (list.length !== 4) continue;
    const origin = list[3] ?? i;
    const [a, b, c] = list.map(n => ray(origin, n));
    result.set(`center ${name(i)}`, sign(dot(cross(a!, b!), c!), 0.06));
  }

  const read = (kind: "axis" | "double bond" | "amide", a: number, b: number, p?: number, q?: number) => {
    if (p === undefined || q === undefined) return;
    const axis = ray(a, b);
    const u = cross(axis, ray(a, p)), v = cross(axis, ray(b, q));
    const key = `${kind} ${name(a)}-${name(b)}` + (kind === "amide" ? ` at ${name(q)}` : "");
    const twist = kind === "axis";
    const value = twist ? dot(axis, cross(unit(u), unit(v))) : dot(unit(u), unit(v));
    const side = norm(u) < 0.1 || norm(v) < 0.1 ? "unreadable" : sign(value, 0.2);
    result.set(key, twist || side === "unreadable" ? side : side === "+" ? "cis" : "trans");
  };

  // Explicit aromatic orders have no side. Skip the alternating Kekulé six-rings too.
  const doubles = near.map(() => [] as number[]);
  for (const { a, b, order } of graph.bonds) {
    if (order === "single" && protectedAxis(graph, a, b)) read("axis", a, b, other(a, b), other(b, a));
    if (order !== "double") continue;
    const ring = ringThrough(graph, a, b);
    if (ring.length === 6 && ring.every((n, k) =>
      orderOf(graph, n, ring[(k + 1) % 6]!) === (k % 2 ? "double" : "single"))) continue;
    doubles[a]!.push(b);
    doubles[b]!.push(a);
  }
  for (const [a, list] of doubles.entries()) {
    if (list.length !== 1) continue;
    let previous = a, end = list[0]!, count = 1;
    while (doubles[end]!.length === 2) {
      [previous, end] = [end, doubles[end]!.find(i => i !== previous)!];
      count++;
    }
    if (a < end || doubles[end]!.length > 2) {
      read(count % 2 ? "double bond" : "axis", a, end, other(a, list[0]!), other(end, previous));
    }
  }
  for (const [c, n] of amideBonds(graph)) {
    const o = near[c]!.find(i => ["O", "S"].includes(graph.elements[i]!) && orderOf(graph, c, i) === "double");
    for (const q of near[n]!) if (q !== c) read("amide", c, n, o, q);
  }
  return result;
}

export function ledgerChange(before: Ledger, after: Ledger): string | undefined {
  for (const [key, side] of before) {
    const now = after.get(key);
    if (now === side) continue;
    if (!now || now === "unreadable" || side === "unreadable") return `can't tell the side of ${key}`;
    return `the side of ${key} would change`;
  }
  return undefined;
}
