import { atomToken, expectedAtoms } from "./compare";
import { expectedFileBonds } from "./fileBonds";
import type { DrawingRow } from "./types";

const VALENCES: Readonly<Record<string, readonly number[]>> = {
  "H:0": [1],
  "B:0": [3], "B:-1": [4],
  "C:0": [4], "C:-1": [3], "C:1": [3],
  "N:0": [3], "N:-1": [2], "N:1": [4],
  "O:0": [2], "O:-1": [1], "O:1": [3],
  "F:0": [1], "F:-1": [0],
  "Al:0": [3], "Al:-1": [4],
  "Si:0": [4],
  "P:0": [3, 5], "P:1": [4], "P:-1": [6],
  "S:0": [2, 4, 6], "S:-1": [1], "S:1": [3, 5],
  "Cl:0": [1, 3, 5, 7], "Cl:-1": [0],
  "Ge:0": [4],
  "As:0": [3, 5], "As:1": [4],
  "Se:0": [2, 4, 6], "Se:-1": [1], "Se:1": [3, 5],
  "Br:0": [1, 3, 5, 7], "Br:-1": [0],
  "Sn:0": [4],
  "I:0": [1, 3, 5, 7], "I:-1": [0],
  "Te:0": [2, 4, 6]
};
const VARIABLE_VALENCE = new Set(["Na", "Mg", "Zn", "Fe", "Pd", "Au"]);

interface ExpectedBond {
  readonly from: number;
  readonly to: number;
  readonly order: number;
  readonly aromatic: boolean;
  readonly dative: boolean;
}

function components(atomCount: number, bonds: readonly ExpectedBond[]): number {
  const adjacent = Array.from({ length: atomCount }, () => [] as number[]);
  for (const { from, to } of bonds) {
    adjacent[from - 1]!.push(to - 1);
    adjacent[to - 1]!.push(from - 1);
  }
  const seen = new Set<number>();
  let count = 0;
  for (let start = 0; start < atomCount; start += 1) {
    if (seen.has(start)) continue;
    count += 1;
    const queue = [start];
    seen.add(start);
    for (let at = 0; at < queue.length; at += 1) {
      for (const next of adjacent[queue[at]!]!) {
        if (!seen.has(next)) { seen.add(next); queue.push(next); }
      }
    }
  }
  return count;
}

function readBonds(row: DrawingRow, atomCount: number, failures: string[]): ExpectedBond[] {
  const seen = new Set<string>();
  return expectedFileBonds(row).flatMap((text) => {
    const match = /^(\d+)-(\d+):([^:]+)(?::.*)?$/.exec(text);
    if (!match) {
      failures.push(`Row "${row.id}" has an unreadable expected bond "${text}".`);
      return [];
    }
    const from = Number(match[1]), to = Number(match[2]), order = match[3]!;
    if ([from, to].some((atom) => atom < 1 || atom > atomCount)) {
      failures.push(`Row "${row.id}" bond "${text}" names an atom outside its ${atomCount} expected atoms.`);
      return [];
    }
    const key = [Math.min(from, to), Math.max(from, to)].join("-");
    if (seen.has(key)) failures.push(`Row "${row.id}" repeats expected bond ${key}.`);
    seen.add(key);
    if (order === "dative") return [{ from, to, order: 1, aromatic: false, dative: true }];
    const numeric = Number(order);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      failures.push(`Row "${row.id}" has unsupported expected bond order "${order}".`);
      return [];
    }
    return [{ from, to, order: numeric, aromatic: numeric === 1.5, dative: false }];
  });
}

function bondSums(at: number, bonds: readonly ExpectedBond[]): number[] {
  let sums = [0];
  for (const bond of bonds.filter(({ from, to }) => from === at || to === at)) {
    sums = bond.aromatic ? sums.flatMap((sum) => [sum + 1, sum + 2]) : sums.map((sum) => sum + bond.order);
  }
  return [...new Set(sums)];
}

/** Check the hand-written atoms and bonds against one another, never against a product reader. */
export function assertExpectationConsistency(rows: readonly DrawingRow[]): void {
  const failures: string[] = [];
  for (const row of rows) {
    const atoms = expectedAtoms(row);
    const bonds = readBonds(row, atoms.length, failures);
    const drawnBonds = row.molecule.bonds.map((bond) => ({
      from: row.molecule.atoms.findIndex((atom) => atom.id === bond.fromAtomId) + 1,
      to: row.molecule.atoms.findIndex((atom) => atom.id === bond.toAtomId) + 1,
      order: 1, aromatic: false, dative: false
    }));
    const expectedComponents = components(atoms.length, bonds), drawnComponents = components(row.molecule.atoms.length, drawnBonds);
    if (expectedComponents !== drawnComponents) {
      failures.push(`Row "${row.id}" expected bonds make ${expectedComponents} components; the drawing has ${drawnComponents}.`);
    }
    atoms.forEach((atom, index) => {
      const at = index + 1;
      if (atom.element === "*" || VARIABLE_VALENCE.has(atom.element) || row.valenceFaultAtoms?.includes(at)) return;
      const charges = [atom.charge];
      if (bonds.some((bond) => bond.dative && bond.from === at)) charges.push(atom.charge + 1);
      if (bonds.some((bond) => bond.dative && bond.to === at)) charges.push(atom.charge - 1);
      const explicitHydrogens = bonds.filter((bond) =>
        (bond.from === at && atoms[bond.to - 1]?.element === "H") || (bond.to === at && atoms[bond.from - 1]?.element === "H")).length;
      const usages = bondSums(at, bonds).map((sum) => sum + atom.hydrogens - explicitHydrogens + atom.radicals);
      const supported = charges.some((charge) => {
        const allowed = VALENCES[`${atom.element}:${charge}`];
        return allowed && usages.some((usage) => allowed.includes(usage));
      });
      if (!supported) {
        failures.push(`Row "${row.id}" atom ${at} (${atomToken(atom)}) has valence ${usages.join(" or ")} at charge ` +
          `${charges.join(" or ")}, outside its usual valences.`);
      }
    });
  }
  if (failures.length) throw new Error(failures.join("\n"));
}
