import { createEmptyDocument, type DocumentPage } from "@chemdraft/chem-core";
import {
  atomLabelRunClipShapes,
  planMoleculeAtomLabels,
  planPageSvgRender,
  type LayoutBounds,
  type LayoutPoint,
  type PageSvgElementFragment,
  type PageSvgFragment
} from "@chemdraft/layout-engine";
import type { DrawingCase } from "./cases";

export const POINTS_PER_UNIT = 72 / 96;
const EPSILON = 1e-8;

type Interval = [number, number];
interface Line { a: LayoutPoint; b: LayoutPoint }
interface Circle { centre: LayoutPoint; radius: number }
interface Capsule extends Line { radius: number }

export interface BondMeasurement {
  readonly caseId: string;
  readonly label: string;
  readonly bondId: string;
  readonly drawnPt: number;
  readonly visiblePt: number;
  readonly fullPt: number;
  readonly share: number;
  readonly requiredPt: number;
  readonly status: "break" | "near" | "rest";
}

function elements(fragment: PageSvgFragment): PageSvgElementFragment[] {
  return fragment.kind === "text" ? [] : [fragment, ...fragment.children.flatMap(elements)];
}

function length(line: Line): number {
  return Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y);
}

function lineBoxInterval(line: Line, box: LayoutBounds): Interval | undefined {
  const total = length(line);
  if (total <= EPSILON) return undefined;
  const dx = (line.b.x - line.a.x) / total;
  const dy = (line.b.y - line.a.y) / total;
  let low = 0;
  let high = total;
  for (const [origin, delta, min, max] of [
    [line.a.x, dx, box.x, box.x + box.width],
    [line.a.y, dy, box.y, box.y + box.height]
  ] as const) {
    if (Math.abs(delta) < EPSILON) {
      if (origin < min || origin > max) return undefined;
      continue;
    }
    const first = (min - origin) / delta;
    const second = (max - origin) / delta;
    low = Math.max(low, Math.min(first, second));
    high = Math.min(high, Math.max(first, second));
    if (high < low) return undefined;
  }
  return [low, high];
}

function lineCircleInterval(line: Line, circle: Circle): Interval | undefined {
  const total = length(line);
  if (total <= EPSILON) return undefined;
  const ux = (line.b.x - line.a.x) / total;
  const uy = (line.b.y - line.a.y) / total;
  const dx = circle.centre.x - line.a.x;
  const dy = circle.centre.y - line.a.y;
  const along = dx * ux + dy * uy;
  const across = dx * uy - dy * ux;
  if (Math.abs(across) > circle.radius) return undefined;
  const half = Math.sqrt(Math.max(0, circle.radius ** 2 - across ** 2));
  const low = Math.max(0, along - half);
  const high = Math.min(total, along + half);
  return high >= low ? [low, high] : undefined;
}

function lineCapsuleIntervals(line: Line, capsule: Capsule): Interval[] {
  const total = length(line);
  const capsuleLength = length(capsule);
  if (total <= EPSILON || capsuleLength <= EPSILON) return [];
  const ux = (capsule.b.x - capsule.a.x) / capsuleLength;
  const uy = (capsule.b.y - capsule.a.y) / capsuleLength;
  const vx = (line.b.x - line.a.x) / total;
  const vy = (line.b.y - line.a.y) / total;
  const origin = { x: line.a.x - capsule.a.x, y: line.a.y - capsule.a.y };
  const along = origin.x * ux + origin.y * uy;
  const across = -origin.x * uy + origin.y * ux;
  const alongStep = vx * ux + vy * uy;
  const acrossStep = -vx * uy + vy * ux;
  let low = 0;
  let high = total;
  for (const [start, step, min, max] of [
    [along, alongStep, 0, capsuleLength],
    [across, acrossStep, -capsule.radius, capsule.radius]
  ] as const) {
    if (Math.abs(step) < EPSILON) {
      if (start < min || start > max) return [
        lineCircleInterval(line, { centre: capsule.a, radius: capsule.radius }),
        lineCircleInterval(line, { centre: capsule.b, radius: capsule.radius })
      ].filter((item): item is Interval => item !== undefined);
      continue;
    }
    const first = (min - start) / step;
    const second = (max - start) / step;
    low = Math.max(low, Math.min(first, second));
    high = Math.min(high, Math.max(first, second));
  }
  return [
    ...(high >= low ? [[low, high] as Interval] : []),
    lineCircleInterval(line, { centre: capsule.a, radius: capsule.radius }),
    lineCircleInterval(line, { centre: capsule.b, radius: capsule.radius })
  ].filter((item): item is Interval => item !== undefined);
}

function visibleLength(line: Line, boxes: readonly LayoutBounds[], circles: readonly Circle[], capsules: readonly Capsule[]): number {
  const total = length(line);
  const intervals = [
    ...boxes.map((box) => lineBoxInterval(line, box)),
    ...circles.map((circle) => lineCircleInterval(line, circle)),
    ...capsules.flatMap((capsule) => lineCapsuleIntervals(line, capsule))
  ].filter((item): item is Interval => item !== undefined)
    .map(([low, high]): Interval => [Math.max(0, low), Math.min(total, high)])
    .filter(([low, high]) => high > low)
    .sort((left, right) => left[0] - right[0]);
  let covered = 0;
  let end = 0;
  for (const [low, high] of intervals) {
    const start = Math.max(end, low);
    if (high > start) covered += high - start;
    end = Math.max(end, high);
  }
  return Math.max(0, total - covered);
}

function polygonPoints(value: string): LayoutPoint[] {
  const numbers = value.trim().split(/[\s,]+/).map(Number);
  if (numbers.length < 4 || numbers.length % 2 || numbers.some((item) => !Number.isFinite(item))) {
    throw new Error(`Unreadable bond polygon in final page plan: ${value}`);
  }
  return Array.from({ length: numbers.length / 2 }, (_unused, index) => ({ x: numbers[index * 2]!, y: numbers[index * 2 + 1]! }));
}

function assertFinalLabelsMatch(drawingCase: DrawingCase, planElements: readonly PageSvgElementFragment[]): void {
  const labelPlans = planMoleculeAtomLabels(drawingCase.molecule);
  for (const label of labelPlans) {
    const group = planElements.find((fragment) => fragment.key === `label-${drawingCase.molecule.id}-${label.atom.id}`);
    if (!group) throw new Error(`${drawingCase.id}: final page plan lost label ${label.atom.id}`);
    const translate = /^translate\((-?[\d.]+) (-?[\d.]+)\)(?: scale\(1\))?$/.exec(String(group.attrs.transform));
    if (!translate || Math.abs(Number(translate[1]) - label.anchor.x) > 0.0011 || Math.abs(Number(translate[2]) - label.anchor.y) > 0.0011) {
      throw new Error(`${drawingCase.id}: final label anchor differs from its AtomLabelPlan`);
    }
    const runs = group.children.filter((fragment): fragment is PageSvgElementFragment =>
      fragment.kind === "element" && fragment.attrs.class === "native-atom-label-run");
    if (runs.length !== label.layout.runs.length) throw new Error(`${drawingCase.id}: final label run count differs`);
    runs.forEach((run, index) => {
      const planned = label.layout.runs[index]!;
      const text = run.children[0];
      if (text?.kind !== "text" || text.text !== planned.text || Number(run.attrs.x) !== planned.x || Number(run.attrs.y) !== planned.y
        || run.attrs["text-anchor"] !== planned.textAnchor) {
        throw new Error(`${drawingCase.id}: final label run ${index} differs from its AtomLabelPlan`);
      }
    });
  }
}

interface Ink {
  readonly bondLines: ReadonlyMap<string, Line[]>;
  readonly bondPolygons: ReadonlyMap<string, LayoutPoint[][]>;
  readonly boxes: readonly LayoutBounds[];
  readonly circles: readonly Circle[];
  readonly capsules: readonly Capsule[];
}

function collectInk(drawingCase: DrawingCase, page: DocumentPage): { fragments: PageSvgElementFragment[]; ink: Ink } {
  const roots = planPageSvgRender({ ...page, objects: [...drawingCase.objects] }).fragments;
  const fragments = roots.flatMap(elements);
  assertFinalLabelsMatch(drawingCase, fragments);
  const boxes: LayoutBounds[] = [];
  for (const label of planMoleculeAtomLabels(drawingCase.molecule)) {
    // The plan's glyph-ink boxes (or its run box where glyph metrics are unavailable), translated to the page.
    const shapes = atomLabelRunClipShapes(label.layout.runs, label.drawingStyle) ?? [{ box: label.layout.bounds, round: false }];
    boxes.push(...shapes.map((shape) => ({
      ...shape.box, x: shape.box.x + label.anchor.x, y: shape.box.y + label.anchor.y
    })));
  }
  const bondLines = new Map<string, Line[]>();
  const bondPolygons = new Map<string, LayoutPoint[][]>();
  const circles: Circle[] = [];
  const capsules: Capsule[] = [];
  const visit = (fragment: PageSvgElementFragment, bondId?: string, segment?: string) => {
    const ownBond = fragment.attrs["data-bond-id"] === undefined ? bondId : String(fragment.attrs["data-bond-id"]);
    const ownSegment = fragment.attrs["data-bond-segment"] === undefined ? segment : String(fragment.attrs["data-bond-segment"]);
    const classes = String(fragment.attrs.class ?? "").split(/\s+/);
    const bondInk = ownBond !== undefined && ownSegment === "primary"
      && (classes.includes("native-bond-line") || classes.includes("native-bond-hash"));
    if (bondInk && fragment.tag === "line") {
      const own = bondLines.get(ownBond!) ?? [];
      own.push({ a: { x: Number(fragment.attrs.x1), y: Number(fragment.attrs.y1) }, b: { x: Number(fragment.attrs.x2), y: Number(fragment.attrs.y2) } });
      bondLines.set(ownBond!, own);
    }
    if (bondInk && fragment.tag === "polygon" && !classes.includes("native-bond-dative-arrowhead")) {
      const own = bondPolygons.get(ownBond!) ?? [];
      own.push(polygonPoints(String(fragment.attrs.points)));
      bondPolygons.set(ownBond!, own);
    }
    const markKind = fragment.attrs["data-mark-kind"];
    if (markKind === "charge" || markKind === "radical-dot") {
      if (fragment.tag === "circle") {
        circles.push({ centre: { x: Number(fragment.attrs.cx), y: Number(fragment.attrs.cy) }, radius: Number(fragment.attrs.r) });
      } else if (fragment.tag === "line") {
        capsules.push({
          a: { x: Number(fragment.attrs.x1), y: Number(fragment.attrs.y1) },
          b: { x: Number(fragment.attrs.x2), y: Number(fragment.attrs.y2) },
          radius: Number(fragment.attrs["stroke-width"]) / 2
        });
      }
    }
    fragment.children.forEach((child) => {
      if (child.kind === "element") visit(child, ownBond, ownSegment);
    });
  };
  roots.forEach((fragment) => visit(fragment));
  return { fragments, ink: { bondLines, bondPolygons, boxes, circles, capsules } };
}

function measureMainLine(main: Line, ink: Ink): { drawn: number; visible: number } {
  return { drawn: length(main), visible: visibleLength(main, ink.boxes, ink.circles, ink.capsules) };
}

function measureBond(drawingCase: DrawingCase, bondId: string, ink: Ink): BondMeasurement {
  const bond = drawingCase.molecule.bonds.find((candidate) => candidate.id === bondId);
  if (!bond) throw new Error(`${drawingCase.id}: no bond ${bondId}`);
  const from = drawingCase.molecule.atoms.find((candidate) => candidate.id === bond.fromAtomId)!;
  const to = drawingCase.molecule.atoms.find((candidate) => candidate.id === bond.toAtomId)!;
  const lines = ink.bondLines.get(bondId) ?? [];
  let drawn = 0;
  let visible = 0;
  if (lines.length > 0 && bond.display?.bondStyle !== "hashed") {
    for (const line of lines) {
      const measured = measureMainLine(line, ink);
      drawn += measured.drawn;
      visible += measured.visible;
    }
  } else {
    // A wedge has no centre line and hash has separate bars: measure their primary ink's atom-axis span.
    const full = Math.hypot(to.x - from.x, to.y - from.y);
    const unit = { x: (to.x - from.x) / full, y: (to.y - from.y) / full };
    const ownPoints = (ink.bondPolygons.get(bondId) ?? []).flat();
    // Hash bars are lines across the bond, not along it; their centres give the axial ink span.
    const barPoints = lines.flatMap((line) => [line.a, line.b]);
    ownPoints.push(...barPoints);
    if (ownPoints.length === 0) throw new Error(`${drawingCase.id}/${bondId}: no primary line, wedge or hash ink in final page plan`);
    const projections = ownPoints.map((point) => (point.x - from.x) * unit.x + (point.y - from.y) * unit.y);
    const low = Math.min(...projections);
    const high = Math.max(...projections);
    const main = { a: { x: from.x + unit.x * low, y: from.y + unit.y * low }, b: { x: from.x + unit.x * high, y: from.y + unit.y * high } };
    ({ drawn, visible } = measureMainLine(main, ink));
  }
  const fullPt = Math.hypot(to.x - from.x, to.y - from.y) * POINTS_PER_UNIT;
  const drawnPt = drawn * POINTS_PER_UNIT;
  const visiblePt = visible * POINTS_PER_UNIT;
  const requiredPt = Math.min(fullPt, Math.max(3, fullPt / 5));
  return {
    caseId: drawingCase.id, label: drawingCase.label, bondId, drawnPt, visiblePt, fullPt,
    share: fullPt > 0 ? visiblePt / fullPt : 0, requiredPt,
    status: visiblePt + 1e-7 < requiredPt ? "break" : visiblePt <= requiredPt + 1 + 1e-7 ? "near" : "rest"
  };
}

export function measureCases(cases: readonly DrawingCase[]): BondMeasurement[] {
  const page = createEmptyDocument({ title: "bond visibility baseline", now: "2026-12-28T00:00:00.000Z" }).pages[0]!;
  return cases.flatMap((item) => {
    const { fragments, ink } = collectInk(item, page);
    return item.molecule.bonds.map((bond) => {
      const measurement = measureBond(item, bond.id, ink);
      if (!(measurement.drawnPt > 0) || measurement.visiblePt < -1e-6 || measurement.visiblePt > measurement.drawnPt + 1e-6
        || measurement.drawnPt > measurement.fullPt + 1e-6) {
        throw new Error(`${item.id}/${bond.id}: invalid final-plan measurement (${fragments.length} fragments)`);
      }
      return measurement;
    });
  });
}
