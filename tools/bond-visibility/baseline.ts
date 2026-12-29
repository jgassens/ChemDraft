import type { BondMeasurement } from "./measure";

export const UPDATE_ENV = "CHEMDRAFT_UPDATE_BOND_VISIBILITY";
export const UPDATE_COMMAND = `${UPDATE_ENV}=1 pnpm vitest run tools/bond-visibility/bondVisibility.test.ts --maxWorkers=4`;

type Status = BondMeasurement["status"];
type DetailedStatus = Exclude<Status, "rest">;

interface BaselineHeader {
  readonly kind: "header";
  readonly version: 2;
  readonly units: "pt";
  readonly rule: string;
  readonly coverage: string;
  readonly rounding: string;
  readonly drawings: number;
  readonly bonds: number;
  readonly breaks: number;
  readonly near: number;
}

/** A bond that breaks the rule or comes within 1 pt of it, in full. */
interface BaselineBond {
  readonly kind: "bond";
  readonly case: string;
  readonly label: string;
  readonly bond: string;
  readonly drawn: number;
  readonly visible: number;
  readonly share: number;
  readonly full: number;
  readonly required: number;
  readonly status: DetailedStatus;
}

/** Every other bond of one drawing, by bond id: [drawn, visible] in pt to 0.1 pt. */
interface BaselineRest {
  readonly kind: "rest";
  readonly case: string;
  readonly bonds: Readonly<Record<string, readonly [number, number]>>;
}

interface BaselineSummary {
  readonly kind: "summary";
  readonly label: string;
  readonly bonds: number;
  readonly min: number;
  readonly minCase: string;
  readonly median: number;
  readonly medianCase: string;
}

export type BaselineLine = BaselineHeader | BaselineBond | BaselineRest | BaselineSummary;

/*
 * Every measured bond's drawn and visible length is kept to 0.1 pt: a detailed bond on its own line, every other
 * bond on its drawing's `rest` line. Any change of 0.1 pt or more to either length crosses a rounding boundary
 * (they lie 0.1 pt apart), so the file differs and `compareBaseline` names the drawing and bond. The test proves it
 * by moving each bond by 0.2 pt in turn.
 */
const pt = (value: number) => Number(value.toFixed(1));
const bondKey = (caseId: string, bondId: string) => `${caseId} / ${bondId}`;
const isDetailed = (item: BondMeasurement): item is BondMeasurement & { status: DetailedStatus } => item.status !== "rest";

export function formatBaseline(measurements: readonly BondMeasurement[], drawings: number): string {
  const header: BaselineHeader = {
    kind: "header", version: 2, units: "pt",
    rule: "visible >= min(full, max(3, full/5)); detail every break and visible <= required+1",
    coverage: "final plan primary ink minus glyph-ink boxes (bracket ink as the app clips bonds) and separate sign/dot geometry; hash/wedge use axial span; dative bonds include the arrowhead (shaft pieces once, then to the arrow tip)",
    rounding: "0.1 pt; rest lines hold [drawn, visible] for every other bond of the drawing",
    drawings, bonds: measurements.length,
    breaks: measurements.filter((item) => item.status === "break").length,
    near: measurements.filter((item) => item.status === "near").length
  };
  const bonds: BaselineBond[] = measurements.filter(isDetailed).map((item) => ({
    kind: "bond", case: item.caseId, label: item.label, bond: item.bondId,
    drawn: pt(item.drawnPt), visible: pt(item.visiblePt), share: Number(item.share.toFixed(3)),
    full: pt(item.fullPt), required: pt(item.requiredPt), status: item.status
  }));
  const rest = measurements.filter((item) => item.status === "rest");
  const restByCase = new Map<string, Record<string, readonly [number, number]>>();
  for (const item of rest) {
    const own = restByCase.get(item.caseId) ?? {};
    own[item.bondId] = [pt(item.drawnPt), pt(item.visiblePt)];
    restByCase.set(item.caseId, own);
  }
  const restLines: BaselineRest[] = [...restByCase].map(([caseId, own]) => ({ kind: "rest", case: caseId, bonds: own }));
  const labels = [...new Set(rest.map((item) => item.label))].sort();
  const summaries: BaselineSummary[] = labels.map((label) => {
    const items = rest.filter((item) => item.label === label);
    const sorted = [...items].sort((left, right) => left.visiblePt - right.visiblePt || left.caseId.localeCompare(right.caseId)
      || left.bondId.localeCompare(right.bondId));
    const minimum = sorted[0]!;
    const middle = Math.floor(sorted.length / 2);
    const medianItems = sorted.length % 2 ? [sorted[middle]!] : [sorted[middle - 1]!, sorted[middle]!];
    return {
      kind: "summary", label, bonds: items.length, min: pt(minimum.visiblePt), minCase: bondKey(minimum.caseId, minimum.bondId),
      median: pt(medianItems.reduce((sum, item) => sum + item.visiblePt, 0) / medianItems.length),
      medianCase: medianItems.map((item) => bondKey(item.caseId, item.bondId)).join(" + ")
    };
  });
  return `${[header, ...bonds, ...restLines, ...summaries].map((line) => JSON.stringify(line)).join("\n")}\n`;
}

function numberChange(name: string, before: number | undefined, after: number | undefined, digits = 1): string {
  if (before === after) return "";
  if (before === undefined || after === undefined) return `${name} ${before?.toFixed(digits) ?? "-"} -> ${after?.toFixed(digits) ?? "-"}`;
  return `${name} ${before.toFixed(digits)} -> ${after.toFixed(digits)} (${after - before >= 0 ? "+" : ""}${(after - before).toFixed(digits)})`;
}

/** One bond as the file records it, whichever line holds it. */
interface RecordedBond {
  readonly status: Status;
  readonly drawn: number;
  readonly visible: number;
  readonly share?: number;
  readonly full?: number;
  readonly required?: number;
  readonly label?: string;
}

function recordedBonds(lines: readonly BaselineLine[]): Map<string, RecordedBond> {
  const bonds = new Map<string, RecordedBond>();
  for (const line of lines) {
    if (line.kind === "bond") {
      bonds.set(bondKey(line.case, line.bond), line);
    } else if (line.kind === "rest") {
      for (const [bondId, [drawn, visible]] of Object.entries(line.bonds)) {
        bonds.set(bondKey(line.case, bondId), { status: "rest", drawn, visible });
      }
    }
  }
  return bonds;
}

export function compareBaseline(beforeText: string, afterText: string): string[] {
  const parse = (text: string) => text.trim().split("\n").map((line) => JSON.parse(line) as BaselineLine);
  const before = parse(beforeText);
  const after = parse(afterText);
  const changes: string[] = [];
  const beforeHeader = before.find((line): line is BaselineHeader => line.kind === "header");
  const afterHeader = after.find((line): line is BaselineHeader => line.kind === "header");
  if (JSON.stringify(beforeHeader) !== JSON.stringify(afterHeader)) {
    changes.push(`header: ${JSON.stringify(beforeHeader)} -> ${JSON.stringify(afterHeader)}`);
  }
  const beforeBonds = recordedBonds(before);
  const afterBonds = recordedBonds(after);
  for (const key of [...new Set([...beforeBonds.keys(), ...afterBonds.keys()])].sort()) {
    const old = beforeBonds.get(key);
    const current = afterBonds.get(key);
    if (!old || !current) {
      const present = (old ?? current)!;
      changes.push(`${key}: ${old ? "no longer measured" : "newly measured"}; ${present.status}, drawn ${present.drawn.toFixed(1)} pt, visible ${present.visible.toFixed(1)} pt`);
      continue;
    }
    const fields = [
      old.status === current.status ? "" : `status ${old.status} -> ${current.status}`,
      numberChange("drawn", old.drawn, current.drawn),
      numberChange("visible", old.visible, current.visible),
      numberChange("share", old.share, current.share, 3),
      numberChange("full", old.full, current.full),
      numberChange("required", old.required, current.required),
      old.label === current.label ? "" : `label ${old.label ?? "-"} -> ${current.label ?? "-"}`
    ].filter(Boolean);
    if (fields.length) changes.push(`${key}: ${fields.join("; ")}`);
  }
  const beforeSummaries = new Map(before.filter((line): line is BaselineSummary => line.kind === "summary").map((line) => [line.label, line]));
  const afterSummaries = new Map(after.filter((line): line is BaselineSummary => line.kind === "summary").map((line) => [line.label, line]));
  for (const label of [...new Set([...beforeSummaries.keys(), ...afterSummaries.keys()])].sort()) {
    const old = beforeSummaries.get(label);
    const current = afterSummaries.get(label);
    if (!old || !current) {
      changes.push(`summary ${label}: ${old ? "removed" : "added"}`);
      continue;
    }
    const fields = [
      numberChange("bonds", old.bonds, current.bonds, 0),
      numberChange("min", old.min, current.min),
      old.minCase === current.minCase ? "" : `min case ${old.minCase} -> ${current.minCase}`,
      numberChange("median", old.median, current.median),
      old.medianCase === current.medianCase ? "" : `median case ${old.medianCase} -> ${current.medianCase}`
    ].filter(Boolean);
    if (fields.length) changes.push(`summary ${label}: ${fields.join("; ")}`);
  }
  // Anything else that differs (line order, a key the comparison does not read) still fails, unnamed.
  if (changes.length === 0 && beforeText !== afterText) changes.push("baseline text differs outside the compared fields");
  return changes;
}
