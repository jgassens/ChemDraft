/**
 * Which mark a stereo reader is not given at a center drawn with a wedge on one bond and a hash on its
 * drawn hydrogen (or the reverse).
 *
 * Those two marks can contradict each other, and the chemistry engines settle that differently: one
 * follows the hydrogen's position, another the other bond, a third reads no stereo at all. So one of
 * the two marks is left out before any reader sees the drawing, and all readers get the same answer.
 * Near a straight cross neither is left out (case 1).
 *
 * The rule, for a center with exactly four bonds, one to a drawn hydrogen (H, D or T, any mass) and
 * three to other atoms, where the hydrogen's bond and exactly one other bond carry a mark that starts
 * at the center, one a wedge and the other a hash:
 *
 * 1. Near a straight cross, both marks are read as drawn: the marked bond and the hydrogen are not
 *    neighbors around the center (one plain bond lies between them on each side), and the two plain
 *    bonds are within 45 degrees of a straight line.
 * 2. Otherwise, without the hydrogen, the three other bonds leave a gap of more than 180 degrees and
 *    the marked bond is the middle one: the hydrogen's mark is left out.
 * 3. Otherwise, the marked bond and the hydrogen are not neighbors: the other bond's mark is left out,
 *    and the hydrogen's stays.
 * 4. Everything else is read as drawn.
 *
 * InChI reads no stereo near a straight cross, and a letter taken from one of the marks there would
 * turn over when a bond bends by a fraction of a degree. The readers can still differ there.
 *
 * At the limits: a gap of exactly 180 degrees is not over 180. Where a plain bond is drawn on
 * top of the hydrogen's or the marked bond, only the mark on one of those two tells them apart, so that
 * mark stays and the other is left out. A hydrogen on top of the marked bond is read as drawn.
 *
 * The rule reads only the directions around the center, so a turned, scaled or mirrored drawing gives
 * the same answer, whatever the order of its atoms and bonds. The hydrogen atom itself always stays.
 *
 * This is applied where text enters a reader (the RDKit front, the OpenChemLib adapter, the text a
 * plugin or assistant is handed) and never by the molfile writers: what is stored, saved or copied
 * keeps every mark as drawn.
 */

import { isHydrogenBond } from "./bondGraph";
import { v3000Records } from "./hydrogenBondRecords";
import { v3000ContinuedLines } from "./molfile";
import type { MoleculeObject } from "./schemas";

/** Degrees over 180 that still count as 180: covers coordinates rounded to a molfile's four decimals. */
const STRAIGHT_TOLERANCE = 0.1;

/**
 * Degrees from a straight line within which the two plain bonds make a near-straight cross with a hydrogen
 * that lies across from the marked bond. Measured on unchanged drawings with the InChI program (RDKit
 * 2025.09.3, InChI 1.07.3): in random centers with unlike marks it decided none within 47 degrees,
 * wherever between the two plain bonds the hydrogen was, and began to decide just past that. With the
 * hydrogen beside the marked bond it does decide at a straight line, so the limit is not applied there.
 */
const NEAR_STRAIGHT_CROSS = 45;

/** Degrees between two bonds drawn on top of each other. RDKit reads no stereo from two that share no mark. */
const SAME_DIRECTION = 2;

const HYDROGEN_SYMBOLS: ReadonlySet<string> = new Set(["H", "D", "T"]);

interface MarkedAtom { x: number; y: number; hydrogen: boolean }

/** `mark`: what a single bond carries at `from`; "wavy" also stands for any other mark there. */
interface MarkedBond { from: number; to: number; mark?: "wedge" | "hashed" | "wavy" }

/** The places in `bonds` of the marks a reader is not given. */
function marksLeftOut(atoms: readonly MarkedAtom[], bonds: readonly MarkedBond[]): number[] {
  const left: number[] = [];
  // Only a center where both kinds of mark start can be meant.
  const wedged = new Set(bonds.filter(bond => bond.mark === "wedge").map(bond => bond.from));
  const centers = new Set(bonds.filter(bond => bond.mark === "hashed" && wedged.has(bond.from)).map(bond => bond.from));
  if (centers.size === 0) return left;
  const around = new Map([...centers].map(center => [center, [] as { bond: number; atom: number }[]]));
  bonds.forEach(({ from, to }, bond) => {
    around.get(from)?.push({ bond, atom: to });
    around.get(to)?.push({ bond, atom: from });
  });
  for (const [center, neighbors] of around) {
    if (neighbors.length !== 4) continue;
    const markOf = (bond: number) => bonds[bond]!.from === center ? bonds[bond]!.mark : undefined;
    const hydrogens = neighbors.filter(({ atom }) => atoms[atom]?.hydrogen);
    const others = neighbors.filter(({ atom }) => !atoms[atom]?.hydrogen);
    const marked = others.filter(({ bond }) => markOf(bond) !== undefined);
    if (hydrogens.length !== 1 || marked.length !== 1) continue;
    const hydrogen = hydrogens[0]!, heavy = marked[0]!;
    const marks = [markOf(hydrogen.bond), markOf(heavy.bond)];
    if (!marks.includes("wedge") || !marks.includes("hashed")) continue;
    const direction = (atom: number) => {
      const dx = (atoms[atom]?.x ?? NaN) - atoms[center]!.x, dy = (atoms[atom]?.y ?? NaN) - atoms[center]!.y;
      return dx === 0 && dy === 0 ? NaN : Math.atan2(dy, dx) * 180 / Math.PI;
    };
    // Every direction as a turn from the marked bond, 0 to 360.
    const zero = direction(heavy.atom);
    const turn = (atom: number) => ((direction(atom) - zero) % 360 + 360) % 360;
    const [first, last] = others.filter(neighbor => neighbor !== heavy).map(({ atom }) => turn(atom)).sort((a, b) => a - b) as [number, number];
    const own = turn(hydrogen.atom);
    if (![first, last, own].every(Number.isFinite)) continue;
    const along = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b)) <= SAME_DIRECTION;
    if (along(own, 0)) continue;
    if (along(own, first) || along(own, last)) left.push(heavy.bond);
    else if (along(first, 0) || along(last, 0)) left.push(hydrogen.bond);
    else {
      // `last - first` is the angle between the plain bonds on the side away from the marked bond.
      const across = own > first && own < last;
      if (across && Math.abs(last - first - 180) <= NEAR_STRAIGHT_CROSS) continue;
      if (last - first > 180 + STRAIGHT_TOLERANCE) left.push(hydrogen.bond);
      else if (across) left.push(heavy.bond);
    }
  }
  return left;
}

/** The ids of the bonds of `molecule` whose mark a stereo reader leaves out (see the file header). */
export function readerOmittedMarkBondIds(molecule: Pick<MoleculeObject, "atoms" | "bonds">): ReadonlySet<string> {
  const indexOf = new Map(molecule.atoms.map((atom, index) => [atom.id, index]));
  const bonds = molecule.bonds.filter(bond => !isHydrogenBond(bond) && indexOf.has(bond.fromAtomId) && indexOf.has(bond.toAtomId));
  const omitted = marksLeftOut(
    molecule.atoms.map(({ x, y, element }) => ({ x, y, hydrogen: HYDROGEN_SYMBOLS.has(element) })),
    bonds.map(({ fromAtomId, toAtomId, order, display }) => {
      const style = order === "single" ? display?.bondStyle : undefined;
      return { from: indexOf.get(fromAtomId)!, to: indexOf.get(toAtomId)!,
        mark: style === "wedge" || style === "hashed" || style === "wavy" ? style : undefined };
    }));
  return new Set(omitted.map(index => bonds[index]!.id));
}

/**
 * `text` as a stereo reader is given it: a 2D molfile (V2000 or V3000) without the marks the rule leaves
 * out. Every other text (SMILES, JSON, a table with depth, a table the rule does not touch) comes back
 * as the same string.
 */
export function readerMolfile(text: string): string {
  if (!/V[23]000/.test(text)) return text;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const header = lines[3] ?? "";
  const changed = /V3000\s*$/.test(header) ? v3000ReaderLines(lines) : /V2000\s*$/.test(header) ? v2000ReaderLines(lines) : undefined;
  return changed ? changed.join(newline) : text;
}

const NO_NUMBER = /^\s*$/;
const columns = (line: string, start: number, end: number) => {
  const field = line.slice(start, end);
  return NO_NUMBER.test(field) ? NaN : Number(field);
};

/** The CTfile code of a single bond's mark, V2000 (1, 6, 4) or V3000 (1, 3, 2), as a mark. */
const markOfCode = (code: number, hashed: number): MarkedBond["mark"] =>
  code === 1 ? "wedge" : code === hashed ? "hashed" : code ? "wavy" : undefined;

const HYDROGEN_BOND_TYPE = 10;

/** The lines without the marks left out, or undefined where there are none or the table cannot be read. */
function v2000ReaderLines(lines: readonly string[]): string[] | undefined {
  const atomCount = columns(lines[3]!, 0, 3), bondCount = columns(lines[3]!, 3, 6);
  if (!Number.isInteger(atomCount) || !Number.isInteger(bondCount) || lines.length < 4 + atomCount + bondCount) return undefined;
  const firstBond = 4 + atomCount;
  const rows: number[] = [];
  const bonds: MarkedBond[] = [];
  for (let row = firstBond; row < firstBond + bondCount; row += 1) {
    const line = lines[row]!;
    const from = columns(line, 0, 3) - 1, to = columns(line, 3, 6) - 1, type = columns(line, 6, 9);
    if (!(from >= 0 && from < atomCount && to >= 0 && to < atomCount)) return undefined;
    if (type === HYDROGEN_BOND_TYPE) continue;
    rows.push(row);
    bonds.push({ from, to, mark: type === 1 ? markOfCode(columns(line, 9, 12) || 0, 6) : undefined });
  }
  if (!bonds.some(bond => bond.mark === "wedge") || !bonds.some(bond => bond.mark === "hashed")) return undefined;
  const atomLines = lines.slice(4, firstBond);
  if (atomLines.some(line => columns(line, 20, 30))) return undefined;
  const omitted = marksLeftOut(atomLines.map(line => ({
    x: columns(line, 0, 10), y: columns(line, 10, 20), hydrogen: HYDROGEN_SYMBOLS.has(line.slice(31, 34).trim())
  })), bonds);
  if (omitted.length === 0) return undefined;
  const out = [...lines];
  for (const index of omitted) out[rows[index]!] = `${out[rows[index]!]!.slice(0, 9)}  0${out[rows[index]!]!.slice(12)}`;
  return out;
}

const V3000_MARK = /\s+CFG=\+?(\d+)(?=\s|$)/;

function v3000ReaderLines(lines: readonly string[]): string[] | undefined {
  const records = v3000Records(lines);
  const section = (name: string) => {
    const begin = records.findIndex(({ body }) => new RegExp(`^\\s*BEGIN\\s+${name}\\s*$`).test(body));
    const end = records.findIndex(({ body }, index) => index > begin && new RegExp(`^\\s*END\\s+${name}\\s*$`).test(body));
    return begin < 0 || end < 0 ? [] : records.slice(begin + 1, end).map(record => ({ ...record, fields: record.body.trim().split(/\s+/) }));
  };
  const rows = section("BOND").filter(({ fields }) => Number(fields[1]) !== HYDROGEN_BOND_TYPE);
  const codes = rows.map(({ body, fields }) => Number(fields[1]) === 1 ? Number(V3000_MARK.exec(body)?.[1] ?? 0) : 0);
  if (!codes.includes(1) || !codes.includes(3)) return undefined;
  const atomRows = section("ATOM");
  if (atomRows.some(({ fields }) => Number(fields[4]) !== 0)) return undefined;
  const indexOf = new Map(atomRows.map(({ fields }, index) => [Number(fields[0]), index]));
  const bonds = rows.map(({ fields }, index): MarkedBond => ({
    from: indexOf.get(Number(fields[2])) ?? -1, to: indexOf.get(Number(fields[3])) ?? -1, mark: markOfCode(codes[index]!, 3)
  }));
  if (bonds.some(({ from, to }) => from < 0 || to < 0)) return undefined;
  const omitted = marksLeftOut(atomRows.map(({ fields }) => ({
    x: Number(fields[2]), y: Number(fields[3]), hydrogen: HYDROGEN_SYMBOLS.has(fields[1]!)
  })), bonds);
  if (omitted.length === 0) return undefined;
  const replaced = new Map(omitted.map(index => [rows[index]!.first, rows[index]!]));
  const out: string[] = [];
  for (let line = 0; line < lines.length; line += 1) {
    const record = replaced.get(line);
    if (!record) { out.push(lines[line]!); continue; }
    out.push(...v3000ContinuedLines(record.body.replace(V3000_MARK, "")));
    line = record.last;
  }
  return out;
}
