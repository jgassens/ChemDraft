// @vitest-environment jsdom

// The NMR Prediction window's structure against the document page: for the same atoms, positions and drawing style, a
// wedge, hashed, bold, wavy or crossed bond ends at its letter where the page ends it, with as many hash bars, and no
// bond ink lies inside the letters as the window paints them. Plain and dative bonds use the same comparison where
// their atom-to-atom lines would not stay whole. The window draws the shared plan (`planNativeFigureMolecule`), so
// these tests grade its layout and painting against `planPageSvgRender`, the page's own code path.

import type { MoleculeAtom, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import { svgPathSamplePoints } from "@chemdraft/art-engine";
import {
  atomLabelRunClipShapes,
  BoldBondStyle,
  nativeFigureDrawingStyle,
  planMoleculeAtomLabels,
  type AtomLabelClipShape
} from "@chemdraft/layout-engine";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { labelInkShapesOnPage, pointShapeGap } from "../../../../packages/layout-engine/src/chargeSignBondInk.fixture";

import { pageInk, toPoints, type Ink } from "./nativePageInk.testUtils";
import { drawnMolecule, LETTER_CASES, pageLabelTexts, reportOfMolecule } from "./nmrDocumentFigure.testUtils";
import { moleculeHydrogenCounts } from "./nmrDocumentHydrogens";
import { layoutStructure, StructureDrawing, structureFrame, type StructureLayout } from "./linkedFigureStructure";
import { parseReportedAtomLabel } from "./reportStructureGeometry";
import type { HostLinkedFigureBond, HostLinkedFigureStructure } from "./types";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement | undefined;
let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

const FONT = 16;
const TOLERANCE = 0.1;

interface LabelCase {
  name: string;
  /** The label as the report writes the atom. */
  element: string;
  /** Hydrogens the report is certain of; undefined where it states none. */
  hydrogens?: number;
}

const LABELS: LabelCase[] = [
  { name: "OH", element: "O", hydrogens: 1 },
  { name: "NH", element: "N", hydrogens: 1 },
  { name: "NH2", element: "N", hydrogens: 2 },
  { name: "13C", element: "13C" },
  { name: "CF3", element: "CF3" },
  { name: "S", element: "S" },
  { name: "F", element: "F" },
  { name: "Cl", element: "Cl" }
];

type Look = "wedge" | "hashed" | "bold" | "wavy";
const DIRECTIONS = [0, 45, 90, 135, 180, 225, 270, 315];
const LENGTHS = [9, 11, 12, 13, 14, 16, 18, 21, 25, 32, 64];

const unitOf = (degrees: number) => ({ x: Math.cos(degrees * Math.PI / 180), y: Math.sin(degrees * Math.PI / 180) });

/**
 * Four carbons in a straight line, then the labelled atom `length` beyond the last one, along `degrees` (y down).
 * The window scales a figure so its ordinary bonds are 64 px long, so `length` is only an input here: the bond's
 * real length on screen is measured from the layout (`measuredLength`).
 */
function structureOf(label: LabelCase, look: Look | undefined, length: number, degrees: number, labelAtWideEnd = true) {
  const unit = unitOf(degrees);
  const stem = { x: 200, y: 200 };
  const atoms = [3, 2, 1, 0].map((back, index) => ({
    index, element: "C", x: stem.x - unit.x * 45 * back, y: stem.y - unit.y * 45 * back
  })).concat([{ index: 4, element: label.element, x: stem.x + unit.x * length, y: stem.y + unit.y * length }]);
  const bonds: HostLinkedFigureBond[] = [
    { from: 0, to: 1, order: 1 }, { from: 1, to: 2, order: 1 }, { from: 2, to: 3, order: 1 },
    { from: labelAtWideEnd ? 3 : 4, to: labelAtWideEnd ? 4 : 3, order: 1, ...(look ? { bondStyle: look } : {}) }
  ];
  return { atoms, bonds } satisfies HostLinkedFigureStructure;
}

function layOut(structure: HostLinkedFigureStructure, label: LabelCase): StructureLayout {
  return layoutStructure(structure, new Map(), false, 400, {
    fontSize: FONT, besideAtoms: true,
    ...(label.hydrogens !== undefined ? { hydrogens: new Map([[4, label.hydrogens]]) } : {})
  });
}

const screenLength = (layout: StructureLayout) => Math.hypot(layout.atoms[4]!.sx - layout.atoms[3]!.sx, layout.atoms[4]!.sy - layout.atoms[3]!.sy);

/** The layout scales a whole figure, so the input length that gives `target` px on screen is found from one trial. */
const scaleCache = new Map<string, number>();
function layOutAtScreenLength(label: LabelCase, look: Look | undefined, target: number, degrees: number, labelAtWideEnd = true) {
  const key = `${degrees}`;
  if (!scaleCache.has(key)) {
    const trial = 45;
    scaleCache.set(key, screenLength(layOut(structureOf(label, look, trial, degrees), label)) / trial);
  }
  const structure = structureOf(label, look, target / scaleCache.get(key)!, degrees, labelAtWideEnd);
  const layout = layOut(structure, label);
  return { structure, layout, measured: screenLength(layout) };
}

function windowInk(layout: StructureLayout): Ink {
  const bond = layout.bonds[3]!;
  return {
    lines: bond.lines.map((line) => ({ ...line, width: bond.strokeWidth! })),
    polygons: (bond.polygons ?? []).map((polygon) => toPoints(polygon.points)),
    paths: (bond.paths ?? []).map((path) => path.d)
  };
}

/** The molecule of the window's figure as the page draws it: the same atoms at the same positions and the same style. */
function pageMolecule(structure: HostLinkedFigureStructure, layout: StructureLayout, label: LabelCase, look: Look | "crossed" | undefined, style: Record<string, unknown>): MoleculeObject {
  const atoms: MoleculeAtom[] = layout.atoms.map((atom) => {
    const isLabel = atom.index === 4;
    const identity = parseReportedAtomLabel(label.element);
    const base = { id: `a${atom.index}`, x: atom.sx, y: atom.sy, formalCharge: 0 };
    if (!isLabel) return { ...base, element: "C" };
    return {
      ...base, element: identity?.element ?? label.element, formalCharge: identity?.charge ?? 0, labelVisible: true,
      ...(identity?.mass !== undefined ? { isotope: identity.mass } : {}),
      ...(identity?.radical ? { markRadicals: identity.radical } : {}),
      ...(label.hydrogens !== undefined ? { hydrogenCount: label.hydrogens } : { labelLiteral: true })
    };
  });
  const bonds: MoleculeBond[] = structure.bonds.map((bond, index) => ({
    id: `b${index}`, fromAtomId: `a${bond.from}`, toAtomId: `a${bond.to}`,
    order: bond.order === 2 ? "double" : bond.order === 3 ? "triple" : "single",
    ...(look === "crossed" && index === 3 ? { stereo: "either" as const } : {}),
    ...(bond.bondStyle || bond.dative ? { display: { bondStyle: bond.bondStyle ?? "dashed" as const } } : {})
  }));
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 400, height: 400, rotation: 0, structureFormat: "smiles", structure: "",
    superatoms: [], rGroups: [], atoms, bonds,
    style: {
      ...style,
      ...(look === "bold" ? { bondBoldWidths: {
        b3: Math.max(Number(style.bondStrokeWidthPx) * BoldBondStyle.minimumWidthRatio,
          Math.min(Number(style.bondStrokeWidthPx) * BoldBondStyle.widthRatio, Number(style.bondLengthPx) * BoldBondStyle.bondLengthRatio))
      } } : {})
    }
  } as unknown as MoleculeObject;
}

function expectSameInk(drawn: Ink, page: Ink, where: string): void {
  expect(drawn.lines.length, `${where}: line count`).toBe(page.lines.length);
  expect(drawn.polygons.length, `${where}: polygon count`).toBe(page.polygons.length);
  expect(drawn.paths.length, `${where}: path count`).toBe(page.paths.length);
  drawn.lines.forEach((line, index) => {
    for (const key of ["x1", "y1", "x2", "y2", "width"] as const) {
      expect(Math.abs(line[key] - page.lines[index]![key]), `${where}: line ${index} ${key}`).toBeLessThanOrEqual(key === "width" ? 1e-9 : TOLERANCE);
    }
  });
  drawn.polygons.forEach((polygon, index) => {
    expect(polygon.length, `${where}: polygon ${index} vertices`).toBe(page.polygons[index]!.length);
    polygon.forEach((point, vertex) => {
      expect(Math.hypot(point.x - page.polygons[index]![vertex]!.x, point.y - page.polygons[index]![vertex]!.y), `${where}: polygon ${index} vertex ${vertex}`)
        .toBeLessThanOrEqual(TOLERANCE);
    });
  });
  // A wave is numbers in a path; each is compared to the tolerance.
  drawn.paths.forEach((d, index) => {
    const numbers = (text: string) => text.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/gi)!.map(Number);
    const mine = numbers(d), theirs = numbers(page.paths[index]!);
    expect(mine.length, `${where}: path ${index} numbers`).toBe(theirs.length);
    mine.forEach((value, at) => expect(Math.abs(value - theirs[at]!), `${where}: path ${index} number ${at}`).toBeLessThanOrEqual(TOLERANCE));
  });
}

interface Point { x: number; y: number }

/** Points along the outline of every piece of a bond's ink, as it paints: a bar is its line with its stroke width. */
function outlineSamples(ink: Ink): Point[] {
  const edge = (a: Point, b: Point): Point[] => {
    const steps = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.1));
    return Array.from({ length: steps + 1 }, (_, step) => ({ x: a.x + (b.x - a.x) * step / steps, y: a.y + (b.y - a.y) * step / steps }));
  };
  const shapes: Point[][] = ink.polygons.slice();
  for (const line of ink.lines) {
    const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
    if (length === 0) continue;
    const normal = { x: -(line.y2 - line.y1) / length * line.width / 2, y: (line.x2 - line.x1) / length * line.width / 2 };
    shapes.push([
      { x: line.x1 + normal.x, y: line.y1 + normal.y }, { x: line.x2 + normal.x, y: line.y2 + normal.y },
      { x: line.x2 - normal.x, y: line.y2 - normal.y }, { x: line.x1 - normal.x, y: line.y1 - normal.y }
    ]);
  }
  return [
    ...shapes.flatMap((shape) => shape.flatMap((point, index) => edge(point, shape[(index + 1) % shape.length]!))),
    // A wave is a stroke: its centerline, sampled.
    ...ink.paths.flatMap((d) => svgPathSamplePoints(d).map(({ x, y }) => ({ x, y })))
  ];
}

/** The least distance from a bond's ink to a set of letter shapes: negative where the ink lies in a letter. */
function inkGap(ink: Ink, shapes: readonly AtomLabelClipShape[]): number {
  expect(shapes.length).toBeGreaterThan(0);
  return Math.min(...outlineSamples(ink).flatMap((point) => shapes.map((shape) => pointShapeGap(point, shape))));
}

/** The glyph ink of the letters as the window paints them: the planned runs' ink shapes (`atomLabelRunClipShapes`), at the atom. */
function paintedLetterShapes(layout: StructureLayout): AtomLabelClipShape[] {
  const atom = layout.atoms[4]!;
  const style = nativeFigureDrawingStyle(45 * layout.fitScale, FONT);
  const runs = atom.hetero!.runs.map((run) => ({ text: run.text, script: run.script, x: run.x, y: run.y, textAnchor: run.textAnchor }));
  return (atomLabelRunClipShapes(runs, style) ?? []).map((shape) => ({
    ...shape, box: { ...shape.box, x: shape.box.x + atom.sx, y: shape.box.y + atom.sy }
  }));
}

/** The glyph ink of the same label as the page plans it (`planMoleculeAtomLabels`), on the page molecule. */
function plannedLetterShapes(object: MoleculeObject, layout: StructureLayout): AtomLabelClipShape[] {
  const plan = planMoleculeAtomLabels(object, undefined, undefined, nativeFigureDrawingStyle(45 * layout.fitScale, FONT))
    .find((candidate) => candidate.atom.id === "a4")!;
  return labelInkShapesOnPage(plan);
}

/** Bonds this long or longer keep clear of the letters. Below it the page itself lets a bond's floor length run into
 * a wide label (an OH 9 px from its carbon has the carbon inside its own letters, and an 18 px wedge reaches into
 * an isotope at its minimum drawn length), and the window, drawing the page's ink, does the same: there the test
 * holds the window to the page's own gap. */
const CLEAR_OF_LETTERS_FROM = 21;

/**
 * A hashed bond's wide bar may reach half a stroke into a label's ink on the page too (its known shortfall,
 * `bondTrimNearLetter.test.ts`); the window draws the page's bars, so it keeps the same bound.
 */
function allowedReach(ink: Ink, hashed: boolean): number {
  return hashed ? (ink.lines[0]?.width ?? 0) / 2 + 1e-6 : 0;
}

function expectClearOfLetters(drawn: Ink, object: MoleculeObject, layout: StructureLayout, length: number, where: string, hashed = false): void {
  const painted = inkGap(drawn, paintedLetterShapes(layout));
  const planned = inkGap(drawn, plannedLetterShapes(object, layout));
  // The letters painted are the letters the bond was ended against.
  expect(Math.abs(painted - planned), `${where}: painted and planned letters`).toBeLessThan(1e-6);
  if (length >= CLEAR_OF_LETTERS_FROM) expect(painted + allowedReach(drawn, hashed), `${where}: gap to the painted letters`).toBeGreaterThan(0);
}

function expectDotsClear(layout: StructureLayout, where: string): void {
  const atom = layout.atoms[4]!;
  const bondPoints = outlineSamples(windowInk(layout));
  const letters = paintedLetterShapes(layout);
  for (const dot of atom.radicalDots ?? []) {
    for (const shape of letters) expect(pointShapeGap(dot, shape), `${where}: dot clears letters`).toBeGreaterThan(dot.r);
    for (const point of bondPoints) expect(Math.hypot(point.x - dot.x, point.y - dot.y), `${where}: dot clears bond`).toBeGreaterThan(dot.r);
  }
}

describe("the window ends wedge, hashed, bold and wavy bonds where the page ends them", () => {
  const looks: Look[] = ["wedge", "hashed", "bold", "wavy"];
  const cases = LABELS.flatMap((label) => looks.flatMap((look) => [true, false].map((wide) => [label, look, wide] as const)));
  it.each(cases)("%j %s, label at the %s end", (label, look, wide) => {
    const lengths = look === "wedge" || look === "hashed" ? LENGTHS : [11, 16, 25, 64];
    for (const degrees of DIRECTIONS) for (const length of lengths) {
      const where = `${label.name} ${look} ${wide ? "wide" : "narrow"} end, ${degrees} degrees, ${length} px`;
      const { structure, layout, measured } = layOutAtScreenLength(label, look, length, degrees, wide);
      // The bond is as short on screen as the case says, not scaled up to the figure's ordinary 64 px.
      expect(measured, `${where}: measured length`).toBeCloseTo(length, 1);
      const style = { ...nativeFigureDrawingStyle(45 * layout.fitScale, FONT) };
      const object = pageMolecule(structure, layout, label, look, style);
      const page = pageInk(object, "b3");
      const drawn = windowInk(layout);
      expectSameInk(drawn, page, where);
      if (look === "hashed") {
        expect(drawn.lines.length, `${where}: bars`).toBeGreaterThanOrEqual(1);
        expect(drawn.lines.length, `${where}: bars as on the page`).toBe(page.lines.length);
      }
      expectClearOfLetters(drawn, object, layout, length, where, look === "hashed");
    }
  });

  it("paints the label runs the page plans, so painted and measured letters are one", () => {
    for (const label of LABELS) for (const degrees of DIRECTIONS) {
      const { structure, layout } = layOutAtScreenLength(label, "hashed", 25, degrees);
      const object = pageMolecule(structure, layout, label, "hashed", { ...nativeFigureDrawingStyle(45 * layout.fitScale, FONT) });
      const plan = planMoleculeAtomLabels(object, undefined, undefined, nativeFigureDrawingStyle(45 * layout.fitScale, FONT))
        .find((candidate) => candidate.atom.id === "a4")!;
      const painted = layout.atoms[4]!.hetero!;
      expect(painted.label, `${label.name} ${degrees}`).toBe(plan.label);
      expect(painted.runs.map((run) => run.text), `${label.name} ${degrees}`).toEqual(plan.layout.runs.map((run) => run.text));
      painted.runs.forEach((run, index) => {
        const planned = plan.layout.runs[index]!;
        expect(Math.abs(run.x - (plan.anchorOffset.x + planned.x)), `${label.name} ${degrees} run ${index} x`).toBeLessThan(1e-9);
        expect(Math.abs(run.y - (plan.anchorOffset.y + planned.y)), `${label.name} ${degrees} run ${index} y`).toBeLessThan(1e-9);
        expect(run.textAnchor).toBe(planned.textAnchor);
      });
    }
  });

  it("reads HO, HN and H2N where the bond comes from the right, and OH, NH and NH2 where it comes from the left", () => {
    const named = (label: LabelCase, degrees: number) => layOutAtScreenLength(label, "hashed", 25, degrees).layout.atoms[4]!.hetero?.label;
    expect(named(LABELS[0]!, 0)).toBe("OH");
    expect(named(LABELS[0]!, 180)).toBe("HO");
    expect(named(LABELS[1]!, 0)).toBe("NH");
    expect(named(LABELS[1]!, 180)).toBe("HN");
    expect(named(LABELS[2]!, 0)).toBe("NH2");
    expect(named(LABELS[2]!, 180)).toBe("H2N");
  });
});

describe("a crossed double bond", () => {
  it.each(LABELS)("ends against the %j letters where the page ends it", (label) => {
    for (const degrees of DIRECTIONS) for (const length of [16, 25, 64]) {
      const where = `${label.name} crossed, ${degrees} degrees, ${length} px`;
      const { structure } = layOutAtScreenLength(label, undefined, length, degrees);
      const crossed: HostLinkedFigureStructure = { ...structure, bonds: structure.bonds.map((bond, index) => index === 3 ? { ...bond, order: 2, stereo: "either" as const } : bond) };
      const laid = layOut(crossed, label);
      // A crossed bond's line spacing is a percent of its own length: a style input, so the page gets the same.
      const style = { ...nativeFigureDrawingStyle(45 * laid.fitScale, FONT), bondLengthPx: screenLength(laid), bondSpacingMode: "percent" };
      const crossedObject = pageMolecule(crossed, laid, label, "crossed", style);
      const page = pageInk(crossedObject, "b3");
      expectSameInk(windowInk(laid), page, where);
      expectClearOfLetters(windowInk(laid), crossedObject, laid, length, where);
    }
  });
});

describe("plain and dative bonds that need the page plan", () => {
  const cases = [
    { label: { name: "13C", element: "13C" }, order: 1 as const, length: 21, degrees: 30 },
    { label: { name: "13C", element: "13C" }, order: 2 as const, length: 18, degrees: 45 },
    { label: { name: "13C", element: "13C" }, order: 3 as const, length: 18, degrees: 30 },
    { label: { name: "13C", element: "13C" }, order: "dative" as const, length: 18, degrees: 30 }
  ];

  it.each(cases)("ends $label.name $order at $length px and $degrees degrees as the page does", ({ label, order, length, degrees }) => {
    const base = layOutAtScreenLength(label, undefined, length, degrees);
    const structure: HostLinkedFigureStructure = {
      ...base.structure,
      bonds: base.structure.bonds.map((bond, index) => index === 3
        ? { ...bond, order: order === "dative" ? 1 : order, ...(order === "dative" ? { dative: true } : {}) }
        : bond)
    };
    const layout = layOut(structure, label);
    const bond = layout.bonds[3]!;
    expect(bond.clearOfLetters).toBe(true);
    expect(bond.lines).toHaveLength(order === "dative" ? 1 : order);
    if (order === "dative") expect(bond.dashOffset).toBeUndefined();
    const style = { ...nativeFigureDrawingStyle(45 * layout.fitScale, FONT) };
    const object = pageMolecule(structure, layout, label, undefined, style);
    expectSameInk(windowInk(layout), pageInk(object, "b3"), `${label.name} ${order} ${length} px ${degrees} degrees`);
  });
});

describe("a branched stereocenter with a short hashed bond to H2N", () => {
  it("draws the bars the page draws, 18 px long, left of the carbon", () => {
    const label = LABELS[2]!;
    const build = (length: number): HostLinkedFigureStructure => ({
      atoms: [
        { index: 0, element: "C", x: 200, y: 200 },
        { index: 1, element: "C", x: 245, y: 175 }, { index: 2, element: "C", x: 245, y: 225 }, { index: 3, element: "C", x: 290, y: 200 },
        { index: 4, element: "N", x: 200 - length, y: 200 }
      ],
      bonds: [
        { from: 0, to: 1, order: 1 }, { from: 0, to: 2, order: 1 }, { from: 2, to: 3, order: 1 },
        { from: 0, to: 4, order: 1, bondStyle: "hashed" }
      ]
    });
    // `screenLength` reads atoms 3 and 4; here the bond is atoms 0 and 4.
    const bondLength = (layout: StructureLayout) => Math.hypot(layout.atoms[4]!.sx - layout.atoms[0]!.sx, layout.atoms[4]!.sy - layout.atoms[0]!.sy);
    const scale = bondLength(layOut(build(45), label)) / 45;
    const structure = build(18 / scale);
    const layout = layOut(structure, label);
    expect(bondLength(layout)).toBeCloseTo(18, 1);
    expect(layout.atoms[4]!.hetero!.label).toBe("H2N");
    const drawn = { lines: layout.bonds[3]!.lines.map((line) => ({ ...line, width: layout.bonds[3]!.strokeWidth! })),
      polygons: (layout.bonds[3]!.polygons ?? []).map((polygon) => toPoints(polygon.points)), paths: [] };
    const object = pageMolecule(structure, layout, label, "hashed", { ...nativeFigureDrawingStyle(45 * layout.fitScale, FONT) });
    const page = pageInk(object, "b3");
    expect(page.lines.length).toBeGreaterThanOrEqual(2);
    expectSameInk(drawn, page, "stereocenter");
    expectClearOfLetters(drawn, object, layout, 18, "stereocenter", true);
  });
});

describe("charged and radical labels", () => {
  it.each([
    { element: "O\u2212", texts: ["O", "-"], dots: 0 },
    { element: "N+", texts: ["N", "+"], dots: 0 },
    { element: "O\u2022", texts: ["O"], dots: 1 },
    { element: "N\u2022\u2022", texts: ["N"], dots: 2 }
  ])("paint $element as planned runs and separate dots, with every bond clear", ({ element, texts, dots }) => {
    for (const look of ["wedge", "hashed", "bold"] as const) for (const degrees of DIRECTIONS) {
      const { layout, measured } = layOutAtScreenLength({ name: element, element }, look, 32, degrees);
      const where = `${element} ${look} ${degrees}`;
      expect(measured).toBeCloseTo(32, 1);
      expect(layout.atoms[4]!.hetero!.runs.map((run) => run.text), where).toEqual(texts);
      expect(layout.atoms[4]!.radicalDots ?? [], where).toHaveLength(dots);
      expect(inkGap(windowInk(layout), paintedLetterShapes(layout)), where).toBeGreaterThan(0);
      expectDotsClear(layout, where);
    }
  });

  it.each([
    { element: "O", dots: 1 }, { element: "O", dots: 2 },
    { element: "N", dots: 1 }, { element: "N", dots: 2 }
  ])("matches the page's hash ends and bar count for $element with $dots dots", ({ element, dots }) => {
    const label = { name: `${element}${"\u2022".repeat(dots)}`, element: `${element}${"\u2022".repeat(dots)}` };
    for (const length of [18, 32, 64]) for (const degrees of DIRECTIONS) {
      const where = `${label.name} ${length} px ${degrees} degrees`;
      const { structure, layout, measured } = layOutAtScreenLength(label, "hashed", length, degrees);
      expect(measured, where).toBeCloseTo(length, 1);
      const object = pageMolecule(structure, layout, label, "hashed", { ...nativeFigureDrawingStyle(45 * layout.fitScale, FONT) });
      const page = pageInk(object, "b3");
      expectSameInk(windowInk(layout), page, where);
      expect(layout.atoms[4]!.radicalDots ?? [], where).toHaveLength(dots);
      expectDotsClear(layout, where);
    }
  });

  it("keeps a shift label clear of its atom's radical dots", () => {
    const label = { name: "O\u2022\u2022", element: "O\u2022\u2022" };
    const shifts = new Map([[4, [{ label: "3.21", variant: "primary" as const }]]]);
    const { layout } = layOutAtScreenLength(label, "hashed", 32, 0);
    const withShift = layoutStructure(structureOf(label, "hashed", 32, 0), shifts, false, 400, { fontSize: FONT, besideAtoms: true });
    const annotation = withShift.labelByIndex.get(4)!;
    expect(withShift.atoms[4]!.radicalDots).toHaveLength(2);
    for (const dot of withShift.atoms[4]!.radicalDots ?? []) {
      const overlaps = annotation.x < dot.x + dot.r && annotation.x + annotation.width > dot.x - dot.r &&
        annotation.y < dot.y + dot.r && annotation.y + annotation.height > dot.y - dot.r;
      expect(overlaps).toBe(false);
    }
    expect(layout.atoms[4]!.radicalDots).toHaveLength(2);
  });
});

describe("the painted letters", () => {
  async function draw(layout: StructureLayout): Promise<SVGSVGElement> {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(createElement(StructureDrawing, {
      layout, frame: structureFrame(layout, 400), atomShift: new Map(), atomQuality: new Map(), activeAtoms: new Set<number>(), onHoverAtom: () => undefined
    })));
    return container.querySelector<SVGSVGElement>("svg.lf-structure")!;
  }

  it.each(LABELS)("are the planned runs of %j, at the planned places and sizes", async (label) => {
    for (const degrees of [0, 180, 45]) {
      const { layout } = layOutAtScreenLength(label, "hashed", 25, degrees);
      const svg = await draw(layout);
      const atom = layout.atoms[4]!;
      const texts = [...svg.querySelectorAll<SVGTextElement>('g.lf-atom[data-atom-index="4"] > text.lf-atom-label')];
      expect(texts.map((text) => text.textContent), `${label.name} ${degrees}`).toEqual(atom.hetero!.runs.map((run) => run.text));
      texts.forEach((text, index) => {
        const run = atom.hetero!.runs[index]!;
        expect(Number(text.getAttribute("x"))).toBeCloseTo(atom.sx + run.x, 9);
        expect(Number(text.getAttribute("y"))).toBeCloseTo(atom.sy + run.y, 9);
        expect(text.style.fontSize).toBe(`${run.fontSize}px`);
        expect(text.getAttribute("text-anchor")).toBe(run.textAnchor);
      });
      // A label that is more than its symbol has a background that follows its runs, and a bare symbol a disc.
      const wide = atom.hetero!.runs.length > 1 || atom.hetero!.label !== atom.element;
      const group = svg.querySelector('g.lf-atom-back:has(.lf-atom-bg)');
      expect(group?.querySelector("rect.lf-atom-bg") !== null, `${label.name} ${degrees}: rect background`).toBe(wide);
      expect(group?.querySelector("circle.lf-atom-bg") !== null, `${label.name} ${degrees}: disc background`).toBe(!wide);
      const backgrounds = [...group!.querySelectorAll(".lf-atom-bg")];
      expect(backgrounds).toHaveLength(atom.backgrounds!.length);
      backgrounds.forEach((node, index) => {
        const background = atom.backgrounds![index]!;
        if (background.kind === "circle") {
          expect(Number(node.getAttribute("cx"))).toBeCloseTo(background.cx, 9);
          expect(Number(node.getAttribute("cy"))).toBeCloseTo(background.cy, 9);
          expect(Number(node.getAttribute("r"))).toBeCloseTo(background.r, 9);
        } else {
          for (const key of ["x", "y", "width", "height"] as const) {
            expect(Number(node.getAttribute(key))).toBeCloseTo(background[key], 9);
          }
        }
      });
      await act(async () => root?.unmount());
      container?.remove();
    }
  });

  it.each([{ element: "O\u2022", dots: 1 }, { element: "N\u2022\u2022", dots: 2 }])("draws every stated dot of $element", async ({ element, dots }) => {
    const { layout } = layOutAtScreenLength({ name: element, element }, "hashed", 32, 0);
    const svg = await draw(layout);
    const painted = [...svg.querySelectorAll<SVGCircleElement>('g.lf-atom[data-atom-index="4"] > circle.lf-radical-dot')];
    expect(painted).toHaveLength(dots);
    painted.forEach((circle, index) => {
      const dot = layout.atoms[4]!.radicalDots![index]!;
      expect(Number(circle.getAttribute("cx"))).toBeCloseTo(dot.x, 9);
      expect(Number(circle.getAttribute("cy"))).toBeCloseTo(dot.y, 9);
      expect(Number(circle.getAttribute("r"))).toBeCloseTo(dot.r, 9);
    });
  });

  it("draws no hydrogen the report does not state", () => {
    for (const element of ["O", "N", "S"]) {
      const { layout } = layOutAtScreenLength({ name: element, element }, "hashed", 25, 0);
      expect(layout.atoms[4]!.hetero!.label).toBe(element);
      expect(layout.atoms[4]!.hetero!.runs.map((run) => run.text)).toEqual([element]);
    }
    const stated = layOutAtScreenLength({ name: "O", element: "O", hydrogens: 0 }, "hashed", 25, 0).layout;
    expect(stated.atoms[4]!.hetero!.label).toBe("O");
  });
});

describe("the letters at charged, labelled and isotope atoms, as the NMR window gets them from the document", () => {
  /** The window's figure for a drawn molecule: the report as the plugin writes it, the hydrogens read from the molecule. */
  function windowFigure(molecule: MoleculeObject): { layout: StructureLayout; report: ReturnType<typeof reportOfMolecule> } {
    const report = reportOfMolecule(molecule);
    const structure = (report.sections[0] as unknown as { structure: HostLinkedFigureStructure }).structure;
    const counts = moleculeHydrogenCounts(molecule, report);
    const layout = layoutStructure(structure, new Map(), false, 400, {
      fontSize: FONT, besideAtoms: true,
      ...(counts ? {
        hydrogens: new Map(counts.map(([index, count]) => [index, count] as const)),
        typedLabels: new Map(counts.flatMap(([index, , text]) => (text === undefined ? [] : [[index, text] as const])))
      } : {})
    });
    return { layout, report };
  }

  async function draw(layout: StructureLayout): Promise<SVGSVGElement> {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(createElement(StructureDrawing, {
      layout, frame: structureFrame(layout, 400), atomShift: new Map(), atomQuality: new Map(), activeAtoms: new Set<number>(), onHoverAtom: () => undefined
    })));
    return container.querySelector<SVGSVGElement>("svg.lf-structure")!;
  }

  it.each(LETTER_CASES)("writes $name as the page writes it", async ({ molecule }) => {
    const { layout } = windowFigure(molecule);
    const svg = await draw(layout);
    const page = pageLabelTexts(molecule, FONT);
    molecule.atoms.forEach((atom, index) => {
      const painted = [...svg.querySelectorAll<SVGTextElement>(`g.lf-atom[data-atom-index="${index}"] > text.lf-atom-label`)].map((text) => text.textContent);
      expect(painted.length === 0 ? undefined : painted.join(""), `atom ${index} (${atom.element})`).toBe(page[index]);
    });
  });

  // A label typed as text stands as typed (OH at the left end of a chain stays OH); an atom drawn without typing turns to
  // the free side. Both ends, as the page writes each.
  const written = (text: string, side: "left" | "right", typed: boolean, charge = 0) => {
    const molecule = drawnMolecule(
      [{ element: "C", x: 100, y: 100 }, { element: text, x: side === "right" ? 145 : 55, y: 100, charge, literal: typed }], [[0, 1]]
    );
    return { page: pageLabelTexts(molecule, FONT)[1], window: windowFigure(molecule).layout.atoms[1]!.hetero!.runs.map((run) => run.text).join("") };
  };

  it.each([
    ["OH", "left", "OH"], ["NH2", "left", "NH2"], ["SH", "left", "SH"], ["PH2", "left", "PH2"],
    ["HO", "right", "HO"], ["OH", "right", "OH"], ["HO", "left", "HO"]
  ] as const)("keeps a typed %s at the %s end as typed (%s), as the page does", (text, side, shown) => {
    const { page, window } = written(text, side, true);
    expect(page).toBe(shown);
    expect(window).toBe(page);
  });

  it("turns a typed charged NH3 as the page does, and an atom drawn without typing to the free side", () => {
    for (const side of ["left", "right"] as const) {
      const ammonium = written("NH3", side, true, 1);
      expect(ammonium.window).toBe(ammonium.page);
      for (const element of ["O", "N", "S", "P"]) expect(written(element, side, false).window, `${element} ${side}`).toBe(written(element, side, false).page);
    }
    expect(written("O", "left", false).window).toBe("HO");
    expect(written("N", "left", false).window).toBe("H2N");
  });

  it("draws the dot of a radical once, beside the label and never in its letters", async () => {
    const { molecule } = LETTER_CASES.find((candidate) => candidate.name === "a methyl radical")!;
    const { layout } = windowFigure(molecule);
    const svg = await draw(layout);
    expect(svg.querySelectorAll("circle.lf-radical-dot")).toHaveLength(1);
    expect(svg.querySelector("g.lf-atom")!.textContent).toBe("CH3");
  });

  it("writes the hydrogens of a charged atom by the side its bond comes from, as the page does", () => {
    const right = LETTER_CASES.find((candidate) => candidate.name === "an ammonium N+ to the right of one carbon")!;
    const left = LETTER_CASES.find((candidate) => candidate.name === "an ammonium N+ to the left of one carbon")!;
    const written = (molecule: MoleculeObject) => windowFigure(molecule).layout.atoms[1]!.hetero!.runs.map((run) => run.text).join("");
    expect(written(right.molecule)).toBe(pageLabelTexts(right.molecule, FONT)[1]);
    expect(written(left.molecule)).toBe(pageLabelTexts(left.molecule, FONT)[1]);
    expect([written(right.molecule), written(left.molecule)].sort()).toEqual(["H3N+", "NH3+"]);
  });
});

describe("a plain bond at a label with a mass number", () => {
  const labels: LabelCase[] = [{ name: "15NH2", element: "15N", hydrogens: 2 }, { name: "13CH3", element: "13C", hydrogens: 3 }];

  it.each(labels)("ends before the $name letters where the page ends it", (label) => {
    for (const degrees of DIRECTIONS) for (const length of [25, 64]) {
      const { structure, layout } = layOutAtScreenLength(label, undefined, length, degrees);
      const object = pageMolecule(structure, layout, label, undefined, { ...nativeFigureDrawingStyle(45 * layout.fitScale, FONT) });
      expectSameInk(windowInk(layout), pageInk(object, "b3"), `${label.name} plain ${length} px ${degrees} degrees`);
    }
  });
});
