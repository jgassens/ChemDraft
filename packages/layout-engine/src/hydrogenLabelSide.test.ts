// Where an element label draws its implicit hydrogens among its atom's two or more bonds (`hydrogenSideAnchor`): no
// bond may end at an H. A pasted pyrrole's "NH" was centered on its N, so the ring bond leaving to the right ended
// beside the H and read as a bond to it. Every distance here is measured from the planned bond lines
// (`plannedBondStrokes`, the lines SVG and PDF export write) to the label's glyph ink (`atomLabelRunClipShapes`), one
// letter at a time, and compared with the label as it was: a style whose labels are centered by choice
// (`atomLabelAlignment: "center"`) keeps that layout.

import {
  Acs1996StylePreset,
  ChemDraftSyntheticStylePreset,
  createEmptyDocument,
  DocumentStylePreset,
  nativeDrawingStyleFromObjectStyle,
  RscJournalStylePreset,
  SketchStylePreset,
  stylePresetToObjectStyle,
  type ChemDraftStylePreset,
  type MoleculeAtom,
  type MoleculeObject,
  type NativeDrawingStyle
} from "@chemdraft/chem-core";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  atomLabelBondDirections,
  atomLabelAnchorOffset,
  atomLabelBondGapPx,
  atomLabelInkBoxes,
  atomLabelLayout,
  atomLabelRunAdvance,
  atomLabelRunClipShapes,
  bandReachIntoClipShape,
  nativeAtomLabelHydrogensHitBoxes,
  nonElementAtomLabelPlacement,
  planMoleculeAtomLabels,
  planPageSvgRender,
  splitAtomLabelCharge,
  type AtomLabelClipShape,
  type AtomLabelLayoutRun,
  type AtomLabelPlan,
  type PageSvgElementFragment
} from "./index";
import { atomLabelPlanningWorkForTesting, boxStrokeGap, chargeSignShapesOnPage, plannedBondStrokes, pointShapeGap, strokeShapesGap, type DrawnBondStroke } from "./testing";

// A file whose tests are all synchronous never returns to Node's event loop, so its worker cannot take the main
// process's answer, and after 60 s without a pause vitest gives up ("Timeout calling onTaskUpdate"), as on slow CI.
afterEach(async () => {
  await new Promise<void>(resolve => setImmediate(resolve));
});

type Style = Record<string, unknown>;
/** The margin the rule keeps, in em: a bond ends that much nearer to the element than to an H. */
const margin = 0.1;
const slack = 1e-9;

const styleOf = (preset: ChemDraftStylePreset, extra: Style = {}): Style => ({ ...stylePresetToObjectStyle(preset), ...extra });
const documentStyle = styleOf(DocumentStylePreset);
/** `shift`: the style's own start for the sweeps that take fewer than every degree (`turnsFrom`), so that the styles together cover more angles. */
const styles: { name: string; style: Style; bondLength: number; shift: number }[] = [
  { name: "the document style", style: documentStyle, bondLength: DocumentStylePreset.drawing.bondLengthPx, shift: 0 },
  { name: "the document style in bold", style: styleOf(DocumentStylePreset, { atomLabelFontWeight: 700 }), bondLength: DocumentStylePreset.drawing.bondLengthPx, shift: 1 },
  { name: "ACS 1996", style: styleOf(Acs1996StylePreset), bondLength: Acs1996StylePreset.drawing.bondLengthPx, shift: 2 },
  { name: "the default style", style: styleOf(ChemDraftSyntheticStylePreset), bondLength: ChemDraftSyntheticStylePreset.drawing.bondLengthPx, shift: 3 },
  { name: "the handwriting style", style: styleOf(SketchStylePreset), bondLength: SketchStylePreset.drawing.bondLengthPx, shift: 4 }
];

function moleculeOf(atoms: MoleculeAtom[], bonds: MoleculeObject["bonds"], style: Style): MoleculeObject {
  return { id: "m", type: "molecule", x: 0, y: 0, width: 400, height: 400, rotation: 0, structureFormat: "smiles", structure: "",
    superatoms: [], rGroups: [], style, atoms, bonds };
}

/** An atom `n` of `element` at (200, 200) with a carbon at each of `directions` (degrees, counter-clockwise from the right). */
function star(element: string, hydrogens: number, directions: number[], { charge = 0, style = documentStyle, length = 22, atom = {}, orders = [], sides = [] }:
  { charge?: number; style?: Style; length?: number; atom?: Partial<MoleculeAtom>; orders?: MoleculeObject["bonds"][number]["order"][]; sides?: (string | undefined)[] } = {}): MoleculeObject {
  return moleculeOf([
    { id: "n", element, x: 200, y: 200, formalCharge: charge, hydrogenCount: hydrogens, labelVisible: true, ...atom },
    ...directions.map((degrees, index): MoleculeAtom => ({ id: `c${index}`, element: "C", formalCharge: 0,
      x: 200 + length * Math.cos(degrees * Math.PI / 180), y: 200 - length * Math.sin(degrees * Math.PI / 180) }))
  ], directions.map((_, index) => ({ id: `b${index}`, fromAtomId: "n", toAtomId: `c${index}`, order: orders[index] ?? "single",
    ...(sides[index] ? { display: { doubleBondSide: sides[index] } } : {}) } as MoleculeObject["bonds"][number])), style);
}

/** The atoms `c1cc[nH]c1` gets when it is pasted, `n` its N, and their Kekulé bonds, turned about the N; `scale` for
 * another style's bond length. */
function pastedPyrrole(degrees: number, style: Style = documentStyle, scale = 1): MoleculeObject {
  const points = { c0: [424.9275, 528], c1: [411.9959, 510.202], c2: [391.0725, 517], n: [391.0725, 539], c4: [411.9959, 545.798] } as const;
  const [cos, sin] = [Math.cos(degrees * Math.PI / 180) * scale, Math.sin(degrees * Math.PI / 180) * scale];
  return moleculeOf(Object.entries(points).map(([id, [x, y]]) => {
    const [dx, dy] = [x - points.n[0], y - points.n[1]];
    return { id, element: id === "n" ? "N" : "C", x: points.n[0] + dx * cos + dy * sin, y: points.n[1] - dx * sin + dy * cos, formalCharge: 0 };
  }), [
    { id: "b0", fromAtomId: "c0", toAtomId: "c1", order: "single" }, { id: "b1", fromAtomId: "c1", toAtomId: "c2", order: "double" },
    { id: "b2", fromAtomId: "c2", toAtomId: "n", order: "single" }, { id: "b3", fromAtomId: "n", toAtomId: "c4", order: "single" },
    { id: "b4", fromAtomId: "c4", toAtomId: "c0", order: "double" }
  ], style);
}

/** The same molecule with its atom `id` (`n`) labelled `text` with the text tool, its own charge `formalCharge`. */
const typedAs = (molecule: MoleculeObject, text: string, formalCharge = 0, extra: Partial<MoleculeAtom> = {}, id = "n"): MoleculeObject => ({
  ...molecule, atoms: molecule.atoms.map((atom) => atom.id === id ? { id, element: text, x: atom.x, y: atom.y, formalCharge, labelLiteral: true, ...extra } : atom)
});

/** Each run's ink (`atomLabelRunClipShapes`) as one box from the label's anchor, in the order of the runs. */
const runInk = ({ layout, drawingStyle }: AtomLabelPlan) => layout.runs.map((run) => {
  const boxes = atomLabelRunClipShapes([run], drawingStyle)!.map(({ box }) => box);
  const [x, y] = [Math.min(...boxes.map((box) => box.x)), Math.min(...boxes.map((box) => box.y))];
  return { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
});
type InkBox = ReturnType<typeof runInk>[number];
const apart = (a: InkBox, b: InkBox) => Math.hypot(
  Math.max(0, a.x - b.x - b.width, b.x - a.x - a.width), Math.max(0, a.y - b.y - b.height, b.y - a.y - a.height));

/** A molecule's plans (`planMoleculeAtomLabels` plans all its atoms), made once however many of the checks below ask for them. */
const plansMade = new WeakMap<MoleculeObject, AtomLabelPlan[]>();
const plansOf = (molecule: MoleculeObject): AtomLabelPlan[] => {
  let plans = plansMade.get(molecule);
  if (!plans) plansMade.set(molecule, plans = planMoleculeAtomLabels(molecule));
  return plans;
};
const planOf = (molecule: MoleculeObject): AtomLabelPlan => plansOf(molecule).find(({ atom }) => atom.id === "n")!;

/** The `strokes` that overlap `shapes` (`strokeShapesGap` at most 0). `strokeShapesGap` samples a stroke's outline every 0.01 px, so a stroke is only
 * sampled where it comes near the box that holds the shapes: its gap to that box (`boxStrokeGap`, never more than its gap to the ink inside) is not positive. */
const strokesOn = (strokes: readonly DrawnBondStroke[], shapes: readonly AtomLabelClipShape[]): DrawnBondStroke[] => {
  const [x, y] = [Math.min(...shapes.map(({ box }) => box.x)), Math.min(...shapes.map(({ box }) => box.y))];
  const box = { x, y, width: Math.max(...shapes.map(({ box: { x: left, width } }) => left + width)) - x, height: Math.max(...shapes.map(({ box: { y: top, height } }) => top + height)) - y };
  return strokes.filter((stroke) => boxStrokeGap(box, stroke) <= 0 && strokeShapesGap(stroke, shapes) <= 0);
};

/** The same molecule with its labels centered by its style: the layout a label had before its hydrogens moved. The same object for the same
 * molecule, so that its plans and its bond lines are made once. */
const centeredMade = new WeakMap<MoleculeObject, MoleculeObject>();
const centered = (molecule: MoleculeObject): MoleculeObject => {
  let made = centeredMade.get(molecule);
  if (!made) centeredMade.set(molecule, made = { ...molecule, style: { ...molecule.style, atomLabelAlignment: "center" } });
  return made;
};

/** A label's ink from its anchor, its hydrogens' (their count's included) apart from its element's. */
function labelInk({ layout, drawingStyle }: Pick<AtomLabelPlan, "layout" | "drawingStyle">) {
  const element: AtomLabelClipShape[] = [];
  const hydrogens: AtomLabelClipShape[] = [];
  for (const run of layout.runs) {
    if (run.script === "superscript") continue;
    const advance = atomLabelRunAdvance(run, drawingStyle);
    let x = run.textAnchor === "middle" ? run.x - advance / 2 : run.textAnchor === "end" ? run.x - advance : run.x;
    for (const text of run.text) {
      const glyph: AtomLabelLayoutRun = { ...run, text, x, textAnchor: "start" };
      (text === "H" || run.script === "subscript" ? hydrogens : element).push(...atomLabelRunClipShapes([glyph], drawingStyle)!);
      x += atomLabelRunAdvance(glyph, drawingStyle);
    }
  }
  return { element, hydrogens };
}

/** How much nearer to the element's ink than to its hydrogens' the worst bond at `n` ends, in em; negative: nearer to an H.
 * `counts`: which of its bonds are read (all, as it was, or not a hydrogen bond's, whose line ends at the H). */
function drawnMargin(molecule: MoleculeObject, plan = planOf(molecule), counts: (bond: MoleculeObject["bonds"][number]) => boolean = () => true): number {
  const { element, hydrogens } = labelInk(plan);
  const own = new Map<string, boolean>(molecule.bonds.filter(counts).flatMap((bond): [string, boolean][] =>
    bond.fromAtomId === "n" ? [[bond.id, true]] : bond.toAtomId === "n" ? [[bond.id, false]] : []));
  const gap = (point: { x: number; y: number }, shapes: AtomLabelClipShape[]) => Math.min(...shapes.map((shape) => pointShapeGap(point, shape)));
  const margins = plannedBondStrokes(molecule).flatMap((line) => {
    const from = own.get(line.bondId);
    if (from === undefined) return [];
    const end = from ? { x: line.x1 - plan.anchor.x, y: line.y1 - plan.anchor.y } : { x: line.x2 - plan.anchor.x, y: line.y2 - plan.anchor.y };
    return [gap(end, hydrogens) - gap(end, element)];
  });
  expect(margins.length).toBeGreaterThanOrEqual(own.size);
  return Math.min(...margins) / plan.fontSizePx;
}

const everyDegree = Array.from({ length: 360 }, (_, degrees) => degrees);
const every = (step: number) => everyDegree.filter((degrees) => degrees % step === 0);
/** One turn about the circle in steps of `step` degrees, the first at `start`: where every degree costs too much, a step of 5, 7 or 11 with a start of
 * its own for each style, molecule or case, so that together they still cover many angles. */
const turnsFrom = (step: number, start: number) => Array.from({ length: Math.ceil(360 / step) }, (_, index) => (start + index * step) % 360);

describe("no bond ends at an implicit H", () => {
  it.each(styles)("ends both ring bonds of a pasted pyrrole at its N, turned by every degree: $name", ({ style, bondLength }) => {
    let wasWrong = 0;
    for (const degrees of everyDegree) {
      const molecule = pastedPyrrole(degrees, style, bondLength / 22);
      const plan = planOf(molecule);
      expect(plan.label).toBe("NH");
      // In the handwriting font every place falls just short of the margin at 189 degrees, by 0.002 em.
      expect(drawnMargin(molecule, plan), `at ${degrees}`).toBeGreaterThanOrEqual(margin - (style.stylePresetId === SketchStylePreset.id ? 0.002 : slack));
      if (drawnMargin(centered(molecule)) < 0) wasWrong++;
    }
    // Centered, a ring bond ended nearer to the H than to the N at most of these angles.
    expect(wasWrong).toBeGreaterThan(180);
  });

  it.each(styles)("ends two bonds 90, 108 or 120 degrees apart at N, O, S, P, Si, C and B with one H, charged or not, in steps of 11 degrees: $name", ({ style, bondLength: length, shift }) => {
    // Each element, angle between the bonds and charge turns from a start of its own, so that its 33 turns lie between those of the others.
    let start = shift;
    for (const element of ["N", "O", "S", "P", "Si", "C", "B"]) {
      for (const between of [90, 108, 120]) {
        for (const charge of [0, 1]) {
          for (const first of turnsFrom(11, start++)) {
            const molecule = star(element, 1, [first, first + between], { charge, style, length });
            expect(drawnMargin(molecule), `${element} ${charge} ${first}/${first + between}`).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it("does so with a count too, for two bonds 108 or 120 degrees apart, in steps of 7 degrees", () => {
    let start = 0;
    for (const { style, bondLength: length } of [styles[0]!, styles[2]!]) {
      for (const [hydrogens, charge] of [[2, 0], [2, 1], [3, 0]] as const) {
        for (const between of [108, 120]) {
          for (const first of turnsFrom(7, start++)) {
            const molecule = star("N", hydrogens, [first, first + between], { charge, style, length });
            expect(drawnMargin(molecule), `NH${hydrogens} ${charge} ${first}/${first + between}`).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it("takes the place its bonds come least near where they come near every one: three bonds 120 degrees apart", () => {
    // An N+ with three bonds leaves its H 60 degrees from the nearest of them at best.
    for (const first of every(30)) {
      const molecule = star("N", 1, [first, first + 120, first + 240], { charge: 1 });
      expect(drawnMargin(molecule), `at ${first}`).toBeGreaterThan(0);
      expect(drawnMargin(molecule)).toBeGreaterThan(drawnMargin(centered(molecule)));
    }
  });

  it("counts a drawn H atom as a bond", () => {
    // A hydrogen bond no longer counts as a bond here (owner decision 2026-12-23: the H points to its acceptor, see "a
    // hydrogen bond points the H to its acceptor"); a bond to a drawn H atom still does.
    const free = star("N", 1, [120, 240]);
    expect(planOf(free).labelAnchor).toBeUndefined();
    const withDrawnHydrogen = star("N", 1, [120, 240, 0], { charge: 1 });
    withDrawnHydrogen.atoms[3] = { ...withDrawnHydrogen.atoms[3]!, element: "H" };
    expect(planOf(withDrawnHydrogen).label).toMatch(/^NH\+?$/u);
    expect(drawnMargin(withDrawnHydrogen)).toBeGreaterThan(0);
    expect(drawnMargin(centered(withDrawnHydrogen))).toBeLessThan(0);
  });
});

describe("a label that was right stays where it was", () => {
  it.each(styles)("lays a label no bond came near out exactly as the centered one, in steps of 11 degrees: $name", ({ style, bondLength: length, shift }) => {
    const kept = { unmoved: 0, moved: 0 };
    // Each label turns from a start of its own, so that its 33 turns lie between those of the others.
    let start = shift;
    for (const [element, hydrogens, charge] of [["N", 1, 0], ["N", 1, 1], ["N", 2, 1], ["C", 2, 0], ["S", 1, 1], ["Si", 2, 0], ["B", 1, 0]] as const) {
      for (const directions of turnsFrom(11, start++).flatMap((first) => [[first, first + 90], [first, first + 108], [first, first + 120], [first, first + 160]])) {
        const molecule = star(element, hydrogens, directions, { charge, style, length });
        const plan = planOf(molecule);
        const before = planOf(centered(molecule));
        expect(plan.label).toBe(before.label);
        const name = `${plan.label} ${directions.join("/")}`;
        if (drawnMargin(centered(molecule), before) >= margin + slack) {
          kept.unmoved++;
          expect(plan.labelAnchor, name).toBeUndefined();
          expect(plan.layout, name).toEqual(before.layout);
          expect(plannedBondStrokes(molecule), name).toEqual(plannedBondStrokes(centered(molecule)));
        } else {
          kept.moved++;
          expect(drawnMargin(molecule, plan), name).toBeGreaterThanOrEqual(drawnMargin(centered(molecule), before) - slack);
        }
      }
    }
    // Of 924 labels (7 labels, 33 turns, 4 angles between the bonds), 67 to 97 stay as the centered one and 827 to 857 move.
    expect(kept.unmoved).toBeGreaterThan(30);
    expect(kept.moved).toBeGreaterThan(30);
  });

  it.each([
    { name: "OH", element: "O", hydrogens: 1, before: "HO", after: "OH" },
    { name: "NH2", element: "N", hydrogens: 2, before: "H2N", after: "NH2" },
    { name: "CH3", element: "C", hydrogens: 3, before: "H3C", after: "CH3" }
  ])("leaves an $name on one bond as it was, at 12 angles", ({ element, hydrogens, before, after }) => {
    for (const direction of every(30)) {
      const plan = planOf(star(element, hydrogens, [direction]));
      expect(plan.label, `at ${direction}`).toBe(direction < 90 || direction > 270 ? before : after);
      expect(plan.labelAnchor).toBeUndefined();
      expect(plan.layout).toEqual(atomLabelLayout(plan.label, plan.drawingStyle));
    }
  });

  it("leaves an explicit alignment or placement and a lone atom as they were, the letters keyed or typed", () => {
    const explicit: Partial<NativeDrawingStyle>[] = [
      { atomLabelAlignment: "left" }, { atomLabelAlignment: "center" }, { atomLabelAlignment: "right" },
      { atomLabelPlacement: "above" }, { atomLabelPlacement: "below" }
    ];
    for (const first of every(30)) {
      const directions = [first, first + 108];
      for (const own of explicit) {
        const plan = planOf(star("N", 1, directions, { style: { ...documentStyle, ...own } }));
        expect(plan.labelAnchor).toBeUndefined();
        expect(plan.layout).toEqual(atomLabelLayout("NH", plan.drawingStyle));
        for (const text of ["NH", "HN"]) {
          const typed = planOf(typedAs(star("N", 1, directions, { style: { ...documentStyle, ...own } }), text));
          expect(typed.label).toBe(text);
          expect(typed.labelAnchor).toBeUndefined();
          expect(typed.layout).toEqual(atomLabelLayout(text, typed.drawingStyle));
        }
      }
    }
    expect(planOf(star("N", 3, [])).labelAnchor).toBeUndefined();
  });
});

describe("the places the hydrogens take", () => {
  /** The label's runs as drawn: text, and where each stands from the element, in em. */
  const runsOf = ({ layout, fontSizePx }: AtomLabelPlan) => layout.runs.map(({ text, x, y, textAnchor }) =>
    ({ text, x: Number((x / fontSizePx).toFixed(3)), y: Number((y / fontSizePx).toFixed(3)), textAnchor }));

  it("puts a ring NH's H on the side away from the ring, its text the same", () => {
    const at = (degrees: number) => planOf(star("N", 1, [degrees - 60, degrees + 60]));
    // The ring lies to the left, right, top and bottom of its N.
    expect(at(180).labelAnchor).toBeUndefined();
    expect(at(0).labelAnchor).toEqual({ side: "start", length: 1, hydrogens: "left" });
    expect(at(90).labelAnchor).toEqual({ side: "start", length: 1, hydrogens: "below" });
    expect(at(270).labelAnchor).toEqual({ side: "start", length: 1, hydrogens: "above" });
    expect(every(30).map((degrees) => at(degrees).label)).toEqual(every(30).map(() => "NH"));
    expect(runsOf(at(90))).toEqual([{ text: "N", x: 0, y: 0, textAnchor: "middle" }, { text: "H", x: 0, y: 0.84, textAnchor: "middle" }]);
    expect(runsOf(at(270))).toEqual([{ text: "N", x: 0, y: 0, textAnchor: "middle" }, { text: "H", x: 0, y: -0.84, textAnchor: "middle" }]);
    const left = labelInk(at(0));
    expect(Math.max(...left.hydrogens.map(({ box }) => box.x + box.width))).toBeLessThan(Math.min(...left.element.map(({ box }) => box.x)));
  });

  it.each([
    { side: "below", directions: [30, 150], y: 0.84 }, { side: "above", directions: [210, 330], y: -1.02 }
  ] as const)("writes NH2+ on two lines, its H2 $side", ({ side, directions, y }) => {
    const molecule = star("N", 2, [...directions], { charge: 1 });
    const plan = planOf(molecule);
    const em = plan.fontSizePx;
    expect(plan.label).toBe("NH2+");
    expect(plan.labelAnchor).toEqual({ side: "start", length: 1, hydrogens: side });
    // In reading order, the element first and the charge last; the count keeps its script and its usual drop.
    expect(plan.layout.runs.map(({ text, script }) => [text, script])).toEqual([["N", "normal"], ["H", "normal"], ["2", "subscript"], ["+", "superscript"]]);
    const [n, h, count, sign] = runsOf(plan);
    expect([n, h]).toEqual([{ text: "N", x: 0, y: 0, textAnchor: "middle" }, { text: "H", x: 0, y, textAnchor: "middle" }]);
    expect(count!.x).toBeCloseTo(0.361, 3);
    expect(count!.y).toBeCloseTo(y + 0.34, 3);
    expect(count!.textAnchor).toBe("start");
    // The sign stands beside the N, off every bond by the bonds' own gap, and off the hydrogens.
    expect(Math.abs(sign!.y)).toBeLessThan(0.6);
    const strokes = plannedBondStrokes(molecule);
    const signShapes = chargeSignShapesOnPage(plan);
    for (const stroke of strokes) {
      expect(strokeShapesGap(stroke, signShapes)).toBeGreaterThanOrEqual(atomLabelBondGapPx(plan.drawingStyle, plan.drawingStyle, plan.drawingStyle.atomLabelBondClearancePx) - 0.01);
    }
    const boxes = runInk(plan);
    expect(boxes).toHaveLength(4);
    for (const other of boxes.slice(0, 3)) expect(apart(boxes[3]!, other) / em).toBeGreaterThan(0.05);
    // The letters' ink does not touch, and the two lines read as one label.
    expect(apart(boxes[0]!, boxes[1]!) / em).toBeGreaterThan(0.09);
    expect(apart(boxes[0]!, boxes[1]!) / em).toBeLessThan(0.32);
    expect(apart(boxes[0]!, boxes[2]!) / em).toBeGreaterThan(0.04);
    // The bounds enclose every run's ink, as this module draws it and as it is measured for marks and page fit.
    const { bounds } = plan.layout;
    for (const box of [...boxes, ...atomLabelInkBoxes(plan)]) {
      expect(box.x).toBeGreaterThanOrEqual(bounds.x);
      expect(box.y).toBeGreaterThanOrEqual(bounds.y);
      expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
      expect(box.y + box.height).toBeLessThanOrEqual(bounds.y + bounds.height);
    }
  });

  it("keeps two uncounted lines 0.1 to 0.12 em apart", () => {
    for (const element of ["N", "O", "S", "P", "Si", "C", "B"]) {
      for (const directions of [[30, 150], [210, 330]]) {
        const plan = planOf(star(element, 1, directions));
        const [symbol, hydrogen] = runInk(plan);
        const [upper, lower] = symbol!.y < hydrogen!.y ? [symbol!, hydrogen!] : [hydrogen!, symbol!];
        const between = (lower.y - upper.y - upper.height) / plan.fontSizePx;
        expect(between, `${element} ${directions.join("/")}`).toBeGreaterThan(0.095);
        expect(between, `${element} ${directions.join("/")}`).toBeLessThan(0.125);
      }
    }
  });

  it("keeps a moved label's charge sign off its bonds and its hydrogens, in steps of 5 degrees", () => {
    let moved = 0;
    let start = 0;
    for (const { style, bondLength: length } of [styles[0]!, styles[3]!]) {
      for (const hydrogens of [1, 2]) {
        for (const first of turnsFrom(5, start++)) {
          const molecule = star("N", hydrogens, [first, first + 120], { charge: 1, style, length });
          const plan = planOf(molecule);
          expect(plan.layout.runs.at(-1)!.text).toBe("+");
          if (!plan.labelAnchor?.hydrogens) continue;
          moved++;
          const sign = chargeSignShapesOnPage(plan);
          const least = Math.min(...plannedBondStrokes(molecule).map((stroke) => strokeShapesGap(stroke, sign)));
          expect(least, `NH${hydrogens}+ at ${first}`).toBeGreaterThanOrEqual(
            atomLabelBondGapPx(plan.drawingStyle, plan.drawingStyle, plan.drawingStyle.atomLabelBondClearancePx) - 0.01);
          const boxes = runInk(plan);
          for (const box of boxes.slice(0, -1)) {
            expect(apart(boxes.at(-1)!, box) / plan.fontSizePx, `NH${hydrogens}+ at ${first}`).toBeGreaterThan(0.05);
          }
        }
      }
    }
    // Of 288 labels (2 styles, 2 counts, 72 turns), 203 are moved.
    expect(moved).toBeGreaterThan(144);
  });

  it("never writes a mass number's hydrogens before it", () => {
    const places = new Set<string>();
    for (const first of every(5)) {
      const molecule = star("N", 1, [first, first + 120], { atom: { isotope: 15 } });
      const plan = planOf(molecule);
      expect(plan.label).toBe("15NH");
      expect(plan.layout.runs[0]).toMatchObject({ text: "15", script: "superscript" });
      expect(plan.labelAnchor?.hydrogens).not.toBe("left");
      places.add(plan.labelAnchor?.hydrogens ?? (plan.labelAnchor ? "right" : "centered"));
      expect(drawnMargin(molecule, plan), `at ${first}`).toBeGreaterThanOrEqual(drawnMargin(centered(molecule)) - slack);
    }
    expect([...places].sort()).toEqual(["above", "below", "centered", "right"]);
  });

  it("leaves an element at its file's text position where it is, and moves only its H", () => {
    const labelOffset = { x: 0.6, y: -0.4 };
    let moved = 0;
    for (const first of every(10)) {
      const directions = [first, first + 108];
      const molecule = star("N", 1, directions, { atom: { labelOffset } });
      const plan = planOf(molecule);
      expect(plan.anchor.x).toBeCloseTo(200.6, 9);
      expect(plan.anchor.y).toBeCloseTo(199.6, 9);
      // The N's ink is where it was: centered on the position, with its H to the right.
      const inPlace = { ...plan, layout: atomLabelLayout("NH", plan.drawingStyle, { side: "start", length: 1 }) };
      const [was, now] = [labelInk(inPlace).element, labelInk(plan).element];
      expect(now).toHaveLength(was.length);
      now.forEach(({ box }, index) => {
        expect(box.x).toBeCloseTo(was[index]!.box.x, 6);
        expect(box.y).toBeCloseTo(was[index]!.box.y, 6);
      });
      if (drawnMargin(molecule, plan) < margin - slack) throw new Error(`a bond comes near the H at ${first}`);
      if (plan.labelAnchor?.hydrogens) moved++;
      else expect(plan.layout).toEqual(inPlace.layout);
    }
    expect(moved).toBeGreaterThan(5);
    expect(moved).toBeLessThan(30);
  });

  it("leaves both ordinary and hydrogen-bonded labels at their file's text position where the N's ink is off the atom", () => {
    let checked = 0;
    for (const first of every(15)) for (const px of [6, 8, 12]) for (let direction = 0; direction < 8; direction++) {
      const angle = direction * Math.PI / 4;
      const labelOffset = { x: px * Math.cos(angle), y: px * Math.sin(angle) };
      const plain = star("N", 1, [first, first + 108], { atom: { labelOffset } });
      const bare = { ...planOf(plain), layout: atomLabelLayout("N", planOf(plain).drawingStyle) };
      const box = atomLabelInkBoxes(bare)[0]!;
      const x = -labelOffset.x, y = -labelOffset.y;
      if (x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) continue;
      for (const molecule of [plain, withAcceptor(plain, first + 54 + 180)]) {
        expect(asDrawn(molecule), `${px} px at ${direction * 45}, bonds at ${first}`)
          .toEqual(asDrawn(centered(molecule)));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it("the H never gets a place without a click area: an isotope, or an atom with only a hydrogen bond, keeps main's label at any file's text position", () => {
    const offsets = [0, 0.6, 3, 6, 12].flatMap((px) => every(45).map((degrees) => ({ x: px * Math.cos(degrees * Math.PI / 180), y: px * Math.sin(degrees * Math.PI / 180) })));
    for (const labelOffset of offsets) for (const degrees of every(45)) {
      const where = `(${labelOffset.x}, ${labelOffset.y}), at ${degrees}`;
      const drawnAs = (molecule: MoleculeObject, label: string, anchor?: object) => {
        const plan = planOf(molecule);
        expect([plan.label, plan.labelAnchor], where).toEqual([label, anchor]);
        expect(asDrawn(molecule), where).toEqual(asDrawn(centered(molecule)));
      };
      for (const [hydrogens, charge, label] of [[1, 0, "15NH"], [2, 1, "15NH2+"]] as const) {
        const isotope = star("N", hydrogens, [degrees, degrees + 108], { charge, atom: { isotope: 15, labelOffset } });
        drawnAs(isotope, label);
        drawnAs(withAcceptor(isotope, degrees + 234), label);
      }
      // With the acceptor to the right main writes the hydrogens first, centered; else the element on the file's position.
      const right = [0, 45, 315].includes(degrees);
      for (const [element, hydrogens, before, after] of [["O", 2, "H2O", "OH2"], ["N", 3, "H3N", "NH3"]] as const) {
        const alone = withAcceptor(star(element, hydrogens, [], { atom: { labelOffset } }), degrees);
        if (right) drawnAs(alone, before);
        else drawnAs(alone, after, { side: "start", length: 1 });
      }
    }
  });

  it("changes nothing in the molecule", () => {
    const molecule = pastedPyrrole(90);
    const before = JSON.stringify(molecule);
    planMoleculeAtomLabels(molecule);
    plannedBondStrokes(molecule);
    expect(JSON.stringify(molecule)).toBe(before);
  });
});

// ---- The choice among places: farthest from the bonds, a passing place over a failing one, the lines a bond draws ------

/** The places an element's hydrogens may take (`hydrogenSideAnchor`), and the direction each puts them in from the
 * element, in degrees counter-clockwise from the right as `star` takes its bonds. */
const places = ["centered", "right", "left", "below", "above"] as const;
type Place = (typeof places)[number];
const hydrogenDirection: Record<Place, number> = { centered: 0, right: 0, left: 180, below: 270, above: 90 };
const placeOf = (plan: AtomLabelPlan): Place => plan.labelAnchor?.hydrogens ?? (plan.labelAnchor ? "right" : "centered");

const floorPage = createEmptyDocument({ title: "bond floor places", now: "2026-12-29T00:00:00.000Z" }).pages[0]!;

/**
 * Whether every bond of the atom keeps its floor (3 pt or a fifth of the bond, whichever is more, never more than the bond)
 * with its label's hydrogens at `place`, measured here and read from none of the floor's own readings: the label laid out at
 * the place, its sign kept off the molecule's bonds, the bonds drawn for it by the page renderer (`planPageSvgRender`, given
 * these label plans), and what stays of each bond's primary lines past every label's glyph ink.
 */
function placeKeepsFloor(molecule: MoleculeObject, atomId: string, place: Place): boolean {
  const plans = planMoleculeAtomLabels(molecule);
  const plan = plans.find(({ atom }) => atom.id === atomId)!;
  const { atom, drawingStyle } = plan;
  const symbol = atom.element, mass = `${atom.isotope ?? ""}`;
  const charge = plan.charge ?? splitAtomLabelCharge(plan.label).charge ?? "";
  const hydrogens = plan.label.slice(mass.length, plan.label.length - charge.length).replace(symbol, "");
  const label = `${mass}${symbol}${hydrogens}${charge}`;
  const anchor = place === "centered" ? undefined
    : { side: "start" as const, length: symbol.length, ...(place === "right" ? (mass ? { massNumber: true as const } : {}) : { hydrogens: place }) };
  const atomById = new Map(molecule.atoms.map((each) => [each.id, each]));
  const layout = atomLabelLayout(label, drawingStyle, anchor, atomLabelBondDirections(atom, molecule.bonds, atomById, drawingStyle, { molecule }),
    undefined, plan.charge);
  const offset = atomLabelAnchorOffset(atom, label, drawingStyle, layout);
  const placed: AtomLabelPlan = { ...plan, label, labelAnchor: anchor, layout, anchorOffset: offset, anchor: { x: atom.x + offset.x, y: atom.y + offset.y } };
  const drawn = plans.map((each) => each === plan ? placed : each);
  const ink = drawn.flatMap((each) => (atomLabelRunClipShapes(each.layout.runs, each.drawingStyle) ?? [{ box: each.layout.bounds }])
    .map(({ box }) => ({ x: box.x + each.anchor.x, y: box.y + each.anchor.y, width: box.width, height: box.height })));
  const visible = new Map<string, number>();
  const visit = (fragment: PageSvgElementFragment, bondId?: string, segment?: string) => {
    const own = fragment.attrs["data-bond-id"] === undefined ? bondId : String(fragment.attrs["data-bond-id"]);
    const part = fragment.attrs["data-bond-segment"] === undefined ? segment : String(fragment.attrs["data-bond-segment"]);
    if (own !== undefined && part === "primary" && fragment.tag === "line" && String(fragment.attrs.class ?? "").includes("native-bond-line")) {
      const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((key) => Number(fragment.attrs[key])) as [number, number, number, number];
      const length = Math.hypot(x2 - x1, y2 - y1);
      // Each box's span of the line, then the length no span covers.
      const spans = ink.flatMap((box): [number, number][] => {
        let [low, high] = [0, 1];
        for (const [from, step, min, max] of [[x1, x2 - x1, box.x, box.x + box.width], [y1, y2 - y1, box.y, box.y + box.height]] as const) {
          if (Math.abs(step) < 1e-9) {
            if (from < min || from > max) return [];
            continue;
          }
          const [first, second] = [(min - from) / step, (max - from) / step];
          [low, high] = [Math.max(low, Math.min(first, second)), Math.min(high, Math.max(first, second))];
        }
        return high > low ? [[low, high]] : [];
      }).sort((left, right) => left[0] - right[0]);
      let [covered, end] = [0, 0];
      for (const [low, high] of spans) {
        if (high > Math.max(end, low)) covered += high - Math.max(end, low);
        end = Math.max(end, high);
      }
      visible.set(own, (visible.get(own) ?? 0) + length * (1 - covered));
    }
    for (const child of fragment.children) if (child.kind === "element") visit(child, own, part);
  };
  const rendered = planPageSvgRender({ ...floorPage, objects: [molecule] }, { atomLabelPlans: new Map([[molecule.id, drawn]]) });
  for (const fragment of rendered.fragments) if (fragment.kind === "element") visit(fragment);
  return molecule.bonds.filter((bond) => bond.fromAtomId === atomId || bond.toAtomId === atomId).every((bond) => {
    const [from, to] = [atomById.get(bond.fromAtomId)!, atomById.get(bond.toAtomId)!];
    const full = Math.hypot(to.x - from.x, to.y - from.y);
    return (visible.get(bond.id) ?? 0) + 1e-7 >= Math.min(full, Math.max(4, full / 5));
  });
}

/**
 * The places the bond floor leaves (P1 of 1.2.7): where some place keeps every bond of the atom at its floor, only those,
 * since a place that leaves a bond less is out while another keeps it; where none does, every place, and the label stays
 * where the rules before the floor put it. The rules these tests check choose among the places the floor leaves. Measured
 * from the page (`placeKeepsFloor`), so a planner that read a place wrongly is not taken at its word.
 */
function floorPlaces(molecule: MoleculeObject, atomId = "n"): Place[] {
  const massed = molecule.atoms.find((atom) => atom.id === atomId)!.isotope !== undefined;
  const kept = places.filter((place) => !(massed && place === "left") && placeKeepsFloor(molecule, atomId, place));
  return kept.length ? kept : [...places];
}

/**
 * How much nearer to the element's ink than to its hydrogens' a bond leaving at each of `degrees` would end, in em,
 * were the label's hydrogens at `place`: worked out here from the glyph ink alone, one line a stroke wide per bond, ended
 * where its band stops (a mass number's ink stops it; only the element's own letters count as the element).
 */
function marginAtPlace(plan: AtomLabelPlan, place: Place, degrees: readonly number[], massNumber = false): number {
  const { drawingStyle } = plan;
  const anchor = place === "centered" ? undefined
    : { side: "start" as const, length: plan.atom.element.length, ...(place === "right" ? (massNumber ? { massNumber: true as const } : {}) : { hydrogens: place }) };
  const layout = atomLabelLayout(plan.label, drawingStyle, anchor);
  const { element, hydrogens } = labelInk({ layout, drawingStyle });
  const mass = layout.runs.filter((run) => run.script === "superscript" && /^\d+$/u.test(run.text))
    .flatMap((run) => atomLabelRunClipShapes([run], drawingStyle)!);
  const halfWidth = drawingStyle.bondStrokeWidthPx / 2;
  const gap = atomLabelBondGapPx(drawingStyle, drawingStyle, drawingStyle.atomLabelBondClearancePx);
  let least = Number.POSITIVE_INFINITY;
  for (const angle of degrees) {
    const direction = { x: Math.cos(angle * Math.PI / 180), y: -Math.sin(angle * Math.PI / 180) };
    let reach = 0;
    for (const shape of [...element, ...hydrogens, ...mass]) reach = Math.max(reach, bandReachIntoClipShape(shape, direction, -halfWidth, halfWidth, gap));
    const end = { x: direction.x * reach, y: direction.y * reach };
    const toInk = (shapes: AtomLabelClipShape[]) => Math.min(...shapes.map((shape) => pointShapeGap(end, shape)));
    least = Math.min(least, toInk(hydrogens) - toInk(element));
  }
  return least / plan.fontSizePx;
}

/** The presets' own styles: the test's five fonts, and the RSC journal style. */
const presetStyles = [...styles, { name: "the RSC journal style", style: styleOf(RscJournalStylePreset), bondLength: RscJournalStylePreset.drawing.bondLengthPx, shift: 5 }];

describe("the hydrogens go where they are farthest from the bonds", () => {
  it("writes the H of a pyridinium N+ at the left corner of its ring outside it, with 30 px labels", () => {
    // The ring lies to the right: its bonds leave at +60 and -60 degrees. Beside the N the H and the sign stood inside it.
    const molecule = star("N", 1, [60, 300], { charge: 1, style: { ...documentStyle, atomLabelFontSizePx: 30 } });
    const plan = planOf(molecule);
    expect(plan.label).toBe("NH+");
    expect(plan.labelAnchor).toEqual({ side: "start", length: 1, hydrogens: "left" });
    const { element, hydrogens } = labelInk(plan);
    expect(Math.max(...hydrogens.map(({ box }) => box.x + box.width))).toBeLessThan(Math.min(...element.map(({ box }) => box.x)));
    expect(drawnMargin(molecule, plan)).toBeGreaterThan(0.4);
    // After it, with both bonds still ending at the N, the H was 0.11 em farther from them than the margin asks.
    expect(marginAtPlace(plan, "right", [60, 300])).toBeGreaterThanOrEqual(margin);
    expect(marginAtPlace(plan, "right", [60, 300])).toBeLessThan(marginAtPlace(plan, "left", [60, 300]) - margin / 2);
  });

  it.each(presetStyles)("never writes the H between two bonds 108 or 120 degrees apart while a place outside passes, at 0.5 to 2 times the label size, in steps of 11 degrees: $name", ({ style, bondLength, shift }) => {
    const size = style.atomLabelFontSizePx as number;
    // Each size, angle between the bonds and label turns from a start of its own, so that its 33 turns lie between those of the others.
    let start = shift;
    for (const factor of [0.5, 1, 1.5, 2]) {
      for (const spread of [108, 120]) {
        for (const [element, hydrogens, charge] of [["N", 1, 0], ["N", 1, 1], ["N", 2, 1], ["O", 1, 1], ["S", 1, 1], ["P", 1, 0], ["Si", 1, 0], ["C", 1, 0], ["B", 1, 0]] as const) {
          for (const first of turnsFrom(11, start++)) {
            const molecule = star(element, hydrogens, [first, first + spread], { charge, style: { ...style, atomLabelFontSizePx: size * factor }, length: bondLength });
            const plan = planOf(molecule);
            const inside = (direction: number) => ((direction - first) % 360 + 360) % 360 > 0 && ((direction - first) % 360 + 360) % 360 < spread;
            if (!inside(hydrogenDirection[placeOf(plan)])) continue;
            // Only among the places the bond floor leaves: an H outside that leaves a bond below its floor (the 2x bold OH+ with its
            // bonds at 28 and 136 degrees: below it, the sign left 0.15 pt of the bond at 28) is out where the place taken keeps it.
            const allowed = floorPlaces(molecule);
            expect(allowed, `${placeOf(plan)} between ${first}/${first + spread}, ${element}H${hydrogens} ${charge}, x${factor}`).toContain(placeOf(plan));
            for (const other of places.filter((place) => !inside(hydrogenDirection[place]) && allowed.includes(place))) {
              expect(marginAtPlace(plan, other, [first, first + spread]),
                `${placeOf(plan)} between ${first}/${first + spread}, ${other} outside, ${element}H${hydrogens} ${charge}, x${factor}`).toBeLessThan(margin - 1e-6);
            }
          }
        }
      }
    }
  });
});

describe("a place that passes beats one that does not", () => {
  it("takes above where below is preferred and fails: bonds at 150 and 323 degrees", () => {
    const molecule = star("N", 1, [150, 323]);
    const plan = planOf(molecule);
    expect(plan.labelAnchor).toEqual({ side: "start", length: 1, hydrogens: "above" });
    expect(drawnMargin(molecule, plan)).toBeGreaterThanOrEqual(margin - slack);
    // Below is 0.05 em better by the old preference, and a hair short of the margin: 0.054 against 0.101.
    expect(marginAtPlace(plan, "below", [150, 323])).toBeLessThan(margin);
    expect(marginAtPlace(plan, "above", [150, 323])).toBeGreaterThanOrEqual(margin);
    expect(marginAtPlace(plan, "above", [150, 323])).toBeLessThan(marginAtPlace(plan, "below", [150, 323]) + margin / 2);
  });

  it.each(presetStyles)("never takes a place that fails while another passes, for two bonds 45 to 173 degrees apart, in steps of 5 degrees: $name", ({ style, bondLength, shift }) => {
    for (const [index, spread] of [45, 60, 72, 90, 108, 120, 135, 150, 160, 173].entries()) {
      for (const first of turnsFrom(5, shift + index)) {
        const molecule = star("N", 1, [first, first + spread], { style, length: bondLength });
        const plan = planOf(molecule);
        const chosen = marginAtPlace(plan, placeOf(plan), [first, first + spread]);
        if (chosen >= margin - 1e-6) continue;
        for (const other of places) {
          expect(marginAtPlace(plan, other, [first, first + spread]),
            `${placeOf(plan)} at ${chosen.toFixed(3)}, ${other}, bonds ${first}/${first + spread}`).toBeLessThan(margin + 1e-6);
        }
      }
    }
  });
});

describe("a bond's lines count, not its path alone", () => {
  /** `c1cc[nH+]c1`'s ring N: a charged N with a hydrogen at a vertex of a regular ring, its bonds in the ring's Kekulé order
   * (the bond after the N double), the ring turned `degrees` about the N. */
  function ringNH(size: 5 | 6, degrees: number, style: Style, length: number): MoleculeObject {
    const radius = length / (2 * Math.sin(Math.PI / size));
    const atoms = Array.from({ length: size }, (_, index): MoleculeAtom => {
      const angle = (180 + degrees + index * 360 / size) * Math.PI / 180, turn = (180 + degrees) * Math.PI / 180;
      return { id: index === 0 ? "n" : `c${index}`, element: index === 0 ? "N" : "C", x: 300 + radius * (Math.cos(angle) - Math.cos(turn)),
        y: 300 - radius * (Math.sin(angle) - Math.sin(turn)), formalCharge: index === 0 ? 1 : 0, ...(index === 0 ? { hydrogenCount: 1, labelVisible: true } : {}) };
    });
    return moleculeOf(atoms, atoms.map((atom, index) => ({ id: `b${index}`, fromAtomId: atom.id, toAtomId: atoms[(index + 1) % size]!.id,
      order: index % 2 === 0 && !(size === 5 && index === 4) ? "double" as const : "single" as const })), style);
  }

  it("keeps the H of C[NH+]=C off the second line of its double bond", () => {
    // The double bond leaves at 65 degrees, the single bond at 185. Its second line ended 0.197 em from the H and 0.233
    // from the N, the H after the N, where its path alone ends well clear.
    const molecule = star("N", 1, [65, 185], { charge: 1, orders: ["double", "single"] });
    const plan = planOf(molecule);
    expect(plan.label).toBe("NH+");
    expect(plannedBondStrokes(molecule).filter((line) => line.bondId === "b0")).toHaveLength(2);
    expect(plan.labelAnchor).toEqual({ side: "start", length: 1, hydrogens: "below" });
    expect(drawnMargin(molecule, plan)).toBeCloseTo(0.314, 2);
    expect(drawnMargin(molecule, plan)).toBeGreaterThanOrEqual(margin);
  });

  it("reads the side a double bond's record names, whichever way it was drawn", () => {
    for (const side of ["left", "right"]) {
      const molecule = star("N", 1, [65, 173], { charge: 1, orders: ["double", "single"], sides: [side] });
      expect(plannedBondStrokes(molecule).filter((line) => line.bondId === "b0"), side).toHaveLength(2);
      expect(drawnMargin(molecule), side).toBeGreaterThanOrEqual(margin - slack);
    }
  });

  it.each(styles)("ends both lines of a double bond at the element, centered by default or by choice, for two bonds 90 or 108 degrees apart, in steps of 11 degrees: $name", ({ style, bondLength: length, shift }) => {
    let start = shift;
    for (const spread of [90, 108]) {
      for (const orders of [["double", "single"], ["single", "double"]] as const) {
        for (const side of [undefined, "center"]) {
          for (const first of turnsFrom(11, start++)) {
            const molecule = star("N", 1, [first, first + spread], { charge: 1, style, length, orders: [...orders], sides: orders.map((order) => order === "double" ? side : undefined) });
            // The handwriting font falls a hair short in places, as the pasted pyrrole does.
            expect(drawnMargin(molecule), `${orders[0]} ${side} ${first}/${first + spread}`).toBeGreaterThanOrEqual(margin - (style.stylePresetId === SketchStylePreset.id ? 0.006 : slack));
          }
        }
      }
    }
  });

  it.each(styles)("ends the ring bonds of a charged N-H whose ring bond is double at the N, the ring turned in steps of 7 degrees: $name", ({ style, bondLength, shift }) => {
    for (const size of [5, 6] as const) {
      for (const degrees of turnsFrom(7, shift + (size === 6 ? 3 : 0))) {
        const molecule = ringNH(size, degrees, style, bondLength);
        expect(plannedBondStrokes(molecule).filter((line) => line.bondId === "b0")).toHaveLength(2);
        expect(drawnMargin(molecule), `${size}-ring at ${degrees}`).toBeGreaterThanOrEqual(margin - (style.stylePresetId === SketchStylePreset.id ? 0.002 : slack));
      }
    }
  });

  it.each(styles)("draws a typed NH+ beside a ring's double bond as the keyed one, at 24 angles: $name", ({ style, bondLength }) => {
    const places = new Set<Place>();
    for (const size of [5, 6] as const) {
      for (const degrees of every(15)) {
        const keyed = ringNH(size, degrees, style, bondLength);
        places.add(placeOf(planOf(keyed)));
        for (const [text, charge] of [["NH", 1], ["HN", 1], ["NH+", 0], ["HN+", 0]] as const) {
          expect(asDrawn(typedAs(keyed, text, charge)), `${text} ${charge}, ${size}-ring at ${degrees}`).toEqual(asDrawn(keyed));
        }
      }
    }
    expect(places.size).toBeGreaterThan(3);
  });

  it.each(styles)("keeps the centered label wherever the lines a double bond draws end at the element, in steps of 11 degrees: $name", ({ style, bondLength: length, shift }) => {
    let kept = 0;
    let start = shift;
    for (const spread of [90, 108, 120]) {
      for (const orders of [["double", "single"], ["single", "double"]] as const) {
        for (const side of [undefined, "left", "right"]) {
          for (const first of turnsFrom(11, start++)) {
            const molecule = star("N", 1, [first, first + spread], { charge: 1, style, length, orders: [...orders], sides: orders.map((order) => order === "double" ? side : undefined) });
            const before = planOf(centered(molecule));
            if (drawnMargin(centered(molecule), before) < margin + slack) continue;
            kept++;
            const plan = planOf(molecule);
            expect(plan.labelAnchor, `${orders[0]} ${side} ${first}/${first + spread}`).toBeUndefined();
            expect(plan.layout).toEqual(before.layout);
          }
        }
      }
    }
    // Of 594 drawings (3 angles, 2 orders, 3 sides, 33 turns), 39 to 58 keep the centered label.
    expect(kept).toBeGreaterThan(25);
  });
});

describe("a mass number stops a bond but is not the element", () => {
  it("measures a 15N's bonds to its own letters: bonds at 340 and 130 degrees", () => {
    // Above, the bond at 340 degrees ended 0.709 em from the N and 0.456 from the H, near the "15".
    const molecule = star("N", 1, [340, 130], { atom: { isotope: 15 } });
    const plan = planOf(molecule);
    expect(plan.label).toBe("15NH");
    expect(plan.labelAnchor).toEqual({ side: "start", length: 1, hydrogens: "below" });
    expect(drawnMargin(molecule, plan)).toBeGreaterThanOrEqual(margin);
    expect(marginAtPlace(plan, "above", [340, 130], true)).toBeLessThan(margin);
    expect(marginAtPlace(plan, "below", [340, 130], true)).toBeGreaterThanOrEqual(margin);
  });

  it("never takes a place that fails while another passes, for an isotope's label: bonds 90 to 173 degrees apart, in steps of 5 degrees", () => {
    let start = 0;
    for (const [element, hydrogens, isotope] of [["N", 1, 15], ["C", 1, 13], ["O", 1, 18]] as const) {
      for (const spread of [90, 120, 150, 173]) {
        for (const first of turnsFrom(5, start++)) {
          const molecule = star(element, hydrogens, [first, first + spread], { atom: { isotope } });
          const plan = planOf(molecule);
          expect(plan.labelAnchor?.hydrogens).not.toBe("left");
          const chosen = marginAtPlace(plan, placeOf(plan), [first, first + spread], true);
          // Only among the places the bond floor leaves: with its bonds at 136 and 256 degrees 15NH's H to the right leaves the bond
          // at 136 3.29 pt of its 3.30 pt floor, so the H above is taken, a bond ending at it.
          const allowed = floorPlaces(molecule);
          expect(allowed, `${isotope}${element}H: bonds ${first}/${first + spread}`).toContain(placeOf(plan));
          if (chosen >= margin - 1e-6) continue;
          for (const other of places.filter((place) => place !== "left" && allowed.includes(place))) {
            expect(marginAtPlace(plan, other, [first, first + spread], true),
              `${isotope}${element}H: ${placeOf(plan)} at ${chosen.toFixed(3)}, ${other}, bonds ${first}/${first + spread}`).toBeLessThan(margin + 1e-6);
          }
        }
      }
    }
  });
});

describe("a label that is not an element's own keeps the layout it had", () => {
  it("lays a group label that begins with a mass number out centered, whatever anchor it carries", () => {
    // `anchoredAtomLabelLayout` put the mass number before the characters on the atom for every label that began with
    // one, which moved "13CH3O" and the like off the centered layout they were laid out in.
    for (const preset of [DocumentStylePreset, Acs1996StylePreset, SketchStylePreset]) {
      const style = nativeDrawingStyleFromObjectStyle(styleOf(preset));
      for (const label of ["13CH3O", "13CH3", "15NH2", "13CO2Me", "2H3C", "18OH", "13CN", "15NHBoc", "13CH3+", "15NH2+"]) {
        for (const length of [1, 2, 3]) {
          expect(atomLabelLayout(label, style, { side: "start", length }), `${label} from the start, ${length}`).toEqual(atomLabelLayout(label, style));
        }
      }
    }
  });

  it("puts the mass number of an element's own label before its element on the atom", () => {
    const style = nativeDrawingStyleFromObjectStyle(documentStyle);
    const layout = atomLabelLayout("15NH", style, { side: "start", length: 1, massNumber: true });
    expect(layout.runs.map(({ text, textAnchor }) => [text, textAnchor])).toEqual([["15", "end"], ["NH", "start"]]);
    const [mass, letters] = layout.runs;
    expect(mass!.x).toBeLessThan(letters!.x);
    // The N is the atom's: centered on it, as the bare element is.
    expect(letters!.x + atomLabelRunAdvance({ text: "N", script: "normal" }, style) / 2).toBeCloseTo(0, 6);
  });

  it("lays out a typed label and a group label as it did, whatever its atom's bonds", () => {
    for (const element of ["13CH3O", "15NH2", "2H3C", "13CO2Me", "OMe"]) {
      for (const directions of [[0], [180], [60, 300], [90, 210, 330]]) {
        for (const literal of [false, true]) {
          for (const isotope of [undefined, 15]) {
            const molecule = star(element, 0, directions, { atom: { labelLiteral: literal, hydrogenCount: undefined, ...(isotope ? { isotope } : {}) } });
            const plan = planOf(molecule);
            const startAnchored = plan.labelAnchor?.side === "start" && /^\d/u.test(plan.label);
            expect(plan.labelAnchor?.massNumber, `${element} ${directions.join("/")} ${literal} ${isotope}`).toBeUndefined();
            expect(plan.layout, `${element} ${directions.join("/")} ${literal} ${isotope}`).toEqual(
              atomLabelLayout(plan.label, plan.drawingStyle, startAnchored ? undefined : plan.labelAnchor));
          }
        }
      }
    }
  });
});

// ---- A hydrogen bond points the H to its acceptor (owner decision 2026-12-23) --------------------------------------------

/**
 * `molecule` with an atom `id` `distance` px from the N at `degrees` (counter-clockwise from the right, as `star` takes
 * its bonds), hydrogen-bonded to it by `order`. By default an O with no H of its own to give (its count stated 0).
 */
function withAcceptor(molecule: MoleculeObject, degrees: number, { hydrogens = 0, order = "hydrogen", distance = 44, id = "a", element = "O", atom = {}, display }:
  { hydrogens?: number; order?: MoleculeObject["bonds"][number]["order"]; distance?: number; id?: string; element?: string; atom?: Partial<MoleculeAtom>;
    display?: NonNullable<MoleculeObject["bonds"][number]["display"]> } = {}): MoleculeObject {
  const angle = degrees * Math.PI / 180;
  return { ...molecule,
    atoms: [...molecule.atoms, { id, element, formalCharge: 0, hydrogenCount: hydrogens, x: 200 + distance * Math.cos(angle), y: 200 - distance * Math.sin(angle), ...atom }],
    bonds: [...molecule.bonds, { id: `h${id}`, fromAtomId: "n", toAtomId: id, order, ...(display ? { display } : {}) } as MoleculeObject["bonds"][number]] };
}

/** How much nearer to the H than to the element the hydrogen bond `id`'s drawn line ends at `n`'s label, in em; negative: nearer the element. */
function lineAtH(molecule: MoleculeObject, plan = planOf(molecule), id = "ha"): number {
  const { element, hydrogens } = labelInk(plan);
  const line = plannedBondStrokes(molecule).find((stroke) => stroke.bondId === id)!;
  const end = { x: line.x1 - plan.anchor.x, y: line.y1 - plan.anchor.y };
  const gap = (shapes: AtomLabelClipShape[]) => Math.min(...shapes.map((shape) => pointShapeGap(end, shape)));
  return (gap(element) - gap(hydrogens)) / plan.fontSizePx;
}
const ordinaryMargin = (molecule: MoleculeObject, plan = planOf(molecule)) => drawnMargin(molecule, plan, (bond) => bond.order !== "hydrogen");

/** The ring N of a five-ring turned by `first`: its two bonds 108 degrees apart, and the direction straight out of the N. */
const ringN = (first: number, options: Parameters<typeof star>[3] = {}) => ({ molecule: star("N", 1, [first, first + 108], options), directions: [first, first + 108], out: first + 54 + 180 });

describe("a hydrogen bond points the H to its acceptor", () => {
  const offsets = [0, 30, -30, 60, -60];

  it.each([styles[0]!, styles[3]!])("takes, of the places where every ordinary bond ends at the element, the one where the dashed line ends most at the H: a ring N, turned by every 15 degrees: $name", ({ style, bondLength: length }) => {
    const kept = { centered: 0, moved: 0, ordinaryOnly: 0 };
    let atH = 0, total = 0;
    for (const first of every(15)) for (const offset of offsets) {
      const { molecule: ring, directions, out } = ringN(first, { style, length });
      const molecule = withAcceptor(ring, out + offset);
      const plan = planOf(molecule);
      const name = `ring at ${first}, acceptor ${offset} off`;
      expect(plan.label, name).toBe("NH");
      // A place's margins by the ink alone, apart from the code under test.
      const own = (place: Place) => marginAtPlace(plan, place, directions);
      const line = (place: Place) => -marginAtPlace(plan, place, [out + offset]);
      const passing = places.filter((place) => own(place) >= margin - 1e-6);
      if (own("centered") >= margin - 1e-6 && line("centered") >= margin - 1e-6) {
        // Right today, so it stays: the label as it was.
        expect(plan.labelAnchor, name).toBeUndefined();
        expect(plan.layout, name).toEqual(planOf(centered(molecule)).layout);
        kept.centered++;
      } else if (passing.length > 0) {
        // Every ordinary bond ends at the element, and the dashed line at the H as clearly as any such place gives it.
        expect(passing, name).toContain(placeOf(plan));
        expect(line(placeOf(plan)), name).toBeGreaterThanOrEqual(Math.max(...passing.map(line)) - 1e-6);
        expect(ordinaryMargin(molecule, plan), name).toBeGreaterThanOrEqual(margin - 0.002);
        kept.moved++;
      } else {
        // No place has every ordinary bond end at the element: the ordinary bonds come first, as they alone would have it.
        expect(plan.labelAnchor, name).toEqual(planOf(ring).labelAnchor);
        kept.ordinaryOnly++;
      }
      // An ordinary bond never ends at the H where a place was free for it.
      if (passing.length > 0) expect(ordinaryMargin(molecule, plan), name).toBeGreaterThan(0);
      total++;
      if (lineAtH(molecule, plan) >= margin - 0.002) atH++;
    }
    expect(kept.centered).toBeGreaterThan(5);
    expect(kept.moved).toBeGreaterThan(40);
    // The dashed line ends at the H in most of the 120 drawings; on the commit before this rule it did in 16.
    expect(atH / total).toBeGreaterThan(0.7);
  });

  it("writes NH or HN with the acceptor straight right or left of an N, and the H between N and O with it straight up or down", () => {
    // N with its one ordinary bond leaving at 200 degrees (to the left and a little below, as a chain does).
    const place = (hydrogens: number, bond: number, acceptor: number, element = "N") => {
      const molecule = withAcceptor(star(element, hydrogens, [bond]), acceptor);
      return { molecule, plan: planOf(molecule), ...labelInk(planOf(molecule)) };
    };
    const right = place(2, 200, 0);
    expect(right.plan.label).toBe("NH2");
    expect(["centered", "right"]).toContain(placeOf(right.plan));
    expect(Math.min(...right.hydrogens.map(({ box }) => box.x))).toBeGreaterThan(Math.min(...right.element.map(({ box }) => box.x)));
    expect(lineAtH(right.molecule, right.plan)).toBeGreaterThan(margin);
    // To the left of an N whose bond leaves to the right: H2N.
    const left = place(2, 20, 180);
    expect(placeOf(left.plan)).toBe("left");
    expect(Math.max(...left.hydrogens.map(({ box }) => box.x + box.width))).toBeLessThan(Math.min(...left.element.map(({ box }) => box.x)));
    expect(lineAtH(left.molecule, left.plan)).toBeGreaterThan(margin);
    // Straight up: the H on its own line above the N, between it and the acceptor; straight down: below.
    for (const [acceptor, side] of [[90, "above"], [270, "below"]] as const) {
      const vertical = place(1, acceptor === 90 ? 200 : 160, acceptor);
      expect(placeOf(vertical.plan)).toBe(side);
      const [center] = [(shapes: AtomLabelClipShape[]) => shapes.reduce((sum, { box }) => sum + box.y + box.height / 2, 0) / shapes.length];
      expect(Math.sign(center(vertical.hydrogens) - center(vertical.element))).toBe(acceptor === 90 ? -1 : 1);
      expect(lineAtH(vertical.molecule, vertical.plan)).toBeGreaterThan(margin);
    }
  });

  it("does the same for an OH, a CH and a charged NH2+ on one bond, in each direction of the acceptor", () => {
    for (const [element, hydrogens, charge] of [["O", 1, 0], ["C", 1, 0], ["N", 2, 1]] as const) {
      for (const acceptor of [0, 90, 180, 270]) {
        const molecule = withAcceptor(star(element, hydrogens, [acceptor === 0 || acceptor === 180 ? 100 : 200], { charge }), acceptor);
        const plan = planOf(molecule);
        expect(plan.label, `${element} ${acceptor}`).toMatch(/H/u);
        expect(lineAtH(molecule, plan), `${element} ${acceptor}`).toBeGreaterThan(margin);
        expect(ordinaryMargin(molecule, plan), `${element} ${acceptor}`).toBeGreaterThan(0);
      }
    }
  });

  it("leaves the label where it was where its ordinary bond ends at the element and the dashed line at the H by the same margin", () => {
    const [bond, acceptor] = [200, 0];
    const molecule = withAcceptor(star("O", 1, [bond]), acceptor);
    const plan = planOf(molecule);
    expect(marginAtPlace(plan, "centered", [bond])).toBeGreaterThanOrEqual(margin);
    expect(-marginAtPlace(plan, "centered", [acceptor])).toBeGreaterThanOrEqual(margin);
    expect(plan.labelAnchor).toBeUndefined();
    expect(plan.layout).toEqual(atomLabelLayout("OH", plan.drawingStyle));
  });

  it("leaves a hydrogen bond between two ends that both have an H out of the choice", () => {
    for (const hydrogens of [1, 2]) {
      // Two ordinary bonds follow the rule for those alone, as if there were no hydrogen bond.
      for (const first of every(15)) {
        const { molecule: ring } = ringN(first);
        const bonded = withAcceptor(ring, first + 54 + 180 + 30, { hydrogens });
        expect(planOf(bonded).labelAnchor, `${hydrogens} at ${first}`).toEqual(planOf(ring).labelAnchor);
        expect(planOf(bonded).layout, `${hydrogens} at ${first}`).toEqual(planOf(ring).layout);
      }
      // One ordinary bond: laid out exactly as it was before the rule, the label as it is drawn otherwise: "OH", never "HO".
      for (const bond of [20, 160, 200, 340]) {
        const molecule = withAcceptor(star("O", 1, [bond]), 180 - bond / 2 + 40, { hydrogens });
        const plan = planOf(molecule);
        expect(plan.label, `bond ${bond}`).toBe("OH");
        expect(plan.labelAnchor, `bond ${bond}`).toBeUndefined();
        expect(plan.layout, `bond ${bond}`).toEqual(atomLabelLayout("OH", plan.drawingStyle));
      }
    }
  });

  it("counts a partner typed as one heavy element with hydrogens, and a group it cannot tell, as having an H", () => {
    let turned = 0;
    for (const first of every(15)) for (const offset of [0, 30, 60]) {
      const { molecule: ring, out } = ringN(first);
      for (const partner of ["OH", "NH2", "SH", "CO2H", "OMe", "COOH", "Ph"]) {
        // Both ends have an H, or may: the hydrogen bond is left out of the choice, as if it were not there.
        const bonded = withAcceptor(ring, out + offset, { element: partner, atom: { hydrogenCount: undefined, labelLiteral: true } });
        expect(planOf(bonded).labelAnchor, `${partner} at ${first}/${offset}`).toEqual(planOf(ring).labelAnchor);
      }
      // A typed element with none, and an element that draws no H, is an acceptor: the H turns to it, at least as clearly
      // as it would with an end that has an H of its own to give.
      const left = withAcceptor(ring, out + offset, { element: "OH", atom: { hydrogenCount: undefined, labelLiteral: true } });
      for (const partner of [{ element: "O", atom: { hydrogenCount: 0 } }, { element: "S", atom: { hydrogenCount: 0 } }, { element: "O", atom: { labelLiteral: true, hydrogenCount: undefined } }]) {
        const bonded = withAcceptor(ring, out + offset, partner);
        expect(lineAtH(bonded), `${JSON.stringify(partner)} at ${first}/${offset}`).toBeGreaterThanOrEqual(lineAtH(left) - 1e-9);
        if (placeOf(planOf(bonded)) !== placeOf(planOf(left))) turned++;
      }
    }
    expect(turned).toBeGreaterThan(20);
  });

  it("keeps the old rule for a dative bond, a dative arrow and a dashed single bond: they are bonds like any other", () => {
    let differs = 0;
    for (const first of every(15)) {
      const { molecule: ring, out } = ringN(first);
      const plain = withAcceptor(ring, out + 30, { order: "single" });
      for (const display of [{ bondStyle: "dashed" }, { bondStyle: "dashed", dativeArrow: true }, { bondStyle: "dashed-single" }] as const) {
        const molecule = withAcceptor(ring, out + 30, { order: "single", display });
        expect(planOf(molecule).labelAnchor, `${display.bondStyle} at ${first}`).toEqual(planOf(plain).labelAnchor);
        expect(planOf(molecule).layout, `${display.bondStyle} at ${first}`).toEqual(planOf(plain).layout);
      }
      if (JSON.stringify(planOf(withAcceptor(ring, out + 30)).labelAnchor) !== JSON.stringify(planOf(plain).labelAnchor)) differs++;
    }
    // A hydrogen bond at the same place is read otherwise at most turns.
    expect(differs).toBeGreaterThan(8);
  });

  it("changes nothing for the atom that only accepts, nor in the molecule", () => {
    const { molecule: ring, out } = ringN(70);
    const molecule = withAcceptor(ring, out + 30);
    const before = JSON.stringify(molecule);
    const acceptorPlan = (object: MoleculeObject) => planMoleculeAtomLabels(object).find(({ atom }) => atom.id === "a")!;
    expect(acceptorPlan(molecule).label).toBe("O");
    expect(acceptorPlan(molecule).labelAnchor).toBeUndefined();
    expect(JSON.stringify(acceptorPlan({ ...molecule, bonds: molecule.bonds.filter((bond) => bond.order !== "hydrogen") }).layout)).toBe(JSON.stringify(acceptorPlan(molecule).layout));
    plannedBondStrokes(molecule);
    expect(JSON.stringify(molecule)).toBe(before);
    // The label's text and the hydrogen count are the same wherever the H stands.
    expect(planOf(molecule).label).toBe(planOf(ring).label);
    expect(molecule.atoms.find((atom) => atom.id === "n")!.hydrogenCount).toBe(1);
  });

  it("never ends an ordinary bond at an H while a place exists where it does not, and takes of those the one with most dashed lines at the H, for several acceptors", () => {
    // Owner rule: the ordinary bonds come first. Of the places where every one of them ends at the element, the one where the most
    // hydrogen bonds' lines end at the H by the margin, then the one whose least clear line is the clearest; the label as it is drawn
    // otherwise stays where it passes and every line ends at the H.
    const found = { place: 0, fallback: 0, stayed: 0 };
    for (const ordinary of [2, 1]) {
      for (const first of every(3)) for (const spread of [50, 90, 140]) {
        const directions = ordinary === 2 ? [first, first + 108] : [first];
        const out = first + (ordinary === 2 ? 54 : 0) + 180;
        const ring = star("N", 1, directions);
        const molecule = withAcceptor(withAcceptor(ring, out - spread / 2), out + spread / 2, { id: "b" });
        const plan = planOf(molecule);
        const name = `${ordinary} bond(s) at ${first}, acceptors ${spread} apart`;
        const lines = [out - spread / 2, out + spread / 2];
        const own = (place: Place) => marginAtPlace(plan, place, directions);
        const atH = (place: Place) => lines.filter((line) => -marginAtPlace(plan, place, [line]) >= margin - 1e-6).length;
        const passing = places.filter((place) => own(place) >= margin - 1e-6);
        if (passing.length > 0) {
          // An ordinary bond never ends at an H where a place was free for it.
          expect(passing, name).toContain(placeOf(plan));
          expect(ordinaryMargin(molecule, plan), name).toBeGreaterThan(0);
          if (own("centered") >= margin - 1e-6 && atH("centered") === 2) {
            expect(plan.labelAnchor, name).toBeUndefined();
            found.stayed++;
          } else {
            expect(atH(placeOf(plan)), name).toBe(Math.max(...passing.map(atH)));
            found.place++;
          }
        } else {
          // No place has every ordinary bond end at the element: what the ordinary bonds alone give for two or more of them.
          expect(plan.labelAnchor, name).toEqual(ordinary === 2 ? planOf(ring).labelAnchor : undefined);
          found.fallback++;
        }
      }
    }
    expect(found.place).toBeGreaterThan(40);
    // A place that passes the ordinary bond was there at every turn of these: nothing fell back to the ordinary bonds alone.
    expect(found.fallback).toBe(0);
    expect(found.stayed).toBeGreaterThan(0);
  });

  it("writes methylamine's NH2 with its H2 off the C-N bond at every turn when two carbonyl O stand 120 degrees apart two bond lengths from it", () => {
    // The C is directly right of the N, a carbonyl O two bond lengths away at 120 and at 240 degrees: the dashed lines end at the left.
    // Centered, the C-N bond ended at the 2 of H2 (179 of 360 turns here, on main as well); before the lines were read, H2 stood left.
    const methylamine = (degrees: number) => {
      const ring = star("N", 2, [degrees]);
      return withAcceptor(withAcceptor(ring, degrees + 120), degrees + 240, { id: "b" });
    };
    let centeredEndsAtH = 0, atHydrogen = 0, atHydrogenCentered = 0;
    for (const degrees of everyDegree) {
      const molecule = methylamine(degrees), plan = planOf(molecule), name = `at ${degrees}`;
      const wasAt = ordinaryMargin(centered(molecule), planOf(centered(molecule)));
      if (wasAt < 0) centeredEndsAtH++;
      expect(plan.label, name).toBe("NH2");
      // The C-N bond ends at the element, by the margin, at every turn.
      expect(ordinaryMargin(molecule, plan), name).toBeGreaterThanOrEqual(margin - 0.002);
      for (const id of ["ha", "hb"]) {
        if (lineAtH(molecule, plan, id) >= margin - 0.002) atHydrogen++;
        if (lineAtH(centered(molecule), planOf(centered(molecule)), id) >= margin - 0.002) atHydrogenCentered++;
      }
    }
    // On main the bond ended at an H in half the turns; the dashed lines end at the H at least as often as they did.
    expect(centeredEndsAtH).toBeGreaterThan(150);
    expect(atHydrogen).toBeGreaterThanOrEqual(atHydrogenCentered);
  });

  it("keeps a charged label's sign off every line, the dashed one included", () => {
    // The sign is placed clear of the bonds the molecule draws, the hydrogen bond among them (`atomLabelBondDirections`). Where
    // no place of it clears them all, the bond is clipped past it and keeps its floor, half a line width, as for any bond.
    let moved = 0, whole = 0, pairs = 0;
    for (const first of every(15)) for (const offset of offsets) for (const hydrogens of [1, 2]) {
      const { out } = ringN(first);
      const molecule = withAcceptor(star("N", hydrogens, [first, first + 108], { charge: 1 }), out + offset);
      const plan = planOf(molecule);
      expect(plan.layout.runs.at(-1)!.text).toBe("+");
      if (plan.labelAnchor?.hydrogens) moved++;
      const sign = chargeSignShapesOnPage(plan);
      const gap = atomLabelBondGapPx(plan.drawingStyle, plan.drawingStyle, plan.drawingStyle.atomLabelBondClearancePx);
      for (const stroke of plannedBondStrokes(molecule)) {
        const apart = strokeShapesGap(stroke, sign);
        expect(apart, `NH${hydrogens}+ at ${first}, acceptor ${offset} off: ${stroke.bondId}`).toBeGreaterThanOrEqual(plan.drawingStyle.bondStrokeWidthPx / 2 * 0.85);
        // One H: the whole gap at every angle.
        if (hydrogens === 1) expect(apart, `NH+ at ${first}, acceptor ${offset} off: ${stroke.bondId}`).toBeGreaterThanOrEqual(gap - 0.01);
        pairs++;
        if (apart >= gap - 0.01) whole++;
      }
    }
    expect(moved).toBeGreaterThan(20);
    // NH2+ leaves 5 of the 720 pairs at the floor, where the one place its sign could take is on the line.
    expect(whole).toBeGreaterThanOrEqual(pairs - 8);
  });
});

// ---- No ordinary bond: a water or an ammonium gives its hydrogens to an acceptor as an N-H does ------------------------------

describe("a water or an ammonium turns its H to its acceptor", () => {
  /** An O with its two H (a water), or an N+ with its four (an ammonium), and nothing bonded to it. */
  const giver = (element: "O" | "N", style: Style = documentStyle) =>
    star(element, element === "O" ? 2 : 4, [], { charge: element === "N" ? 1 : 0, style });
  /** How many of the hydrogen bonds `ids` end at the H at `plan`'s label, by the drawn lines. */
  const linesAtH = (molecule: MoleculeObject, plan: AtomLabelPlan, ids: string[]) => ids.filter((id) => lineAtH(molecule, plan, id) >= margin - 0.002).length;

  const cases = [
    { name: "a water between two carbonyl O, 120 degrees apart", element: "O" as const, acceptors: [[120, "a"], [240, "b"]] as const, text: "OH2" },
    { name: "a water to one O", element: "O" as const, acceptors: [[0, "a"]] as const, text: "OH2" },
    { name: "an ammonium to an acetate O", element: "N" as const, acceptors: [[0, "a"]] as const, text: "NH4+" }
  ];

  it.each(cases)("turns the H of $name to them at every turn, never ending fewer lines at the H than the centered label does", ({ element, acceptors, text }) => {
    let ended = 0, endedCentered = 0, total = 0;
    for (const degrees of everyDegree) {
      const molecule = acceptors.reduce((drawn, [offset, id]) => withAcceptor(drawn, degrees + offset, { id, ...(element === "N" ? { atom: { formalCharge: -1 } } : {}) }), giver(element));
      const ids = acceptors.map(([, id]) => `h${id}`);
      const plan = planOf(molecule), main = planOf(centered(molecule)), name = `at ${degrees}`;
      expect(plan.label, name).toBe(text);
      // The place by the ink alone: of the five, the one where the most lines end at the H (the label stays where all of them do).
      const lines = acceptors.map(([offset]) => degrees + offset);
      const atH = (place: Place) => lines.filter((line) => -marginAtPlace(plan, place, [line]) >= margin - 1e-6).length;
      expect(atH(placeOf(plan)), name).toBe(atH("centered") === lines.length ? lines.length : Math.max(...places.map(atH)));
      const [here, was] = [linesAtH(molecule, plan, ids), linesAtH(centered(molecule), main, ids)];
      expect(here, name).toBeGreaterThanOrEqual(was);
      ended += here; endedCentered += was; total += ids.length;
    }
    // On main the H of a water to one O stood away from it ("H2O"), and ended no line at the H.
    expect(ended).toBeGreaterThan(endedCentered);
    expect(ended / total).toBeGreaterThan(acceptors.length === 1 ? 0.8 : 0.45);
  });

  it("writes OH2 or H2O with the acceptor straight right or left, NH4+ with it right, and the H between N and O with it straight up or down", () => {
    const at = (element: "O" | "N", degrees: number) => {
      const molecule = withAcceptor(giver(element), degrees, element === "N" ? { atom: { formalCharge: -1 } } : {});
      return { molecule, plan: planOf(molecule), ...labelInk(planOf(molecule)) };
    };
    // Main wrote "H2O" with the acceptor on the right, its H away from it.
    expect(planOf(centered(withAcceptor(giver("O"), 0))).label).toBe("H2O");
    const right = at("O", 0);
    expect(right.plan.label).toBe("OH2");
    expect(["centered", "right"]).toContain(placeOf(right.plan));
    expect(Math.min(...right.hydrogens.map(({ box }) => box.x))).toBeGreaterThan(Math.min(...right.element.map(({ box }) => box.x)));
    expect(lineAtH(right.molecule, right.plan)).toBeGreaterThan(margin);
    const left = at("O", 180);
    expect(placeOf(left.plan)).toBe("left");
    expect(Math.max(...left.hydrogens.map(({ box }) => box.x + box.width))).toBeLessThan(Math.min(...left.element.map(({ box }) => box.x)));
    expect(lineAtH(left.molecule, left.plan)).toBeGreaterThan(margin);
    for (const [degrees, side] of [[90, "above"], [270, "below"]] as const) {
      const vertical = at("N", degrees);
      expect(placeOf(vertical.plan)).toBe(side);
      expect(vertical.plan.label).toBe("NH4+");
      expect(lineAtH(vertical.molecule, vertical.plan)).toBeGreaterThan(margin);
    }
  });

  it("leaves a water hydrogen-bonded to a water, which has an H to give, as it was: the label as it is drawn otherwise", () => {
    for (const degrees of every(15)) {
      const molecule = withAcceptor(giver("O"), degrees, { hydrogens: 2 });
      expect(planOf(molecule).label, `at ${degrees}`).toBe(planOf(centered(molecule)).label);
      expect(planOf(molecule).layout, `at ${degrees}`).toEqual(planOf(centered(molecule)).layout);
    }
  });

  it("keeps the label's text and the molecule's atoms, bonds and hydrogen counts as they are", () => {
    const molecule = withAcceptor(withAcceptor(giver("O"), 120), 240, { id: "b" });
    const before = JSON.stringify(molecule);
    planMoleculeAtomLabels(molecule);
    plannedBondStrokes(molecule);
    expect(JSON.stringify(molecule)).toBe(before);
    expect(molecule.atoms.find((atom) => atom.id === "n")!.hydrogenCount).toBe(2);
  });
});

// ---- A hydrogen bond that disappears: a place that leaves less than two dashes and a gap of the line is out ---------------

describe("a hydrogen bond keeps its line visible", () => {
  /**
   * Two amides (or, with an O for the N, two acids) facing each other, level: each unit's carbonyl O is above or below its N, and the two
   * hydrogen bonds run between the units, `stretch` bond lengths long, side by side. Turned `degrees` about the middle.
   */
  function dimer(donor: "N" | "O", stretch: number, degrees: number, style: Style = documentStyle): MoleculeObject {
    const length = 22, run = stretch * length, rise = length * Math.sin(Math.PI / 3), reach = length * Math.cos(Math.PI / 6);
    const [top, bottom] = [200 - rise, 200 + rise];
    const hydrogens = donor === "N" ? 2 : 1;
    const atoms: MoleculeAtom[] = [
      { id: "o1", element: "O", x: 200, y: top, formalCharge: 0, hydrogenCount: 0 }, { id: "d1", element: donor, x: 200, y: bottom, formalCharge: 0, hydrogenCount: hydrogens, labelVisible: true },
      { id: "c1", element: "C", x: 200 - reach, y: 200, formalCharge: 0 }, { id: "m1", element: "C", x: 200 - reach - length, y: 200, formalCharge: 0 },
      { id: "d2", element: donor, x: 200 + run, y: top, formalCharge: 0, hydrogenCount: hydrogens, labelVisible: true }, { id: "o2", element: "O", x: 200 + run, y: bottom, formalCharge: 0, hydrogenCount: 0 },
      { id: "c2", element: "C", x: 200 + run + reach, y: 200, formalCharge: 0 }, { id: "m2", element: "C", x: 200 + run + reach + length, y: 200, formalCharge: 0 }
    ];
    const [cx, cy, cos, sin] = [200 + run / 2, 200, Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
    const turned = atoms.map((atom) => ({ ...atom, x: cx + (atom.x - cx) * cos + (atom.y - cy) * sin, y: cy - (atom.x - cx) * sin + (atom.y - cy) * cos }));
    const bond = (id: string, fromAtomId: string, toAtomId: string, order: MoleculeObject["bonds"][number]["order"] = "single") => ({ id, fromAtomId, toAtomId, order });
    return moleculeOf(turned, [bond("c1o1", "c1", "o1", "double"), bond("c1d1", "c1", "d1"), bond("c1m1", "c1", "m1"), bond("c2d2", "c2", "d2"),
      bond("c2o2", "c2", "o2", "double"), bond("c2m2", "c2", "m2"), bond("h1", "d1", "o2", "hydrogen"), bond("h2", "d2", "o1", "hydrogen")], style);
  }
  const visibleOf = (molecule: MoleculeObject, id: string) => plannedBondStrokes(molecule).filter((line) => line.bondId === id)
    .reduce((sum, line) => sum + Math.hypot(line.x2 - line.x1, line.y2 - line.y1), 0);
  /** Two dashes and the gap between them, as the style draws a hydrogen bond's. */
  const floorOf = (style: NativeDrawingStyle) => 2 * Math.max(1.5, style.bondStrokeWidthPx * 1.25) + Math.max(1, style.bondStrokeWidthPx * 0.75);

  it.each([
    { name: "an acetic acid dimer with its O...O one bond length apart", donor: "O" as const, stretch: 1, leastBefore: 0.25 },
    { name: "an acetamide dimer with its N...O 1.5 bond lengths apart", donor: "N" as const, stretch: 1.5, leastBefore: 6.6 }
  ])("never leaves a line of $name shorter than the centered label leaves it unless it shows two dashes and a gap, in steps of 5 degrees", ({ donor, stretch }) => {
    const planOfDonor = (molecule: MoleculeObject) => planMoleculeAtomLabels(molecule).find(({ atom }) => atom.id === "d1")!;
    let least = Number.POSITIVE_INFINITY, leastMain = Number.POSITIVE_INFINITY;
    for (const degrees of turnsFrom(5, donor === "N" ? 2 : 0)) {
      const molecule = dimer(donor, stretch, degrees), main = centered(molecule), plan = planOfDonor(molecule), floor = floorOf(plan.drawingStyle);
      expect(plan.label, `at ${degrees}`).toBe(donor === "N" ? "NH2" : "OH");
      for (const id of ["h1", "h2"]) {
        const [here, was] = [visibleOf(molecule, id), visibleOf(main, id)];
        least = Math.min(least, here); leastMain = Math.min(leastMain, was);
        // A half pixel for the planner's estimate of where the labels end the line.
        expect(here, `${id} at ${degrees}`).toBeGreaterThanOrEqual(Math.min(floor, was) - 0.5);
      }
    }
    expect(least).toBeGreaterThanOrEqual(Math.min(floorOf(planOfDonor(dimer(donor, stretch, 0)).drawingStyle), leastMain) - 0.5);
  });
});

// ---- A place also fails when the H lands on a line another bond draws, or on another atom's label --------------------------

describe("the H is kept off a line another bond draws and another atom's label", () => {
  /** Tropinone with its N protonated, as it is drawn on a page (a bridgehead N inside a cage), turned `degrees` about the N: the
   * N's two ring bonds and its methyl leave at 120 degrees or less, and cage bonds run past the places beside it. */
  const cage = (degrees: number, style: Style = styles[3]!.style): MoleculeObject => {
    const atoms: [string, string, number, number, number][] = [["c0", "C", 311.96, 290.09, 0], ["n", "N", 295.97, 299.32, 1], ["c1", "C", 276.93, 290.85, 0],
      ["c2", "C", 262.99, 306.33, 0], ["c3", "C", 273.41, 324.37, 0], ["c4", "C", 293.79, 320.04, 0], ["c5", "C", 318.96, 306.88, 0],
      ["c6", "C", 319.97, 285.46, 0], ["o", "O", 337.01, 275.63, 0], ["c7", "C", 300.92, 275.63, 0]];
    const bonds: [string, string, string, MoleculeObject["bonds"][number]["order"]][] = [["b0", "c0", "n", "single"], ["b1", "n", "c1", "single"],
      ["b2", "c1", "c2", "single"], ["b3", "c2", "c3", "single"], ["b4", "c3", "c4", "single"], ["b5", "n", "c4", "single"], ["b6", "c4", "c5", "single"],
      ["b7", "c5", "c6", "single"], ["b8", "c6", "o", "double"], ["b9", "c6", "c7", "single"], ["b10", "c1", "c7", "single"]];
    const [cos, sin] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
    return moleculeOf(atoms.map(([id, element, x, y, formalCharge]): MoleculeAtom => ({ id, element, formalCharge,
      x: 295.97 + (x - 295.97) * cos - (y - 299.32) * sin, y: 299.32 + (x - 295.97) * sin + (y - 299.32) * cos })),
    bonds.map(([id, fromAtomId, toAtomId, order]) => ({ id, fromAtomId, toAtomId, order })), style);
  };

  /** The H's ink (its count's included) were the label of `plan` laid out with its hydrogens at `place`, on the page. */
  const hydrogenInkAt = (plan: AtomLabelPlan, place: Place): AtomLabelClipShape[] => {
    const { drawingStyle } = plan;
    const anchor = place === "centered" ? undefined
      : { side: "start" as const, length: plan.atom.element.length, ...(place === "right" ? {} : { hydrogens: place }) };
    return labelInk({ layout: atomLabelLayout(plan.label, drawingStyle, anchor), drawingStyle }).hydrogens
      .map((shape) => ({ ...shape, box: { ...shape.box, x: shape.box.x + plan.anchor.x, y: shape.box.y + plan.anchor.y } }));
  };
  /** The lines of bonds that do not end at the atom which meet (touch) that ink. */
  const foreignLines = (molecule: MoleculeObject, plan: AtomLabelPlan, ink: AtomLabelClipShape[], within = 0): number => {
    const own = new Set(molecule.bonds.filter((bond) => bond.fromAtomId === plan.atom.id || bond.toAtomId === plan.atom.id).map((bond) => bond.id));
    // By the letters' ink boxes, as the planner reads them (a rounded corner of a glyph's ink is a tenth of a pixel from its box).
    return plannedBondStrokes(molecule).filter((line) => !own.has(line.bondId) && ink.some((shape) => boxStrokeGap(shape.box, line) <= within)).length;
  };
  const bondDirections = (molecule: MoleculeObject) => molecule.bonds.flatMap((bond) => {
    const other = bond.fromAtomId === "n" ? bond.toAtomId : bond.toAtomId === "n" ? bond.fromAtomId : undefined;
    const [from, to] = [molecule.atoms.find((atom) => atom.id === "n")!, molecule.atoms.find((atom) => atom.id === other)];
    return to ? [Math.atan2(-(to.y - from.y), to.x - from.x) * 180 / Math.PI] : [];
  });

  /** Another atom's letters (their ink boxes) that `ink` meets on the page: the labels of every atom but the plan's own. */
  const foreignLetters = (molecule: MoleculeObject, plan: AtomLabelPlan, ink: AtomLabelClipShape[], within = 0): number =>
    plansOf(molecule).filter((other) => other.atom.id !== plan.atom.id).flatMap((other) =>
      (atomLabelRunClipShapes(other.layout.runs, other.drawingStyle) ?? []).map((shape) => ({ ...shape.box, x: shape.box.x + other.anchor.x, y: shape.box.y + other.anchor.y })))
      .filter((box) => ink.some((shape) => touches(shape, { x: box.x - within, y: box.y - within, width: box.width + 2 * within, height: box.height + 2 * within }))).length;
  /** What the H at `place` meets of other ink: the lines of other bonds and the letters of other atoms, `within` px counting as a meeting.
   * The planner reads the bonds' whole paths and this reads the page's strokes, whose ends differ by a hundredth of a pixel, so a place is
   * judged "no more than the centered label" with a margin of three hundredths for that: its own ink at `within`, the label's at `within + 0.03`. */
  const meetsMade = new WeakMap<MoleculeObject, Map<string, { lines: number; letters: number }>>();
  const meetsAt = (molecule: MoleculeObject, plan: AtomLabelPlan, place: Place, within = 0.1) => {
    // Read once for a molecule, place and `within`: its plan is the molecule's own (`planOf`), so each judgment of a place asks the same again.
    const key = `${place} ${within}`;
    const known = meetsMade.get(molecule)?.get(key);
    if (known) return known;
    const ink = hydrogenInkAt(plan, place);
    const meets = { lines: foreignLines(molecule, plan, ink, within), letters: foreignLetters(molecule, plan, ink, within) };
    meetsMade.set(molecule, (meetsMade.get(molecule) ?? new Map()).set(key, meets));
    return meets;
  };
  const noMoreThan = (molecule: MoleculeObject, plan: AtomLabelPlan, place: Place, within = 0.1) => {
    const [here, was] = [meetsAt(molecule, plan, place, within), meetsAt(molecule, plan, "centered", within + 0.03)];
    return here.lines <= was.lines && here.letters <= was.letters;
  };
  /** The gaps, in px, from the charge sign to the lines of other bonds and to the letters of other atoms (by their ink boxes, 0.1 px less than a
   * line's gap counts) were the label of `plan` laid out with its hydrogens at `place`: the sign where `atomLabelLayout` stands it there, off
   * the bonds. Read once for a molecule and place. */
  const signGaps = new Map<MoleculeObject, Map<Place, { lines: number[]; letters: number[] }>>();
  const signGapsAt = (molecule: MoleculeObject, plan: AtomLabelPlan, place: Place) => {
    const known = signGaps.get(molecule)?.get(place);
    if (known) return known;
    const { drawingStyle } = plan;
    const anchor = place === "centered" ? undefined
      : { side: "start" as const, length: plan.atom.element.length, ...(place === "right" ? {} : { hydrogens: place }) };
    const atomById = new Map(molecule.atoms.map((atom) => [atom.id, atom]));
    const layout = atomLabelLayout(plan.label, drawingStyle, anchor, atomLabelBondDirections(plan.atom, molecule.bonds, atomById, drawingStyle, { molecule }));
    const sign = chargeSignShapesOnPage({ ...plan, layout });
    const box = { x: Math.min(...sign.map((shape) => shape.box.x)), y: Math.min(...sign.map((shape) => shape.box.y)), width: 0, height: 0 };
    box.width = Math.max(...sign.map((shape) => shape.box.x + shape.box.width)) - box.x;
    box.height = Math.max(...sign.map((shape) => shape.box.y + shape.box.height)) - box.y;
    const own = new Set(molecule.bonds.filter((bond) => bond.fromAtomId === plan.atom.id || bond.toAtomId === plan.atom.id).map((bond) => bond.id));
    const lines = plannedBondStrokes(molecule).filter((stroke) => !own.has(stroke.bondId))
      .map((stroke) => (boxStrokeGap(box, stroke) > 3 ? Number.POSITIVE_INFINITY : strokeShapesGap(stroke, sign)));
    const letters = plansOf(molecule).filter((other) => other.atom.id !== plan.atom.id).flatMap((other) =>
      (atomLabelRunClipShapes(other.layout.runs, other.drawingStyle) ?? []).map((shape) => ({ x: shape.box.x + other.anchor.x, y: shape.box.y + other.anchor.y, width: shape.box.width, height: shape.box.height })))
      .map((ink) => Math.min(...sign.map((shape) => Math.hypot(Math.max(0, shape.box.x - ink.x - ink.width, ink.x - shape.box.x - shape.box.width),
        Math.max(0, shape.box.y - ink.y - ink.height, ink.y - shape.box.y - shape.box.height))))).map((gap) => gap - 0.1);
    const gaps = { lines, letters };
    signGaps.set(molecule, (signGaps.get(molecule) ?? new Map()).set(place, gaps));
    return gaps;
  };
  /** What the sign at `place` lies on (an overlap, `within` px counting as one: lines of other bonds, and letters of other atoms by 0.1 px more). */
  const signMeetsAt = (molecule: MoleculeObject, plan: AtomLabelPlan, place: Place, within = 0) => {
    const { lines, letters } = signGapsAt(molecule, plan, place);
    return { lines: lines.filter((gap) => gap <= within).length, letters: letters.filter((gap) => gap <= within).length };
  };
  /** Whether the sign at `place` lies on no more lines and letters than the centered label's does (that one judged `within + 0.03` px more
   * loosely, as the hydrogens' ink is: the planner reads whole bond paths and this the page's strokes). */
  const signNoWorse = (molecule: MoleculeObject, plan: AtomLabelPlan, place: Place, within = 0) => {
    const [here, was] = [signMeetsAt(molecule, plan, place, within), signMeetsAt(molecule, plan, "centered", within + 0.03)];
    return here.lines <= was.lines && here.letters <= was.letters;
  };

  // The turns at which the first rule put the H on a cage bond: "above" at 24 and 25 (on bond b10), "below" at 36 and 37 (b6), 203 and 204 (b10),
  // "above" at 215 and 216 (b6). The sweep below takes fewer turns than every degree, so it takes each of these as well.
  const turnsOnACageBond = [24, 25, 36, 37, 203, 204, 215, 216];

  it("puts the H of a protonated tropinone on no more lines of other bonds or letters than the centered label has, and keeps the N's own bonds as well, turned in steps of 5 degrees and at the turns named above", () => {
    // Foreign lines and letters come first: a place whose H meets more of them than the centered label's H does is out (main drew the
    // centered label). Three bonds 109 to 125 degrees apart leave no place free (the known limit in the README), so among the rest the
    // atom's own bonds decide: a place level with the best of them.
    const turns = [...new Set([...turnsFrom(5, 2), ...turnsOnACageBond])];
    let kept = 0, moved = 0, onLine = 0, onLineCentered = 0, linesOut = 0;
    for (const degrees of turns) {
      const molecule = cage(degrees);
      const plan = planOf(molecule);
      const name = `turned ${degrees}`;
      expect(plan.label, name).toBe("NH+");
      const ownMargin = (place: Place) => marginAtPlace(plan, place, bondDirections(molecule), false);
      const chosen = placeOf(plan);
      // The ink the planner chose is the ink of its place.
      const drawn = labelInk(plan).hydrogens.map((shape) => ({ ...shape, box: { ...shape.box, x: shape.box.x + plan.anchor.x, y: shape.box.y + plan.anchor.y } }));
      expect(foreignLines(molecule, plan, drawn, 0.1), name).toBe(meetsAt(molecule, plan, chosen).lines);
      const [here, was] = [meetsAt(molecule, plan, chosen), meetsAt(molecule, plan, "centered", 0.13)];
      expect(here.lines, name).toBeLessThanOrEqual(was.lines);
      expect(here.letters, name).toBeLessThanOrEqual(was.letters);
      if (here.lines > 0) onLine++;
      if (was.lines > 0) onLineCentered++;
      // Its own bonds: never worse than the centered label's, and level with the best place among those that are not out.
      expect(ownMargin(chosen), name).toBeGreaterThanOrEqual(Math.min(ownMargin("centered"), margin) - 0.005);
      // A place whose sign lies on more of them than the centered label's sign does is out as well.
      const allowed = places.filter((place) => noMoreThan(molecule, plan, place) && signNoWorse(molecule, plan, place));
      expect(allowed, name).toContain(chosen);
      // Where some place's H would meet more lines of other bonds than the centered label's H does: the places the rule rules out.
      if (places.some((place) => meetsAt(molecule, plan, place).lines > was.lines)) linesOut++;
      // The places surely not out: judged a little more strictly than the planner, so that this one never names a place it kept out.
      // A place the bond floor rules out is out too: turned 237 degrees the H to the left, the best for the N's own bonds by their
      // margin, leaves b0 1.73 pt of its 3 pt floor, where the centered label keeps every bond.
      const allowedByFloor = floorPlaces(molecule);
      expect(allowedByFloor, name).toContain(chosen);
      const surely = places.filter((place) => noMoreThan(molecule, plan, place, 0.13) && signNoWorse(molecule, plan, place, 0.03)
        && allowedByFloor.includes(place));
      expect(ownMargin(chosen), name).toBeGreaterThanOrEqual(Math.max(...surely.map(ownMargin)) - margin / 2 - 0.005);
      if (chosen === "centered") kept++; else moved++;
    }
    expect(onLine).toBeLessThanOrEqual(onLineCentered);
    // Neither sum above ever meets a line (0 against 0); the rule is read where it has work: about half of the turns (43 of these 79, 176 of 360).
    expect(linesOut).toBeGreaterThan(turns.length * 0.4);
    // The centered label has the N's own bonds at an H at most turns here, so the H moves at most of them, to a place no worse for foreign ink.
    expect(kept + moved).toBe(turns.length);
    expect(moved).toBeGreaterThan(turns.length * 0.8);
  });

  it("takes the place beside the cage rather than the one above or below it, at the turns where those lay on a cage bond", () => {
    // Before this rule: "above" at 24 and 25 (on bond b10), "below" at 36 and 37 (b6), 203 and 204 (b10), "above" at 215 and 216 (b6).
    for (const degrees of turnsOnACageBond) {
      const molecule = cage(degrees);
      const plan = planOf(molecule);
      const name = `turned ${degrees}`;
      expect(["left", "right"], name).toContain(placeOf(plan));
      expect(foreignLines(molecule, plan, hydrogenInkAt(plan, placeOf(plan))), name).toBe(0);
      // Not a place that spares a line by keeping the atom's own bonds worse: level with the best of them.
      const margins = places.map((place) => marginAtPlace(plan, place, bondDirections(molecule), false));
      expect(marginAtPlace(plan, placeOf(plan), bondDirections(molecule), false), name).toBeGreaterThanOrEqual(Math.max(...margins) - margin / 2 - 0.005);
    }
  });

  // A bond of two carbons that are not the N's, at the page x of `x` from the page y `top` to `bottom`.
  const withLine = (molecule: MoleculeObject, x: number, top: number, bottom: number): MoleculeObject => ({ ...molecule,
    atoms: [...molecule.atoms, { id: "f1", element: "C", formalCharge: 0, x, y: top }, { id: "f2", element: "C", formalCharge: 0, x, y: bottom }],
    bonds: [...molecule.bonds, { id: "foreign", fromAtomId: "f1", toAtomId: "f2", order: "single" }] });
  // An atom drawn as the letter `element` at (x, y), joined to nothing.
  const withLetter = (molecule: MoleculeObject, element: string, x: number, y: number): MoleculeObject => ({ ...molecule,
    atoms: [...molecule.atoms, { id: "letter", element, formalCharge: 0, x, y, hydrogenCount: 0, labelVisible: true }] });
  const letterBoxes = (molecule: MoleculeObject) => planMoleculeAtomLabels(molecule).filter(({ atom }) => atom.id === "letter")
    .flatMap((plan) => atomLabelInkBoxes(plan).map((box) => ({ ...box, x: box.x + plan.anchor.x, y: box.y + plan.anchor.y })));
  const touches = (shape: AtomLabelClipShape, box: { x: number; y: number; width: number; height: number }) =>
    shape.box.x < box.x + box.width && shape.box.x + shape.box.width > box.x && shape.box.y < box.y + box.height && shape.box.y + shape.box.height > box.y;

  it("leaves a label that stands right where it is, whatever line crosses its H", () => {
    // Two bonds to the upper and lower left: "NH" centered has its H to the right, and every bond ends at the N.
    for (const { name, style } of styles) {
      const alone = star("N", 1, [150, 210], { style });
      const ink = hydrogenInkAt(planOf(alone), "centered");
      const [left, right] = [Math.min(...ink.map(({ box }) => box.x)), Math.max(...ink.map(({ box }) => box.x + box.width))];
      const crossed = withLine(alone, (left + right) / 2, 190, 212);
      const plan = planOf(crossed);
      expect(placeOf(planOf(alone)), name).toBe("centered");
      // The line is on the H, as the setup needs...
      expect(foreignLines(crossed, plan, hydrogenInkAt(plan, "centered")), name).toBeGreaterThan(0);
      // ...and the label does not move for it: nothing else is looked at before the label has failed.
      expect(plan.labelAnchor, name).toBeUndefined();
      expect(plan.layout, name).toEqual(planOf(alone).layout);
    }
  });

  it("takes the other place where a line stands on the first and not on the centered label's H, at every style", () => {
    // Bonds to the right and the left: the H cannot stand beside the N, so it goes below it, and above where a line crosses that. The
    // centered label is the reference now: a line on its H too leaves the first place as good as the label was.
    for (const { name, style } of styles) {
      const alone = star("N", 1, [0, 180], { style });
      const first = placeOf(planOf(alone));
      expect(["below", "above"], name).toContain(first);
      const ink = hydrogenInkAt(planOf(alone), first);
      const [left, right] = [Math.min(...ink.map(({ box }) => box.x)), Math.max(...ink.map(({ box }) => box.x + box.width))];
      const wanted = first === "below" ? 210 : 190, other = first === "below" ? "above" : "below";
      // A line down the first place's H and not on the centered one's: the quarter of its width from its left edge on, whichever.
      const x = [0.25, 0.5, 0.75].map((share) => left + (right - left) * share).find((candidate) => {
        const crossed = withLine(alone, candidate, wanted - 8, wanted + 30), plan = planOf(crossed);
        return meetsAt(crossed, plan, first).lines > 0 && meetsAt(crossed, plan, "centered").lines === 0;
      });
      expect(x, `${name}: a line on the ${first} H and not on the centered one`).toBeDefined();
      const crossed = withLine(alone, x!, wanted - 8, wanted + 30);
      const plan = planOf(crossed);
      expect(placeOf(plan), name).toBe(other);
      expect(foreignLines(crossed, plan, hydrogenInkAt(plan, other)), name).toBe(0);
      expect(ordinaryMargin(crossed, plan), name).toBeGreaterThanOrEqual(margin - 0.002);
    }
  });

  it("keeps the first place where a line stands on the centered label's H as well", () => {
    // Bonds to the right and the left, and a line that crosses the centered H and the first place alike (the bold style puts them side
    // by side): the first place meets no more than the label did, so it stays what the tiers give.
    const alone = star("N", 1, [0, 180]);
    const first = placeOf(planOf(alone));
    const centeredInk = hydrogenInkAt(planOf(alone), "centered"), firstInk = hydrogenInkAt(planOf(alone), first);
    const lowest = Math.max(...firstInk.map(({ box }) => box.x)), highest = Math.min(...centeredInk.map(({ box }) => box.x + box.width));
    // Both inks are 6 px or more wide and stand over each other from the middle of the first place to the centered one's right edge.
    const x = (Math.max(lowest, Math.min(...centeredInk.map(({ box }) => box.x))) + highest) / 2;
    const crossed = withLine(alone, x, first === "below" ? 200 : 170, first === "below" ? 230 : 205);
    const plan = planOf(crossed);
    const [onFirst, onCentered] = [meetsAt(crossed, plan, first), meetsAt(crossed, plan, "centered")];
    expect(onCentered.lines).toBeGreaterThan(0);
    expect(onFirst.lines).toBeLessThanOrEqual(onCentered.lines);
    expect(placeOf(plan)).toBe(first);
  });

  it("keeps the H off another atom's label as it does off another bond's line", () => {
    for (const { name, style } of styles) {
      const alone = star("N", 1, [0, 180], { style });
      const first = placeOf(planOf(alone));
      const lowest = hydrogenInkAt(planOf(alone), first);
      // An S drawn on the middle of the H's first place.
      const x = lowest.reduce((sum, { box }) => sum + box.x + box.width / 2, 0) / lowest.length;
      const y = lowest.reduce((sum, { box }) => sum + box.y + box.height / 2, 0) / lowest.length;
      const crowded = withLetter(alone, "S", x, y + 3);
      const plan = planOf(crowded);
      const meets = (place: Place) => hydrogenInkAt(plan, place).some((shape) => letterBoxes(crowded).some((box) => touches(shape, box)));
      expect(meets(first), `${name}: ${first}`).toBe(true);
      expect(meets(placeOf(plan)), name).toBe(false);
      expect(placeOf(plan), name).not.toBe(first);
      expect(ordinaryMargin(crowded, plan), name).toBeGreaterThanOrEqual(margin - 0.002);
    }
  });

  /** The pasted `C1CC2CCC1N2` (7-azanorbornane), or with `oxygen` the pasted `O1CC2CCC1N2` (its bridging atom's neighbor an O), turned
   * `degrees` about its N, in `style`. The N stands in the cage: cage bonds run past the places beside it, and the O's letter is near. */
  function norbornane(degrees: number, oxygen: boolean, style: Style): MoleculeObject {
    const points: [string, string, number, number][] = [["a0", oxygen ? "O" : "C", 316.683, 281.179], ["a1", "C", 297.566, 274.968], ["a2", "C", 283.317, 298.72],
      ["a3", "C", 283.317, 318.821], ["a4", "C", 302.434, 325.032], ["a5", "C", 314.249, 308.771], ["n", "N", 302.434, 292.509]];
    const [cos, sin] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
    const bonds: [string, string, string][] = [["b0", "a0", "a1"], ["b1", "a1", "a2"], ["b2", "a2", "a3"], ["b3", "a3", "a4"], ["b4", "a4", "a5"],
      ["b5", "a0", "a5"], ["b6", "a5", "n"], ["b7", "a2", "n"]];
    return moleculeOf(points.map(([id, element, x, y]): MoleculeAtom => ({ id, element, formalCharge: 0,
      x: 302.434 + (x - 302.434) * cos - (y - 292.509) * sin, y: 292.509 + (x - 302.434) * sin + (y - 292.509) * cos })),
    bonds.map(([id, fromAtomId, toAtomId]) => ({ id, fromAtomId, toAtomId, order: "single" as const })), style);
  }

  it.each([
    { name: "a pasted 7-azanorbornane", oxygen: false }, { name: "its 7-oxa neighbor, the N beside the letter of an O", oxygen: true }
  ])("never puts the H of $name on more lines of other bonds or letters of other atoms than the centered label has, turned by every degree", ({ oxygen }) => {
    // Main drew the centered label, whose H met no line at any turn; the first rule moved the H onto a cage bond at 314 of the 360 turns
    // of the 7-azanorbornane (and onto the O at 160 of the oxa's). Foreign ink comes first now: a place that meets more of it than the
    // centered label is out, and among the rest the atom's own bonds decide, as they did.
    for (const { style } of [styles[0]!, styles[3]!]) {
      let kept = 0, moved = 0, centeredOnLines = 0, centeredOnLetters = 0, onLines = 0, onLetters = 0;
      for (let degrees = 0; degrees < 360; degrees++) {
        const molecule = norbornane(degrees, oxygen, style);
        const plan = planOf(molecule);
        const name = `turned ${degrees}`;
        expect(plan.label, name).toBe("NH");
        const [here, was] = [meetsAt(molecule, plan, placeOf(plan)), meetsAt(molecule, plan, "centered", 0.13)];
        expect(here.lines, name).toBeLessThanOrEqual(was.lines);
        expect(here.letters, name).toBeLessThanOrEqual(was.letters);
        onLines += here.lines > 0 ? 1 : 0; onLetters += here.letters > 0 ? 1 : 0;
        centeredOnLines += was.lines > 0 ? 1 : 0; centeredOnLetters += was.letters > 0 ? 1 : 0;
        // The N's own bonds are no worse than they were: ended at the element, or as far from the H as the centered label has them.
        const directions = bondDirections(molecule);
        expect(marginAtPlace(plan, placeOf(plan), directions), name)
          .toBeGreaterThanOrEqual(Math.min(marginAtPlace(plan, "centered", directions), margin) - 0.005);
        if (placeOf(plan) === "centered") kept++; else moved++;
      }
      expect(onLines).toBeLessThanOrEqual(centeredOnLines);
      expect(onLetters).toBeLessThanOrEqual(centeredOnLetters);
      // Mostly the centered label, as no place is clear of the cage; moved where one is.
      expect(kept).toBeGreaterThan(150);
      expect(moved).toBeGreaterThan(100);
    }
  });

  it("keeps the H of the oxa's N off the O's letter at the turns where the first rule drew it there", () => {
    // 134 to 161 degrees: the first rule put the H below the N, on a cage bond and on the O's letter (the H on the O of the
    // finding: O1CC2CCC1N2). The centered label met neither there, nor does the place taken now.
    for (const degrees of [134, 140, 150, 158]) {
      const molecule = norbornane(degrees, true, documentStyle);
      const plan = planOf(molecule);
      expect(meetsAt(molecule, plan, placeOf(plan), 0), `turned ${degrees}`).toEqual({ lines: 0, letters: 0 });
      expect(meetsAt(molecule, plan, "below", 0).letters, `turned ${degrees}`).toBeGreaterThan(0);
      expect(placeOf(plan), `turned ${degrees}`).not.toBe("below");
    }
  });

  it("keeps a typed NH off the letters and lines of the cage as the element label does, the 7-azanorbornane with a second N, either or both typed, turned by every 3 degrees", () => {
    // `a0` is made an N too, so that each N's H keeps off the other's letters (the letters of a label typed as well).
    const places = new Set<Place>();
    for (const { style } of [styles[0]!, styles[3]!]) {
      for (let degrees = 0; degrees < 360; degrees += 3) {
        const cage = norbornane(degrees, false, style);
        const keyed = { ...cage, atoms: cage.atoms.map((atom) => atom.id === "a0" ? { ...atom, element: "N" } : atom) };
        places.add(placeOf(planOf(keyed)));
        for (const text of ["NH", "HN"]) {
          const one = typedAs(keyed, text, 0, {}, "a0"), other = typedAs(keyed, text), both = typedAs(one, text);
          for (const [name, molecule] of [["the bridge", one], ["the other", other], ["both", both]] as const) {
            expect(asDrawn(molecule), `${text}, ${name}, turned ${degrees}`).toEqual(asDrawn(keyed));
            expect(asDrawn(molecule, "a0"), `${text}, ${name}, a0, turned ${degrees}`).toEqual(asDrawn(keyed, "a0"));
          }
        }
      }
    }
    expect(places.size).toBeGreaterThan(2);
  });

  it("reads other bonds at the style's plain line width, not a depth cue's", () => {
    // The Spin 3D overlay's bonds carry no depth cue (`display.depthWeight`) where the flattened page's do once it is committed, and a cue
    // makes a line drawn from 0.6 to 1.4 times as wide as the style's. The H is judged against the plain line, so the overlay and the
    // page choose alike. Here a line stands 1.3 px from the first place's H (0.3 px between its ink and the plain line's edge), where a
    // cue of 1 reaches the H (a line 1.4 px wide on each side of its path) and a cue of 0 leaves it 0.7 px away.
    for (const { name, style } of styles) {
      const alone = star("N", 1, [0, 180], { style });
      const first = placeOf(planOf(alone));
      const ink = hydrogenInkAt(planOf(alone), first), centeredInk = hydrogenInkAt(planOf(alone), "centered");
      const [right, top, bottom] = [Math.max(...ink.map(({ box }) => box.x + box.width)), Math.min(...ink.map(({ box }) => box.y)), Math.max(...ink.map(({ box }) => box.y + box.height))];
      const [centeredTop, centeredBottom] = [Math.min(...centeredInk.map(({ box }) => box.y)), Math.max(...centeredInk.map(({ box }) => box.y + box.height))];
      // Beside the first place and clear of the centered label's H, its path 1.3 px and the plain line's half width from the ink.
      const x = right + 1.3 + planOf(alone).drawingStyle.bondStrokeWidthPx / 2 - 1;
      const drawn = first === "below" ? withLine(alone, x, Math.max(centeredBottom + 2, top - 3), bottom + 6)
        : withLine(alone, x, top - 6, Math.min(centeredTop - 2, bottom + 3));
      const plan = planOf(drawn);
      expect(meetsAt(drawn, plan, "centered").lines, `${name}: setup, off the centered H`).toBe(0);
      expect(meetsAt(drawn, plan, first).lines, `${name}: setup, near the first place's H but not on it`).toBe(0);
      expect(placeOf(plan), name).toBe(first);
      for (const depthWeight of [0, 0.5, 1]) {
        const cued: MoleculeObject = { ...drawn, bonds: drawn.bonds.map((bond) => bond.id === "foreign" ? { ...bond, display: { ...bond.display, depthWeight } } : bond) };
        expect(placeOf(planOf(cued)), `${name}, depth weight ${depthWeight}`).toBe(first);
      }
    }
  });
});

// ---- Where the charge sign of a label whose hydrogens were moved stands ------------------------------------------------------

/** One atom of a pasted fixture: its id, element, position and formal charge. */
type Atom = [id: string, element: string, x: number, y: number, charge: number];
/** A pasted molecule's atoms and Kekulé bonds, and the `pivot` atom it is turned about. */
type Cation = { pivot: string; atoms: Atom[]; bonds: [id: string, from: string, to: string, order: MoleculeObject["bonds"][number]["order"]][] };
/** The atoms of a regular hexagon of 22 px sides about (`x`, `y`), the first at the top. */
const hexagonAbout = (x: number, y: number): [number, number][] => [-90, -30, 30, 90, 150, 210].map((degrees): [number, number] =>
  [+(x + 22 * Math.cos(degrees * Math.PI / 180)).toFixed(4), +(y + 22 * Math.sin(degrees * Math.PI / 180)).toFixed(4)]);
const piperidineRing = hexagonAbout(300, 322);
const benzeneRing = hexagonAbout(300, 300);
/** The atoms and Kekulé bonds that pasting c1c[nH+]c[nH]1, c1cc[nH+]cc1, NC(Cc1c[nH+]c[nH]1)C(=O)O and C1CC[NH2+]C1 gives (22 px bonds),
 * `pivot` the charged N, which `pastedCation` turns the molecule about; and three drawn the same way: C1CC[NH2+]CC1, C[NH+]=C(N)N
 * (N-methylguanidine protonated on the N that carries the methyl) and tropinone with its N protonated. */
const cations = {
  imidazolium: { pivot: "a2", atoms: [["a0", "C", 283.0727, 289, 0], ["a1", "C", 283.0727, 311, 0], ["a2", "N", 303.996, 317.7984, 1], ["a3", "C", 316.9273, 300, 0],
    ["a4", "N", 303.996, 282.2016, 0]], bonds: [["b0", "a0", "a1", "double"], ["b1", "a1", "a2", "single"], ["b2", "a2", "a3", "double"], ["b3", "a3", "a4", "single"],
    ["b4", "a0", "a4", "single"]] },
  pyridinium: { pivot: "a3", atoms: [["a0", "C", 280.9474, 289, 0], ["a1", "C", 280.9474, 311, 0], ["a2", "C", 300, 322, 0], ["a3", "N", 319.0526, 311, 1],
    ["a4", "C", 319.0526, 289, 0], ["a5", "C", 300, 278, 0]], bonds: [["b0", "a0", "a1", "double"], ["b1", "a1", "a2", "single"], ["b2", "a2", "a3", "double"],
    ["b3", "a3", "a4", "single"], ["b4", "a4", "a5", "double"], ["b5", "a0", "a5", "single"]] },
  histidinium: { pivot: "a5", atoms: [["a0", "N", 282.5906, 325.2732, 0], ["a1", "C", 282.5906, 303.2732, 0], ["a2", "C", 301.6431, 292.2732, 0],
    ["a3", "C", 320.6957, 303.2732, 0], ["a4", "C", 322.9953, 325.1527, 0], ["a5", "N", 344.5146, 329.7268, 1], ["a6", "C", 355.5146, 310.6742, 0],
    ["a7", "N", 340.7937, 294.325, 0], ["a8", "C", 263.538, 292.2732, 0], ["a9", "O", 263.538, 270.2732, 0], ["a10", "O", 244.4854, 303.2732, 0]],
  bonds: [["b0", "a0", "a1", "single"], ["b1", "a1", "a2", "single"], ["b2", "a2", "a3", "single"], ["b3", "a3", "a4", "double"], ["b4", "a4", "a5", "single"],
    ["b5", "a5", "a6", "double"], ["b6", "a6", "a7", "single"], ["b7", "a3", "a7", "single"], ["b8", "a1", "a8", "single"], ["b9", "a8", "a9", "double"],
    ["b10", "a8", "a10", "single"]] },
  pyrrolidinium: { pivot: "a3", atoms: [["a0", "C", 283.0727, 289, 0], ["a1", "C", 283.0727, 311, 0], ["a2", "C", 303.996, 317.7984, 0], ["a3", "N", 316.9273, 300, 1],
    ["a4", "C", 303.996, 282.2016, 0]], bonds: [["b0", "a0", "a1", "single"], ["b1", "a1", "a2", "single"], ["b2", "a2", "a3", "single"], ["b3", "a3", "a4", "single"],
    ["b4", "a0", "a4", "single"]] },
  piperidinium: { pivot: "a0", atoms: piperidineRing.map(([x, y], index): Atom => [`a${index}`, index === 0 ? "N" : "C", x, y, index === 0 ? 1 : 0]),
    bonds: piperidineRing.map((_, index): Cation["bonds"][number] => [`b${index}`, `a${index}`, `a${(index + 1) % 6}`, "single"]) },
  methylguanidinium: { pivot: "a1", atoms: [["a0", "C", 338.1052, 300, 0], ["a1", "N", 319.0526, 289, 1], ["a2", "C", 300, 300, 0], ["a3", "N", 280.9474, 289, 0],
    ["a4", "N", 300, 322, 0]], bonds: [["b0", "a0", "a1", "single"], ["b1", "a1", "a2", "double"], ["b2", "a2", "a3", "single"], ["b3", "a2", "a4", "single"]] },
  tropinonium: { pivot: "n", atoms: [["c0", "C", 311.96, 290.09, 0], ["n", "N", 295.97, 299.32, 1], ["c1", "C", 276.93, 290.85, 0],
    ["c2", "C", 262.99, 306.33, 0], ["c3", "C", 273.41, 324.37, 0], ["c4", "C", 293.79, 320.04, 0], ["c5", "C", 318.96, 306.88, 0],
    ["c6", "C", 319.97, 285.46, 0], ["o", "O", 337.01, 275.63, 0], ["c7", "C", 300.92, 275.63, 0]], bonds: [["b0", "c0", "n", "single"], ["b1", "n", "c1", "single"],
    ["b2", "c1", "c2", "single"], ["b3", "c2", "c3", "single"], ["b4", "c3", "c4", "single"], ["b5", "n", "c4", "single"], ["b6", "c4", "c5", "single"],
    ["b7", "c5", "c6", "single"], ["b8", "c6", "o", "double"], ["b9", "c6", "c7", "single"], ["b10", "c1", "c7", "single"]] }
} satisfies Record<string, Cation>;
type CationName = keyof typeof cations;
/** Two molecules whose labels carry no hydrogens that move and no sign they are asked about, drawn the same way: piperidine (its NH has no
 * sign) and nitrobenzene (its =O has none; its N+ and O- have signs and no hydrogens). */
const neutrals = {
  piperidine: { pivot: "a0", atoms: piperidineRing.map(([x, y], index): Atom => [`a${index}`, index === 0 ? "N" : "C", x, y, 0]),
    bonds: piperidineRing.map((_, index): Cation["bonds"][number] => [`b${index}`, `a${index}`, `a${(index + 1) % 6}`, "single"]) },
  nitrobenzene: { pivot: "n", atoms: [["n", "N", 300, 256, 1], ["o1", "O", 280.9474, 245, 0], ["o2", "O", 319.0526, 245, -1],
    ...benzeneRing.map(([x, y], index): Atom => [`c${index}`, "C", x, y, 0])], bonds: [["bn1", "n", "o1", "double"], ["bn2", "n", "o2", "single"], ["bnc", "n", "c0", "single"],
    ...benzeneRing.map((_, index): Cation["bonds"][number] => [`r${index}`, `c${index}`, `c${(index + 1) % 6}`, index % 2 === 0 ? "double" : "single"])] }
} satisfies Record<string, Cation>;

/** A fixture as pasted, turned counter-clockwise by `degrees` about its pivot; `scale` for another style's bond length. */
function turnedAbout({ atoms, bonds, pivot }: Cation, degrees: number, style: Style, scale: number): MoleculeObject {
  const [, , px, py] = atoms.find(([id]) => id === pivot)!;
  const [cos, sin] = [Math.cos(degrees * Math.PI / 180) * scale, Math.sin(degrees * Math.PI / 180) * scale];
  return moleculeOf(atoms.map(([id, element, x, y, formalCharge]): MoleculeAtom => ({ id, element, formalCharge,
    x: px + (x - px) * cos + (y - py) * sin, y: py - (x - px) * sin + (y - py) * cos })),
  bonds.map(([id, fromAtomId, toAtomId, order]) => ({ id, fromAtomId, toAtomId, order })), style);
}
/** A cation as pasted, turned counter-clockwise by `degrees` about its charged N; `scale` for another style's bond length. */
const pastedCation = (name: CationName, degrees: number, style: Style = documentStyle, scale = 1): MoleculeObject =>
  turnedAbout(cations[name] as Cation, degrees, style, scale);

describe("the sign of a label whose hydrogens were moved stands near its element", () => {
  const planOfCation = (molecule: MoleculeObject, name: CationName): AtomLabelPlan =>
    planMoleculeAtomLabels(molecule).find(({ atom }) => atom.id === (cations[name] as Cation).pivot)!;
  /** The gap from a plan's sign to the letters of its element (the run that starts with it: "NH" where the H is beside it), in em of the
   * label's font, between their ink boxes. */
  const signToElement = (plan: AtomLabelPlan): number => {
    const boxes = runInk(plan);
    return apart(boxes.at(-1)!, boxes[plan.layout.runs.findIndex((run) => run.text.startsWith(plan.atom.element))]!) / plan.fontSizePx;
  };

  /**
   * What the one rule asks of a sign's place, read here from the glyph ink alone (`atomLabelRunClipShapes` and the planned bond lines, none of the
   * layout code's own helpers): whether the middle of the sign's ink is no nearer an H letter or a count digit than the element's letters (ink
   * boxes; a mass number is not an H), how many lines (every bond's, the N's own too) and letters (every label's, the N's own beside the sign) its
   * glyphs lie on, within 0.1 px for a letter, and the gap between its ink box and the element's, in em of the label's font.
   */
  function signReading(molecule: MoleculeObject, plans: readonly AtomLabelPlan[], plan: AtomLabelPlan) {
    const ink = runInk(plan);
    const sign = ink.at(-1)!;
    const element = ink[plan.layout.runs.findIndex((run) => run.text.startsWith(plan.atom.element))]!;
    const middle = { x: sign.x + sign.width / 2, y: sign.y + sign.height / 2, width: 0, height: 0 };
    const hydrogens = ink.slice(0, -1).filter((box, index) => box !== element && plan.layout.runs[index]!.script !== "superscript");
    const shapes = chargeSignShapesOnPage(plan);
    const letters = plans.flatMap((other) => (other === plan ? other.layout.runs.slice(0, -1) : other.layout.runs).flatMap((run) =>
      (atomLabelRunClipShapes([run], other.drawingStyle) ?? []).map(({ box }) => ({ x: box.x + other.anchor.x, y: box.y + other.anchor.y, width: box.width, height: box.height }))));
    return {
      nearerToAnH: hydrogens.some((box) => apart(middle, box) <= apart(middle, element)),
      onLines: strokesOn(plannedBondStrokes(molecule), shapes).length,
      onLetters: letters.filter((box) => shapes.some((shape) => apart(shape.box, box) <= 0.1)).length,
      gap: apart(sign, element) / plan.fontSizePx
    };
  }

  // The turns that the tests below name as ones where an earlier rule put the sign wrong: the corner rule's at 270 (imidazolium) and 265
  // (histidinium) in the default style and at 232 (imidazolium) in bold, and the four of `changed`, where main's place was not the rule's. The
  // sweep takes fewer turns than every degree, so it takes each of these in its style and cation as well.
  const namedTurns = (): [CationName, string, number][] => [
    ["imidazolium", "the default style", 270], ["histidinium", "the default style", 265], ["imidazolium", "the document style in bold", 232],
    ...changed.map(([name, styleName, degrees]): [CationName, string, number] => [name, `the ${styleName} style`, degrees])
  ];

  // The turns at which the bond floor (P1 of 1.2.7) keeps a tropinonium's H on its N where the rules before it moved it (the
  // places those rules gave, read from the code before the floor): each is checked below against the page before it counts.
  const floorCentered: [string, number, Place][] = [["ACS 1996", 124, "left"], ["the default style", 125, "left"],
    ["the document style", 122, "left"], ["the document style in bold", 90, "above"], ["the document style in bold", 123, "left"],
    ["the document style in bold", 178, "left"], ["the document style in bold", 211, "below"], ["the document style in bold", 299, "left"]];

  it.each(presetStyles)("puts the + of seven protonated rings and cages nearer its N than any H, on no line or letter, within 0.45 em of the N, turned in steps of 11 degrees and at the turns named above: $name", ({ name: styleName, style, bondLength, shift }) => {
    // The sign of a label whose H stands left of the N or above or below it goes by one rule: of the four corners and the places straight over
    // and under the N, each with its moves, those that touch a letter or a bond are out, then those nearer an H than the N; the nearest the N
    // wins, and within 0.1 em of it the first in the old order. Main left such a sign up to 0.52 em from the N; the corner within 0.25 em that
    // came next stood it over or under the H at some turns, nearer the H than the N, where a "+" reads as the H's.
    const ions: CationName[] = ["imidazolium", "pyridinium", "histidinium", "pyrrolidinium", "piperidinium", "methylguanidinium", "tropinonium"];
    for (const [index, name] of ions.entries()) {
      const offences: string[] = [];
      let moved = 0, floorMoved = 0, largest = 0, largestAt = 0;
      // Each cation turns from a start of its own in each style, so that the 33 turns of one lie between those of the others.
      const turns = [...new Set([...turnsFrom(11, shift + 2 * index), ...namedTurns().filter(([cation, styleOfTurn]) => cation === name && styleOfTurn === styleName).map(([, , degrees]) => degrees)])];
      for (const degrees of turns) {
        const molecule = pastedCation(name, degrees, style, bondLength / 22);
        const plans = planMoleculeAtomLabels(molecule);
        const plan = plans.find(({ atom }) => atom.id === cations[name].pivot)!;
        expect(plan.label, `${name} turned ${degrees}`).toMatch(/^NH2?\+$/u);
        const floored = name === "tropinonium" ? floorCentered.find(([style, turn]) => style === styleName && turn === degrees) : undefined;
        if (floored) {
          const { pivot } = cations[name];
          expect([placeOf(plan), placeKeepsFloor(molecule, pivot, floored[2]), placeKeepsFloor(molecule, pivot, "centered")],
            `${name} turned ${degrees}: the floor keeps the H on the N`).toEqual(["centered", false, true]);
          floorMoved++;
        }
        if (!plan.labelAnchor?.hydrogens) continue;
        moved++;
        const { nearerToAnH, onLines, onLetters, gap } = signReading(molecule, plans, plan);
        if (nearerToAnH) offences.push(`${degrees}: nearer an H than the N`);
        if (onLines > 0) offences.push(`${degrees}: on ${onLines} line(s)`);
        if (onLetters > 0) offences.push(`${degrees}: on ${onLetters} letter(s)`);
        if (gap > largest) [largest, largestAt] = [gap, degrees];
      }
      expect(offences, name).toEqual([]);
      expect(largest, `${name}: the largest gap is at ${largestAt} degrees`).toBeLessThanOrEqual(0.45);
      // The hydrogens stand beside or on a line of their own at about two turns of three: the rule is read at most of them. The
      // signs read are counted on their own, at least every other turn; the turns the bond floor took from them (some of bold
      // tropinonium's), each checked above, make up the rest.
      expect(moved, `${name}: signs read`).toBeGreaterThan(turns.length * 0.5);
      expect(moved + floorMoved, name).toBeGreaterThan(turns.length * 0.55);
    }
  });

  it.each(presetStyles)("stands the + of a typed NH+, NH2+, HN+ and H2N+ where the element label's stands, the seven rings and cages turned by every 15 degrees, and reads the same: $name", ({ style, bondLength }) => {
    // The sign, typed in the label's text or as the atom's charge, is placed by the one rule, nearer its N than any H and on no line or letter.
    const ions: CationName[] = ["imidazolium", "pyridinium", "histidinium", "pyrrolidinium", "piperidinium", "methylguanidinium", "tropinonium"];
    let moved = 0;
    for (const name of ions) {
      const { pivot } = cations[name];
      for (const degrees of every(15)) {
        const keyed = pastedCation(name, degrees, style, bondLength / 22);
        const body = planOfCation(keyed, name).label.slice(0, -1), count = body.slice(2);
        for (const [text, charge] of [[body, 1], [`H${count}N`, 1], [`${body}+`, 0], [`H${count}N+`, 0]] as const) {
          const typed = typedAs(keyed, text, charge, {}, pivot);
          const label = `${name} typed ${text} (${charge}) turned ${degrees}`;
          expect(asDrawn(typed, pivot), label).toEqual(asDrawn(keyed, pivot));
          const plans = planMoleculeAtomLabels(typed), own = plans.find(({ atom }) => atom.id === pivot)!;
          if (!own.labelAnchor?.hydrogens) continue;
          moved++;
          // Read from the ink alone (`signReading`), the element's letters being the N's.
          const probe = { ...own, atom: { ...own.atom, element: "N" } };
          const { nearerToAnH, onLines, onLetters, gap } = signReading(typed, plans.map((plan) => plan === own ? probe : plan), probe);
          expect({ nearerToAnH, onLines, onLetters, near: gap <= 0.45 }, label).toEqual({ nearerToAnH: false, onLines: 0, onLetters: 0, near: true });
        }
      }
    }
    expect(moved).toBeGreaterThan(100);
  }, 60_000);

  it("stands the + under the N, not over the H, where the ring bonds leave no room beside it: imidazolium turned by 270 degrees, histidinium by 265", () => {
    // In the default style, which a new document has, turned by 90 and 95 degrees as the document turns a pasted molecule (the other way about
    // from here). Main stood the + 0.52 em below the N; the corner rule stood it at the upper left corner of the N, over the H (0.20 em from the
    // N, but nearer the H than the N): a "+" there reads as the H's. Now it stands under the N, at its lower left (0.37 em from the N).
    for (const [name, degrees] of [["imidazolium", 270], ["histidinium", 265]] as const) {
      const plan = planOfCation(pastedCation(name, degrees, styles[3]!.style, styles[3]!.bondLength / 22), name);
      const em = plan.fontSizePx;
      expect(plan.labelAnchor, name).toEqual({ side: "start", length: 1, hydrogens: "left" });
      expect(plan.layout.runs.map(({ text }) => text), name).toEqual(["H", "N", "+"]);
      const [h, n, sign] = runInk(plan);
      // Just clear of the H and the N above it (0.06 em, as of any ink): under the letters, not beside them.
      expect((sign!.y - Math.max(h!.y + h!.height, n!.y + n!.height)) / em, name).toBeGreaterThanOrEqual(0.06 - 1e-6);
      // Under the N, within its width, and nearer the N than the H.
      const middle = { x: sign!.x + sign!.width / 2, y: sign!.y + sign!.height / 2, width: 0, height: 0 };
      expect(middle.x, name).toBeGreaterThan(n!.x);
      expect(middle.x, name).toBeLessThan(n!.x + n!.width);
      expect(apart(middle, n!), name).toBeLessThan(apart(middle, h!));
      // Farther from the N than the 0.25 em the corner rule allowed, within the 0.45 em the rule is read to.
      expect(signToElement(plan), name).toBeGreaterThan(0.25);
      expect(signToElement(plan), name).toBeLessThanOrEqual(0.45);
    }
  });

  it("stands the + over the N, not at the lower left corner under the H, where that corner is nearer the H than the N: imidazolium turned by 232 degrees in bold", () => {
    // The corner rule put the + at the lower left corner under the H (0.105 em from the N, nearer the H than the N); now it stands straight over
    // the N, centered on it (0.124 em from the N).
    const plan = planOfCation(pastedCation("imidazolium", 232, styles[1]!.style, styles[1]!.bondLength / 22), "imidazolium");
    const em = plan.fontSizePx;
    expect(plan.labelAnchor).toEqual({ side: "start", length: 1, hydrogens: "left" });
    const [h, n, sign] = runInk(plan);
    expect((Math.min(h!.y, n!.y) - (sign!.y + sign!.height)) / em).toBeGreaterThanOrEqual(0.06 - 1e-6);
    expect(sign!.x).toBeGreaterThanOrEqual(n!.x);
    expect(sign!.x + sign!.width).toBeLessThanOrEqual(n!.x + n!.width);
    const middle = { x: sign!.x + sign!.width / 2, y: sign!.y + sign!.height / 2, width: 0, height: 0 };
    expect(apart(middle, n!)).toBeLessThan(apart(middle, h!));
    expect(signToElement(plan)).toBeLessThan(0.15);
  });

  // Each sign here stood where it is listed in main's layout, and the one rule takes the same place: the label's runs, in em from the
  // element, by cation, style, turn and the same label as drawn then. So does any label whose hydrogens were not moved clear of its
  // bonds ("NH" beside them, "NH2+" drawn to the right too), which the rule does not read: to the thousandth of an em.
  const kept: [CationName, string, number, string][] = [
  ["imidazolium", "document", 0, "N(0.000,0.000) H(0.000,0.840) +(0.367,0.176)"], // below|start|down|1
  ["imidazolium", "document", 11, "NH(-0.361,0.000) +(1.163,-0.258)"], // right|start|up|1
  ["imidazolium", "document", 49, "NH(0.000,0.000) +(0.728,-0.258)"], // centered|start|up|1
  ["imidazolium", "document", 131, "N(0.000,0.000) H(0.000,-0.840) +(0.367,-0.258)"], // above|start|up|1
  ["imidazolium", "document", 194, "H(-0.361,0.000) N(0.000,0.000) +(0.441,-0.458)"], // left|start|up|1
  ["pyridinium", "document", 0, "NH(-0.361,0.000) +(1.163,-0.258)"], // right|start|up|1
  ["pyridinium", "document", 12, "NH(0.000,0.000) +(0.728,-0.258)"], // centered|start|up|1
  ["pyridinium", "document", 83, "N(0.000,0.000) H(0.000,-0.840) +(0.367,-0.258)"], // above|start|up|1
  ["pyridinium", "document", 138, "N(0.000,0.000) H(0.000,-0.840) +(-0.367,-0.258)"], // above|end|up|-1
  ["pyrrolidinium", "document", 0, "NH(0.000,0.000) 2(0.660,0.340) +(1.050,-0.258)"], // centered|start|up|1
  ["pyrrolidinium", "document", 22, "NH(-0.361,0.000) 2(1.103,0.340) +(1.583,-0.258)"], // right|start|up|1
  ["pyrrolidinium", "document", 59, "N(0.000,0.000) H(0.000,-1.020) 2(0.361,-0.680) +(0.417,0.176)"], // above|start|down|1
  ["pyrrolidinium", "document", 73, "N(0.000,0.000) H(0.000,-1.020) 2(0.361,-0.680) +(-0.367,-0.358)"], // above|end|up|-1
  ["pyrrolidinium", "document", 131, "H(-0.761,0.000) 2(-0.361,0.340) N(0.000,0.000) +(0.441,-0.558)"], // left|start|up|1
  ["imidazolium", "default", 0, "N(0.000,0.000) H(0.000,0.840) +(0.438,0.246)"], // below|start|down|1
  ["imidazolium", "default", 14, "NH(-0.361,0.000) +(1.163,-0.258)"], // right|start|up|1
  ["imidazolium", "default", 49, "NH(0.000,0.000) +(0.728,-0.258)"], // centered|start|up|1
  ["imidazolium", "default", 128, "N(0.000,0.000) H(0.000,-0.840) +(0.367,-0.258)"], // above|start|up|1
  ["imidazolium", "default", 197, "H(-0.361,0.000) N(0.000,0.000) +(0.441,-0.533)"], // left|start|up|1
  ["pyridinium", "default", 0, "NH(-0.361,0.000) +(1.163,-0.258)"], // right|start|up|1
  ["pyridinium", "default", 12, "NH(0.000,0.000) +(0.728,-0.258)"], // centered|start|up|1
  ["pyridinium", "default", 127, "N(0.000,0.000) H(0.000,-0.840) +(-0.367,-0.283)"], // above|end|up|-1
  ["pyrrolidinium", "default", 0, "NH(0.000,0.000) 2(0.660,0.340) +(1.050,-0.258)"], // centered|start|up|1
  ["pyrrolidinium", "default", 22, "NH(-0.361,0.000) 2(1.103,0.340) +(1.583,-0.258)"], // right|start|up|1
  ["pyrrolidinium", "default", 56, "N(0.000,0.000) H(0.000,-1.020) 2(0.361,-0.680) +(0.417,0.176)"], // above|start|down|1
  ["pyrrolidinium", "default", 69, "N(0.000,0.000) H(0.000,-1.020) 2(0.361,-0.680) +(-0.367,-0.433)"], // above|end|up|-1
  ];

  it("keeps the sign of a label where main put it where the rule takes that place too, or its hydrogens were not moved", () => {
    expect(kept.length).toBeGreaterThan(20);
    for (const [name, styleName, degrees, runs] of kept) {
      const { style, bondLength } = presetStyles.find(({ name: candidate }) => candidate === `the ${styleName} style`)!;
      const plan = planOfCation(pastedCation(name, degrees, style, bondLength / 22), name);
      const em = plan.fontSizePx;
      expect(plan.layout.runs.map((run) => `${run.text}(${(run.x / em).toFixed(3)},${(run.y / em).toFixed(3)})`).join(" "), `${name}, ${styleName}, turned ${degrees}`).toBe(runs);
    }
  });

  // Four of the 30 signs listed in main's layout (26 are above) that the rule takes elsewhere: the label's runs as the rule draws them, then
  // the sign's place in main's layout and now, (x, y) in em from the element, and its gap to the N's letters (between the ink boxes).
  const changed: [CationName, string, number, string, string, string][] = [
    // Over the N, moved left: the lower right of the N is the first place in the old order within 0.1 em of the nearest.
    ["pyridinium", "document", 158, "H(-0.361,0.000) N(0.000,0.000) +(0.441,0.601)", "+(-0.219,-0.754), gap 0.124", "+(0.441,0.601), gap 0.202"],
    // The place raised after the N, which main kept unmoved at half a line width from the N's bonds: the rule keeps their whole gap, one step
    // (0.025 em) farther out.
    ["pyridinium", "default", 80, "N(0.000,0.000) H(0.000,-0.840) +(0.392,-0.258)", "+(0.367,-0.258), gap 0.111", "+(0.392,-0.258), gap 0.136"],
    // Over the N, moved left: without the pure move across, it is three steps farther left and one step higher.
    ["pyridinium", "default", 161, "H(-0.361,0.000) N(0.000,0.000) +(-0.419,-0.779)", "+(-0.344,-0.754), gap 0.124", "+(-0.419,-0.779), gap 0.149"],
    // The place raised after the N, which main could not raise far enough to clear the H's count (0.4 em), is first in the old order and
    // within 0.1 em of the nearest: raised 0.43 em instead of lowered after the N.
    ["pyrrolidinium", "default", 136, "H(-0.761,0.000) 2(-0.361,0.340) N(0.000,0.000) +(0.441,-0.683)", "+(0.441,0.376), gap 0.185", "+(0.441,-0.683), gap 0.193"]
  ];

  it("takes another place than main's for these four signs, by the rule", () => {
    for (const [name, styleName, degrees, runs] of changed) {
      const { style, bondLength } = presetStyles.find(({ name: candidate }) => candidate === `the ${styleName} style`)!;
      const plan = planOfCation(pastedCation(name, degrees, style, bondLength / 22), name);
      const em = plan.fontSizePx;
      expect(plan.layout.runs.map((run) => `${run.text}(${(run.x / em).toFixed(3)},${(run.y / em).toFixed(3)})`).join(" "), `${name}, ${styleName}, turned ${degrees}`).toBe(runs);
    }
  });

  it("places a label without a sign as it was: a pasted pyrrole's hydrogen, in every style, turned by every degree", () => {
    // Its places in runs of degrees, as main gave them: no sign is read for it, so nothing about it changed.
    const was: Record<string, string> = {
      "the document style": "left 0-25, below 26-82, right 83-119, centered 120-165, right 166-202, above 203-265, left 266-359",
      "the document style in bold": "left 0-17, below 18-90, right 91-128, centered 129-159, right 160-197, above 198-270, left 271-359",
      "ACS 1996": "left 0-25, below 26-82, right 83-119, centered 120-165, right 166-203, above 204-264, left 265-359",
      "the default style": "left 0-22, below 23-85, right 86-119, centered 120-165, right 166-199, above 200-268, left 269-359",
      "the handwriting style": "left 0-8, below 9-98, right 99-123, centered 124-165, right 166-189, above 190-280, left 281-359",
      "the RSC journal style": "left 0-22, below 23-85, right 86-119, centered 120-165, right 166-200, above 201-267, left 268-359"
    };
    for (const { name, style, bondLength } of presetStyles) {
      const runs: { place: Place; from: number; to: number }[] = [];
      for (const degrees of everyDegree) {
        const place = placeOf(planOf(pastedPyrrole(degrees, style, bondLength / 22)));
        if (runs.at(-1)?.place === place) runs.at(-1)!.to = degrees;
        else runs.push({ place, from: degrees, to: degrees });
      }
      expect(runs.map(({ place, from, to }) => `${place} ${from}-${to}`).join(", "), name).toBe(was[name]);
    }
  });

  it("places the labels of a piperidine and a nitrobenzene that carry no sign as they were, in every style, turned by every degree", () => {
    // Piperidine's NH has no sign: its places in runs of degrees, as main gave them. Nitrobenzene's =O has none and is a bare O whatever the turn.
    // Its N+ and O- have signs and no hydrogens to move: the rule does not read them, so their layouts are pinned too, each as the first 12
    // hex digits of the SHA-1 of the 360 layouts (label, anchor and runs in em), written from main.
    const piperidineWas: Record<string, string> = {
      "the document style": "above 0-37, left 38-145, below 146-214, right 215-251, centered 252-285, right 286-322, above 323-359",
      "the document style in bold": "above 0-42, left 43-137, below 138-222, right 223-260, centered 261-279, right 280-317, above 318-359",
      "ACS 1996": "above 0-36, left 37-145, below 146-214, right 215-251, centered 252-285, right 286-323, above 324-359",
      "the default style": "above 0-40, left 41-142, below 143-217, right 218-251, centered 252-285, right 286-319, above 320-359",
      "the handwriting style": "above 0-52, left 53-128, below 129-230, right 231-255, centered 256-285, right 286-309, above 310-359",
      "the RSC journal style": "above 0-39, left 40-142, below 143-217, right 218-251, centered 252-285, right 286-320, above 321-359"
    };
    const nitroSignsWas: Record<string, { n: string; o2: string }> = {
      "the document style": { n: "b59e71755dec", o2: "1517b6246ac5" },
      "the document style in bold": { n: "24430a9d6983", o2: "7f1b973cebf1" },
      "ACS 1996": { n: "837c0028690b", o2: "1293ee41a92a" },
      "the default style": { n: "fae1914cc149", o2: "761345c1dd0a" },
      "the handwriting style": { n: "40712d0d3170", o2: "a4fb7226761b" },
      "the RSC journal style": { n: "ead78f1edd48", o2: "ceffc8144ea2" }
    };
    const layoutOf = (plan: AtomLabelPlan) => `${plan.label}|${JSON.stringify(plan.labelAnchor ?? null)}|${plan.layout.runs.map((run) =>
      `${run.text}(${(run.x / plan.fontSizePx).toFixed(3)},${(run.y / plan.fontSizePx).toFixed(3)},${run.textAnchor})`).join(" ")}`;
    const digest = (layouts: string[]) => createHash("sha1").update(layouts.join("\n")).digest("hex").slice(0, 12);
    for (const { name, style, bondLength } of presetStyles) {
      const runs: { place: Place; from: number; to: number }[] = [];
      const nitro: Record<"n" | "o1" | "o2", string[]> = { n: [], o1: [], o2: [] };
      for (const degrees of everyDegree) {
        const piperidine = turnedAbout(neutrals.piperidine as Cation, degrees, style, bondLength / 22);
        const place = placeOf(planMoleculeAtomLabels(piperidine).find(({ atom }) => atom.id === "a0")!);
        if (runs.at(-1)?.place === place) runs.at(-1)!.to = degrees;
        else runs.push({ place, from: degrees, to: degrees });
        const plans = planMoleculeAtomLabels(turnedAbout(neutrals.nitrobenzene as Cation, degrees, style, bondLength / 22));
        for (const id of ["n", "o1", "o2"] as const) nitro[id].push(layoutOf(plans.find(({ atom }) => atom.id === id)!));
      }
      expect(runs.map(({ place, from, to }) => `${place} ${from}-${to}`).join(", "), `piperidine, ${name}`).toBe(piperidineWas[name]);
      expect(new Set(nitro.o1), `nitrobenzene's =O, ${name}`).toEqual(new Set(["O|null|O(0.000,0.000,middle)"]));
      expect({ n: digest(nitro.n), o2: digest(nitro.o2) }, `nitrobenzene's N+ and O-, ${name}`).toEqual(nitroSignsWas[name]);
    }
  });

  it("reads a sign's place only for a charged label, and only where another bond or label is near", () => {
    // `signPlacements` counts the signs placed clear of bonds: the one a charged label's layout places, and one for each place read here.
    const work = (molecule: MoleculeObject) => {
      const before = { ...atomLabelPlanningWorkForTesting() };
      planMoleculeAtomLabels(molecule);
      const after = atomLabelPlanningWorkForTesting();
      return { signPlacements: after.signPlacements - before.signPlacements, signBondsExamined: after.signBondsExamined - before.signBondsExamined };
    };
    // A neutral NH between two bonds, a charged NH2+ between them with no other bond or letter within three em: its sign is placed once, in its
    // own layout, and none is read for the places of its hydrogens.
    expect(work(star("N", 1, [30, 150]))).toEqual({ signPlacements: 0, signBondsExamined: 0 });
    expect(work(star("N", 2, [30, 150], { charge: 1 }))).toEqual({ signPlacements: 1, signBondsExamined: 2 });
    // The same two bonds with a third atom's bond and its letter near: the sign's place is read for the places that are tried.
    const crowded = (charge: number): MoleculeObject => {
      const alone = star("N", charge ? 2 : 1, [30, 150], { charge });
      return { ...alone, atoms: [...alone.atoms, { id: "f1", element: "C", formalCharge: 0, x: 200, y: 214 }, { id: "f2", element: "O", formalCharge: 0, x: 212, y: 226, hydrogenCount: 0, labelVisible: true }],
        bonds: [...alone.bonds, { id: "foreign", fromAtomId: "f1", toAtomId: "f2", order: "single" }] };
    };
    expect(work(crowded(0)).signPlacements).toBe(0);
    expect(work(crowded(1)).signPlacements).toBeGreaterThan(1);
  });
});

describe("a charge sign stands on no more lines and letters than the centered label's does", () => {
  /** Tropinone with its N protonated, as it is drawn on a page, turned `degrees` about the N: its N's two ring bonds and its methyl leave at
   * 120 degrees or less, and cage bonds run beside the places the H may take. */
  const cage = (degrees: number, style: Style): MoleculeObject => {
    const { atoms, bonds } = cations.tropinonium as Cation;
    const [cos, sin] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
    return moleculeOf(atoms.map(([id, element, x, y, formalCharge]): MoleculeAtom => ({ id, element, formalCharge,
      x: 295.97 + (x - 295.97) * cos - (y - 299.32) * sin, y: 299.32 + (x - 295.97) * sin + (y - 299.32) * cos })),
    bonds.map(([id, fromAtomId, toAtomId, order]) => ({ id, fromAtomId, toAtomId, order })), style);
  };
  /** The lines of the bonds that do not end at the N which a sign's ink lies on (an overlap), and the letters of other atoms it is within
   * 0.1 px of, on the page. */
  const onWhat = (molecule: MoleculeObject, plan: AtomLabelPlan, sign: AtomLabelClipShape[]) => {
    const own = new Set(molecule.bonds.filter((bond) => bond.fromAtomId === plan.atom.id || bond.toAtomId === plan.atom.id).map((bond) => bond.id));
    const lines = strokesOn(plannedBondStrokes(molecule).filter((stroke) => !own.has(stroke.bondId)), sign).length;
    const letters = plansOf(molecule).filter((other) => other.atom.id !== plan.atom.id).flatMap((other) =>
      (atomLabelRunClipShapes(other.layout.runs, other.drawingStyle) ?? []).map(({ box }) => ({ x: box.x + other.anchor.x, y: box.y + other.anchor.y, width: box.width, height: box.height })))
      .filter((box) => sign.some((shape) => Math.hypot(Math.max(0, shape.box.x - box.x - box.width, box.x - shape.box.x - shape.box.width),
        Math.max(0, shape.box.y - box.y - box.height, box.y - shape.box.y - shape.box.height)) <= 0.1)).length;
    return { lines, letters };
  };
  /** What the planned sign lies on, and what the sign of the centered label (main's, the layout before the hydrogens moved, which keeps its
   * sign off the bonds too) lies on. */
  const signOn = (molecule: MoleculeObject) => {
    const [plan, centeredPlan] = [molecule, centered(molecule)].map(planOf);
    return { plan: plan!, now: onWhat(molecule, plan!, chargeSignShapesOnPage(plan!)), centered: onWhat(molecule, plan!, chargeSignShapesOnPage(centeredPlan!)) };
  };

  // The turns, by style, that the cases below name: eight at which the H beside the N put the sign on a cage bond where the centered label's sign
  // was on none, with the place taken now, and one where the sign beside the H is clear of every line. The sweep below takes fewer turns than
  // every degree, so it takes each of these in its style as well.
  const signOnACageBond = [
    { name: "ACS 1996", degrees: 90, place: "centered" }, { name: "the handwriting style", degrees: 90, place: "centered" },
    { name: "the document style", degrees: 90, place: "centered" }, { name: "the default style", degrees: 90, place: "centered" },
    // Turned by 0 degrees the H to the left, the next place, leaves b1 3.02 pt of its 3.13 pt floor (the bond floor, P1 of 1.2.7):
    // the centered label keeps every bond.
    { name: "the document style", degrees: 0, place: "centered" }, { name: "the document style", degrees: 62, place: "centered" },
    { name: "the document style", degrees: 84, place: "below" }, { name: "the document style", degrees: 100, place: "above" },
    // Where the sign beside the H is clear of every line, the H stays there.
    { name: "the handwriting style", degrees: 62, place: "right" }
  ];

  it.each(presetStyles)("never lies on a foreign line or letter where the centered label's sign does not, protonated tropinone turned in steps of 5 degrees and at the turns named above: $name", ({ name: styleName, style, shift }) => {
    // The H to the right of the N, which no bond came near, put the sign on a cage bond at 21 to 91 of 360 turns (none in the RSC style)
    // where the centered label's sign was clear; a place that does that is out, and the next place the tiers allow is taken, else the
    // centered label.
    const turns = [...new Set([...turnsFrom(5, shift), ...signOnACageBond.filter(({ name }) => name === styleName).map(({ degrees }) => degrees)])];
    let moved = 0;
    for (const degrees of turns) {
      const { plan, now, centered } = signOn(cage(degrees, style));
      expect(plan.label).toBe("NH+");
      if (plan.labelAnchor) moved++;
      expect(now.lines, `turned ${degrees}: lines`).toBeLessThanOrEqual(centered.lines);
      expect(now.letters, `turned ${degrees}: letters`).toBeLessThanOrEqual(centered.letters);
    }
    expect(moved).toBeGreaterThan(turns.length * 0.55);
  });

  it.each(signOnACageBond)("takes the next place, or the centered label, where the H beside the N put the sign on a cage bond: $name, turned by $degrees degrees", ({ name, degrees, place }) => {
    const { style } = presetStyles.find((candidate) => candidate.name === name)!;
    const { plan, now, centered: centeredSign } = signOn(cage(degrees, style));
    // The H to the right put the sign on a ring bond (b7, b9 and b10, or b10) where the centered label's sign was on none.
    expect(centeredSign).toEqual({ lines: 0, letters: 0 });
    expect(placeOf(plan)).toBe(place);
    expect(now).toEqual({ lines: 0, letters: 0 });
  });

  it("leaves the H to the right where the sign lies on no line there: the cage turned by 90 degrees without the bond b10 the sign lay on", () => {
    // Turned by 90 degrees (ACS 1996) the H to the right is the place the tiers take, and the sign lies on b10 there, so the place is out
    // for the sign alone and the centered label is drawn. The same cage without b10 leaves the H to the right.
    const molecule = cage(90, styles[2]!.style);
    expect(signOn(molecule).plan.labelAnchor).toBeUndefined();
    const without: MoleculeObject = { ...molecule, bonds: molecule.bonds.filter((bond) => bond.id !== "b10") };
    const plan = planMoleculeAtomLabels(without).find(({ atom }) => atom.id === "n")!;
    expect(placeOf(plan)).toBe("right");
    expect(onWhat(without, plan, chargeSignShapesOnPage(plan))).toEqual({ lines: 0, letters: 0 });
  });
});

describe("a label setting changed on the same atoms and bonds is planned as fresh arrays are", () => {
  type Skeleton = { atoms: [id: string, element: string, x: number, y: number][]; bonds: [id: string, from: string, to: string, order?: MoleculeObject["bonds"][number]["order"]][] };
  const bondLength = 22;
  const across = bondLength * Math.sqrt(3) / 2;
  const onRing = (index: number): [number, number] => [bondLength * Math.cos((-90 + 60 * index) * Math.PI / 180), bondLength * Math.sin((-90 + 60 * index) * Math.PI / 180)];
  /** The end of a methyl bond on ring atom `index`, 60 degrees to one side (-1 or 1) of the bond that points away from the ring's center. */
  const methylOn = (index: number, side: number): [number, number] => {
    const [x, y] = onRing(index);
    const angle = (-90 + 60 * index + 60 * side) * Math.PI / 180;
    return [x + bondLength * Math.cos(angle), y + bondLength * Math.sin(angle)];
  };
  /** 1,8-bis(methylamino)naphthalene, CNc1cccc2cccc(NC)c12: an N on each peri carbon (C1 and C8, 38 px apart) with both methyls to the left,
   * so that the H of the right N has the other N's methyl beside it. */
  const naphthalene: Skeleton = {
    atoms: [["c1", "C", across, bondLength], ["c2", "C", 2 * across, bondLength / 2], ["c3", "C", 2 * across, -bondLength / 2], ["c4", "C", across, -bondLength],
      ["c4a", "C", 0, -bondLength / 2], ["c5", "C", -across, -bondLength], ["c6", "C", -2 * across, -bondLength / 2], ["c7", "C", -2 * across, bondLength / 2],
      ["c8", "C", -across, bondLength], ["c8a", "C", 0, bondLength / 2], ["n1", "N", across, 2 * bondLength], ["m1", "C", 0, 2.5 * bondLength],
      ["n8", "N", -across, 2 * bondLength], ["m8", "C", -2 * across, 2.5 * bondLength]],
    bonds: [["b1", "c1", "c2", "double"], ["b2", "c2", "c3"], ["b3", "c3", "c4", "double"], ["b4", "c4", "c4a"], ["b5", "c4a", "c5"], ["b6", "c5", "c6", "double"],
      ["b7", "c6", "c7"], ["b8", "c7", "c8", "double"], ["b9", "c8", "c8a"], ["b10", "c8a", "c1"], ["b11", "c4a", "c8a", "double"], ["b12", "c1", "n1"],
      ["b13", "n1", "m1"], ["b14", "c8", "n8"], ["b15", "n8", "m8"]]
  };
  /** 2,2,6,6-tetramethylpiperidine, CC1(C)CCCC(C)(C)N1: the N at the top of the ring and a pair of methyls on each carbon beside it. */
  const piperidine: Skeleton = {
    atoms: [["n", "N", ...onRing(0)], ["c2", "C", ...onRing(1)], ["c3", "C", ...onRing(2)], ["c4", "C", ...onRing(3)], ["c5", "C", ...onRing(4)], ["c6", "C", ...onRing(5)],
      ["m2a", "C", ...methylOn(1, -1)], ["m2b", "C", ...methylOn(1, 1)], ["m6a", "C", ...methylOn(5, -1)], ["m6b", "C", ...methylOn(5, 1)]],
    bonds: [["b1", "n", "c2"], ["b2", "c2", "c3"], ["b3", "c3", "c4"], ["b4", "c4", "c5"], ["b5", "c5", "c6"], ["b6", "c6", "n"],
      ["b7", "c2", "m2a"], ["b8", "c2", "m2b"], ["b9", "c6", "m6a"], ["b10", "c6", "m6b"]]
  };
  /** The skeleton turned by `degrees` about its origin, in new atom and bond arrays. */
  const turned = ({ atoms, bonds }: Skeleton, degrees: number, style: Style): MoleculeObject => {
    const [cos, sin] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
    return moleculeOf(atoms.map(([id, element, x, y]): MoleculeAtom => ({ id, element, formalCharge: 0, x: 300 + x * cos - y * sin, y: 300 + x * sin + y * cos })),
      bonds.map(([id, fromAtomId, toAtomId, order = "single"]) => ({ id, fromAtomId, toAtomId, order })), style);
  };
  /** What a plan says of each label: its text, where its hydrogens stand and its layout. */
  const planned = (molecule: MoleculeObject) => planMoleculeAtomLabels(molecule).map(({ atom, label, labelAnchor, anchor, layout }) => ({ id: atom.id, label, labelAnchor, anchor, layout }));
  const nitrogens = (molecule: MoleculeObject) => planned(molecule).filter(({ id }) => id.startsWith("n"));
  const molecules = [{ name: "1,8-bis(methylamino)naphthalene", skeleton: naphthalene }, { name: "2,2,6,6-tetramethylpiperidine", skeleton: piperidine }];
  const settings = ["atomLabelShowTerminalCarbons", "atomLabelHideImplicitHydrogens"] as const;

  it.each(molecules.flatMap((molecule) => settings.flatMap((setting) => [false, true].map((first) => ({ ...molecule, setting, first })))))(
    "plans $name as fresh arrays do with $setting set to $first, then the other way, then back, turned in steps of 15 degrees", ({ skeleton, setting, first }) => {
      // One molecule's atoms and bonds planned with the setting `first`, then not `first`, then `first` again: only its style changes, so
      // what an atom found of the labels near it (`hydrogenSideForeign`) is kept from the first plan. Each plan is compared with that of
      // new arrays, which keep nothing.
      let differing = 0;
      for (let degrees = 0; degrees < 360; degrees += 15) {
        const fresh = (value: boolean) => turned(skeleton, degrees, { ...documentStyle, [setting]: value });
        const base = fresh(first);
        for (const value of [first, !first, first]) {
          const same = { ...base, style: { ...base.style, [setting]: value } };
          expect(same.atoms).toBe(base.atoms);
          expect(same.bonds).toBe(base.bonds);
          expect(planned(same), `turned ${degrees}, ${setting} ${value}`).toEqual(planned(fresh(value)));
        }
        // Turns that tell the two apart: the N's plan is not the same with the setting on as off.
        if (JSON.stringify(nitrogens(fresh(first))) !== JSON.stringify(nitrogens(fresh(!first)))) differing++;
      }
      expect(differing).toBeGreaterThanOrEqual(5);
    });

  /**
   * `molecule` with a literal NH3+ label 17 px left of and 2 px below its ring N, bonded to a carbon 22 px to its right (which lies
   * beside the ring N, a crowd). The bond is bold, so its band, and the label's halo, place the ammonium's sign and with it the
   * ink the ring N's hydrogens keep off.
   */
  const withTerminalAmmonium = (molecule: MoleculeObject): MoleculeObject => {
    const ring = molecule.atoms.find(({ id }) => id === "n")!;
    const [x, y] = [ring.x - 17, ring.y + 2];
    return {
      ...molecule,
      atoms: [...molecule.atoms, { id: "nh3", element: "NH3+", formalCharge: 0, labelLiteral: true, x, y }, { id: "cx", element: "C", formalCharge: 0, x: x + 22, y }],
      bonds: [...molecule.bonds, { id: "bx", fromAtomId: "nh3", toAtomId: "cx", order: "single", display: { bondStyle: "bold" } }]
    };
  };
  /** The two settings at the values the other starts from: a bold bond as wide as 3, no label background. */
  const crowdedStyle = { atomLabelBackgroundColor: "transparent", bondBoldWidthPx: 3 };
  const neighbourSettings = [
    { name: "the label background", setting: "atomLabelBackgroundColor", from: "transparent", to: "#ffcc00" },
    { name: "the bold bond width", setting: "bondBoldWidthPx", from: 3, to: 8 }
  ] as const;

  it.each(neighbourSettings)("plans a terminal ammonium beside the crowded ring NH as fresh arrays do with $name changed from $from to $to, then back", ({ setting, from, to }) => {
    // The ring N's hydrogens read the ammonium's label (`hydrogenSideForeign`), which the setting places a different sign for.
    // Only the style changes between plans of the same atoms and bonds, so what the N found of the labels near it is kept from the first.
    const fresh = (value: string | number) => withTerminalAmmonium(turned(piperidine, 15, { ...documentStyle, ...crowdedStyle, [setting]: value }));
    const base = fresh(from);
    expect(planned(fresh(from))).not.toEqual(planned(fresh(to)));
    for (const value of [from, to, from, to]) {
      const same = { ...base, style: { ...base.style, [setting]: value } };
      expect(same.atoms).toBe(base.atoms);
      expect(same.bonds).toBe(base.bonds);
      expect(planned(same), `${setting} ${value}`).toEqual(planned(fresh(value)));
    }
  });
});

/** What is drawn of the label of `id` (`n`) and of every bond: its text, anchor, place, runs, bounds and hit box, and the bonds' lines; and
 * what every atom's label draws, which a label read as another atom's ink changes. */
function asDrawn(molecule: MoleculeObject, id = "n") {
  const plans = planMoleculeAtomLabels(molecule);
  const { label, labelAnchor, anchor, anchorOffset, layout } = plans.find(({ atom }) => atom.id === id)!;
  return { label, labelAnchor, anchor, anchorOffset, layout, bonds: plannedBondStrokes(molecule),
    labels: plans.map((plan) => ({ id: plan.atom.id, label: plan.label, labelAnchor: plan.labelAnchor, anchor: plan.anchor, layout: plan.layout })) };
}

describe("a label typed as one element with its own hydrogens is drawn as the element label with the same letters", () => {
  it.each(styles)("a typed NH and HN on a pasted pyrrole, at 24 angles: $name", ({ style, bondLength }) => {
    const wasWrong = { NH: 0, HN: 0 }, places = new Set<Place>();
    for (const degrees of every(15)) {
      const keyed = pastedPyrrole(degrees, style, bondLength / 22);
      for (const text of ["NH", "HN"] as const) {
        const typed = typedAs(keyed, text);
        expect(asDrawn(typed), `${text} at ${degrees}`).toEqual(asDrawn(keyed));
        expect(drawnMargin(typed), `${text} at ${degrees}`).toBeGreaterThanOrEqual(margin - (style.stylePresetId === SketchStylePreset.id ? 0.002 : slack));
        if (drawnMargin(centered(typed)) < 0) wasWrong[text]++;
      }
      places.add(placeOf(planOf(keyed)));
    }
    // Laid out as it was, a ring bond ended nearer to the H than to the N at most of these angles.
    expect(wasWrong.NH).toBeGreaterThan(12);
    expect(wasWrong.HN).toBeGreaterThan(12);
    expect([...places]).toEqual(expect.arrayContaining(["above", "below", "centered", "left"]));
  });

  it.each(styles)("typed NH2+, NH+, PH, OH+, SiH2 and CH between two bonds 90, 108 or 120 degrees apart, at 24 angles: $name", ({ style, bondLength: length }) => {
    // Each typed text with the atom's own charge, and the element, hydrogens and charge of the label with the same letters.
    const labels: [text: string, charge: number, element: string, hydrogens: number, keyedCharge: number][] = [
      ["NH2", 1, "N", 2, 1], ["H2N", 1, "N", 2, 1], ["NH2+", 0, "N", 2, 1], ["H2N+", 0, "N", 2, 1], ["NH", 1, "N", 1, 1], ["NH+", 0, "N", 1, 1],
      ["PH", 0, "P", 1, 0], ["HP", 0, "P", 1, 0], ["OH", 1, "O", 1, 1], ["SiH2", 0, "Si", 2, 0], ["CH", 0, "C", 1, 0], ["NH2", -1, "N", 2, -1]
    ];
    for (const [text, charge, element, hydrogens, keyedCharge] of labels) {
      for (const between of [90, 108, 120]) {
        for (const first of every(15)) {
          const keyed = star(element, hydrogens, [first, first + between], { charge: keyedCharge, style, length });
          expect(asDrawn(typedAs(keyed, text, charge)), `${text} ${charge} ${first}/${first + between}`).toEqual(asDrawn(keyed));
        }
      }
    }
  });

  it("with three bonds, a hydrogen bond, and where the style hides implicit hydrogens", () => {
    for (const first of every(15)) {
      const three = star("N", 1, [first, first + 120, first + 240], { charge: 1 });
      expect(asDrawn(typedAs(three, "NH", 1)), `three bonds at ${first}`).toEqual(asDrawn(three));
      const hydrogenBonded = star("N", 2, [first, first + 120], { orders: ["single", "hydrogen"] });
      expect(asDrawn(typedAs(hydrogenBonded, "NH2")), `a hydrogen bond at ${first}`).toEqual(asDrawn(hydrogenBonded));
      // The typed letters are no implicit hydrogens: they stay, where they are drawn without that style.
      const hiding = star("N", 1, [first, first + 108], { style: { ...documentStyle, atomLabelHideImplicitHydrogens: true } });
      expect(planOf(hiding).label).toBe("N");
      expect(planOf(typedAs(hiding, "NH")).label).toBe("NH");
      expect(planOf(typedAs(hiding, "NH")).layout).toEqual(planOf(typedAs({ ...hiding, style: documentStyle }, "NH")).layout);
    }
  });

  it("with any file's text position, zero included, keeps the typed label's centered layout and hit boxes", () => {
    for (const first of every(15)) for (const px of [0, 0.6, 6, 12]) for (let direction = 0; direction < 8; direction++) {
      const angle = direction * Math.PI / 4;
      const labelOffset = { x: px * Math.cos(angle), y: px * Math.sin(angle) };
      const molecule = typedAs(star("N", 1, [first, first + 108]), "NH", 0, { labelOffset });
      const plan = planOf(molecule);
      expect(plan.label, `${px} px at ${direction * 45}`).toBe("NH");
      expect(plan.labelAnchor, `${px} px at ${direction * 45}`).toBeUndefined();
      expect(plan.layout, `${px} px at ${direction * 45}`).toEqual(atomLabelLayout("NH", plan.drawingStyle));
      expect(nativeAtomLabelHydrogensHitBoxes(molecule), `${px} px at ${direction * 45}`).toEqual([]);
      expect(molecule.atoms.find(({ id }) => id === "n")!.labelOffset).toEqual(labelOffset);
    }
  });

  it.each(styles)("turns its H to the acceptor of a hydrogen bond as the element label does, a ring N with its two bonds turned by every 15 degrees: $name", ({ style, bondLength: length }) => {
    // A ring NH, and a ring ammonium with two H, each with an acceptor (an O with none to give) 0, 30 or 60 degrees off the way out of the ring.
    const kinds: { hydrogens: number; charge: number; typed: [text: string, charge: number][] }[] = [
      { hydrogens: 1, charge: 0, typed: [["NH", 0], ["HN", 0]] }, { hydrogens: 2, charge: 1, typed: [["NH2", 1], ["H2N", 1], ["NH2+", 0], ["H2N+", 0]] }
    ];
    let decided = 0, atH = 0, total = 0;
    for (const first of every(15)) for (const offset of [0, 30, -30, 60, -60]) for (const { hydrogens, charge, typed } of kinds) {
      const ring = star("N", hydrogens, [first, first + 108], { charge, style, length });
      const keyed = withAcceptor(ring, first + 54 + 180 + offset);
      for (const [text, own] of typed) {
        const molecule = typedAs(keyed, text, own);
        expect(asDrawn(molecule), `${text} at ${first}, acceptor ${offset} off`).toEqual(asDrawn(keyed));
        // The ring bonds alone would put the H elsewhere, and the typed one's was told by the acceptor.
        if (placeOf(planOf(molecule)) !== placeOf(planOf(typedAs(ring, text, own)))) decided++;
      }
      // The handwriting style draws no stroke for a hydrogen bond to read, so only its place is compared there.
      if (plannedBondStrokes(keyed).some((stroke) => stroke.bondId === "ha")) {
        total++;
        if (lineAtH(typedAs(keyed, ...typed[0]!)) >= margin - 0.002) atH++;
      }
    }
    expect(decided).toBeGreaterThan(50);
    // The dashed line ends at the H in most of the drawings, as it does for the element label.
    if (total > 0) expect(atH / total).toBeGreaterThan(0.6);
  });

  it("with one bond, a typed OH or NH2 gives a hydrogen bond to an acceptor as the element label does, and keeps its layout where none is given to", () => {
    let decided = 0;
    for (const [element, hydrogens, typed] of [["O", 1, ["OH", "HO"]], ["N", 2, ["NH2", "H2N"]]] as const) {
      for (const bond of every(15)) {
        const chain = star(element, hydrogens, [bond]);
        for (const offset of [180, 150, 210, 120, 240, 90, 270, 60, 300]) {
          const keyed = withAcceptor(chain, bond + offset);
          for (const text of typed) {
            const molecule = typedAs(keyed, text);
            expect(asDrawn(molecule), `${text}, bond at ${bond}, acceptor at ${offset}`).toEqual(asDrawn(keyed));
            if (placeOf(planOf(molecule)) !== placeOf(planOf(withAcceptor(typedAs(chain, text), bond + offset, { hydrogens: 1 })))) decided++;
          }
        }
      }
    }
    expect(decided).toBeGreaterThan(50);
    // A hydrogen bond to an atom that has an H to give (an O with one) turns nothing: the typed label is as the element label with that bond.
    for (const bond of every(15)) {
      const donor = withAcceptor(star("O", 1, [bond]), bond + 180, { hydrogens: 1 });
      expect(asDrawn(typedAs(donor, "OH")), `a donor at ${bond}`).toEqual(asDrawn(donor));
    }
  });

  it("a floating charge's part of the charge is drawn by the mark, whichever way the label is typed", () => {
    for (const first of every(15)) {
      const keyed = star("N", 1, [first, first + 108], { charge: 1, atom: { markCharge: 1 } });
      expect(planOf(keyed).label).toBe("NH");
      for (const text of ["NH", "HN"]) expect(asDrawn(typedAs(keyed, text, 1, { markCharge: 1 })), `${text} at ${first}`).toEqual(asDrawn(keyed));
      // With a sign beside it, the same charge is the sign of the label (not the mark's), and its sign is placed as the element's.
      const signed = withAcceptor(star("N", 1, [first, first + 108], { charge: 1 }), first + 54 + 180);
      for (const text of ["NH+", "HN+"]) expect(asDrawn(typedAs(signed, text)), `${text} at ${first}, beside an acceptor`).toEqual(asDrawn(signed));
    }
  });

  it.each(presetStyles)("keeps its H off the lines and letters the element label's H keeps off, a protonated tropinone turned by every 3 degrees: $name", ({ style, bondLength }) => {
    // The N's two ring bonds and its methyl leave at 120 degrees or less, with cage bonds running past the places beside it and a letter (the O) near.
    const places = new Set<Place>();
    for (let degrees = 0; degrees < 360; degrees += 3) {
      const keyed = pastedCation("tropinonium", degrees, style, bondLength / 22);
      places.add(placeOf(planOf(keyed)));
      for (const [text, charge] of [["NH", 1], ["HN", 1], ["NH+", 0], ["HN+", 0]] as const) {
        expect(asDrawn(typedAs(keyed, text, charge)), `${text} turned ${degrees}`).toEqual(asDrawn(keyed));
      }
    }
    expect(places.size).toBeGreaterThan(2);
  });

  it("changes nothing the molecule stores, and plans the atom as it is stored", () => {
    for (const [text, charge] of [["HN", 0], ["NH", 0], ["H2N", 1], ["NH2+", 0]] as const) {
      const molecule = typedAs(star("N", 1, [30, 150]), text, charge);
      const before = JSON.stringify(molecule);
      expect(planOf(molecule).labelAnchor?.hydrogens).toBe("below");
      expect(planOf(molecule).atom).toBe(molecule.atoms.find((atom) => atom.id === "n"));
      plannedBondStrokes(molecule);
      expect(JSON.stringify(molecule)).toBe(before);
    }
  });
});

describe("every other typed label is laid out as it was", () => {
  /** Expects the label of `n` laid out as a label that is no element's always was: `nonElementAtomLabelPlacement` alone. */
  function expectAsBefore(molecule: MoleculeObject, name: string) {
    const plan = planOf(molecule);
    const bonded = molecule.bonds.filter((bond) => bond.order !== "hydrogen").map((bond) => molecule.atoms.find((atom) => atom.id === bond.toAtomId)!);
    const { label, anchor } = nonElementAtomLabelPlacement(plan.atom, bonded, plan.drawingStyle)!;
    expect({ label: plan.label, anchor: plan.labelAnchor }, name).toEqual({ label, anchor });
    if (!/[+-]$/u.test(label)) expect(plan.layout, name).toEqual(atomLabelLayout(label, plan.drawingStyle, anchor));
    return plan;
  }

  it("on one bond or none, at 24 angles", () => {
    for (const [text, charge] of [["NH", 0], ["HN", 0], ["NH2", 0], ["H2N", 0], ["OH", 0], ["HO", 0], ["CH3", 0], ["NH3", 0], ["NH3", 1], ["NH3+", 0], ["H3N+", 0], ["NH2", 1], ["OH", -1]] as const) {
      for (const direction of every(15)) {
        const plan = expectAsBefore(typedAs(star("N", 0, [direction]), text, charge), `${text} ${charge} at ${direction}`);
        // Only the terminal ammonium turns to face its bond; every other label reads as typed.
        const typed = `${text}${charge === 0 ? "" : charge > 0 ? "+" : "-"}`;
        if (typed !== "NH3+" && typed !== "H3N+") expect(plan.label).toBe(typed);
      }
      expectAsBefore(typedAs(star("N", 0, []), text, charge), `${text} ${charge} alone`);
    }
  });

  it("a terminal ammonium keeps its own path with a hydrogen bond beside its bond", () => {
    for (const direction of every(15)) {
      const molecule = typedAs(star("N", 3, [direction, direction + 120], { orders: ["single", "hydrogen"] }), "NH3", 1);
      const plan = expectAsBefore(molecule, `at ${direction}`);
      expect(plan.labelAnchor?.hydrogens).toBeUndefined();
      expect(plan.label).toBe(plan.labelAnchor!.side === "end" ? "H3N+" : "NH3+");
    }
  });

  it("a group, an abbreviation, a side-dependent label, and letters an element label would not write, on two bonds and three", () => {
    for (const text of ["OMe", "MeO", "NMe", "NMe2", "NHMe", "NHBoc", "N(CH3)2", "CONH2", "SCN", "CN", "Ph", "Boc", "NH1", "HNH", "15NH", "NOH", "N2H", "nh", "R1"]) {
      for (const between of [[108], [120, 240]]) {
        for (const first of every(15)) {
          expectAsBefore(typedAs(star("N", 0, [first, ...between.map((turn) => first + turn)]), text), `${text} at ${first}`);
        }
      }
    }
    // The atom's own 2+ is not a hydrogen count: typed HN takes the same hydride path as NH.
    for (const first of every(15)) {
      const plan = planOf(typedAs(star("N", 0, [first, first + 108]), "HN", 2));
      expect(plan.label, `HN with 2+ at ${first}`).toBe("NH2+");
      expect(plan.layout.runs.at(-1)).toMatchObject({ text: "2+", script: "superscript" });
      expect(plan.layout.runs.slice(0, -1).every((run) => run.script === "normal")).toBe(true);
    }
  });
});
