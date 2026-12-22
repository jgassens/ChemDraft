import { v3000ContinuedLines } from "./molfile";
import type { MoleculeObject } from "./schemas";

/**
 * A molfile's hydrogen bond records (bond type 10) are no chemical bonds, and no engine, check or
 * plugin may read one. The internal writer never writes them; a source stored before that rule, or
 * pasted or inserted from outside, still may. These helpers leave them out of such a source, renumber
 * the bonds after them, and fix every bond count and bond reference (V3000 COUNTS, XBONDS, CBONDS,
 * XBHEAD, XBCORR, CSTATE and collection BONDS; V2000 counts line, M  SBL, M  SBV and M  CRS).
 * Anything else, including every other byte of the source, comes back as it was. A number is read as
 * the clipboard's molfile reader reads it ("+1" is 1).
 */

const HYDROGEN_BOND_TYPE = 10;

/** `text` without its type 10 bond records; the same string when it has none or is no molfile. */
export function molfileWithoutHydrogenBonds(text: string): string {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const header = lines[3] ?? "";
  const stripped = /V3000\s*$/.test(header) || lines.some(line => /^M {2}V30 BEGIN CTAB\s*$/.test(line))
    ? v3000WithoutHydrogenBonds(lines)
    : /V2000\s*$/.test(header) ? v2000WithoutHydrogenBonds(lines) : undefined;
  return stripped ? stripped.join(newline) : text;
}

/**
 * The stored source as engines, checks and plugins may read it: a molfile without its hydrogen bond
 * records, the same object when there were none (or it is no molfile).
 */
export function storedSourceWithoutHydrogenBonds<T extends Pick<MoleculeObject, "structureFormat" | "structure">>(source: T): T {
  if (source.structureFormat !== "molfile-v2000" && source.structureFormat !== "molfile-v3000") return source;
  const structure = molfileWithoutHydrogenBonds(source.structure);
  return structure === source.structure ? source : { ...source, structure };
}

/** Whether a stored source still holds a hydrogen bond record. */
export function storedSourceHasHydrogenBonds(source: Pick<MoleculeObject, "structureFormat" | "structure">): boolean {
  return storedSourceWithoutHydrogenBonds(source) !== source;
}

/** Maps a kept bond's old number to its new one; undefined for a removed bond. */
type BondRenumbering = (oldNumber: number) => number | undefined;

function renumbering(removed: ReadonlySet<number>, total: number): BondRenumbering {
  const numbers = new Map<number, number>();
  let next = 1;
  for (let old = 1; old <= total; old += 1) {
    if (!removed.has(old)) numbers.set(old, next++);
  }
  return old => numbers.get(old) ?? (old > total ? old - removed.size : undefined);
}

interface V3000Record {
  first: number;
  last: number;
  body: string;
}

function v3000Records(lines: readonly string[]): V3000Record[] {
  const records: V3000Record[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index]!.startsWith("M  V30 ")) continue;
    const first = index;
    let body = lines[index]!.slice(7);
    while (body.endsWith("-") && lines[index + 1]?.startsWith("M  V30 ")) {
      index += 1;
      body = body.slice(0, -1) + lines[index]!.slice(7);
    }
    records.push({ first, last: index, body });
  }
  return records;
}

const listed = (numbers: readonly number[]) => `(${[numbers.length, ...numbers].join(" ")})`;

/** A V3000 record with its bond references renumbered, those to removed bonds left out. */
function v3000BondReferences(body: string, bond: BondRenumbering): string {
  return body
    .replace(/\b(XBONDS|CBONDS|BONDS|XBHEAD)=\((\+?\d+)((?:\s+\+?\d+)*)\s*\)/g, (_match, key: string, _count: string, list: string) =>
      `${key}=${listed(list.trim().split(/\s+/).filter(Boolean).map(Number).flatMap(old => bond(old) ?? []))}`)
    .replace(/\bXBCORR=\((\+?\d+)((?:\s+\+?\d+)*)\s*\)/g, (_match, _count: string, list: string) => {
      const numbers = list.trim().split(/\s+/).filter(Boolean).map(Number);
      const kept: number[] = [];
      for (let index = 0; index + 1 < numbers.length; index += 2) {
        const head = bond(numbers[index]!), tail = bond(numbers[index + 1]!);
        if (head !== undefined && tail !== undefined) kept.push(head, tail);
      }
      return `XBCORR=${listed(kept)}`;
    })
    .replace(/\s*\bCSTATE=\((\+?\d+)\s+(\+?\d+)((?:\s+[^\s)]+)*)\s*\)/g, (_match, count: string, old: string, rest: string) => {
      const kept = bond(Number(old));
      return kept === undefined ? "" : ` CSTATE=(${count} ${kept}${rest})`;
    });
}

function v3000WithoutHydrogenBonds(lines: readonly string[]): string[] | undefined {
  const records = v3000Records(lines);
  const replaced = new Map<number, string[]>();
  const dropped = new Set<number>();
  let changed = false;
  let ctab: V3000Record[] | undefined;
  for (const record of records) {
    if (/^BEGIN CTAB\s*$/.test(record.body)) {
      ctab = [];
    } else if (/^END CTAB\s*$/.test(record.body)) {
      if (ctab && v3000CtabWithoutHydrogenBonds(ctab, replaced, dropped)) changed = true;
      ctab = undefined;
    } else {
      ctab?.push(record);
    }
  }
  if (!changed) return undefined;
  const out: string[] = [];
  const byFirst = new Map(records.map(record => [record.first, record]));
  for (let index = 0; index < lines.length; index += 1) {
    const record = byFirst.get(index);
    if (!record) {
      out.push(lines[index]!);
      continue;
    }
    if (!dropped.has(index)) out.push(...(replaced.get(index) ?? lines.slice(record.first, record.last + 1)));
    index = record.last;
  }
  return out;
}

/** One CTAB's records (between BEGIN and END CTAB). Fills `replaced` and `dropped` by first line. */
function v3000CtabWithoutHydrogenBonds(ctab: readonly V3000Record[], replaced: Map<number, string[]>, dropped: Set<number>): boolean {
  const begin = ctab.findIndex(record => /^BEGIN BOND\s*$/.test(record.body));
  const end = ctab.findIndex((record, index) => index > begin && /^END BOND\s*$/.test(record.body));
  if (begin < 0 || end < 0) return false;
  const bondRecords = ctab.slice(begin + 1, end);
  const removed = new Set<number>();
  for (const record of bondRecords) {
    const [number, type] = record.body.trim().split(/\s+/).map(Number);
    if (Number.isInteger(number) && type === HYDROGEN_BOND_TYPE) removed.add(number!);
  }
  if (!removed.size) return false;
  const bond = renumbering(removed, Math.max(bondRecords.length, ...removed));
  for (const record of bondRecords) {
    const fields = /^(\s*)(\S+)(\s.*)?$/.exec(record.body);
    if (!fields || !Number.isInteger(Number(fields[2]))) continue;
    const number = bond(Number(fields[2]));
    if (number === undefined) {
      dropped.add(record.first);
    } else if (number !== Number(fields[2])) {
      replaced.set(record.first, v3000ContinuedLines(`${fields[1]}${number}${fields[3] ?? ""}`.trim()));
    }
  }
  for (const [index, record] of ctab.entries()) {
    if (index >= begin && index <= end) continue;
    const counts = /^(COUNTS\s+\+?\d+\s+)(\+?\d+)(.*)$/.exec(record.body);
    const body = counts
      ? `${counts[1]}${Math.max(0, Number(counts[2]) - removed.size)}${counts[3]}`
      : v3000BondReferences(record.body, bond);
    if (body !== record.body) replaced.set(record.first, v3000ContinuedLines(body.trim()));
  }
  return true;
}

const pad = (value: number, width: number) => String(value).padStart(width);

function v2000WithoutHydrogenBonds(lines: readonly string[]): string[] | undefined {
  const counts = lines[3]!;
  const atomCount = Number(counts.slice(0, 3)), bondCount = Number(counts.slice(3, 6));
  if (!Number.isInteger(atomCount) || !Number.isInteger(bondCount)) return undefined;
  const firstBond = 4 + atomCount;
  const removed = new Set<number>();
  for (let number = 1; number <= bondCount; number += 1) {
    const line = lines[firstBond + number - 1];
    if (line !== undefined && Number(line.slice(6, 9)) === HYDROGEN_BOND_TYPE) removed.add(number);
  }
  if (!removed.size) return undefined;
  const bond = renumbering(removed, bondCount);
  const out = [...lines.slice(0, 3), `${counts.slice(0, 3)}${pad(bondCount - removed.size, 3)}${counts.slice(6)}`];
  out.push(...lines.slice(4, firstBond));
  lines.slice(firstBond, firstBond + bondCount).forEach((line, index) => {
    if (!removed.has(index + 1)) out.push(line);
  });
  for (const line of lines.slice(firstBond + bondCount)) {
    const list = /^M {2}(SBL|CRS)\s/.exec(line);
    if (list) {
      const [sgroup, , ...numbers] = line.slice(6).trim().split(/\s+/).map(Number);
      const kept = numbers.flatMap(old => bond(old) ?? []);
      if (kept.length) out.push(`M  ${list[1]}${pad(sgroup!, 4)}${pad(kept.length, 3)}${kept.map(number => pad(number, 4)).join("")}`);
      continue;
    }
    if (/^M {2}SBV\s/.test(line)) {
      const kept = bond(Number(line.slice(10, 14)));
      if (kept !== undefined) out.push(`${line.slice(0, 10)}${pad(kept, 4)}${line.slice(14)}`);
      continue;
    }
    out.push(line);
  }
  return out;
}
