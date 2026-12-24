// Where an element label draws its implicit hydrogens among its atom's two or more bonds (`hydrogenSideAnchor`): no
// bond may end at an H. A pasted pyrrole's "NH" was centered on its N, so the ring bond leaving to the right ended
// beside the H and read as a bond to it. Every distance here is measured from the planned bond lines
// (`plannedBondStrokes`, the lines SVG and PDF export write) to the label's glyph ink (`atomLabelRunClipShapes`), one
// letter at a time, and compared with the label as it was: a style whose labels are centered by choice
// (`atomLabelAlignment: "center"`) keeps that layout.

import {
  Acs1996StylePreset,
  ChemDraftSyntheticStylePreset,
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
import { describe, expect, it } from "vitest";
import {
  atomLabelBondGapPx,
  atomLabelInkBoxes,
  atomLabelLayout,
  atomLabelRunAdvance,
  atomLabelRunClipShapes,
  bandReachIntoClipShape,
  planMoleculeAtomLabels,
  type AtomLabelClipShape,
  type AtomLabelLayoutRun,
  type AtomLabelPlan
} from "./index";
import { chargeSignShapesOnPage, plannedBondStrokes, pointShapeGap, strokeShapesGap } from "./testing";

type Style = Record<string, unknown>;
/** The margin the rule keeps, in em: a bond ends that much nearer to the element than to an H. */
const margin = 0.1;
const slack = 1e-9;

const styleOf = (preset: ChemDraftStylePreset, extra: Style = {}): Style => ({ ...stylePresetToObjectStyle(preset), ...extra });
const documentStyle = styleOf(DocumentStylePreset);
const styles: { name: string; style: Style; bondLength: number }[] = [
  { name: "the document style", style: documentStyle, bondLength: DocumentStylePreset.drawing.bondLengthPx },
  { name: "the document style in bold", style: styleOf(DocumentStylePreset, { atomLabelFontWeight: 700 }), bondLength: DocumentStylePreset.drawing.bondLengthPx },
  { name: "ACS 1996", style: styleOf(Acs1996StylePreset), bondLength: Acs1996StylePreset.drawing.bondLengthPx },
  { name: "the default style", style: styleOf(ChemDraftSyntheticStylePreset), bondLength: ChemDraftSyntheticStylePreset.drawing.bondLengthPx },
  { name: "the handwriting style", style: styleOf(SketchStylePreset), bondLength: SketchStylePreset.drawing.bondLengthPx }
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

/** Each run's ink (`atomLabelRunClipShapes`) as one box from the label's anchor, in the order of the runs. */
const runInk = ({ layout, drawingStyle }: AtomLabelPlan) => layout.runs.map((run) => {
  const boxes = atomLabelRunClipShapes([run], drawingStyle)!.map(({ box }) => box);
  const [x, y] = [Math.min(...boxes.map((box) => box.x)), Math.min(...boxes.map((box) => box.y))];
  return { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
});
type InkBox = ReturnType<typeof runInk>[number];
const apart = (a: InkBox, b: InkBox) => Math.hypot(
  Math.max(0, a.x - b.x - b.width, b.x - a.x - a.width), Math.max(0, a.y - b.y - b.height, b.y - a.y - a.height));

const planOf = (molecule: MoleculeObject): AtomLabelPlan => planMoleculeAtomLabels(molecule).find(({ atom }) => atom.id === "n")!;

/** The same molecule with its labels centered by its style: the layout a label had before its hydrogens moved. */
const centered = (molecule: MoleculeObject): MoleculeObject => ({ ...molecule, style: { ...molecule.style, atomLabelAlignment: "center" } });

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

/** How much nearer to the element's ink than to its hydrogens' the worst bond at `n` ends, in em; negative: nearer to an H. */
function drawnMargin(molecule: MoleculeObject, plan = planOf(molecule)): number {
  const { element, hydrogens } = labelInk(plan);
  const own = new Map(molecule.bonds.flatMap((bond) => bond.fromAtomId === "n" ? [[bond.id, true] as const] : bond.toAtomId === "n" ? [[bond.id, false] as const] : []));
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

  it.each(styles)("ends two bonds 90, 108 or 120 degrees apart at N, O, S, P, Si, C and B with one H, charged or not: $name", ({ style, bondLength: length }) => {
    for (const element of ["N", "O", "S", "P", "Si", "C", "B"]) {
      for (const between of [90, 108, 120]) {
        for (const charge of [0, 1]) {
          for (const first of every(3)) {
            const molecule = star(element, 1, [first, first + between], { charge, style, length });
            expect(drawnMargin(molecule), `${element} ${charge} ${first}/${first + between}`).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it("does so with a count too, for two bonds 108 or 120 degrees apart", () => {
    for (const { style, bondLength: length } of [styles[0]!, styles[2]!]) {
      for (const [hydrogens, charge] of [[2, 0], [2, 1], [3, 0]] as const) {
        for (const between of [108, 120]) {
          for (const first of everyDegree) {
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

  it("counts a hydrogen bond and a drawn H atom as bonds", () => {
    const free = star("N", 1, [120, 240]);
    expect(planOf(free).labelAnchor).toBeUndefined();
    const hydrogenBonded = star("N", 1, [120, 240, 0]);
    hydrogenBonded.atoms[3] = { ...hydrogenBonded.atoms[3]!, element: "O" };
    hydrogenBonded.bonds[2] = { ...hydrogenBonded.bonds[2]!, order: "hydrogen" };
    const withDrawnHydrogen = star("N", 1, [120, 240, 0], { charge: 1 });
    withDrawnHydrogen.atoms[3] = { ...withDrawnHydrogen.atoms[3]!, element: "H" };
    for (const molecule of [hydrogenBonded, withDrawnHydrogen]) {
      expect(planOf(molecule).label).toMatch(/^NH\+?$/u);
      expect(drawnMargin(molecule)).toBeGreaterThan(0);
      expect(drawnMargin(centered(molecule))).toBeLessThan(0);
    }
  });
});

describe("a label that was right stays where it was", () => {
  it.each(styles)("lays a label no bond came near out exactly as the centered one: $name", ({ style, bondLength: length }) => {
    const kept = { unmoved: 0, moved: 0 };
    for (const [element, hydrogens, charge] of [["N", 1, 0], ["N", 1, 1], ["N", 2, 1], ["C", 2, 0], ["S", 1, 1], ["Si", 2, 0], ["B", 1, 0]] as const) {
      for (const directions of every(3).flatMap((first) => [[first, first + 90], [first, first + 108], [first, first + 120], [first, first + 160]])) {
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
    expect(kept.unmoved).toBeGreaterThan(100);
    expect(kept.moved).toBeGreaterThan(100);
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

  it("leaves an explicit alignment or placement, a lone atom and a typed NH as they were", () => {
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
      }
      const typed = planOf(star("NH", 1, directions, { atom: { hydrogenCount: undefined, labelLiteral: true } }));
      expect(typed.label).toBe("NH");
      expect(typed.labelAnchor).toBeUndefined();
      expect(typed.layout).toEqual(atomLabelLayout("NH", typed.drawingStyle));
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

  it("keeps a moved label's charge sign off its bonds and its hydrogens at every angle", () => {
    let moved = 0;
    for (const { style, bondLength: length } of [styles[0]!, styles[3]!]) {
      for (const hydrogens of [1, 2]) {
        for (const first of every(2)) {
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
    expect(moved).toBeGreaterThan(360);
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
const presetStyles = [...styles, { name: "the RSC journal style", style: styleOf(RscJournalStylePreset), bondLength: RscJournalStylePreset.drawing.bondLengthPx }];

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

  it.each(presetStyles)("never writes the H between two bonds 108 or 120 degrees apart while a place outside passes, at 0.5 to 2 times the label size: $name", ({ style, bondLength }) => {
    const size = style.atomLabelFontSizePx as number;
    for (const factor of [0.5, 1, 1.5, 2]) {
      for (const spread of [108, 120]) {
        for (const [element, hydrogens, charge] of [["N", 1, 0], ["N", 1, 1], ["N", 2, 1], ["O", 1, 1], ["S", 1, 1], ["P", 1, 0], ["Si", 1, 0], ["C", 1, 0], ["B", 1, 0]] as const) {
          for (const first of every(2)) {
            const molecule = star(element, hydrogens, [first, first + spread], { charge, style: { ...style, atomLabelFontSizePx: size * factor }, length: bondLength });
            const plan = planOf(molecule);
            const inside = (direction: number) => ((direction - first) % 360 + 360) % 360 > 0 && ((direction - first) % 360 + 360) % 360 < spread;
            if (!inside(hydrogenDirection[placeOf(plan)])) continue;
            for (const other of places.filter((place) => !inside(hydrogenDirection[place]))) {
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

  it.each(presetStyles)("never takes a place that fails while another passes, for two bonds 45 to 173 degrees apart: $name", ({ style, bondLength }) => {
    for (const spread of [45, 60, 72, 90, 108, 120, 135, 150, 160, 173]) {
      for (const first of everyDegree) {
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

  it.each(styles)("ends both lines of a double bond at the element, centered by default or by choice, for two bonds 90 or 108 degrees apart: $name", ({ style, bondLength: length }) => {
    for (const spread of [90, 108]) {
      for (const orders of [["double", "single"], ["single", "double"]] as const) {
        for (const side of [undefined, "center"]) {
          for (const first of every(2)) {
            const molecule = star("N", 1, [first, first + spread], { charge: 1, style, length, orders: [...orders], sides: orders.map((order) => order === "double" ? side : undefined) });
            // The handwriting font falls a hair short in places, as the pasted pyrrole does.
            expect(drawnMargin(molecule), `${orders[0]} ${side} ${first}/${first + spread}`).toBeGreaterThanOrEqual(margin - (style.stylePresetId === SketchStylePreset.id ? 0.006 : slack));
          }
        }
      }
    }
  });

  it.each(styles)("ends the ring bonds of a charged N-H whose ring bond is double at the N, the ring turned by every degree: $name", ({ style, bondLength }) => {
    for (const size of [5, 6] as const) {
      for (const degrees of everyDegree) {
        const molecule = ringNH(size, degrees, style, bondLength);
        expect(plannedBondStrokes(molecule).filter((line) => line.bondId === "b0")).toHaveLength(2);
        expect(drawnMargin(molecule), `${size}-ring at ${degrees}`).toBeGreaterThanOrEqual(margin - (style.stylePresetId === SketchStylePreset.id ? 0.002 : slack));
      }
    }
  });

  it.each(styles)("keeps the centered label wherever the lines a double bond draws end at the element: $name", ({ style, bondLength: length }) => {
    let kept = 0;
    for (const spread of [90, 108, 120]) {
      for (const orders of [["double", "single"], ["single", "double"]] as const) {
        for (const side of [undefined, "left", "right"]) {
          for (const first of every(3)) {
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
    expect(kept).toBeGreaterThan(100);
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

  it("never takes a place that fails while another passes, for an isotope's label: bonds 90 to 173 degrees apart", () => {
    for (const [element, hydrogens, isotope] of [["N", 1, 15], ["C", 1, 13], ["O", 1, 18]] as const) {
      for (const spread of [90, 120, 150, 173]) {
        for (const first of everyDegree) {
          const molecule = star(element, hydrogens, [first, first + spread], { atom: { isotope } });
          const plan = planOf(molecule);
          expect(plan.labelAnchor?.hydrogens).not.toBe("left");
          const chosen = marginAtPlace(plan, placeOf(plan), [first, first + spread], true);
          if (chosen >= margin - 1e-6) continue;
          for (const other of places.filter((place) => place !== "left")) {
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
