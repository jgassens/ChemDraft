import { atomToken, expectedAtoms } from "./compare";
import { expectedFileBonds } from "./fileBonds";
import type { AtomState, DrawingRow } from "./types";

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

// The original positions stay fixed when a typed group expands. Only its other atoms are appended.
const GROUP_ELEMENTS: Readonly<Record<string, string>> = {
  OMe: "OC", Ph: "CCCCCC", CONH2: "CON", COCH3: "COC", "N(CH3)2": "NCC", "B(OH)2": "BOO"
};

function checkConnectivity(row: DrawingRow, atoms: readonly AtomState[], bonds: readonly ExpectedBond[], failures: string[]): void {
  const { molecule } = row;
  const positions = new Map(molecule.atoms.map((atom, index) => [atom.id, index + 1]));
  const remaining = new Set(bonds);
  for (const drawn of molecule.bonds) {
    const from = positions.get(drawn.fromAtomId)!, to = positions.get(drawn.toAtomId)!;
    const bond = bonds.find((b) => (b.from === from && b.to === to) || (b.from === to && b.to === from));
    if (!bond || bond.dative !== !!drawn.display?.dativeArrow || (bond.dative && bond.from !== from)) {
      failures.push(`Row "${row.id}" does not preserve drawn bond ${from}-${to}.`);
    }
    if (bond) remaining.delete(bond);
  }

  const original = molecule.atoms.length;
  const root = molecule.atoms.findIndex(({ id }, i) => row.labels?.[id] && atoms[i]?.element !== "*");
  if (root < 0) {
    if (remaining.size || atoms.length !== original) failures.push(`Row "${row.id}" has unexpected atoms or bonds.`);
    return;
  }
  const label = row.labels![molecule.atoms[root]!.id]!;
  const members = [root + 1, ...atoms.slice(original).map((_, i) => original + i + 1)];
  const internal = [...remaining];
  const elements = members.map((at) => atoms[at - 1]?.element).join("");
  const ordersAt = (at: number) => internal.filter((b) => b.from === at || b.to === at).map((b) => b.order).sort().join(",");
  // One single and one double per carbon force an even cycle. Six carbons cannot split into
  // two such cycles without a repeated edge. Other groups branch from the attachment atom.
  const shape = label === "Ph" ? members.every((at) => ordersAt(at) === "1,2")
    : internal.length === members.length - 1 && members.slice(1).every((at) =>
      internal.some((b) => ((b.from === root + 1 && b.to === at) || (b.to === root + 1 && b.from === at)) &&
        b.order === (label.startsWith("CO") && at === original + 1 ? 2 : 1)));
  if (elements !== GROUP_ELEMENTS[label] || !shape ||
      internal.some((b) => b.dative || !members.includes(b.from) || !members.includes(b.to))) {
    failures.push(`Row "${row.id}" has the wrong atoms or bonds for expanded ${label}.`);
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
    if (order === "dative") return [{ from, to, order: 1, aromatic: false, dative: true }];
    const numeric = Number(order);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      failures.push(`Row "${row.id}" has unsupported expected bond order "${order}".`);
      return [];
    }
    return [{ from, to, order: numeric, aromatic: numeric === 1.5, dative: false }];
  });
}

// The token fixes the element, hydrogens, charge and radical count. Valence counts bonds including H,
// without adding radical dots. Keep this independent of the row's editable expectations.
interface ValenceFault { at: number; token: string; valence: number }
const FAULTS: Readonly<Record<string, ValenceFault>> = {
  "typed OH in a chain": { at: 2, token: "OH", valence: 3 },
  "typed HO in a chain": { at: 2, token: "OH", valence: 3 },
  "typed NH2 in a chain": { at: 2, token: "NH2", valence: 4 },
  "typed SH in a chain": { at: 2, token: "SH", valence: 3 },
  "typed CH3 in a chain": { at: 2, token: "CH3", valence: 5 },
  "typed NH on one bond": { at: 2, token: "NH", valence: 2 },
  "typed O- in a chain": { at: 2, token: "O-", valence: 2 },
  "typed NH3+ in a chain": { at: 2, token: "NH3+", valence: 5 },
  "typed CONH2 in a chain": { at: 2, token: "C", valence: 5 },
  "typed COCH3 in a chain": { at: 2, token: "C", valence: 5 },
  "typed N(CH3)2 in a chain": { at: 2, token: "N•", valence: 4 },
  "typed B(OH)2 in a chain": { at: 2, token: "B", valence: 4 },
  "carbon with five bonds": { at: 1, token: "C", valence: 5 },
  "neutral nitrogen with four bonds": { at: 1, token: "N•", valence: 4 },
  "typed bare P with an oxo and two carbons": { at: 2, token: "P", valence: 4 },
  "typed bare S with an oxo and one carbon": { at: 2, token: "S", valence: 3 },
  "Ph3P bonded to palladium": { at: 1, token: "P", valence: 4 },
  "Me2S bonded to palladium": { at: 1, token: "S", valence: 3 },
  "thiolate C-S(-) bonded to palladium": { at: 1, token: "S-", valence: 2 }
};

function checkFormula(row: DrawingRow, atoms: readonly AtomState[], implicitH: readonly number[], failures: string[]): void {
  const counts = new Map<string, number>();
  const add = (symbol: string, count = 1) => counts.set(symbol, (counts.get(symbol) ?? 0) + count);
  atoms.forEach(({ element, isotope }, index) => {
    if (element === "*") {
      // Only these two unresolved labels contribute a known composition in the table.
      const drawn = row.molecule.atoms[index];
      const label = drawn && row.labels?.[drawn.id];
      if (label === "CONH2" || label === "COCH3") {
        add("C");
        add("O");
        add(label === "CONH2" ? "N" : "C");
        add("H", label === "CONH2" ? 2 : 3);
      }
      return;
    }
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

interface Site {
  implicitH: number;
  charge: number;
  sum: number;
  undecided: number;
  allowed?: readonly number[];
}

// Start each aromatic edge as single. Deciding to double it consumes one valence at both ends.
function fitsAromaticOrders(edges: readonly ExpectedBond[], sites: Site[]): boolean {
  const fits = ({ allowed, sum, undecided }: Site) => !allowed || allowed.some((v) => v >= sum && v <= sum + undecided);
  function assign(index: number): boolean {
    const edge = edges[index];
    if (!edge) return true;
    const a = sites[edge.from - 1]!, b = sites[edge.to - 1]!;
    a.undecided--;
    b.undecided--;
    for (const extra of [0, 1]) {
      a.sum += extra;
      b.sum += extra;
      if (fits(a) && fits(b) && assign(index + 1)) return true;
      a.sum -= extra;
      b.sum -= extra;
    }
    a.undecided++;
    b.undecided++;
    return false;
  }
  return assign(0);
}

/** Check the hand-written atoms and bonds against one another, never against a product reader. */
export function assertExpectationConsistency(rows: readonly DrawingRow[]): void {
  const failures: string[] = [];
  for (const row of rows) {
    const atoms = expectedAtoms(row);
    const bonds = readBonds(row, atoms.length, failures);
    checkConnectivity(row, atoms, bonds, failures);
    const sites: Site[] = atoms.map(({ hydrogens, charge }) => ({ implicitH: hydrogens, charge, sum: 0, undecided: 0 }));
    for (const bond of bonds) {
      const a = sites[bond.from - 1]!, b = sites[bond.to - 1]!;
      a.sum += bond.aromatic ? 1 : bond.order;
      b.sum += bond.aromatic ? 1 : bond.order;
      if (bond.aromatic) {
        a.undecided++;
        b.undecided++;
      }
      if (atoms[bond.from - 1]!.element === "H") b.implicitH--;
      if (atoms[bond.to - 1]!.element === "H") a.implicitH--;
      // Count a donated pair as a single bond with paired charge shifts. In these two metal
      // drawings the bond already fills the donor's open valence (pyrrole N or pentavalent P).
      if (bond.dative && row.id !== "dative pyrrole N to zinc" && row.id !== "dative Me2P(=O) to palladium") {
        a.charge++;
        b.charge--;
      }
    }
    checkFormula(row, atoms, sites.map((site) => site.implicitH), failures);
    const fault = FAULTS[row.id];
    for (const at of row.valenceFaultAtoms ?? []) {
      const atom = atoms[at - 1], site = sites[at - 1];
      if (!atom || !site || fault?.at !== at || fault.token !== atomToken(atom) || fault.valence !== site.sum + site.implicitH) {
        failures.push(`Row "${row.id}" has a stale valence fault at atom ${at}.`);
      } else {
        site.allowed = [fault.valence + atom.radicals];
      }
    }
    atoms.forEach((atom, i) => {
      const site = sites[i]!, at = i + 1;
      if (site.implicitH < 0) failures.push(`Row "${row.id}" atom ${at} has more drawn H than its token states.`);
      if (atom.element === "*" || VARIABLE_VALENCE.has(atom.element)) return;
      site.sum += site.implicitH + atom.radicals;
      site.allowed ??= VALENCES[`${atom.element}:${site.charge}`] ?? [];
      if (!site.undecided && !site.allowed.includes(site.sum)) {
        failures.push(`Row "${row.id}" atom ${at} (${atomToken(atom)}) has valence ${site.sum} at charge ${site.charge}, outside its usual valences.`);
      }
    });
    if (!fitsAromaticOrders(bonds.filter((b) => b.aromatic), sites)) {
      failures.push(`Row "${row.id}" has no consistent aromatic bond orders.`);
    }
  }
  if (failures.length) throw new Error(failures.join("\n"));
}
