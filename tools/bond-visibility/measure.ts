import { createEmptyDocument, type DocumentPage, type MoleculeObject } from "@chemdraft/chem-core";
import {
  atomLabelRunClipShapes,
  atomLabelRunFontSize,
  isCentredUnreadLabel,
  planMoleculeAtomLabels,
  planPageSvgRender,
  type AtomLabelLayoutRun,
  type AtomLabelPlan,
  type LayoutBounds,
  type LayoutPoint,
  type PageSvgElementFragment,
  type PageSvgFragment
} from "@chemdraft/layout-engine";
import type { BondKind, DrawingCase } from "./cases";

export const POINTS_PER_UNIT = 72 / 96;
const EPSILON = 1e-8;

type Interval = [number, number];
export interface Line { a: LayoutPoint; b: LayoutPoint }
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
    // The label's own size, which every normal run inherits and every sub- and superscript run's size is checked below it: a
    // label drawn at another size than its plan's would be measured against glyph ink of the wrong size.
    if (Number(group.attrs["font-size"]) !== label.fontSizePx) {
      throw new Error(`${drawingCase.id}: final label font size ${String(group.attrs["font-size"])} differs from its AtomLabelPlan's ${label.fontSizePx}`);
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
      // The script and size the SVG draws, not only the plan's: the SVG marks a run normal, subscript or charge (a
      // superscript run), and gives a sub or superscript run its own smaller font-size (a normal run inherits the
      // label group's). A "2" drawn at full size would otherwise pass as text in the right place.
      const drawnScript = run.attrs["data-atom-label-run"];
      const plannedScript = planned.script === "superscript" ? "charge" : planned.script;
      if (drawnScript !== plannedScript) {
        throw new Error(`${drawingCase.id}: final label run ${index} ("${planned.text}") is drawn as ${String(drawnScript)}, the plan says ${plannedScript}`);
      }
      const drawnSize = run.attrs["font-size"] === undefined ? undefined : Number(run.attrs["font-size"]);
      const plannedSize = atomLabelRunFontSize(planned, label.drawingStyle);
      const groupSize = Number(group.attrs["font-size"]);
      if (drawnSize !== plannedSize || (planned.script === "normal") !== (drawnSize === undefined)
        || (drawnSize !== undefined && !(drawnSize < groupSize))) {
        throw new Error(`${drawingCase.id}: final label run ${index} ("${planned.text}", ${planned.script}) is drawn at font size `
          + `${drawnSize ?? "the label's"}, the plan says ${plannedSize ?? "the label's"} (label ${groupSize})`);
      }
    });
  }
}

/**
 * Whether the app clips this label's bond against its brackets' own ink (`atomLabelRunClipShapes(..., bracketInk)`):
 * layout-engine's `isCentredUnreadLabel`, which `bondLineSegments` applies to a bond that is not level
 * (`Math.abs(unit.y) < 1e-3` is "level"; a level bond is cut as any other). The same reading is applied to every run,
 * the charge sign's too: bracket ink changes only "(" and ")" (`atomLabelGlyphInkShapes`), which a sign run never holds.
 */
function centredUnreadLabel(molecule: MoleculeObject, plan: AtomLabelPlan): boolean {
  const atom = plan.atom;
  const own = molecule.bonds.filter((bond) => bond.fromAtomId === atom.id || bond.toAtomId === atom.id);
  if (own.length !== 1) return false;
  const otherId = own[0]!.fromAtomId === atom.id ? own[0]!.toAtomId : own[0]!.fromAtomId;
  const other = molecule.atoms.find((candidate) => candidate.id === otherId);
  if (!other) return false;
  const full = Math.hypot(other.x - atom.x, other.y - atom.y);
  if (full === 0 || Math.abs((other.y - atom.y) / full) < 1e-3) return false;
  return isCentredUnreadLabel(atom, molecule, plan.drawingStyle, plan.layout);
}

interface Ink {
  readonly bondLines: ReadonlyMap<string, Line[]>;
  readonly bondPolygons: ReadonlyMap<string, LayoutPoint[][]>;
  /** A dative bond's arrowhead triangles, by bond id: drawn bond ink beyond the end of the shaft. */
  readonly arrowheads: ReadonlyMap<string, LayoutPoint[][]>;
  readonly boxes: readonly LayoutBounds[];
  readonly circles: readonly Circle[];
  readonly capsules: readonly Capsule[];
}

function planFragments(drawingCase: DrawingCase, page: DocumentPage): { roots: PageSvgElementFragment[]; fragments: PageSvgElementFragment[] } {
  const roots = planPageSvgRender({ ...page, objects: [...drawingCase.objects] }).fragments
    .filter((fragment): fragment is PageSvgElementFragment => fragment.kind === "element");
  return { roots, fragments: roots.flatMap(elements) };
}

function collectInk(drawingCase: DrawingCase, page: DocumentPage, options: MeasureOptions): { fragments: PageSvgElementFragment[]; ink: Ink } {
  const { roots, fragments } = planFragments(drawingCase, page);
  assertFinalLabelsMatch(drawingCase, fragments);
  const boxes: LayoutBounds[] = [];
  for (const label of planMoleculeAtomLabels(drawingCase.molecule)) {
    // The plan's glyph-ink boxes (or its run box where glyph metrics are unavailable), translated to the page, with
    // brackets clipped at their own ink exactly where the app's bond shortening clips them so (`centredUnreadLabel`).
    const bracketInk = centredUnreadLabel(drawingCase.molecule, label);
    const shapes = atomLabelRunClipShapes(label.layout.runs, label.drawingStyle, bracketInk) ?? [{ box: label.layout.bounds, round: false }];
    boxes.push(...shapes.map((shape) => ({
      ...shape.box, x: shape.box.x + label.anchor.x, y: shape.box.y + label.anchor.y
    })));
  }
  const bondLines = new Map<string, Line[]>();
  const bondPolygons = new Map<string, LayoutPoint[][]>();
  const arrowheads = new Map<string, LayoutPoint[][]>();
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
    if (bondInk && fragment.tag === "polygon") {
      const heads = classes.includes("native-bond-dative-arrowhead");
      const target = heads ? arrowheads : bondPolygons;
      const own = target.get(ownBond!) ?? [];
      own.push(polygonPoints(String(fragment.attrs.points)));
      target.set(ownBond!, own);
    }
    const markKind = fragment.attrs["data-mark-kind"];
    if (options.markOcclusion && (markKind === "charge" || markKind === "radical-dot")) {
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
  return { fragments, ink: { bondLines, bondPolygons, arrowheads, boxes, circles, capsules } };
}

/**
 * A dative bond is drawn as a dashed shaft that stops inside a filled arrowhead. The arrowhead is bond ink the reader
 * sees, so what is counted here is the drawn span from the shaft's start to the arrow tip: every piece of the shaft as
 * drawn (a crossing gap can split it), each once, and once the stretch along the shaft's axis from its last end to the
 * arrowhead's farthest point (or from its nearest point to the shaft's first end, were the head at the start). Each is
 * then measured less every label box and separate mark covering it. A bond with no arrowhead is its shaft pieces alone.
 */
export function dativeSpanLines(shaft: readonly Line[], heads: readonly LayoutPoint[][]): Line[] {
  const first = shaft.find((line) => length(line) > EPSILON);
  if (heads.length === 0 || !first) return [...shaft];
  const total = length(first);
  const origin = first.a;
  const ux = (first.b.x - first.a.x) / total;
  const uy = (first.b.y - first.a.y) / total;
  const along = (point: LayoutPoint) => (point.x - origin.x) * ux + (point.y - origin.y) * uy;
  const at = (distance: number): LayoutPoint => ({ x: origin.x + ux * distance, y: origin.y + uy * distance });
  const shaftEnds = shaft.flatMap((line) => [along(line.a), along(line.b)]);
  const headPoints = heads.flat().map(along);
  const [shaftLow, shaftHigh] = [Math.min(...shaftEnds), Math.max(...shaftEnds)];
  const [headLow, headHigh] = [Math.min(...headPoints), Math.max(...headPoints)];
  return [
    ...shaft,
    ...(headLow < shaftLow ? [{ a: at(headLow), b: at(shaftLow) }] : []),
    ...(headHigh > shaftHigh ? [{ a: at(shaftHigh), b: at(headHigh) }] : [])
  ];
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
    const heads = ink.arrowheads.get(bondId) ?? [];
    if (bond.display?.dativeArrow && heads.length === 0) throw new Error(`${drawingCase.id}/${bondId}: dative bond has no arrowhead in final page plan`);
    for (const line of dativeSpanLines(lines, heads)) {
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

export interface MeasureOptions {
  /** Off only to prove the separate-mark fixtures depend on it (the test's mark occlusion check). */
  readonly markOcclusion: boolean;
}

function baselinePage(): DocumentPage {
  return createEmptyDocument({ title: "bond visibility baseline", now: "2026-12-28T00:00:00.000Z" }).pages[0]!;
}

export function measureCases(cases: readonly DrawingCase[], options: MeasureOptions = { markOcclusion: true }): BondMeasurement[] {
  const page = baselinePage();
  return cases.flatMap((item) => {
    const { fragments, ink } = collectInk(item, page, options);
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

/** What a fixture actually renders in the final page plan, in the terms of its `FixtureExpectation`. */
export interface RenderedFixture {
  /** Each drawn atom label in run notation, by atom id. */
  readonly labels: Readonly<Record<string, string>>;
  /** Each bond's drawn kind, or a description of ink that is none of the kinds. */
  readonly bonds: Readonly<Record<string, BondKind | string>>;
  readonly marks: { readonly charge: number; readonly radical: number };
}

/** A label's runs as `FixtureExpectation.label` writes them: "H_{3}N^{+}". */
export function runNotation(runs: readonly Pick<AtomLabelLayoutRun, "text" | "script">[]): string {
  return runs.map((run) => run.script === "subscript" ? `_{${run.text}}` : run.script === "superscript" ? `^{${run.text}}` : run.text).join("");
}

function drawnBondKind(bondId: string, fragments: readonly PageSvgElementFragment[]): BondKind | string {
  const own = fragments.filter((fragment) => fragment.attrs["data-bond-id"] === bondId
    && String(fragment.attrs.class ?? "").split(/\s+/).includes("native-bond-line"));
  const order = new Set(own.map((fragment) => String(fragment.attrs["data-bond-order"])));
  const style = new Set(own.map((fragment) => String(fragment.attrs["data-bond-style"] ?? "")));
  const lines = own.filter((fragment) => fragment.tag === "line");
  const segments = lines.map((fragment) => String(fragment.attrs["data-bond-segment"])).sort().join(",");
  const polygons = own.filter((fragment) => fragment.tag === "polygon");
  const arrowheads = polygons.filter((fragment) => String(fragment.attrs.class).includes("native-bond-dative-arrowhead"));
  const hashBars = own.filter((fragment) => fragment.tag === "g")
    .flatMap((group) => group.children.flatMap(elements))
    .filter((fragment) => fragment.tag === "line" && String(fragment.attrs.class ?? "").includes("native-bond-hash"));
  const one = (values: Set<string>, value: string) => values.size === 1 && values.has(value);
  if (one(order, "single") && one(style, "") && segments === "primary" && polygons.length === 0) return "single";
  if (one(order, "double") && one(style, "") && segments === "primary,secondary" && polygons.length === 0) return "double";
  if (one(order, "triple") && one(style, "") && segments === "outer,outer,primary" && polygons.length === 0) return "triple";
  if (one(order, "single") && one(style, "wedge") && lines.length === 0 && polygons.length === 1) return "wedge";
  if (one(order, "single") && one(style, "hashed") && hashBars.length >= 2 && polygons.length === 0) return "hash";
  if (one(order, "single") && one(style, "dashed") && segments === "primary" && arrowheads.length === 1 && polygons.length === 1
    && own.every((fragment) => fragment.attrs["data-dative-arrow"] === "true")) return "dative";
  return `unrecognized: order ${[...order].join("/")}, style ${[...style].join("/") || "none"}, lines ${segments || "none"}, `
    + `polygons ${polygons.length} (arrowheads ${arrowheads.length}), hash bars ${hashBars.length}`;
}

export function renderedFixture(drawingCase: DrawingCase): RenderedFixture {
  const { fragments } = planFragments(drawingCase, baselinePage());
  assertFinalLabelsMatch(drawingCase, fragments);
  const labels = Object.fromEntries(planMoleculeAtomLabels(drawingCase.molecule)
    .map((plan) => [plan.atom.id, runNotation(plan.layout.runs)]));
  const bonds = Object.fromEntries(drawingCase.molecule.bonds.map((bond) => [bond.id, drawnBondKind(bond.id, fragments)]));
  const marksOf = (kind: string) => new Set(fragments.filter((fragment) => fragment.attrs["data-mark-kind"] === kind)
    .map((fragment) => String(fragment.attrs["data-object-id"]))).size;
  return { labels, bonds, marks: { charge: marksOf("charge"), radical: marksOf("radical-dot") } };
}
