import type { BondMeasurement } from "./measure";

export const UPDATE_ENV = "CHEMDRAFT_UPDATE_BOND_VISIBILITY";
export const UPDATE_COMMAND = `${UPDATE_ENV}=1 pnpm vitest run tools/bond-visibility/bondVisibility.test.ts --maxWorkers=4`;

interface BaselineHeader {
  readonly kind: "header";
  readonly version: 1;
  readonly units: "pt";
  readonly rule: string;
  readonly coverage: string;
  readonly drawings: number;
  readonly bonds: number;
  readonly breaks: number;
}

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
  readonly status: "break" | "near";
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

export type BaselineLine = BaselineHeader | BaselineBond | BaselineSummary;

const pt = (value: number) => Number(value.toFixed(1));
const bondKey = (line: Pick<BaselineBond, "case" | "bond">) => `${line.case} / ${line.bond}`;

export function formatBaseline(measurements: readonly BondMeasurement[], drawings: number): string {
  const header: BaselineHeader = {
    kind: "header", version: 1, units: "pt",
    rule: "visible >= min(full, max(3, full/5)); detail every break and visible <= required+1",
    coverage: "final plan primary ink minus glyph-ink boxes and separate sign/dot geometry; hash/wedge use axial span",
    drawings, bonds: measurements.length, breaks: measurements.filter((item) => item.status === "break").length
  };
  const detailed = measurements.filter((item) => item.status !== "rest");
  const bonds: BaselineBond[] = detailed.map((item) => ({
    kind: "bond", case: item.caseId, label: item.label, bond: item.bondId,
    drawn: pt(item.drawnPt), visible: pt(item.visiblePt), share: Number(item.share.toFixed(3)),
    full: pt(item.fullPt), required: pt(item.requiredPt), status: item.status
  }));
  const rest = measurements.filter((item) => item.status === "rest");
  const labels = [...new Set(rest.map((item) => item.label))].sort();
  const summaries: BaselineSummary[] = labels.map((label) => {
    const items = rest.filter((item) => item.label === label);
    const sorted = [...items].sort((left, right) => left.visiblePt - right.visiblePt || left.caseId.localeCompare(right.caseId)
      || left.bondId.localeCompare(right.bondId));
    const minimum = sorted[0]!;
    const middle = Math.floor(sorted.length / 2);
    const medianItems = sorted.length % 2 ? [sorted[middle]!] : [sorted[middle - 1]!, sorted[middle]!];
    return {
      kind: "summary", label, bonds: items.length, min: pt(minimum.visiblePt), minCase: `${minimum.caseId} / ${minimum.bondId}`,
      median: pt(medianItems.reduce((sum, item) => sum + item.visiblePt, 0) / medianItems.length),
      medianCase: medianItems.map((item) => `${item.caseId} / ${item.bondId}`).join(" + ")
    };
  });
  return `${[header, ...bonds, ...summaries].map((line) => JSON.stringify(line)).join("\n")}\n`;
}

function numberChange(name: string, before: number, after: number, digits = 1): string {
  return before === after ? "" : `${name} ${before.toFixed(digits)} -> ${after.toFixed(digits)} (${after - before >= 0 ? "+" : ""}${(after - before).toFixed(digits)})`;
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
  const beforeBonds = new Map(before.filter((line): line is BaselineBond => line.kind === "bond").map((line) => [bondKey(line), line]));
  const afterBonds = new Map(after.filter((line): line is BaselineBond => line.kind === "bond").map((line) => [bondKey(line), line]));
  for (const key of [...new Set([...beforeBonds.keys(), ...afterBonds.keys()])].sort()) {
    const old = beforeBonds.get(key);
    const current = afterBonds.get(key);
    if (!old) {
      changes.push(`${key}: newly breaking/near; drawn ${current!.drawn.toFixed(1)} pt, visible ${current!.visible.toFixed(1)} pt, required ${current!.required.toFixed(1)} pt`);
      continue;
    }
    if (!current) {
      changes.push(`${key}: left breaking/near baseline; was drawn ${old.drawn.toFixed(1)} pt, visible ${old.visible.toFixed(1)} pt, required ${old.required.toFixed(1)} pt`);
      continue;
    }
    const fields = [
      numberChange("drawn", old.drawn, current.drawn),
      numberChange("visible", old.visible, current.visible),
      numberChange("share", old.share, current.share, 3),
      numberChange("full", old.full, current.full),
      numberChange("required", old.required, current.required),
      old.status === current.status ? "" : `status ${old.status} -> ${current.status}`,
      old.label === current.label ? "" : `label ${old.label} -> ${current.label}`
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
  return changes;
}
