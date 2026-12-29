/**
 * Records, disagreements and the checked-in baseline.
 *
 * Every record names its answers by plan part. Disagreements compare owners (`partOwner`: a label run, digit or sign
 * belongs to its atom): hover vs press, hover vs fresh, press vs fresh, and hover vs plan. Hover vs plan counts only
 * where either side is a molecule part (atom, bond, ring), since the canvas lights no highlight for text, arrows or
 * marks by design; the records keep both answers either way.
 *
 * A baseline file is JSON Lines: the first line a summary (disagreement counts by kind, drawing and tool), then the
 * records in recording order. After-change and selection files hold one plain record per line. Grid files are compact
 * (thousands of records each): a string table, then the points with their PLAN and INK answers (which do not depend
 * on the tool), then one line per tool holding, for each point in order, the indices of its HOVER, PRESS (-1: not
 * pressed) and FRESH answers, the disagreement bits (hover-press 1, hover-fresh 2, press-fresh 4, hover-plan 8) and a
 * trailing 1 when the press had to remount. Points where the plan cannot say what a browser hits are listed beside the
 * points with the reason, and have no records. Each tool line decodes to one record per (drawing, tool, point). The comparison is exact and names drawing, tool, point and both answers for
 * every difference, a disagreement that disappears included. `POINTER_GRID_UPDATE=1` rewrites the file instead; no
 * other path writes it.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { partOwner } from "./planParts";

export type DisagreementKind = "hover-press" | "hover-fresh" | "press-fresh" | "hover-plan";

export interface PointRecord {
  section: string;
  drawing: string;
  tool: string;
  point: string;
  x: number;
  y: number;
  plan: string;
  ink?: string;
  hover: string;
  press?: string;
  fresh: string;
  disagree: DisagreementKind[];
  /** After-change records: what the canvas lit at the point before the edit (the pointer then stayed still). */
  hoverBefore?: string;
  /** Set when the press could not be undone by Escape or Undo and the window was remounted. */
  restore?: "remount";
}

/** A point no answer is recorded for, because jsdom cannot tell what a browser hits there; never a made-up answer. */
export interface UnobservablePoint { point: string; x: number; y: number; reason: string }

export interface SelectionRecord {
  section: "selection";
  drawing: string;
  tool: string;
  point: string;
  [field: string]: unknown;
}

export type BaselineRecord = PointRecord | SelectionRecord;

const isPointRecord = (record: BaselineRecord): record is PointRecord => record.section !== "selection";

const MOLECULE_PART = /^(atom|bond|ring) /;

function owners(answer: string | undefined): string {
  if (!answer || answer === "none" || answer === "blank") return "none";
  const list = answer.split(",").map(part => partOwner(part.trim()) ?? "none").filter(owner => owner !== "none");
  return list.length ? [...new Set(list)].sort().join(",") : "none";
}

/** True when two answers name the same owners. `bond a|bond b` ("one of these", a ring sharing several bonds) agrees with
 * an answer that is one of them. */
function sameOwners(left: string | undefined, right: string | undefined): boolean {
  const choices = (answer: string | undefined) => answer?.includes("|") && !answer.includes(",") ? answer.split("|") : [answer];
  return choices(left).some(a => choices(right).some(b => owners(a) === owners(b)));
}

export function disagreements(record: Pick<PointRecord, "plan" | "hover" | "press" | "fresh">): DisagreementKind[] {
  const hover = owners(record.hover), fresh = owners(record.fresh), plan = owners(record.plan);
  const kinds: DisagreementKind[] = [];
  if (record.press !== undefined && !sameOwners(record.press, record.hover)) kinds.push("hover-press");
  if (hover !== fresh) kinds.push("hover-fresh");
  if (record.press !== undefined && !sameOwners(record.press, record.fresh)) kinds.push("press-fresh");
  if (hover !== plan && (MOLECULE_PART.test(hover) || MOLECULE_PART.test(plan))) kinds.push("hover-plan");
  return kinds;
}

export function summarize(records: readonly BaselineRecord[], unobservable = 0) {
  const byKind: Record<string, number> = {};
  const byDrawing: Record<string, Record<string, number>> = {};
  const byTool: Record<string, Record<string, number>> = {};
  let pointRecords = 0, presses = 0, remounts = 0;
  for (const record of records) {
    if (!isPointRecord(record)) continue;
    pointRecords += 1;
    if (record.press !== undefined) presses += 1;
    if (record.restore === "remount") remounts += 1;
    for (const kind of record.disagree) {
      byKind[kind] = (byKind[kind] ?? 0) + 1;
      (byDrawing[record.drawing] ??= {})[kind] = (byDrawing[record.drawing]![kind] ?? 0) + 1;
      (byTool[record.tool] ??= {})[kind] = (byTool[record.tool]![kind] ?? 0) + 1;
    }
  }
  const sortKeys = <T>(object: Record<string, T>) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => a.localeCompare(b)));
  return {
    summary: true as const,
    records: records.length,
    pointRecords,
    presses,
    remounts,
    unobservablePoints: unobservable,
    disagreements: sortKeys(byKind),
    byDrawing: sortKeys(Object.fromEntries(Object.entries(byDrawing).map(([key, value]) => [key, sortKeys(value)]))),
    byTool: sortKeys(Object.fromEntries(Object.entries(byTool).map(([key, value]) => [key, sortKeys(value)])))
  };
}

export const BASELINE_DIR = join(dirname(fileURLToPath(import.meta.url)), "baseline");

export function baselinePath(name: string): string {
  return join(BASELINE_DIR, `${name}.jsonl`);
}

export function serialize(records: readonly BaselineRecord[]): string {
  return [JSON.stringify(summarize(records)), ...records.map(record => JSON.stringify(record))].join("\n") + "\n";
}

const KIND_BITS: Record<DisagreementKind, number> = { "hover-press": 1, "hover-fresh": 2, "press-fresh": 4, "hover-plan": 8 };
const KINDS = Object.keys(KIND_BITS) as DisagreementKind[];
const COMPACT_FORMAT = "pointer-grid-compact-1";

/** The compact grid form (see the header). Throws when the records are not a full tools x points matrix in recording
 * order, or when a point's PLAN or INK differs between tools: both would be harness faults. */
export function serializeCompact(records: readonly PointRecord[], notes: readonly string[] = [], unobservable: readonly UnobservablePoint[] = []): string {
  const first = records[0];
  if (!first) throw new Error("pointer-grid: nothing recorded");
  const strings = [...new Set(records.flatMap(record => [record.plan, record.ink ?? "", record.hover, record.press ?? "", record.fresh]))].sort();
  const index = new Map(strings.map((value, position) => [value, position]));
  const tools = [...new Set(records.map(record => record.tool))];
  const points = records.filter(record => record.tool === first.tool);
  const lines: string[] = [JSON.stringify(summarize(records, unobservable.length)),
    JSON.stringify({ format: COMPACT_FORMAT, section: first.section, drawing: first.drawing, notes, strings })];
  lines.push(JSON.stringify({ points: points.map(point => [point.point, point.x, point.y, index.get(point.plan), index.get(point.ink ?? "")]), unobservable }));
  tools.forEach((tool, toolIndex) => {
    const rows = records.slice(toolIndex * points.length, (toolIndex + 1) * points.length);
    const row = rows.map((record, position) => {
      const point = points[position]!;
      if (record.tool !== tool || record.point !== point.point || record.section !== first.section || record.drawing !== first.drawing ||
        record.x !== point.x || record.y !== point.y) throw new Error(`pointer-grid: records are not a tools x points matrix at ${tool} ${record.point}`);
      if (record.plan !== point.plan || record.ink !== point.ink) throw new Error(`pointer-grid: PLAN/INK of ${record.point} differ between tools (${tool})`);
      const mask = record.disagree.reduce((sum, kind) => sum + KIND_BITS[kind], 0);
      const cells = [index.get(record.hover)!, record.press === undefined ? -1 : index.get(record.press)!, index.get(record.fresh)!, mask];
      return record.restore === "remount" ? [...cells, 1] : cells;
    });
    if (rows.length !== points.length) throw new Error(`pointer-grid: tool ${tool} has ${rows.length} records for ${points.length} points`);
    lines.push(JSON.stringify({ tool, r: row }));
  });
  return lines.join("\n") + "\n";
}

function decodeCompact(header: { section: string; drawing: string; strings: string[] }, lines: readonly string[]): PointRecord[] {
  const [pointsLine, ...toolLines] = lines;
  const points = (JSON.parse(pointsLine!) as { points: Array<[string, number, number, number, number]> }).points;
  const text = (position: number) => header.strings[position]!;
  return toolLines.flatMap(line => {
    const { tool, r } = JSON.parse(line) as { tool: string; r: number[][] };
    return r.map((cells, position) => {
      const [name, x, y, plan, ink] = points[position]!;
      const [hover, press, fresh, mask, remount] = cells as [number, number, number, number, number | undefined];
      const record: PointRecord = {
        section: header.section, drawing: header.drawing, tool, point: name, x, y, plan: text(plan), ink: text(ink),
        hover: text(hover), ...(press >= 0 ? { press: text(press) } : {}), fresh: text(fresh),
        disagree: KINDS.filter(kind => (mask & KIND_BITS[kind]) !== 0)
      };
      if (remount === 1) record.restore = "remount";
      return record;
    });
  });
}

const recordKey = (record: BaselineRecord) => `${record.section} | ${record.drawing} | ${record.tool} | ${record.point}`;

/** Every difference between a recording and its baseline, one line each, naming drawing, tool, point and both answers. */
export function diffRecords(expected: readonly BaselineRecord[], actual: readonly BaselineRecord[]): string[] {
  const differences: string[] = [];
  const expectedByKey = new Map(expected.map(record => [recordKey(record), record]));
  const actualByKey = new Map(actual.map(record => [recordKey(record), record]));
  if (expectedByKey.size !== expected.length) differences.push("baseline has duplicate record keys");
  if (actualByKey.size !== actual.length) differences.push("recording has duplicate record keys");
  for (const [key, want] of expectedByKey) {
    const got = actualByKey.get(key);
    if (!got) { differences.push(`${key}: missing from the recording (baseline ${JSON.stringify(want)})`); continue; }
    const fields = [...new Set([...Object.keys(want), ...Object.keys(got)])].sort();
    for (const field of fields) {
      const a = JSON.stringify((want as Record<string, unknown>)[field]), b = JSON.stringify((got as Record<string, unknown>)[field]);
      if (a === b) continue;
      if (field === "disagree") {
        const before = new Set(((want as PointRecord).disagree ?? []) as string[]), after = new Set(((got as PointRecord).disagree ?? []) as string[]);
        const gone = [...before].filter(kind => !after.has(kind)), added = [...after].filter(kind => !before.has(kind));
        differences.push(`${key}: disagreement ${gone.length ? `disappeared [${gone.join(", ")}]` : ""}${gone.length && added.length ? " and " : ""}${added.length ? `appeared [${added.join(", ")}]` : ""}`
          + ` (hover ${String((got as PointRecord).hover)}, press ${String((got as PointRecord).press)}, fresh ${String((got as PointRecord).fresh)}, plan ${String((got as PointRecord).plan)})`);
      } else {
        differences.push(`${key}: ${field} was ${a ?? "absent"}, now ${b ?? "absent"}`);
      }
    }
  }
  for (const key of actualByKey.keys()) if (!expectedByKey.has(key)) differences.push(`${key}: not in the baseline (recorded ${JSON.stringify(actualByKey.get(key))})`);
  const order = (records: readonly BaselineRecord[]) => records.map(recordKey).join("\n");
  if (differences.length === 0 && order(expected) !== order(actual)) differences.push("records are in a different order");
  return differences;
}

/** Parses a baseline file's text (plain or compact). */
export function parseBaselineText(text: string): { summary: unknown; records: BaselineRecord[]; notes: string[]; unobservable: UnobservablePoint[] } {
  const [summaryLine, ...lines] = text.trimEnd().split("\n");
  const second = lines[0] ? JSON.parse(lines[0]) as { format?: string; notes?: string[] } : undefined;
  if (second?.format === COMPACT_FORMAT) {
    return { summary: JSON.parse(summaryLine!), records: decodeCompact(second as never, lines.slice(1)), notes: second.notes ?? [],
      unobservable: (JSON.parse(lines[1]!) as { unobservable?: UnobservablePoint[] }).unobservable ?? [] };
  }
  return { summary: JSON.parse(summaryLine!), records: lines.map(line => JSON.parse(line) as BaselineRecord), notes: [], unobservable: [] };
}

export function readBaseline(name: string): ReturnType<typeof parseBaselineText> | undefined {
  const path = baselinePath(name);
  return existsSync(path) ? parseBaselineText(readFileSync(path, "utf8")) : undefined;
}

/** The disagreements of every baseline file added up: by section, kind, drawing and tool. */
export const TOTALS_PATH = join(BASELINE_DIR, "summary.json");

/** True where a text, arrow or charge mark is in front: the canvas lights nothing for those by design. */
export const objectInFront = (record: PointRecord) => record.plan.startsWith("object ");

/** Adds up the baseline files as they are on disk. Each updating test file rewrites the totals after its own baseline, so
 * the last one to finish writes the full count; `summary.test.ts` fails if two finished at once and left it short. */
export function serializeTotals(): string {
  const sections: Record<string, PointRecord[]> = {};
  const counts: Record<string, { files: number; unobservablePoints: number }> = {};
  for (const file of readdirSync(BASELINE_DIR).filter(name => name.endsWith(".jsonl")).sort()) {
    const { records, unobservable } = parseBaselineText(readFileSync(join(BASELINE_DIR, file), "utf8"));
    const section = records[0]!.section;
    (sections[section] ??= []).push(...records.filter(isPointRecord));
    const count = counts[section] ??= { files: 0, unobservablePoints: 0 };
    count.files += 1;
    // The two shards of a drawing list the same points.
    if (!/-[2-9]\d*of\d+\.jsonl$/.test(file)) count.unobservablePoints += unobservable.length;
  }
  const totals = Object.fromEntries(Object.entries(sections).filter(([, records]) => records.length).sort(([a], [b]) => a.localeCompare(b)).map(([section, records]) => {
    const { pointRecords, presses, remounts, disagreements: all, byDrawing, byTool } = summarize(records);
    const front = summarize(records.filter(objectInFront)).disagreements, clear = summarize(records.filter(record => !objectInFront(record))).disagreements;
    return [section, { ...counts[section], pointRecords, presses, remounts, disagreements: all,
      disagreementsWithAnObjectInFront: front, disagreementsElsewhere: clear, byDrawing, byTool }];
  }));
  return JSON.stringify(totals, null, 1) + "\n";
}

export const UPDATE_BASELINE = process.env.POINTER_GRID_UPDATE === "1";

/**
 * Compares a recording with its baseline file and returns the differences (empty when identical); with
 * POINTER_GRID_UPDATE=1 writes the file and returns none. A missing baseline is a difference.
 */
export function checkBaseline(name: string, records: readonly BaselineRecord[], options: { compact?: boolean; notes?: readonly string[]; unobservable?: readonly UnobservablePoint[] } = {}): string[] {
  const unobservable = options.unobservable ?? [];
  if (UPDATE_BASELINE) {
    mkdirSync(BASELINE_DIR, { recursive: true });
    writeFileSync(baselinePath(name), options.compact ? serializeCompact(records as PointRecord[], options.notes, unobservable) : serialize(records));
    writeFileSync(TOTALS_PATH, serializeTotals());
    return [];
  }
  const baseline = readBaseline(name);
  if (!baseline) return [`no baseline at ${baselinePath(name)}; generate it with POINTER_GRID_UPDATE=1`];
  const differences = diffRecords(baseline.records, records);
  if (options.compact && JSON.stringify(baseline.notes) !== JSON.stringify(options.notes ?? [])) {
    differences.push(`approximation notes differ: baseline ${JSON.stringify(baseline.notes)}, now ${JSON.stringify(options.notes ?? [])}`);
  }
  if (JSON.stringify(baseline.unobservable) !== JSON.stringify(unobservable)) {
    differences.push(`unobservable points differ: baseline ${JSON.stringify(baseline.unobservable)}, now ${JSON.stringify(unobservable)}`);
  }
  const summary = JSON.stringify(summarize(records, unobservable.length));
  if (JSON.stringify(baseline.summary) !== summary) differences.push(`summary line differs: baseline ${JSON.stringify(baseline.summary)}, now ${summary}`);
  return differences;
}

export function formatDifferences(name: string, differences: readonly string[], limit = 60): string {
  return `pointer-grid baseline ${name}: ${differences.length} difference(s)\n` +
    differences.slice(0, limit).join("\n") + (differences.length > limit ? `\n... and ${differences.length - limit} more` : "");
}
