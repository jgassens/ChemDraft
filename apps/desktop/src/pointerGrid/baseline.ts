/**
 * Records, summaries and the checked-in baseline.
 *
 * Every point record names its answers by plan part and says what the press did (`outcome`), where two answers about
 * the target disagree (`disagree`) and whether a lit target was not acted on (`litButRefused`); outcomes.ts holds those
 * rules, and `surface` names the event surface the pointer reaches the point through (planParts.ts). Outcomes and event
 * routing are counted apart from the disagreements and are never added to them; lit-but-refused is a kind of its own,
 * with its own totals per drawing and tool, beside them; so is `unresolved`, the presses that cannot say which of several
 * bonds a ring used while the lit bond is one of them.
 *
 * A baseline file is JSON Lines: the first line a summary of the file, then the records in recording order. After-change
 * and selection files hold one plain record per line. Grid and ring files are compact (thousands of records each): a
 * string table, then the points with what does not depend on the tool (catcher, event surface, visible part, front
 * object, joint, the rings around the point), then
 * one line per tool holding, for each point in order, null where the tool did not take the point, else the indices of its
 * HOVER, FRESH and PRESS (-1: not pressed) answers, the outcome (-1: not pressed), the disagreement bits (hover-press 1,
 * hover-fresh 2, press-fresh 4, hover-visible 8, lit-but-refused 16) and, when the app gave a reason for not acting or
 * the window had to be remounted or could not be restored, the index of that reason (-1: none), how often it was
 * remounted and a 1, then, where what the press added could not be named by the plan model, the index of the reason for that. Points where the plan cannot say what a browser hits are listed beside the points with the reason, and
 * have no records. The comparison is exact and names drawing, tool, point and both answers for every difference, a
 * disagreement that disappears included. `POINTER_GRID_UPDATE=1` rewrites a file instead (atomically); no other path
 * writes one. No totals are checked in: `summary.test.ts` adds the files up when every one of them is in place.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DISAGREEMENT_KINDS, OUTCOMES, disagreements, litButRefused, routing, unresolvedLit, type Answers, type DisagreementKind, type Outcome } from "./outcomes";

export interface PointRecord extends Answers {
  section: string;
  drawing: string;
  tool: string;
  point: string;
  x: number;
  y: number;
  /** What the press did; present exactly when `press` is. */
  outcome?: Outcome;
  /** The event surface the browser delivers the pointer to here (a `PlanAnswer.surface`). */
  surface: string;
  disagree: DisagreementKind[];
  /** Set when HOVER names a target and the press did not act on it (outcomes.ts). */
  litButRefused?: true;
  /** For a press that made something new or nothing: the reason the app's own status line gave (harness.ts `refusalReason`). */
  refusal?: string;
  /** After-change records: what the canvas lit at the point before the edit (the pointer then stayed still). */
  hoverBefore?: string;
  /** How often the window had to be remounted to measure or restore this record. */
  remounts?: number;
  /** Set when a press could not be undone by Escape and Undo (the window was then remounted or left as noted). */
  restoreFailed?: true;
  /** Set when what the press added could not be named by the plan model, so `elementFromPoint` answered the picture without it
   * for the rest of that press: the reason, recorded so the point is not read as fully observed. */
  pictureUnmodelled?: string;
}

/** Fills in what a record's answers say: its target disagreements and whether a lit target was refused. */
export function judge(record: PointRecord): PointRecord {
  record.disagree = disagreements(record);
  if (litButRefused(record)) record.litButRefused = true;
  return record;
}

/** What a grid point is, whatever tool is in hand. */
export interface GridPointInfo { point: string; x: number; y: number; catcher: string; surface: string; visible: string; front: string; incident: string; inside: string }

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

/** Code unit order: the same on every host, whatever its locale. */
export const compareKeys = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;

export function sortKeys<T>(object: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(object).sort(([a], [b]) => compareKeys(a, b)));
}

export function summarize(records: readonly BaselineRecord[], unobservable = 0) {
  const disagreements: Record<string, number> = {}, outcomes: Record<string, number> = {}, routes: Record<string, number> = {};
  const byDrawing: Record<string, Record<string, number>> = {};
  const byTool: Record<string, Record<string, number>> = {};
  const refusedByOutcome: Record<string, number> = {}, refusedByDrawing: Record<string, number> = {}, refusedByTool: Record<string, number> = {};
  const unresolvedByDrawing: Record<string, number> = {}, unresolvedByTool: Record<string, number> = {};
  let refused = 0, withReason = 0, unresolved = 0;
  let pointRecords = 0, presses = 0, remounts = 0, restoreFailures = 0;
  const count = (into: Record<string, number>, key: string) => { into[key] = (into[key] ?? 0) + 1; };
  for (const record of records) {
    if (!isPointRecord(record)) continue;
    pointRecords += 1;
    if (record.press !== undefined) presses += 1;
    if (record.outcome !== undefined) count(outcomes, record.outcome);
    remounts += record.remounts ?? 0;
    if (record.restoreFailed) restoreFailures += 1;
    for (const kind of routing(record)) count(routes, kind);
    if (record.litButRefused) {
      refused += 1;
      count(refusedByOutcome, record.outcome ?? "?");
      if (record.refusal) withReason += 1;
      count(refusedByDrawing, record.drawing);
      count(refusedByTool, record.tool);
    }
    if (unresolvedLit(record)) {
      unresolved += 1;
      count(unresolvedByDrawing, record.drawing);
      count(unresolvedByTool, record.tool);
    }
    for (const kind of record.disagree) {
      count(disagreements, kind);
      count(byDrawing[record.drawing] ??= {}, kind);
      count(byTool[record.tool] ??= {}, kind);
    }
  }
  const nested = (object: Record<string, Record<string, number>>) =>
    sortKeys(Object.fromEntries(Object.entries(object).map(([key, value]) => [key, sortKeys(value)])));
  return {
    summary: true as const,
    records: records.length,
    pointRecords,
    presses,
    remounts,
    restoreFailures,
    unobservablePoints: unobservable,
    disagreements: sortKeys(disagreements),
    litButRefused: refused,
    litButRefusedByOutcome: sortKeys(refusedByOutcome),
    litButRefusedWithAppReason: withReason,
    outcomes: sortKeys(outcomes),
    routing: sortKeys(routes),
    byDrawing: nested(byDrawing),
    byTool: nested(byTool),
    litButRefusedByDrawing: sortKeys(refusedByDrawing),
    litButRefusedByTool: sortKeys(refusedByTool),
    unresolved,
    unresolvedByDrawing: sortKeys(unresolvedByDrawing),
    unresolvedByTool: sortKeys(unresolvedByTool)
  };
}

export const BASELINE_DIR = join(dirname(fileURLToPath(import.meta.url)), "baseline");

/** The small baseline of the fast case, which runs with the ordinary tests (see fastCase.ts). */
export const FAST_BASELINE_DIR = join(dirname(fileURLToPath(import.meta.url)), "baseline-fast");

export function baselinePath(name: string, dir = BASELINE_DIR): string {
  return join(dir, `${name}.jsonl`);
}

export function serialize(records: readonly BaselineRecord[]): string {
  return [JSON.stringify(summarize(records)), ...records.map(record => JSON.stringify(record))].join("\n") + "\n";
}

const COMPACT_FORMAT = "pointer-grid-compact-4";
const bit = (kind: DisagreementKind) => 1 << DISAGREEMENT_KINDS.indexOf(kind);
/** The bit after the disagreement kinds: lit but refused. */
const REFUSED_BIT = 1 << DISAGREEMENT_KINDS.length;
const POINT_FIELDS = ["point", "x", "y", "catcher", "surface", "visible", "front", "incident", "inside"] as const;

export interface CompactExtras {
  /** Every point of the file, in recording order. */
  points: readonly GridPointInfo[];
  notes?: readonly string[];
  unobservable?: readonly UnobservablePoint[];
}

/** The compact grid form (see the header). Throws when a tool's records are not the file's points in their order, or
 * when a record says something about its point that the point does not: both would be harness faults. */
export function serializeCompact(records: readonly PointRecord[], extras: CompactExtras): string {
  const first = records[0];
  if (!first) throw new Error("pointer-grid: nothing recorded");
  const { points, notes = [], unobservable = [] } = extras;
  const strings = [...new Set([
    ...points.flatMap(point => [point.catcher, point.surface, point.visible, point.front, point.incident, point.inside]),
    ...records.flatMap(record => [record.hover, record.fresh, record.press ?? "", record.refusal ?? "", record.pictureUnmodelled ?? ""])
  ])].sort();
  const index = new Map(strings.map((value, position) => [value, position]));
  const positionOf = new Map(points.map((point, position) => [point.point, position]));
  if (positionOf.size !== points.length) throw new Error("pointer-grid: two points have one name");
  const tools = new Map<string, unknown[]>();
  let tool = "", reached = -1;
  for (const record of records) {
    if (record.tool !== tool) {
      if (tools.has(record.tool)) throw new Error(`pointer-grid: the records of ${record.tool} are not together`);
      tool = record.tool;
      reached = -1;
      tools.set(tool, points.map(() => null));
    }
    const position = positionOf.get(record.point);
    if (position === undefined || position <= reached) throw new Error(`pointer-grid: ${tool} ${record.point} is not the next point of the file`);
    reached = position;
    const point = points[position]!;
    const differing = POINT_FIELDS.find(field => point[field] !== record[field]);
    if (differing || record.section !== first.section || record.drawing !== first.drawing) {
      throw new Error(`pointer-grid: ${tool} ${record.point} says another ${differing ?? "section or drawing"} than its point`);
    }
    const mask = record.disagree.reduce((sum, kind) => sum + bit(kind), 0) + (record.litButRefused ? REFUSED_BIT : 0);
    const cells = [index.get(record.hover)!, index.get(record.fresh)!,
      record.press === undefined ? -1 : index.get(record.press)!, record.outcome === undefined ? -1 : OUTCOMES.indexOf(record.outcome), mask];
    const extra = [record.refusal === undefined ? -1 : index.get(record.refusal)!, record.remounts ?? 0, record.restoreFailed ? 1 : 0];
    tools.get(tool)![position] = record.pictureUnmodelled !== undefined ? [...cells, ...extra, index.get(record.pictureUnmodelled)!]
      : record.refusal || record.remounts || record.restoreFailed ? [...cells, ...extra] : cells;
  }
  const lines = [
    JSON.stringify(summarize(records, unobservable.length)),
    JSON.stringify({ format: COMPACT_FORMAT, section: first.section, drawing: first.drawing, notes, strings }),
    JSON.stringify({ points: points.map(point => [point.point, point.x, point.y,
      index.get(point.catcher), index.get(point.surface), index.get(point.visible), index.get(point.front), index.get(point.incident), index.get(point.inside)]), unobservable }),
    ...[...tools].map(([name, row]) => JSON.stringify({ tool: name, r: row }))
  ];
  return lines.join("\n") + "\n";
}

function decodeCompact(header: { section: string; drawing: string; strings: string[] }, lines: readonly string[]): PointRecord[] {
  const [pointsLine, ...toolLines] = lines;
  const points = (JSON.parse(pointsLine!) as { points: Array<[string, number, number, number, number, number, number, number, number]> }).points;
  const text = (position: number) => header.strings[position]!;
  return toolLines.flatMap(line => {
    const { tool, r } = JSON.parse(line) as { tool: string; r: Array<number[] | null> };
    return r.flatMap((cells, position) => {
      if (!cells) return [];
      const [name, x, y, catcher, surface, visible, front, incident, inside] = points[position]!;
      const [hover, fresh, press, outcome, mask, refusal, remounts, failed, unmodelled] = cells;
      const record: PointRecord = {
        section: header.section, drawing: header.drawing, tool, point: name, x, y,
        catcher: text(catcher), surface: text(surface), visible: text(visible), front: text(front), incident: text(incident), inside: text(inside),
        hover: text(hover!), fresh: text(fresh!), ...(press! >= 0 ? { press: text(press!), outcome: OUTCOMES[outcome!]! } : {}),
        disagree: DISAGREEMENT_KINDS.filter(kind => (mask! & bit(kind)) !== 0),
        ...((mask! & REFUSED_BIT) !== 0 ? { litButRefused: true as const } : {})
      };
      if (refusal !== undefined && refusal >= 0) record.refusal = text(refusal);
      if (remounts) record.remounts = remounts;
      if (failed === 1) record.restoreFailed = true;
      if (unmodelled !== undefined) record.pictureUnmodelled = text(unmodelled);
      return [record];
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
          + ` (hover ${String((got as PointRecord).hover)}, press ${String((got as PointRecord).press)}, fresh ${String((got as PointRecord).fresh)}, visible ${String((got as PointRecord).visible)}, catcher ${String((got as PointRecord).catcher)})`);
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

export function readBaseline(name: string, dir = BASELINE_DIR): ReturnType<typeof parseBaselineText> | undefined {
  const path = baselinePath(name, dir);
  return existsSync(path) ? parseBaselineText(readFileSync(path, "utf8")) : undefined;
}

export const UPDATE_BASELINE = process.env.POINTER_GRID_UPDATE === "1";

/** Writes a whole file or nothing: a reader never sees half of it. */
function writeAtomically(path: string, text: string) {
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
}

/**
 * Compares a recording with its baseline file and returns the differences (empty when identical); with
 * POINTER_GRID_UPDATE=1 writes the file and returns none. A missing baseline is a difference. `compact` is given for a
 * grid or ring file.
 */
export function checkBaseline(name: string, records: readonly BaselineRecord[], compact?: CompactExtras, dir = BASELINE_DIR): string[] {
  const unobservable = compact?.unobservable ?? [];
  if (UPDATE_BASELINE) {
    mkdirSync(dir, { recursive: true });
    writeAtomically(baselinePath(name, dir), compact ? serializeCompact(records as PointRecord[], compact) : serialize(records));
    return [];
  }
  const baseline = readBaseline(name, dir);
  if (!baseline) return [`no baseline at ${baselinePath(name, dir)}; generate it with POINTER_GRID_UPDATE=1`];
  const differences = diffRecords(baseline.records, records);
  if (compact && JSON.stringify(baseline.notes) !== JSON.stringify(compact.notes ?? [])) {
    differences.push(`approximation notes differ: baseline ${JSON.stringify(baseline.notes)}, now ${JSON.stringify(compact.notes ?? [])}`);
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
