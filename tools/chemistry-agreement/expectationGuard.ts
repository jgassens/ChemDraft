import { expectedAtoms } from "./compare";
import { expectedFileBonds } from "./fileBonds";
import type { AtomState, DrawingRow } from "./types";

interface ExpectedBond {
  readonly from: number;
  readonly to: number;
  readonly dative: boolean;
  readonly order: number;
}

const DRAWN_ORDERS: Readonly<Record<string, number>> = { single: 1, double: 2, triple: 3, aromatic: 1.5 };

/** Bonds of a six-membered ring drawn with alternating single and double bonds: either Kekulé form is the same ring. */
function kekuleRingBonds(bonds: DrawingRow["molecule"]["bonds"]): Set<string> {
  const result = new Set<string>();
  const adjacent = new Map<string, string[]>();
  for (const { fromAtomId: a, toAtomId: b } of bonds) {
    adjacent.set(a, [...(adjacent.get(a) ?? []), b]);
    adjacent.set(b, [...(adjacent.get(b) ?? []), a]);
  }
  for (const start of adjacent.keys()) {
    // Walk a chain of six atoms that returns to its start, following ring members one step at a time.
    const walk = (path: string[]): void => {
      const last = path[path.length - 1]!;
      if (path.length === 6) {
        if (!adjacent.get(last)!.includes(start)) return;
        const ring = path.map((id, i) => bonds.find((bond) => [bond.fromAtomId, bond.toAtomId].includes(id) &&
          [bond.fromAtomId, bond.toAtomId].includes(path[(i + 1) % 6]!))!);
        const orders = ring.map(({ order }) => order);
        if (orders.every((order, i) => order !== orders[(i + 1) % 6] && (order === "single" || order === "double"))) {
          ring.forEach(({ id }) => result.add(id));
        }
        return;
      }
      for (const next of adjacent.get(last)!) if (!path.includes(next)) walk([...path, next]);
    };
    walk([start]);
  }
  return result;
}

function orderAgrees(expected: number, drawn: string, inKekuleRing: boolean): boolean {
  const order = DRAWN_ORDERS[drawn];
  if (order === undefined) return false;
  if (drawn === "aromatic") return expected === 1.5;
  return expected === order || (inKekuleRing && (expected === 1 || expected === 2));
}

function checkConnectivity(row: DrawingRow, atoms: readonly AtomState[], bonds: readonly ExpectedBond[], failures: string[]): void {
  const { molecule } = row;
  const positions = new Map(molecule.atoms.map((atom, index) => [atom.id, index + 1]));
  const remaining = new Set(bonds);
  const kekule = kekuleRingBonds(molecule.bonds);
  for (const drawn of molecule.bonds) {
    const from = positions.get(drawn.fromAtomId)!, to = positions.get(drawn.toAtomId)!;
    const bond = bonds.find((b) => (b.from === from && b.to === to) || (b.from === to && b.to === from));
    if (!bond || bond.dative !== !!drawn.display?.dativeArrow || (bond.dative && bond.from !== from)) {
      failures.push(`Row "${row.id}" does not preserve drawn bond ${from}-${to}.`);
    }
    if (bond && !bond.dative && !drawn.display?.dativeArrow && !orderAgrees(bond.order, drawn.order, kekule.has(drawn.id))) {
      failures.push(`Row "${row.id}" expects bond ${from}-${to} to have order ${bond.order}, but it is drawn ${drawn.order}.`);
    }
    if (bond) remaining.delete(bond);
  }

  // The original positions stay fixed when a typed group expands: only its other atoms are appended.
  const original = molecule.atoms.length;
  const root = molecule.atoms.findIndex(({ id }, i) => row.labels?.[id] && atoms[i]?.element !== "*");
  if (root < 0) {
    if (remaining.size || atoms.length !== original) failures.push(`Row "${row.id}" has unexpected atoms or bonds.`);
    return;
  }
  const members = [root + 1, ...atoms.slice(original).map((_, i) => original + i + 1)];
  if ([...remaining].some((b) => !members.includes(b.from) || !members.includes(b.to))) {
    failures.push(`Row "${row.id}" has a bond outside its expanded group.`);
  }
}

function readBonds(row: DrawingRow, atomCount: number, failures: string[]): ExpectedBond[] {
  const seen = new Set<string>();
  return expectedFileBonds(row).flatMap((text): ExpectedBond[] => {
    const match = /^(\d+)-(\d+):([^:]+)(?::.*)?$/.exec(text);
    if (!match) {
      failures.push(`Row "${row.id}" has an unreadable expected bond "${text}".`);
      return [];
    }
    const from = Number(match[1]), to = Number(match[2]), order = match[3]!;
    if (from === to) {
      failures.push(`Row "${row.id}" bonds atom ${from} to itself.`);
      return [];
    }
    if ([from, to].some((atom) => atom < 1 || atom > atomCount)) {
      failures.push(`Row "${row.id}" bond "${text}" names an atom outside its ${atomCount} expected atoms.`);
      return [];
    }
    const key = [Math.min(from, to), Math.max(from, to)].join("-");
    if (seen.has(key)) failures.push(`Row "${row.id}" repeats expected bond ${key}.`);
    seen.add(key);
    if (order === "dative") return [{ from, to, dative: true, order: 0 }];
    const numeric = Number(order);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      failures.push(`Row "${row.id}" has unsupported expected bond order "${order}".`);
      return [];
    }
    return [{ from, to, dative: false, order: numeric }];
  });
}

function checkFormula(row: DrawingRow, atoms: readonly AtomState[], implicitH: readonly number[], failures: string[]): void {
  const counts = new Map<string, number>();
  const add = (symbol: string, count = 1) => counts.set(symbol, (counts.get(symbol) ?? 0) + count);
  atoms.forEach(({ element, isotope }, index) => {
    // An unresolved label ("*") has no known composition: the formula leaves it out.
    if (element === "*") return;
    const symbol = isotope ? `[${isotope}${element}]` : element;
    add(symbol === "[2H]" ? "D" : symbol === "[3H]" ? "T" : symbol);
    add("H", implicitH[index]!);
  });
  const formula = row.expected.split(":")[0]!;
  const leftover = formula.replace(/(\[\d+[A-Z][a-z]?\]|[A-Z][a-z]?)(\d*)/g, (_, symbol: string, count: string) => {
    add(symbol, -Number(count || 1));
    return "";
  });
  if (leftover || [...counts.values()].some((count) => count !== 0)) {
    failures.push(`Row "${row.id}" formula ${formula} disagrees with its expected atoms.`);
  }
}

/** Check the hand-written atoms and bonds against one another, never against a product reader. */
export function assertExpectationConsistency(rows: readonly DrawingRow[]): void {
  const failures: string[] = [];
  for (const row of rows) {
    const atoms = expectedAtoms(row);
    const bonds = readBonds(row, atoms.length, failures);
    checkConnectivity(row, atoms, bonds, failures);
    // Hydrogens still to place on each atom: its token's count less each H atom drawn beside it.
    const implicitH = atoms.map(({ hydrogens }) => hydrogens);
    for (const bond of bonds) {
      if (atoms[bond.from - 1]!.element === "H") implicitH[bond.to - 1]!--;
      if (atoms[bond.to - 1]!.element === "H") implicitH[bond.from - 1]!--;
    }
    checkFormula(row, atoms, implicitH, failures);
    implicitH.forEach((count, i) => {
      if (count < 0) failures.push(`Row "${row.id}" atom ${i + 1} has more drawn H than its token states.`);
    });
  }
  if (failures.length) throw new Error(failures.join("\n"));
}
